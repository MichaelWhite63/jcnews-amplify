/**
 * Detector files -> batches (docs/volume/DETECTOR_PUBLISHER_INTERFACE.md). One cycle every 15 s:
 *   1. read the new complete lines of <dir>/<date>.jsonl and <date>_spike5m.jsonl (read-only, from a saved cursor),
 *   2. normalise + validate each line on its own (bad lines are counted and dropped), dedupe by alertId,
 *   3. send everything queued as chunks under the payload budget, each with the same status block; with nothing
 *      queued a status-only batch is the heartbeat (Mon-Fri 09:00-16:30 ET),
 *   4. save the cursor once everything read so far was sent.
 * Every dependency (files, clock, target, sleep) is injected, so the whole loop is unit-tested.
 */
import { join, resolve, sep } from 'node:path'
import { chunkBatch } from '../../../functions/volume-ingest/payloadLimits'
import type { VolumeAlert, VolumeBatch, VolumeStatus } from '../../../functions/volume-ingest/types'
import { etParts } from '../../../functions/volume-ingest/volumeCore'
import { parseDetectorLine } from './normalize'
import { AlertQueue } from './queue'
import { derivedStatus, inHeartbeatWindow, RatioBook, statusFromDetectorLine } from './status'
import { readLinesBefore, readNewLines, type TailFs } from './tail'
import type { SendResult, Target } from './targets'

export interface PublisherFs extends TailFs {
  readText(path: string): string | null
  writeAtomic(path: string, text: string): void
}

export type FromMode = 'end' | 'start' | 'saved'

export interface FileNames { cum: string; spike: string; status: string }
export const DEFAULT_NAMES: FileNames = { cum: '{date}.jsonl', spike: '{date}_spike5m.jsonl', status: '{date}_status.jsonl' }

export interface PublisherOptions {
  dir: string
  names?: FileNames
  /** Fixed session date (replays and tests); default = today in ET, switching at midnight ET. */
  date?: string
  from: FromMode
  /** Cursor folder; null = no cursor (always starts by `from`). */
  stateDir: string | null
  target: Target
  fs: PublisherFs
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  log?: (line: string) => void
  /** Testing: send heartbeats outside the 09:00-16:30 ET weekday window. */
  alwaysHeartbeat?: boolean
  queueLimit?: number
  /** Extra attempts per chunk within one cycle (default 3). */
  retries?: number
}

interface Offsets { cum: number; spike: number; status: number }
const ZERO: Offsets = { cum: 0, spike: 0, status: 0 }

export interface CycleReport {
  date: string
  read: number
  invalid: number
  duplicates: number
  sentAlerts: number
  chunks: number
  heartbeat: boolean
  rejected: number
  queued: number
  dropped: number
  failed: string | null
}

export class DetectorPublisher {
  private readonly names: FileNames
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number
  private readonly log: (line: string) => void
  private date: string | null = null
  private offsets: Offsets = { ...ZERO }
  private safeOffsets: Offsets = { ...ZERO }
  private seen = new Set<string>()
  private book = new RatioBook()
  private detectorStatus: VolumeStatus | null = null
  private queue: AlertQueue
  totals = { read: 0, invalid: 0, duplicates: 0, sent: 0, rejected: 0 }

  constructor(private o: PublisherOptions) {
    this.names = o.names ?? DEFAULT_NAMES
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? ((ms) => new Promise(r => setTimeout(r, ms)))
    this.random = o.random ?? Math.random
    this.log = o.log ?? ((l) => console.log(l))
    this.queue = new AlertQueue(o.queueLimit)
    if (o.stateDir && isInside(resolve(o.stateDir), resolve(o.dir))) {
      throw new Error('the cursor folder must not be inside the detector folder (the publisher never writes there)')
    }
  }

  private path(kind: keyof FileNames, date: string) { return join(this.o.dir, this.names[kind].replaceAll('{date}', date)) }
  private cursorPath(date: string) { return this.o.stateDir ? join(this.o.stateDir, `${date}.json`) : null }

  get currentDate() { return this.date }
  get queued() { return this.queue.length }

  /** Session date this cycle works on. */
  private targetDate(): string { return this.o.date ?? etParts(this.now()).date }

  /** Sets up a new session date: cursor by `from`, then rebuilds dedupe + ratios from the lines before the cursor. */
  private open(date: string, from: FromMode) {
    this.date = date
    this.seen = new Set()
    this.book = new RatioBook()
    this.detectorStatus = null
    let start: Offsets | null = null
    if (from === 'saved') start = this.loadCursor(date)
    if (!start && from !== 'start') {
      // 'end' (or 'saved' without a cursor): everything already in the files counts as sent.
      start = {
        cum: this.endOfLastLine(this.path('cum', date)),
        spike: this.endOfLastLine(this.path('spike', date)),
        status: 0,
      }
    }
    start ??= { ...ZERO }
    for (const kind of ['cum', 'spike'] as const) {
      if (!start[kind]) continue
      for (const line of readLinesBefore(this.o.fs, this.path(kind, date), start[kind])) {
        const p = parseDetectorLine(line)
        if (p.ok) { this.seen.add(p.alert.alertId); this.book.add(p.alert) }
      }
    }
    this.offsets = { ...start, status: 0 }
    this.safeOffsets = { ...this.offsets }
  }

  private endOfLastLine(path: string): number {
    return readNewLines(this.o.fs, path, 0).offset
  }

  private loadCursor(date: string): Offsets | null {
    const p = this.cursorPath(date)
    if (!p) return null
    const text = this.o.fs.readText(p)
    if (!text) return null
    try {
      const j = JSON.parse(text)
      if (j.date !== date || j.names?.cum !== this.names.cum || j.names?.spike !== this.names.spike) return null
      const n = (v: unknown) => (typeof v === 'number' && v >= 0 && Number.isInteger(v) ? v : 0)
      return { cum: n(j.offsets?.cum), spike: n(j.offsets?.spike), status: 0 }
    } catch { return null }
  }

  private saveCursor() {
    const p = this.date && this.cursorPath(this.date)
    if (!p) return
    this.o.fs.writeAtomic(p, JSON.stringify({
      date: this.date, names: this.names, offsets: { cum: this.safeOffsets.cum, spike: this.safeOffsets.spike },
      savedAt: new Date(this.now()).toISOString(),
    }) + '\n')
  }

  private readFiles(date: string, r: CycleReport) {
    for (const kind of ['cum', 'spike'] as const) {
      const t = readNewLines(this.o.fs, this.path(kind, date), this.offsets[kind])
      this.offsets[kind] = t.offset
      for (const line of t.lines) {
        r.read++
        const p = parseDetectorLine(line)
        if (!p.ok) { r.invalid++; continue }
        if (this.seen.has(p.alert.alertId)) { r.duplicates++; continue }
        this.seen.add(p.alert.alertId)
        this.book.add(p.alert)
        this.queue.push(p.alert)
      }
    }
    const s = readNewLines(this.o.fs, this.path('status', date), this.offsets.status)
    this.offsets.status = s.offset
    for (let i = s.lines.length - 1; i >= 0; i--) {
      const st = statusFromDetectorLine(s.lines[i], date)
      if (st) { this.detectorStatus = st; break }
    }
  }

  private status(date: string): VolumeStatus {
    return this.detectorStatus ?? derivedStatus(date, this.now(), this.book)
  }

  private async sendWithRetry(chunk: VolumeBatch): Promise<SendResult> {
    const attempts = 1 + (this.o.retries ?? 3)
    let last: SendResult = { kind: 'retry', reason: 'not sent' }
    for (let k = 0; k < attempts; k++) {
      if (k) await this.sleep(Math.min(8000, 500 * 2 ** (k - 1)) * (0.5 + this.random()))
      try { last = await this.o.target.send(chunk) } catch (e) {
        last = { kind: 'retry', reason: e instanceof Error ? e.name : 'error' }
      }
      if (last.kind !== 'retry') return last
    }
    return last
  }

  /** Sends `alerts` (possibly none: heartbeat) under `status`. Unsent alerts go back to the queue. */
  private async send(status: VolumeStatus, alerts: VolumeAlert[], r: CycleReport) {
    const chunks = chunkBatch({ status, alerts })
    for (let i = 0; i < chunks.length; i++) {
      const res = await this.sendWithRetry(chunks[i])
      if (res.kind === 'ok') { r.chunks++; r.sentAlerts += chunks[i].alerts.length; continue }
      if (res.kind === 'reject') { r.rejected += chunks[i].alerts.length; r.failed = res.reason; continue }
      r.failed = res.reason
      this.queue.unshift(chunks.slice(i).flatMap(c => c.alerts))
      return
    }
  }

  /** One poll. Never throws for target or file problems (they are reported and retried next cycle). */
  async cycle(): Promise<CycleReport> {
    const date = this.targetDate()
    const r: CycleReport = {
      date, read: 0, invalid: 0, duplicates: 0, sentAlerts: 0, chunks: 0, heartbeat: false, rejected: 0,
      queued: 0, dropped: 0, failed: null,
    }
    if (this.date === null) {
      this.open(date, this.o.from)
    } else if (this.date !== date) {
      // Midnight ET: flush what is left of the old day under its own date, then start the new day from its start.
      const old = this.date
      if (this.queue.length) {
        await this.send({ ...this.status(old), session: 'closed' }, this.queue.takeAll(), r)
        const lost = this.queue.takeAll().length
        if (lost) { r.rejected += lost; r.failed = `${lost} alert(s) of ${old} could not be sent before the day changed` }
      }
      this.open(date, 'start')
      r.date = date
    }
    try {
      this.readFiles(date, r)
    } catch (e) {
      r.failed = `read: ${e instanceof Error ? e.message.replace(/\/[^\s:]+/g, '<path>') : 'error'}`
    }
    const pending = this.queue.takeAll()
    if (pending.length || this.o.alwaysHeartbeat || inHeartbeatWindow(this.now())) {
      r.heartbeat = pending.length === 0
      await this.send(this.status(date), pending, r)
    }
    if (this.queue.length === 0) {
      this.safeOffsets = { ...this.offsets }
      try { this.saveCursor() } catch { r.failed ??= 'could not save the cursor' }
    }
    r.queued = this.queue.length
    r.dropped = this.queue.dropped
    this.totals.read += r.read
    this.totals.invalid += r.invalid
    this.totals.duplicates += r.duplicates
    this.totals.sent += r.sentAlerts
    this.totals.rejected += r.rejected
    if (r.chunks || r.read || r.failed || r.queued) this.log(formatReport(r, this.now()))
    return r
  }
}

function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
}

/** One line per cycle, counts only (no tickers, no payloads, no URLs). */
export function formatReport(r: CycleReport, nowMs: number): string {
  const t = new Date(nowMs).toISOString().slice(11, 19)
  const parts = [
    `${t}Z ${r.date}`,
    r.heartbeat ? 'heartbeat' : `sent ${r.sentAlerts} alert(s) in ${r.chunks} chunk(s)`,
    `read ${r.read}`,
  ]
  if (r.invalid) parts.push(`invalid ${r.invalid}`)
  if (r.duplicates) parts.push(`duplicates ${r.duplicates}`)
  if (r.rejected) parts.push(`rejected ${r.rejected}`)
  if (r.queued) parts.push(`queued ${r.queued}`)
  if (r.dropped) parts.push(`dropped(total) ${r.dropped}`)
  if (r.failed) parts.push(`last error: ${r.failed}`)
  return `[volume-pub] ${parts.join(', ')}`
}
