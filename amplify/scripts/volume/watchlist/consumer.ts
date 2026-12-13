/**
 * SQS (or a folder) -> the detector's watchlist file (design doc 5.1, docs/volume/DETECTOR_PUBLISHER_INTERFACE.md).
 *   - the day set is the union of today's symbols (ET date); a new set starts at midnight ET,
 *   - it is persisted to <stateDir>/<date>.txt so a restart rebuilds it,
 *   - the output file's managed block is rewritten atomically, only when it changed,
 *   - messages are deleted only after both writes succeeded.
 * Logs carry counts only: never an email, a message body or the queue URL.
 */
import { join } from 'node:path'
import { etParts } from '../../../functions/volume-ingest/volumeCore'
import type { PublisherFs } from '../publisher/publisher'
import { readBlock, renderWithBlock } from './managedBlock'
import { parseMessageBody } from './messages'
import type { MessageSource, QueueMessage } from './sqs'

export type WatchFs = Pick<PublisherFs, 'readText' | 'writeAtomic'>

export interface ConsumerOptions {
  source: MessageSource
  fs: WatchFs
  out: string
  stateDir: string
  now?: () => number
  log?: (line: string) => void
}

export interface RoundReport {
  date: string
  messages: number
  added: number
  skippedSymbols: number
  ignored: number
  malformed: number
  stale: number
  wrote: boolean
  deleted: number
  deleteFailed: number
}

export class WatchlistConsumer {
  private date: string | null = null
  private set = new Set<string>()
  private readonly now: () => number
  private readonly log: (l: string) => void
  totals = { messages: 0, added: 0, skippedSymbols: 0, ignored: 0, malformed: 0, stale: 0 }

  constructor(private o: ConsumerOptions) {
    this.now = o.now ?? Date.now
    this.log = o.log ?? ((l) => console.log(l))
  }

  get symbols() { return [...this.set].sort() }
  get currentDate() { return this.date }
  private statePath(date: string) { return join(this.o.stateDir, `${date}.txt`) }

  /** Switches to today's set (loading the saved one after a restart). Returns true if the day changed. */
  private roll(): boolean {
    const today = etParts(this.now()).date
    if (today === this.date) return false
    this.date = today
    this.set = new Set()
    const saved = this.o.fs.readText(this.statePath(today))
    for (const l of (saved ?? '').split('\n')) { const t = l.trim(); if (t && !t.startsWith('#')) this.set.add(t) }
    return true
  }

  /** Writes the state file and the output block if they differ from what is on disk. Throws on a write error. */
  private persist(): boolean {
    const date = this.date!
    const state = this.symbols.join('\n') + (this.set.size ? '\n' : '')
    if (this.o.fs.readText(this.statePath(date)) !== state) this.o.fs.writeAtomic(this.statePath(date), state)
    const current = this.o.fs.readText(this.o.out)
    const next = renderWithBlock(current, this.set, date)
    if (current === next) return false
    this.o.fs.writeAtomic(this.o.out, next)
    return true
  }

  /** Starts up: today's saved set goes to the output file (a restart after midnight empties the block). */
  start() {
    this.roll()
    if (this.persist()) this.log(`[volume-watch] ${this.date}: ${this.set.size} symbol(s) written at start-up`)
  }

  /** One receive -> apply -> write -> delete round. */
  async round(signal?: AbortSignal): Promise<RoundReport> {
    const msgs: QueueMessage[] = await this.o.source.receive(signal)
    const dayChanged = this.roll()
    const r: RoundReport = {
      date: this.date!, messages: msgs.length, added: 0, skippedSymbols: 0, ignored: 0, malformed: 0, stale: 0,
      wrote: false, deleted: 0, deleteFailed: 0,
    }
    for (const m of msgs) {
      const p = parseMessageBody(m.body, m.sentTimestampMs)
      if (p.kind === 'ignored') { r.ignored++; continue }
      if (p.kind === 'malformed') { r.malformed++; continue }
      r.skippedSymbols += p.skipped
      // A message sent before midnight ET belongs to yesterday's (expired) lists.
      if (p.sentAtMs !== null && etParts(p.sentAtMs).date < this.date!) { r.stale++; continue }
      for (const t of p.tickers) if (!this.set.has(t)) { this.set.add(t); r.added++ }
    }
    if (r.added || dayChanged || msgs.length) r.wrote = this.persist() // throws: nothing is deleted
    if (msgs.length) {
      r.deleteFailed = await this.o.source.delete(msgs)
      r.deleted = msgs.length - r.deleteFailed
    }
    for (const k of ['messages', 'added', 'skippedSymbols', 'ignored', 'malformed', 'stale'] as const) this.totals[k] += r[k]
    if (msgs.length || r.wrote) {
      this.log(`[volume-watch] ${r.date}: ${r.messages} message(s), +${r.added} symbol(s) (${this.set.size} today)` +
        `${r.skippedSymbols ? `, skipped symbols ${r.skippedSymbols}` : ''}${r.ignored ? `, ignored ${r.ignored}` : ''}` +
        `${r.malformed ? `, malformed ${r.malformed}` : ''}${r.stale ? `, stale ${r.stale}` : ''}` +
        `${r.wrote ? ', file updated' : ''}${r.deleteFailed ? `, delete failed ${r.deleteFailed}` : ''}`)
    }
    return r
  }
}

export { readBlock }
