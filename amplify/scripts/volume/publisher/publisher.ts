/**
 * Detector files -> batches, to one or more targets (docs/volume/DETECTOR_PUBLISHER_INTERFACE.md). Every 15 s:
 *   1. one shared reader reads the new complete lines of <dir>/<date>.jsonl and <date>_spike5m.jsonl (read-only),
 *      normalises + validates each line on its own (bad lines are counted and dropped) and dedupes by alertId,
 *   2. each new alert is handed to every target's lane. A lane is everything one target owns: a bounded queue, its
 *      cursor file, retry/backoff, a per-send timeout and its own log line,
 *   3. each lane that is idle starts a send of everything it has queued (chunks under the payload budget, each with
 *      the same status block; with nothing queued a status-only batch is the heartbeat, Mon-Fri 09:00-16:30 ET).
 *      Lanes are never awaited by the reader or by each other: a down, slow or hanging target only grows its own
 *      queue, and catches up from it (or from its own cursor after a restart) when it is back,
 *   4. a lane saves its cursor once everything read up to the start of its send was delivered.
 * Every dependency (files, clock, targets, sleep, timeout) is injected, so the whole loop is unit-tested.
 *
 * Cursors: <stateDir>/<date>.<target>.json per target. The Phase A single-target cursor <stateDir>/<date>.json is
 * read (never written or deleted) by a target that has no cursor of its own yet, so a restart after the upgrade does
 * not resend the day. A target writes its own file as soon as it starts a day (its start position), so one that is
 * down all day still resumes from there after a restart. On start the shared reader begins at the earliest target
 * cursor; a target skips lines that end at or before its own cursor.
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

/** Default hard limit for one send attempt, on top of the targets' own fetch timeouts (a hung target). */
export const DEFAULT_SEND_TIMEOUT_MS = 30_000

export interface PublisherOptions {
  dir: string
  names?: FileNames
  /** Fixed session date (replays and tests); default = today in ET, switching at midnight ET. */
  date?: string
  from: FromMode
  /** Cursor folder; null = no cursor (always starts by `from`). */
  stateDir: string | null
  /** One target (Phase A form) ... */
  target?: Target
  /** ... or several, each with its own lane. Names (`kind`) must be unique. */
  targets?: Target[]
  fs: PublisherFs
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Resolves after `ms` (the per-send timeout); default setTimeout (unref'd). */
  timer?: (ms: number) => Promise<void>
  random?: () => number
  log?: (line: string) => void
  /** Testing: send heartbeats outside the 09:00-16:30 ET weekday window. */
  alwaysHeartbeat?: boolean
  /** Per-target queue limit. */
  queueLimit?: number
  /** Extra attempts per chunk within one send (default 3). */
  retries?: number
  sendTimeoutMs?: number
}

interface Offsets { cum: number; spike: number; status: number }
const ZERO: Offsets = { cum: 0, spike: 0, status: 0 }
const KINDS = ['cum', 'spike'] as const

/** What one target did in one send (or why it did not send). */
export interface LaneReport {
  target: string
  date: string
  sentAlerts: number
  chunks: number
  heartbeat: boolean
  rejected: number
  queued: number
  dropped: number
  failed: string | null
  /** The lane did not start a send this cycle: 'busy' (previous send still running) or 'backoff'. */
  skipped: 'busy' | 'backoff' | null
}

/** One cycle: the shared read plus every lane's result. Top-level send fields sum the lanes (one lane = Phase A). */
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
  targets: Record<string, LaneReport>
}

/** What tick() returns: the shared read now, each lane's report when its send (if any) is done. */
export interface TickReport {
  date: string
  read: number
  invalid: number
  duplicates: number
  failed: string | null
  lanes: Promise<LaneReport>[]
}

class Lane {
  readonly queue: AlertQueue
  /** Cursor: every line before it was delivered to this target (or rejected / dropped). */
  safe: Offsets = { ...ZERO }
  /** Lines ending at or before this were delivered before this run (the shared reader may start earlier). */
  skipUntil: Offsets = { ...ZERO }
  busy: Promise<LaneReport> | null = null
  failStreak = 0
  nextTryAt = 0
  /** Alerts of the previous session date still to flush (midnight ET), under that day's closed status. */
  oldDay: { date: string; status: VolumeStatus; alerts: VolumeAlert[] } | null = null
  totals = { sent: 0, rejected: 0, heartbeats: 0, lost: 0 }
  constructor(readonly target: Target, queueLimit?: number) { this.queue = new AlertQueue(queueLimit) }
  get name() { return this.target.kind }
}

/** Waiting time after `streak` failed sends in a row: the next cycle, then 30 s, 60 s, at most 120 s. */
export function backoffMs(streak: number): number {
  return streak <= 1 ? 0 : Math.min(120_000, 30_000 * 2 ** (streak - 2))
}

export class DetectorPublisher {
  private readonly names: FileNames
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly timer: (ms: number) => Promise<void>
  private readonly random: () => number
  private readonly log: (line: string) => void
  private readonly lanes: Lane[]
  private date: string | null = null
  private offsets: Offsets = { ...ZERO }
  private seen = new Set<string>()
  private book = new RatioBook()
  private detectorStatus: VolumeStatus | null = null
  totals = { read: 0, invalid: 0, duplicates: 0, sent: 0, rejected: 0 }

  constructor(private o: PublisherOptions) {
    this.names = o.names ?? DEFAULT_NAMES
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? ((ms) => new Promise(r => setTimeout(r, ms)))
    this.timer = o.timer ?? ((ms) => new Promise<void>(r => { setTimeout(r, ms).unref?.() }))
    this.random = o.random ?? Math.random
    this.log = o.log ?? ((l) => console.log(l))
    const targets = o.targets ?? (o.target ? [o.target] : [])
    if (!targets.length) throw new Error('at least one target is required')
    const names = targets.map(t => t.kind)
    if (new Set(names).size !== names.length) throw new Error('each target may be given only once')
    this.lanes = targets.map(t => new Lane(t, o.queueLimit))
    if (o.stateDir && isInside(resolve(o.stateDir), resolve(o.dir))) {
      throw new Error('the cursor folder must not be inside the detector folder (the publisher never writes there)')
    }
  }

  private path(kind: keyof FileNames, date: string) { return join(this.o.dir, this.names[kind].replaceAll('{date}', date)) }
  private cursorPath(date: string, lane: Lane) { return this.o.stateDir ? join(this.o.stateDir, `${date}.${lane.name}.json`) : null }
  private legacyCursorPath(date: string) { return this.o.stateDir ? join(this.o.stateDir, `${date}.json`) : null }

  get currentDate() { return this.date }
  /** Alerts waiting, summed over the targets (each target queues its own copy). */
  get queued() { return this.lanes.reduce((n, l) => n + l.queue.length + (l.oldDay?.alerts.length ?? 0), 0) }
  queuedFor(target: string) { const l = this.lanes.find(x => x.name === target); return l ? l.queue.length : 0 }
  targetTotals(target: string) { return this.lanes.find(x => x.name === target)?.totals }
  get targetNames() { return this.lanes.map(l => l.name) }

  /** Session date this cycle works on. */
  private targetDate(): string { return this.o.date ?? etParts(this.now()).date }

  /**
   * Sets up a session date: each lane's start by `from` (its own cursor for 'saved'), the shared reader at the
   * earliest of them, then dedupe + ratios rebuilt from the lines before the reader's start.
   */
  private open(date: string, from: FromMode) {
    this.date = date
    this.seen = new Set()
    this.book = new RatioBook()
    this.detectorStatus = null
    let ends: Offsets | null = null
    const endOffsets = () => (ends ??= {
      cum: this.endOfLastLine(this.path('cum', date)), spike: this.endOfLastLine(this.path('spike', date)), status: 0,
    })
    for (const lane of this.lanes) {
      let start: Offsets | null = from === 'saved' ? this.loadCursor(date, lane) : null
      // 'end' (or 'saved' without a cursor): everything already in the files counts as sent to this target.
      if (!start && from !== 'start') start = { ...endOffsets() }
      start ??= { ...ZERO }
      lane.safe = { ...start, status: 0 }
      lane.skipUntil = { ...start, status: 0 }
      // A target without its own cursor file records where it starts now, so a restart resumes from here even if
      // it never delivers anything today (otherwise 'saved' would fall back to the end of the file and skip its backlog).
      const own = this.cursorPath(date, lane)
      if (own && this.o.fs.readText(own) === null) {
        try { this.saveCursor(lane) } catch { /* reported at the next save */ }
      }
    }
    const reader: Offsets = { ...ZERO }
    for (const kind of KINDS) {
      reader[kind] = Math.min(...this.lanes.map(l => l.skipUntil[kind]))
      if (!reader[kind]) continue
      for (const line of readLinesBefore(this.o.fs, this.path(kind, date), reader[kind])) {
        const p = parseDetectorLine(line)
        if (p.ok) { this.seen.add(p.alert.alertId); this.book.add(p.alert) }
      }
    }
    this.offsets = reader
  }

  private endOfLastLine(path: string): number {
    return readNewLines(this.o.fs, path, 0).offset
  }

  private parseCursor(text: string | null, date: string): Offsets | null {
    if (!text) return null
    try {
      const j = JSON.parse(text)
      if (j.date !== date || j.names?.cum !== this.names.cum || j.names?.spike !== this.names.spike) return null
      const n = (v: unknown) => (typeof v === 'number' && v >= 0 && Number.isInteger(v) ? v : 0)
      return { cum: n(j.offsets?.cum), spike: n(j.offsets?.spike), status: 0 }
    } catch { return null }
  }

  private loadCursor(date: string, lane: Lane): Offsets | null {
    const own = this.cursorPath(date, lane)
    if (!own) return null
    const ownText = this.o.fs.readText(own)
    if (ownText !== null) return this.parseCursor(ownText, date)
    // Migration: the Phase A single-target cursor, until this target saves its own.
    const legacy = this.parseCursor(this.o.fs.readText(this.legacyCursorPath(date)!), date)
    if (legacy) this.log(`[volume-pub] ${lane.name}: starting from the single-target cursor ${date}.json (own cursor from the first save)`)
    return legacy
  }

  private saveCursor(lane: Lane) {
    const p = this.date && this.cursorPath(this.date, lane)
    if (!p) return
    this.o.fs.writeAtomic(p, JSON.stringify({
      date: this.date, target: lane.name, names: this.names, offsets: { cum: lane.safe.cum, spike: lane.safe.spike },
      savedAt: new Date(this.now()).toISOString(),
    }) + '\n')
  }

  private readFiles(date: string, r: TickReport) {
    for (const kind of KINDS) {
      const t = readNewLines(this.o.fs, this.path(kind, date), this.offsets[kind])
      if (t.reset) for (const lane of this.lanes) lane.skipUntil[kind] = 0
      this.offsets[kind] = t.offset
      t.lines.forEach((line, i) => {
        r.read++
        const p = parseDetectorLine(line)
        if (!p.ok) { r.invalid++; return }
        if (this.seen.has(p.alert.alertId)) { r.duplicates++; return }
        this.seen.add(p.alert.alertId)
        this.book.add(p.alert)
        for (const lane of this.lanes) if (t.ends[i] > lane.skipUntil[kind]) lane.queue.push(p.alert)
      })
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

  /** One attempt, bounded by the per-send timeout even when the target never answers. */
  private async attempt(lane: Lane, chunk: VolumeBatch): Promise<SendResult> {
    const limit = this.o.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS
    const timedOut = this.timer(limit).then((): SendResult => ({ kind: 'retry', reason: 'timeout' }))
    try {
      return await Promise.race([lane.target.send(chunk), timedOut])
    } catch (e) {
      return { kind: 'retry', reason: e instanceof Error ? e.name : 'error' }
    }
  }

  private async sendWithRetry(lane: Lane, chunk: VolumeBatch): Promise<SendResult> {
    const attempts = 1 + (this.o.retries ?? 3)
    let last: SendResult = { kind: 'retry', reason: 'not sent' }
    for (let k = 0; k < attempts; k++) {
      if (k) await this.sleep(Math.min(8000, 500 * 2 ** (k - 1)) * (0.5 + this.random()))
      last = await this.attempt(lane, chunk)
      if (last.kind !== 'retry') return last
    }
    return last
  }

  /**
   * Sends `alerts` (possibly none: heartbeat) under `status`. Returns the alerts that could not be sent and whether
   * a transient failure (retries ran out) happened; rejected chunks are dropped and counted.
   */
  private async send(lane: Lane, status: VolumeStatus, alerts: VolumeAlert[], r: LaneReport): Promise<{ unsent: VolumeAlert[]; transient: boolean }> {
    const chunks = chunkBatch({ status, alerts })
    for (let i = 0; i < chunks.length; i++) {
      const res = await this.sendWithRetry(lane, chunks[i])
      if (res.kind === 'ok') { r.chunks++; r.sentAlerts += chunks[i].alerts.length; continue }
      if (res.kind === 'reject') { r.rejected += chunks[i].alerts.length; r.failed = res.reason; continue }
      r.failed = res.reason
      return { unsent: chunks.slice(i).flatMap(c => c.alerts), transient: true }
    }
    return { unsent: [], transient: false }
  }

  private laneReport(lane: Lane, date: string): LaneReport {
    return {
      target: lane.name, date, sentAlerts: 0, chunks: 0, heartbeat: false, rejected: 0, queued: 0, dropped: 0,
      failed: null, skipped: null,
    }
  }

  private finish(lane: Lane, r: LaneReport, read: TickReport | null) {
    r.queued = lane.queue.length
    r.dropped = lane.queue.dropped
    lane.totals.sent += r.sentAlerts
    lane.totals.rejected += r.rejected
    if (r.heartbeat && r.chunks) lane.totals.heartbeats++
    this.totals.sent += r.sentAlerts
    this.totals.rejected += r.rejected
    const reading = read && (read.read || read.failed)
    if (r.chunks || r.failed || r.queued || reading) this.log(formatReport(r, read, this.now()))
    return r
  }

  /** The send of one lane for one cycle; runs on its own (never awaited by the reader or another lane). */
  private async runLane(lane: Lane, date: string, mark: Offsets, alerts: VolumeAlert[], heartbeat: boolean, read: TickReport): Promise<LaneReport> {
    const r = this.laneReport(lane, date)
    const status = this.status(date) // taken now: the day (and its ratios) may change while this send runs
    let transient = false
    const old = lane.oldDay
    lane.oldDay = null
    if (old) {
      const o = await this.send(lane, old.status, old.alerts, r)
      transient ||= o.transient
      if (o.unsent.length) {
        r.rejected += o.unsent.length
        lane.totals.lost += o.unsent.length
        r.failed = `${o.unsent.length} alert(s) of ${old.date} could not be sent before the day changed`
      }
    }
    let unsent: VolumeAlert[] = []
    if (alerts.length || heartbeat) {
      r.heartbeat = alerts.length === 0
      const res = await this.send(lane, status, alerts, r)
      transient ||= res.transient
      unsent = res.unsent
    }
    if (this.date === date) {
      if (unsent.length) {
        lane.queue.unshift(unsent)
      } else {
        // Everything read up to `mark` (when this send started) is delivered: move this target's cursor.
        lane.safe = { ...mark }
        try { this.saveCursor(lane) } catch { r.failed ??= 'could not save the cursor' }
      }
    } else if (unsent.length) {
      // The day changed while this send ran: flush these with the old day on the next send.
      // (A tick at midnight may have set oldDay meanwhile, from alerts queued during this send.)
      const pending = lane.oldDay as Lane['oldDay']
      lane.oldDay = { date, status: pending?.status ?? { ...status, session: 'closed' }, alerts: [...unsent, ...(pending?.alerts ?? [])] }
    }
    // Backoff between sends only for transient failures (target down or erroring), not for rejected chunks.
    lane.failStreak = transient ? lane.failStreak + 1 : 0
    lane.nextTryAt = transient ? this.now() + backoffMs(lane.failStreak) : 0
    return this.finish(lane, r, read)
  }

  /**
   * Reads the files once and starts each idle lane's send. Does not wait for any send: returns as soon as the
   * reading is done (the lane reports resolve when their sends finish). Never throws for target or file problems.
   */
  async tick(): Promise<TickReport> {
    const date = this.targetDate()
    const r: TickReport = { date, read: 0, invalid: 0, duplicates: 0, failed: null, lanes: [] }
    if (this.date === null) {
      this.open(date, this.o.from)
    } else if (this.date !== date) {
      // Midnight ET: each lane flushes what is left of the old day under its own date (closed), the new day starts
      // from the beginning of its files.
      const old = this.date
      const closed = { ...this.status(old), session: 'closed' as const }
      for (const lane of this.lanes) {
        const left = lane.queue.takeAll()
        if (left.length) lane.oldDay = { date: old, status: closed, alerts: [...(lane.oldDay?.alerts ?? []), ...left] }
      }
      this.open(date, 'start')
    }
    try {
      this.readFiles(date, r)
    } catch (e) {
      r.failed = `read: ${e instanceof Error ? e.message.replace(/\/[^\s:]+/g, '<path>') : 'error'}`
    }
    this.totals.read += r.read
    this.totals.invalid += r.invalid
    this.totals.duplicates += r.duplicates
    const heartbeatDue = !!this.o.alwaysHeartbeat || inHeartbeatWindow(this.now())
    const mark = { ...this.offsets }
    for (const lane of this.lanes) {
      if (lane.busy) {
        const s = { ...this.laneReport(lane, date), skipped: 'busy' as const }
        r.lanes.push(Promise.resolve(this.finish(lane, s, r)))
        continue
      }
      if (this.now() < lane.nextTryAt) {
        const s = { ...this.laneReport(lane, date), skipped: 'backoff' as const }
        r.lanes.push(Promise.resolve(this.finish(lane, s, r)))
        continue
      }
      const alerts = lane.queue.takeAll()
      if (!alerts.length && !lane.oldDay && !heartbeatDue) {
        lane.safe = { ...mark }
        const s = this.laneReport(lane, date)
        try { this.saveCursor(lane) } catch { s.failed = 'could not save the cursor' }
        r.lanes.push(Promise.resolve(this.finish(lane, s, r)))
        continue
      }
      const run = this.runLane(lane, date, mark, alerts, heartbeatDue, r)
        .catch((e): LaneReport => {
          // Unexpected (a bug, not a target error): keep the alerts and report, never crash the other lane.
          lane.queue.unshift(alerts)
          return this.finish(lane, { ...this.laneReport(lane, date), failed: `unexpected: ${e instanceof Error ? e.name : 'error'}` }, null)
        })
        .finally(() => { if (lane.busy === run) lane.busy = null })
      lane.busy = run
      r.lanes.push(run)
    }
    return r
  }

  /** Waits for the sends in flight (all lanes), at most `timeoutMs` when given. */
  async settle(timeoutMs?: number): Promise<void> {
    const pending = this.lanes.map(l => l.busy).filter((b): b is Promise<LaneReport> => !!b)
    if (!pending.length) return
    const all = Promise.allSettled(pending).then(() => {})
    await (timeoutMs === undefined ? all : Promise.race([all, this.timer(timeoutMs)]))
  }

  /** One full poll that waits for its own sends (tests, --once, the last send when stopping). */
  async cycle(): Promise<CycleReport> {
    const t = await this.tick()
    const lanes = await Promise.all(t.lanes)
    const sum = (k: 'sentAlerts' | 'chunks' | 'rejected' | 'queued' | 'dropped') => lanes.reduce((n, l) => n + l[k], 0)
    return {
      date: t.date, read: t.read, invalid: t.invalid, duplicates: t.duplicates,
      sentAlerts: sum('sentAlerts'), chunks: sum('chunks'), heartbeat: lanes.some(l => l.heartbeat),
      rejected: sum('rejected'), queued: sum('queued'), dropped: sum('dropped'),
      failed: t.failed ?? lanes.find(l => l.failed)?.failed ?? null,
      targets: Object.fromEntries(lanes.map(l => [l.target, l])),
    }
  }
}

function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
}

/** One line per target and cycle, counts only (no tickers, no payloads, no URLs). */
export function formatReport(r: LaneReport, read: Pick<TickReport, 'read' | 'invalid' | 'duplicates' | 'failed'> | null, nowMs: number): string {
  const t = new Date(nowMs).toISOString().slice(11, 19)
  const parts = [`${t}Z ${r.date}`]
  if (r.skipped === 'busy') parts.push('previous send still running')
  else if (r.skipped === 'backoff') parts.push('waiting (backoff)')
  else parts.push(r.heartbeat ? 'heartbeat' : `sent ${r.sentAlerts} alert(s) in ${r.chunks} chunk(s)`)
  if (read) {
    parts.push(`read ${read.read}`)
    if (read.invalid) parts.push(`invalid ${read.invalid}`)
    if (read.duplicates) parts.push(`duplicates ${read.duplicates}`)
  }
  if (r.rejected) parts.push(`rejected ${r.rejected}`)
  if (r.queued) parts.push(`queued ${r.queued}`)
  if (r.dropped) parts.push(`dropped(total) ${r.dropped}`)
  const failed = r.failed ?? read?.failed
  if (failed) parts.push(`last error: ${failed}`)
  return `[volume-pub] ${r.target}: ${parts.join(', ')}`
}
