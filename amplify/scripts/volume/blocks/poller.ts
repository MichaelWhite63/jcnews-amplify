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
  bookFromPrints, candidateOf, clusterToBlock, detectSplitClusters, dropSplitPrint, emptySplitBook,
  mergeSplitParams, noteSplitBook, pruneSplitBook, splitRetainMs, type SplitBook, type SplitParams, type SplitPrint,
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
  sent = 0
  /** Last payload published under each tradeId, so a repeat is never queued unless the mark changed. */
  delivered = new Map<string, BlockTrade>()
  /** Last split cluster published under each tradeId, so a growing cluster is sent as a correction. */
  splitsSent = new Map<string, BlockTrade>()
  constructor(readonly target: BlockTarget) {}
}

/** Next cycle after one failure, then 30 s, 60 s, at most 2 min. */
const backoffMs = (streak: number) => (streak <= 1 ? 0 : Math.min(120_000, 30_000 * 2 ** (streak - 2)))

/** Same published mark: a resend would be a no-op at the store. */
export function samePublished(a: BlockTrade, b: BlockTrade): boolean {
  return a.size === b.size && a.timestamp === b.timestamp && a.price === b.price && a.side === b.side
    && a.correction === b.correction && a.printCount === b.printCount && a.windowEnd === b.windowEnd
    && a.kind === b.kind
}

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
  /** Bounded split-detector state per Massive symbol: bucket aggregates + recent candidate prints. */
  private splitBooks = new Map<string, SplitBook>()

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
  private sentFile(date: string, target: string) { return `${this.o.stateDir}/${date}.${target}.sent.json` }

  private loadSplitPrints(date: string) {
    this.splitBooks = new Map()
    if (this.from !== 'saved') return
    try {
      const j = JSON.parse(this.o.fs.readText(this.splitFile(date)) ?? 'null')
      if (j?.date !== date || typeof j.tickers !== 'object' || !j.tickers) return
      const nowMs = this.now()
      for (const [sym, raw] of Object.entries<any>(j.tickers)) {
        if (Array.isArray(raw)) {
          const rows = raw.filter((p: any) => p && typeof p.tradeId === 'string' && typeof p.sip === 'string'
            && typeof p.ms === 'number' && typeof p.size === 'number' && typeof p.price === 'number') as SplitPrint[]
          this.splitBooks.set(sym, bookFromPrints(rows, date, nowMs, this.split))
          continue
        }
        if (!raw || typeof raw !== 'object') continue
        const prints = Array.isArray(raw.prints) ? raw.prints.filter((p: any) => p && typeof p.tradeId === 'string'
          && typeof p.sip === 'string' && typeof p.ms === 'number' && typeof p.size === 'number' && typeof p.price === 'number') : []
        const buckets = Array.isArray(raw.buckets) ? raw.buckets.map((b: any) => ({
          count: typeof b?.count === 'number' ? b.count : 0,
          shares: typeof b?.shares === 'number' ? b.shares : 0,
        })) : []
        const book: SplitBook = { buckets, prints }
        pruneSplitBook(book, nowMs, this.split)
        this.splitBooks.set(sym, book)
      }
    } catch { /* damaged: rebuilt from prints still ahead of the cursor */ }
  }

  private saveSplitPrints(date: string) {
    const tickers: Record<string, SplitBook> = {}
    for (const [sym, book] of this.splitBooks) {
      const latest = book.prints.reduce((m, p) => Math.max(m, p.ms), 0)
      if (latest) pruneSplitBook(book, latest, this.split)
      tickers[sym] = { buckets: book.buckets, prints: book.prints }
    }
    try { this.o.fs.writeAtomic(this.splitFile(date), JSON.stringify({ date, v: 2, tickers })) } catch {
      this.log('[block-poll] could not save split-order prints')
    }
  }

  private loadDelivered(date: string, l: Lane) {
    l.delivered = new Map()
    l.splitsSent = new Map()
    if (this.from !== 'saved') return
    try {
      const sent = JSON.parse(this.o.fs.readText(this.sentFile(date, l.target.kind)) ?? 'null')
      if (sent?.date === date && Array.isArray(sent.blocks)) {
        for (const b of sent.blocks) if (b?.tradeId) l.delivered.set(b.tradeId, b)
      }
    } catch { /* next successful send rebuilds the set */ }
    try {
      const j = JSON.parse(this.o.fs.readText(this.splitSentFile(date, l.target.kind)) ?? 'null')
      if (j?.date !== date || !Array.isArray(j.blocks)) return
      for (const b of j.blocks) if (b?.tradeId) {
        l.splitsSent.set(b.tradeId, b)
        if (!l.delivered.has(b.tradeId)) l.delivered.set(b.tradeId, b)
      }
    } catch { /* next cycle republishes current clusters */ }
  }

  private saveDelivered(date: string, l: Lane) {
    try {
      this.o.fs.writeAtomic(this.sentFile(date, l.target.kind), JSON.stringify({ date, blocks: [...l.delivered.values()] }))
    } catch { this.log(`[block-poll] ${l.target.kind}: could not save delivered marks`) }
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
      this.loadDelivered(date, l)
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

  private enqueue(l: Lane, date: string, block: BlockTrade) {
    const prev = l.delivered.get(block.tradeId)
    if (prev && samePublished(prev, block) && block.correction !== 'correct' && block.correction !== 'cancel') return
    if (l.queue.some(x => x.block.tradeId === block.tradeId && samePublished(x.block, block))) return
    l.queue.push({ date, block })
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
        this.noteSplitPrint(name.massive, t, id, date)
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
        for (const f of found) if (!start || !isSeen(start, f.ts, f.mark)) this.enqueue(l, date, f.block)
      }
      n.kept += found.length
    }
    const drafts = await this.splitDrafts(name, date, signal)
    for (const l of this.lanes) {
      const live = new Set(drafts.map(b => b.tradeId))
      for (const d of drafts) {
        const prev = l.splitsSent.get(d.tradeId)
        if (prev && prev.size === d.size && prev.timestamp === d.timestamp && prev.printCount === d.printCount
          && prev.side === d.side && prev.windowEnd === d.windowEnd) continue
        const block = prev ? { ...d, correction: 'correct' as const } : d
        const before = l.queue.length
        this.enqueue(l, date, block)
        if (l.queue.length > before) n.kept++
      }
      for (const [id, prev] of l.splitsSent) {
        if (live.has(id)) continue
        // Prints older than the retain window are dropped on purpose. That must not cancel an S that already fired.
        const end = prev.windowEnd ? Date.parse(prev.windowEnd) : 0
        if (end && end < this.now() - splitRetainMs(this.split)) continue
        this.enqueue(l, date, { ...prev, correction: 'cancel' })
      }
    }
    if (this.lanes.some(l => l.queue.length > QUEUE_LIMIT)) {
      this.log(`[block-poll] queue above ${QUEUE_LIMIT}; draining before the next names`)
      this.flush()
      await this.settle()
    }
    return n
  }

  /** Remember or drop a candidate print. Block-sized prints never enter the split buffer. */
  private noteSplitPrint(symbol: string, t: { size: number; price: number; exchange?: number; trf_id?: number; sip_timestamp: string; correction?: number }, tradeId: string, date: string) {
    const book = this.splitBooks.get(symbol) ?? emptySplitBook()
    const corr = correctionOf(t as any)
    if (corr === 'cancel') {
      dropSplitPrint(book, tradeId, date, this.split)
      this.splitBooks.set(symbol, book)
      return
    }
    const cand = candidateOf(t as any, tradeId, this.split)
    if (!cand) {
      if (corr === 'correct') dropSplitPrint(book, tradeId, date, this.split)
      this.splitBooks.set(symbol, book)
      return
    }
    // Prune against the newest candidate, not the wall clock: a late start still has to see the morning clusters.
    noteSplitBook(book, cand, date, this.split, cand.ms)
    this.splitBooks.set(symbol, book)
  }

  /** Current split clusters of one name, as BlockTrade rows (correction filled in per target). */
  private async splitDrafts(name: WatchName, date: string, signal?: AbortSignal): Promise<BlockTrade[]> {
    const book = this.splitBooks.get(name.massive) ?? emptySplitBook()
    const latest = book.prints.reduce((m, p) => Math.max(m, p.ms), 0)
    if (latest) pruneSplitBook(book, latest, this.split)
    const clusters = detectSplitClusters(book.prints, date, name.ticker, this.split, book.buckets)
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

  private persistCursors(l: Lane, date: string, mark: Cursors) {
    // Names not read in this run keep their saved place, and a name still catching up for another target never moves back.
    const cursors: Cursors = new Map(l.start)
    for (const [sym, c] of mark) if (!(cursors.get(sym) && cursors.get(sym)!.ts > c.ts)) cursors.set(sym, c)
    try {
      saveCursors(this.o.fs, this.o.stateDir, date, l.target.kind, cursors, this.now())
      l.start = cursors
    } catch {
      this.log(`[block-poll] ${l.target.kind}: could not save the cursor`)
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
          for (const b of chunk) {
            if (b.correction === 'cancel') {
              l.delivered.set(b.tradeId, { ...b, correction: 'cancel' })
              if (b.kind === 'split') l.splitsSent.delete(b.tradeId)
            } else {
              l.delivered.set(b.tradeId, { ...b, correction: b.correction === 'correct' ? null : b.correction })
              if (b.kind === 'split') l.splitsSent.set(b.tradeId, { ...b, correction: null })
            }
          }
          this.saveDelivered(date, l)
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
    if (date !== this.date) return
    this.persistCursors(l, date, mark)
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
