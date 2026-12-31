/**
 * One poll cycle: read the watchlist file, ask for each name's new prints, keep the blocks, classify their side, and
 * hand them to every target's lane. A lane owns its queue, retries, backoff and cursor file, so a target that is down
 * never holds up polling or the other target. Every dependency is injected; the CLI is ../poll-block-trades.ts.
 */
import { chunkBlocks } from '../../../functions/volume-ingest/blockService'
import type { BlockTrade } from '../../../functions/volume-ingest/blockTrades'
import { etParts, etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import type { BlockSendResult, BlockTarget } from './blockTargets'
import { isSeen, loadCursors, saveCursors, type Cursor, type Cursors, type StateFs } from './cursors'
import { correctionOf, isKept, toBlock, tradeIdOf } from './mapTrade'
import { MassiveError } from './massiveClient'
import { classifySide, tickSide } from './side'
import { addNs, msToNs, type MarketSource, type RawQuote } from './source'
import {
  candidateOf, clusterToBlock, detectSplitClusters, mergeSplitParams, type SplitParams, type SplitPrint,
} from './splitDetect'
import { parseWatchlist, type WatchName } from './symbols'

/** Pre-market trading starts at 04:00 ET: where a name without a cursor begins. */
export const SESSION_START_MIN = 240
const PARALLEL_NAMES = 20
const SEND_RETRIES = 3
const QUEUE_LIMIT = 50_000
/** A backend without publishBlockTrades is asked again this often. */
export const UNSUPPORTED_RETRY_MS = 5 * 60_000

export interface PollerOptions {
  source: MarketSource
  targets: BlockTarget[]
  /** The watchlist file's text, read again every cycle; null = not there (yet). */
  readWatchlist: () => string | null
  fs: StateFs
  stateDir: string
  /** Fixed session date; default today in ET. */
  date?: string
  /** 'start' ignores saved cursors. */
  from?: 'start' | 'saved'
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  log?: (line: string) => void
  /** Split-order detection; omitted fields keep DEFAULT_SPLIT_PARAMS. */
  split?: Partial<SplitParams>
}

class Lane {
  queue: { date: string; block: BlockTrade }[] = []
  /** Delivered up to here before this run. */
  start: Cursors = new Map()
  busy: Promise<void> | null = null
  failStreak = 0
  nextTryAt = 0
  saidUnsupported = false
  /** Blocks were dropped from a full queue: the cursor file stays put, so a restart reads them again. */
  overflowed = false
  sent = 0
  /** Last split cluster published under each tradeId, so a growing cluster is sent as a correction. */
  splitsSent = new Map<string, BlockTrade>()
  constructor(readonly target: BlockTarget) {}
}

/** Next cycle after one failure, then 30 s, 60 s, at most 2 min. */
const backoffMs = (streak: number) => (streak <= 1 ? 0 : Math.min(120_000, 30_000 * 2 ** (streak - 2)))

export class BlockPoller {
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number
  private readonly log: (line: string) => void
  private readonly lanes: Lane[]
  private date: string | null = null
  /** Read up to here (per Massive symbol). */
  private cursors: Cursors = new Map()
  private adv = new Map<string, number | null>()
  private from: 'start' | 'saved'
  private readonly split: SplitParams
  /** Candidate prints of the session, per Massive symbol: needed because the trade cursor does not rewind. */
  private splitPrints = new Map<string, SplitPrint[]>()

  constructor(private o: PollerOptions) {
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? ((ms) => new Promise<void>(r => { setTimeout(r, ms) }))
    this.random = o.random ?? Math.random
    this.log = o.log ?? ((l) => console.log(l))
    this.lanes = o.targets.map(t => new Lane(t))
    this.from = o.from ?? 'saved'
    this.split = mergeSplitParams(o.split)
  }

  get totals() { return this.lanes.map(l => ({ target: l.target.kind, sent: l.sent, queued: l.queue.length })) }

  private splitFile(date: string) { return `${this.o.stateDir}/${date}.splits.json` }
  private splitSentFile(date: string, target: string) { return `${this.o.stateDir}/${date}.${target}.splits-sent.json` }

  private loadSplitPrints(date: string) {
    this.splitPrints = new Map()
    if (this.from !== 'saved') return
    try {
      const j = JSON.parse(this.o.fs.readText(this.splitFile(date)) ?? 'null')
      if (j?.date !== date || typeof j.tickers !== 'object' || !j.tickers) return
      for (const [sym, rows] of Object.entries<any>(j.tickers)) {
        if (!Array.isArray(rows)) continue
        this.splitPrints.set(sym, rows.filter((p: any) => p && typeof p.tradeId === 'string' && typeof p.sip === 'string'
          && typeof p.ms === 'number' && typeof p.size === 'number' && typeof p.price === 'number'))
      }
    } catch { /* damaged: rebuilt from prints still ahead of the cursor */ }
  }

  private saveSplitPrints(date: string) {
    const tickers: Record<string, SplitPrint[]> = {}
    for (const [sym, rows] of this.splitPrints) tickers[sym] = rows
    try { this.o.fs.writeAtomic(this.splitFile(date), JSON.stringify({ date, tickers })) } catch {
      this.log('[block-poll] could not save split-order prints')
    }
  }

  private loadSplitsSent(date: string, l: Lane) {
    l.splitsSent = new Map()
    if (this.from !== 'saved') return
    try {
      const j = JSON.parse(this.o.fs.readText(this.splitSentFile(date, l.target.kind)) ?? 'null')
      if (j?.date !== date || !Array.isArray(j.blocks)) return
      for (const b of j.blocks) if (b?.tradeId) l.splitsSent.set(b.tradeId, b)
    } catch { /* next cycle republishes current clusters */ }
  }

  private saveSplitsSent(date: string, l: Lane) {
    try {
      this.o.fs.writeAtomic(this.splitSentFile(date, l.target.kind), JSON.stringify({ date, blocks: [...l.splitsSent.values()] }))
    } catch { this.log(`[block-poll] ${l.target.kind}: could not save split-order marks`) }
  }

  private open(date: string) {
    this.date = date
    this.cursors = new Map()
    this.adv = new Map()
    this.loadSplitPrints(date)
    for (const l of this.lanes) {
      l.start = this.from === 'saved' ? loadCursors(this.o.fs, this.o.stateDir, date, l.target.kind) : new Map()
      this.loadSplitsSent(date, l)
    }
    this.from = 'saved'
  }

  /** The shared reader starts where the target that is furthest behind stands. */
  private cursorFor(symbol: string, date: string): Cursor {
    let c = this.cursors.get(symbol)
    if (!c) {
      const none: Cursor = { ts: msToNs(etToUtcMs(date, SESSION_START_MIN)), ids: [], tick: null }
      const each = this.lanes.map(l => l.start.get(symbol) ?? none)
      const first = each.reduce((a, b) => (b.ts < a.ts || (b.ts === a.ts && b.ids.length < a.ids.length) ? b : a))
      c = { ...first, ids: [...first.ids] }
      this.cursors.set(symbol, c)
    }
    return c
  }

  private async advOf(symbol: string, date: string, signal?: AbortSignal): Promise<number | null> {
    const known = this.adv.get(symbol)
    if (known !== undefined) return known
    try {
      const v = await this.o.source.adv(symbol, date, signal)
      this.adv.set(symbol, v)
      return v
    } catch {
      signal?.throwIfAborted()
      return null // asked again at this name's next block
    }
  }

  /** Every new print of one name. The cursor and the lanes move together, one page at a time. */
  private async pollName(name: WatchName, date: string, signal?: AbortSignal): Promise<{ read: number; kept: number }> {
    const n = { read: 0, kept: 0 }
    let cursor = this.cursorFor(name.massive, date)
    const endNs = msToNs(etToUtcMs(date, 1439) + 60_000) // midnight ET
    const quotes = new Map<string, RawQuote | null>()
    // "after the cursor minus 1 ns" = from the cursor's instant on: a print sharing it may have arrived since.
    for await (const page of this.o.source.trades(name.massive, addNs(cursor.ts, -1n), endNs, signal)) {
      const next: Cursor = { ...cursor, ids: [...cursor.ids] }
      const found: { block: BlockTrade; ts: string; mark: string }[] = []
      for (const t of page) {
        const id = tradeIdOf(t, name.ticker, date)
        // A correction names the original's tradeId; keep its own mark so it is not taken for a repeat.
        const mark = correctionOf(t) ? `${id}#${t.correction}` : id
        if (isSeen(next, t.sip_timestamp, mark)) continue
        n.read++
        this.noteSplitPrint(name.massive, t, id)
        if (isKept(t)) {
          const at = t.sip_timestamp
          if (!quotes.has(at)) {
            quotes.set(at, await this.o.source.quote(name.massive, at, signal).catch(() => { signal?.throwIfAborted(); return null }))
          }
          const s = classifySide(t.price, at, quotes.get(at)!, next.tick)
          const adv = await this.advOf(name.massive, date, signal)
          found.push({ ts: at, mark, block: toBlock(t, { ticker: name.ticker, sessionDate: date, adv, ...s }) })
        }
        if (!correctionOf(t)) next.tick = { price: t.price, side: tickSide(t.price, next.tick) }
        if (t.sip_timestamp === next.ts) next.ids.push(mark)
        else { next.ts = t.sip_timestamp; next.ids = [mark] }
      }
      if (signal?.aborted) break
      cursor = next
      this.cursors.set(name.massive, next)
      for (const l of this.lanes) {
        const start = l.start.get(name.massive)
        for (const f of found) if (!start || !isSeen(start, f.ts, f.mark)) l.queue.push({ date, block: f.block })
        if (l.queue.length > QUEUE_LIMIT) {
          if (!l.overflowed) this.log(`[block-poll] ${l.target.kind}: queue full, oldest blocks dropped; a restart reads them again`)
          l.overflowed = true
          l.queue.splice(0, l.queue.length - QUEUE_LIMIT)
        }
      }
      n.kept += found.length
    }
    const drafts = await this.splitDrafts(name, date, signal)
    n.kept += drafts.length
    for (const l of this.lanes) {
      const live = new Set(drafts.map(b => b.tradeId))
      for (const d of drafts) {
        const prev = l.splitsSent.get(d.tradeId)
        if (prev && prev.size === d.size && prev.timestamp === d.timestamp && prev.printCount === d.printCount
          && prev.side === d.side && prev.windowEnd === d.windowEnd) continue
        l.queue.push({ date, block: prev ? { ...d, correction: 'correct' } : d })
      }
      for (const [id, prev] of l.splitsSent) {
        if (!live.has(id)) l.queue.push({ date, block: { ...prev, correction: 'cancel' } })
      }
    }
    return n
  }

  /** Remember or drop a candidate print. Block-sized prints never enter the split buffer. */
  private noteSplitPrint(symbol: string, t: { size: number; price: number; exchange?: number; trf_id?: number; sip_timestamp: string; correction?: number }, tradeId: string) {
    const list = this.splitPrints.get(symbol) ?? []
    const corr = correctionOf(t as any)
    if (corr === 'cancel') {
      this.splitPrints.set(symbol, list.filter(p => p.tradeId !== tradeId))
      return
    }
    const cand = candidateOf(t as any, tradeId, this.split)
    if (!cand) {
      if (corr === 'correct') this.splitPrints.set(symbol, list.filter(p => p.tradeId !== tradeId))
      return
    }
    const i = list.findIndex(p => p.tradeId === tradeId)
    if (i >= 0) list[i] = cand
    else list.push(cand)
    this.splitPrints.set(symbol, list)
  }

  /** Current split clusters of one name, as BlockTrade rows (correction filled in per target). */
  private async splitDrafts(name: WatchName, date: string, signal?: AbortSignal): Promise<BlockTrade[]> {
    const prints = this.splitPrints.get(name.massive) ?? []
    const clusters = detectSplitClusters(prints, date, name.ticker, this.split)
    const out: BlockTrade[] = []
    const tick = this.cursors.get(name.massive)?.tick ?? null
    for (const c of clusters) {
      const at = msToNs(Math.round(c.weightedMs))
      const quote = await this.o.source.quote(name.massive, at, signal).catch(() => { signal?.throwIfAborted(); return null })
      const s = classifySide(c.price, at, quote, tick)
      const adv = await this.advOf(name.massive, date, signal)
      out.push(clusterToBlock(c, { ticker: name.ticker, sessionDate: date, adv, ...s, correction: null }))
    }
    return out
  }

  /**
   * Polls every name once, then starts each idle lane's send without waiting for it. Never throws for a name, a
   * target or the network. After an abort, what was read so far is still queued.
   */
  async cycle(signal?: AbortSignal): Promise<{ names: number; read: number; kept: number; failed: number }> {
    const date = this.o.date ?? etParts(this.now()).date
    if (this.date !== date) this.open(date)
    const r = { names: 0, read: 0, kept: 0, failed: 0 }
    let why = ''
    let text: string | null = null
    try { text = this.o.readWatchlist() } catch { why = 'watchlist file not readable' }
    const names = parseWatchlist(text ?? '')
    r.names = names.length
    let i = 0
    const worker = async () => {
      while (i < names.length && !signal?.aborted) {
        const name = names[i++]
        try {
          const n = await this.pollName(name, date, signal)
          r.read += n.read
          r.kept += n.kept
        } catch (e) {
          if (signal?.aborted) return
          r.failed++
          why = e instanceof MassiveError ? e.message : e instanceof Error ? e.name : 'error'
        }
      }
    }
    // Before 04:00 ET there is nothing to ask for.
    if (this.now() >= etToUtcMs(date, SESSION_START_MIN)) await Promise.all(Array.from({ length: PARALLEL_NAMES }, worker))
    if (text === null && !why) why = 'no watchlist file'
    if (r.kept || r.failed || why) {
      this.log(`[block-poll] ${date}: ${r.names} name(s), ${r.read} new print(s), ${r.kept} kept${r.failed ? `, ${r.failed} name(s) failed` : ''}${why ? ` (${why})` : ''}`)
    }
    if (this.date) this.saveSplitPrints(this.date)
    if (!signal?.aborted) this.flush()
    return r
  }

  /** Starts a send on each idle lane. */
  flush(signal?: AbortSignal, evenInBackoff = false): void {
    if (!this.date) return
    for (const l of this.lanes) {
      if (l.busy || (!evenInBackoff && this.now() < l.nextTryAt)) continue
      const run = this.runLane(l, signal).catch((e) => {
        this.log(`[block-poll] ${l.target.kind}: ${e instanceof Error ? e.name : 'error'}`)
      }).finally(() => { if (l.busy === run) l.busy = null })
      l.busy = run
    }
  }

  private async runLane(l: Lane, signal?: AbortSignal): Promise<void> {
    const date = this.date!
    // Everything read so far is either delivered or in this queue: once the queue is out, the cursor may move here.
    const mark: Cursors = new Map(this.cursors)
    const items = l.queue
    l.queue = []
    let i = 0
    let sent = 0
    let last: BlockSendResult = { kind: 'ok' }
    for (const day of [...new Set(items.map(x => x.date))]) {
      for (const chunk of chunkBlocks(items.filter(x => x.date === day).map(x => x.block))) {
        last = await this.sendWithRetry(l, day, chunk, signal)
        if (last.kind === 'retry' || last.kind === 'unsupported') break
        i += chunk.length
        if (last.kind === 'ok') {
          sent += chunk.length
          for (const b of chunk) if (b.kind === 'split') {
            if (b.correction === 'cancel') l.splitsSent.delete(b.tradeId)
            else l.splitsSent.set(b.tradeId, { ...b, correction: null })
          }
          this.saveSplitsSent(date, l)
        }
        else this.log(`[block-poll] ${l.target.kind}: ${chunk.length} block(s) refused, dropped (${last.reason})`)
      }
      if (last.kind === 'retry' || last.kind === 'unsupported') break
    }
    l.sent += sent
    if (sent) this.log(`[block-poll] ${l.target.kind}: sent ${sent} block(s)`)
    if (last.kind === 'retry' || last.kind === 'unsupported') {
      l.queue = [...items.slice(i), ...l.queue]
      if (last.kind === 'unsupported') {
        l.nextTryAt = this.now() + UNSUPPORTED_RETRY_MS
        if (!l.saidUnsupported) {
          this.log(`[block-poll] ${l.target.kind}: ${last.reason}. Keeping ${l.queue.length} block(s) and trying again every 5 min; nothing is lost (cursor not moved)`)
        }
        l.saidUnsupported = true
      } else {
        l.failStreak++
        l.nextTryAt = this.now() + backoffMs(l.failStreak)
        this.log(`[block-poll] ${l.target.kind}: not sent, ${l.queue.length} queued (${last.reason})`)
      }
      return
    }
    l.failStreak = 0
    l.nextTryAt = 0
    if (items.length) l.saidUnsupported = false
    if (date !== this.date || l.overflowed) return
    // Names not read in this run keep their saved place, and a name still catching up for another target never moves back.
    const cursors: Cursors = new Map(l.start)
    for (const [sym, c] of mark) if (!(cursors.get(sym) && cursors.get(sym)!.ts > c.ts)) cursors.set(sym, c)
    try { saveCursors(this.o.fs, this.o.stateDir, date, l.target.kind, cursors, this.now()) } catch {
      this.log(`[block-poll] ${l.target.kind}: could not save the cursor`)
    }
  }

  private async sendWithRetry(l: Lane, date: string, chunk: BlockTrade[], signal?: AbortSignal): Promise<BlockSendResult> {
    for (let k = 0; ; k++) {
      const r = await l.target.send(date, chunk, signal)
      if (r.kind !== 'retry' || k >= SEND_RETRIES || signal?.aborted) return r
      await this.sleep(500 * 2 ** k * (0.5 + this.random()))
    }
  }

  /** Waits for the sends in flight. */
  async settle(): Promise<void> {
    await Promise.all(this.lanes.map(l => l.busy))
  }

  /** The last send before exiting: waits for what is in flight, then one try for the rest; `signal` bounds it all. */
  async finish(signal: AbortSignal): Promise<void> {
    const cut = new Promise<void>(r => { if (signal.aborted) r(); signal.addEventListener('abort', () => r(), { once: true }) })
    await Promise.race([this.settle(), cut])
    if (signal.aborted) return
    this.flush(signal, true)
    await Promise.race([this.settle(), cut])
  }
}
