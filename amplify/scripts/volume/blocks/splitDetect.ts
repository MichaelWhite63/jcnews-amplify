/**
 * Split-order (order-splitter) detection: clusters of small, uniformly sized, non-retail prints.
 * Pure: the poller feeds every Massive REST print it already reads; nothing here talks to the network.
 *
 * Retail (excluded): off-exchange TRF, exchange id 4, at a sub-penny price.
 * True blocks (size >= MIN_STORED_SHARES) never count toward a cluster.
 */
import {
  blockSession, blockTradeId, MIN_SPLIT_SHARES, MIN_STORED_SHARES, type BlockSide, type BlockSideMethod, type BlockTrade,
} from '../../../functions/volume-ingest/blockTrades'
import { etToUtcMs, OPEN_MIN } from '../../../functions/volume-ingest/volumeCore'
import { nsToMs, type RawTrade } from './source'

export interface SplitParams {
  /** Rolling window length. Default 2 minutes. Also the baseline bucket length. */
  windowMs: number
  minPrintSize: number
  maxPrintSize: number
  minPrints: number
  /** Most common print size must be at least this fraction of the prints. Default 0.5. */
  uniformShare: number
  /** Absolute cluster share floor. Default 10,000. The live floor is max(this, relativeMultiple × median bucket shares). */
  minClusterShares: number
  /** Window count and shares, and the cluster share floor, are this many times the ticker's median 2-minute bucket. */
  relativeMultiple: number
  /** Completed 2-minute buckets since 09:30 ET required before any S can fire. */
  minHistoryBuckets: number
  /** A merged cluster is closed once it would last longer than this. Default 15 minutes. */
  maxClusterMs: number
}

export const DEFAULT_SPLIT_PARAMS: SplitParams = {
  windowMs: 120_000,
  minPrintSize: 100,
  maxPrintSize: 500,
  minPrints: 20,
  uniformShare: 0.5,
  minClusterShares: MIN_SPLIT_SHARES,
  relativeMultiple: 3,
  minHistoryBuckets: 5,
  maxClusterMs: 15 * 60_000,
}

export interface SplitPrint {
  tradeId: string
  sip: string
  ms: number
  size: number
  price: number
  exchange: number | null
  dark: boolean
}

/** Completed 2-minute bucket of candidate prints, used for the relative-activity baseline. */
export interface SplitBucket {
  count: number
  shares: number
}

/**
 * Per-ticker split detector state that is cheap to keep and to save: 2-minute bucket aggregates for the
 * session baseline, plus only the candidate prints still inside the live cluster window.
 */
export interface SplitBook {
  buckets: SplitBucket[]
  prints: SplitPrint[]
}

/** Prints older than this are dropped; a cluster cannot last longer than maxClusterMs, and a window is windowMs. */
export const splitRetainMs = (p: SplitParams = DEFAULT_SPLIT_PARAMS) => p.maxClusterMs + p.windowMs

export interface SplitCluster {
  tradeId: string
  prints: SplitPrint[]
  windowStartMs: number
  windowEndMs: number
  weightedMs: number
  size: number
  price: number
  printCount: number
  commonSize: number
  commonPct: number
  dark: boolean
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')

/** Price is not a whole number of cents. */
export function isSubPenny(price: number): boolean {
  if (!Number.isFinite(price)) return false
  const cents = price * 100
  return Math.abs(cents - Math.round(cents)) > 1e-6
}

/** Off-exchange TRF, FINRA (exchange 4), sub-penny: treated as retail and never a split candidate. */
export function isRetailPrint(t: { exchange?: number | null; trf_id?: number | null; trf?: boolean; price: number }): boolean {
  const trf = t.trf === true || !!(t.trf_id)
  return t.exchange === 4 && trf && isSubPenny(t.price)
}

export function isBlockPrint(size: number): boolean {
  return size >= MIN_STORED_SHARES
}

export function isSplitCandidate(t: {
  size: number; price: number; exchange?: number | null; trf_id?: number | null; trf?: boolean
}, p: SplitParams = DEFAULT_SPLIT_PARAMS): boolean {
  if (!(t.size >= p.minPrintSize && t.size <= p.maxPrintSize)) return false
  if (isBlockPrint(t.size)) return false
  if (isRetailPrint({ exchange: t.exchange ?? null, trf_id: t.trf_id, trf: t.trf, price: t.price })) return false
  return true
}

export function splitTradeId(sessionDate: string, ticker: string, firstSip: string): string {
  return blockTradeId(sessionDate, ticker, 0, `split-${firstSip}`)
}

interface WindowStats {
  printCount: number
  size: number
  commonSize: number
  commonCount: number
  commonPct: number
}

function statsOf(prints: readonly SplitPrint[]): WindowStats {
  const freq = new Map<number, number>()
  let size = 0
  for (const p of prints) {
    size += p.size
    freq.set(p.size, (freq.get(p.size) ?? 0) + 1)
  }
  let commonSize = 0, commonCount = 0
  for (const [s, n] of freq) {
    if (n > commonCount || (n === commonCount && (commonSize === 0 || s < commonSize))) {
      commonSize = s
      commonCount = n
    }
  }
  const printCount = prints.length
  return { printCount, size, commonSize, commonCount, commonPct: printCount ? (commonCount / printCount) * 100 : 0 }
}

function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

const emptyBucket = (): SplitBucket => ({ count: 0, shares: 0 })

/** Bucket index from 09:30 ET, or -1 before the open. */
export function splitBucketIndex(ms: number, sessionDate: string, p: SplitParams = DEFAULT_SPLIT_PARAMS): number {
  const open = etToUtcMs(sessionDate, OPEN_MIN)
  if (ms < open) return -1
  return Math.floor((ms - open) / p.windowMs)
}

/** Fold candidate prints into 2-minute buckets from 09:30 ET up to (not including) `untilMs`. */
export function bucketsFromPrints(
  prints: readonly SplitPrint[], sessionDate: string, untilMs: number, p: SplitParams = DEFAULT_SPLIT_PARAMS,
): SplitBucket[] {
  const open = etToUtcMs(sessionDate, OPEN_MIN)
  const n = Math.max(0, Math.floor((untilMs - open) / p.windowMs))
  const buckets = Array.from({ length: n }, emptyBucket)
  for (const pr of prints) {
    if (pr.ms < open || pr.ms >= untilMs) continue
    const i = Math.floor((pr.ms - open) / p.windowMs)
    if (i < 0 || i >= n) continue
    buckets[i].count++
    buckets[i].shares += pr.size
  }
  return buckets
}

/**
 * Median slice-print count and slice shares over completed 2-minute buckets from 09:30 ET up to `beforeMs`.
 * Quiet buckets count as zero. Null when fewer than `minHistoryBuckets` have completed.
 */
export function sliceBaselineFromBuckets(
  buckets: readonly SplitBucket[], sessionDate: string, beforeMs: number, p: SplitParams,
): { count: number; shares: number; buckets: number } | null {
  const open = etToUtcMs(sessionDate, OPEN_MIN)
  const n = Math.floor((beforeMs - open) / p.windowMs)
  if (n < p.minHistoryBuckets) return null
  const counts = Array(n).fill(0)
  const shares = Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    counts[i] = buckets[i]?.count ?? 0
    shares[i] = buckets[i]?.shares ?? 0
  }
  return { count: median(counts), shares: median(shares), buckets: n }
}

/**
 * Median slice-print count and slice shares over completed 2-minute buckets from 09:30 ET up to `beforeMs`.
 * Quiet buckets count as zero. Null when fewer than `minHistoryBuckets` have completed.
 */
export function sliceBaseline(prints: readonly SplitPrint[], sessionDate: string, beforeMs: number, p: SplitParams): { count: number; shares: number; buckets: number } | null {
  return sliceBaselineFromBuckets(bucketsFromPrints(prints, sessionDate, beforeMs, p), sessionDate, beforeMs, p)
}

export function emptySplitBook(): SplitBook {
  return { buckets: [], prints: [] }
}

function ensureBuckets(book: SplitBook, index: number) {
  while (book.buckets.length <= index) book.buckets.push(emptyBucket())
}

/** Record or replace a candidate print and keep the book bounded. */
export function noteSplitBook(book: SplitBook, print: SplitPrint, sessionDate: string, p: SplitParams, nowMs: number): void {
  const i = book.prints.findIndex(x => x.tradeId === print.tradeId)
  if (i >= 0) {
    const prev = book.prints[i]
    const b = splitBucketIndex(prev.ms, sessionDate, p)
    if (b >= 0) {
      ensureBuckets(book, b)
      book.buckets[b].count = Math.max(0, book.buckets[b].count - 1)
      book.buckets[b].shares = Math.max(0, book.buckets[b].shares - prev.size)
    }
    book.prints[i] = print
  } else book.prints.push(print)
  const b = splitBucketIndex(print.ms, sessionDate, p)
  if (b >= 0) {
    ensureBuckets(book, b)
    book.buckets[b].count++
    book.buckets[b].shares += print.size
  }
  pruneSplitBook(book, nowMs, p)
}

export function dropSplitPrint(book: SplitBook, tradeId: string, sessionDate: string, p: SplitParams): void {
  const i = book.prints.findIndex(x => x.tradeId === tradeId)
  if (i < 0) return
  const prev = book.prints[i]
  book.prints.splice(i, 1)
  const b = splitBucketIndex(prev.ms, sessionDate, p)
  if (b >= 0 && book.buckets[b]) {
    book.buckets[b].count = Math.max(0, book.buckets[b].count - 1)
    book.buckets[b].shares = Math.max(0, book.buckets[b].shares - prev.size)
  }
}

/** Drop candidate prints that can no longer start or extend a live cluster. Buckets stay. */
export function pruneSplitBook(book: SplitBook, nowMs: number, p: SplitParams = DEFAULT_SPLIT_PARAMS): void {
  const cut = nowMs - splitRetainMs(p)
  if (book.prints.some(pr => pr.ms < cut)) book.prints = book.prints.filter(pr => pr.ms >= cut)
}

/** Rebuild a book from a legacy all-day print list (the pre-incident state file). */
export function bookFromPrints(prints: readonly SplitPrint[], sessionDate: string, nowMs: number, p: SplitParams = DEFAULT_SPLIT_PARAMS): SplitBook {
  const book = emptySplitBook()
  const until = Math.max(nowMs, ...prints.map(pr => pr.ms), etToUtcMs(sessionDate, OPEN_MIN))
  book.buckets = bucketsFromPrints(prints, sessionDate, until + p.windowMs, p)
  book.prints = prints.filter(pr => pr.ms >= nowMs - splitRetainMs(p))
  return book
}

function relativeOk(count: number, shares: number, base: { count: number; shares: number }, p: SplitParams): boolean {
  return count >= p.relativeMultiple * base.count && shares >= p.relativeMultiple * base.shares
}

/** A 2-minute window qualifies on print count, uniform sizing, history, and relative activity vs the ticker's own median. */
function windowQualifies(prints: readonly SplitPrint[], sessionDate: string, buckets: readonly SplitBucket[], p: SplitParams): boolean {
  if (prints.length < p.minPrints) return false
  const s = statsOf(prints)
  if (s.commonCount / s.printCount < p.uniformShare) return false
  const base = sliceBaselineFromBuckets(buckets, sessionDate, prints[0].ms, p)
  return !!base && relativeOk(s.printCount, s.size, base, p)
}

function clusterQualifies(prints: readonly SplitPrint[], sessionDate: string, buckets: readonly SplitBucket[], p: SplitParams): boolean {
  if (prints.length < p.minPrints) return false
  const s = statsOf(prints)
  if (s.commonCount / s.printCount < p.uniformShare) return false
  if (prints[prints.length - 1].ms - prints[0].ms > p.maxClusterMs) return false
  const base = sliceBaselineFromBuckets(buckets, sessionDate, prints[0].ms, p)
  if (!base) return false
  const floor = Math.max(p.minClusterShares, p.relativeMultiple * base.shares)
  return s.size >= floor && relativeOk(s.printCount, s.size, base, p)
}

function clusterOf(sessionDate: string, ticker: string, prints: SplitPrint[]): SplitCluster {
  const s = statsOf(prints)
  const size = s.size
  const weightedMs = size ? prints.reduce((a, p) => a + p.ms * p.size, 0) / size : prints[0].ms
  const notional = prints.reduce((a, p) => a + p.size * p.price, 0)
  const darkN = prints.filter(p => p.dark).length
  return {
    tradeId: splitTradeId(sessionDate, ticker, prints[0].sip),
    prints,
    windowStartMs: prints[0].ms,
    windowEndMs: prints[prints.length - 1].ms,
    weightedMs,
    size,
    price: size ? Math.round((notional / size) * 1e6) / 1e6 : prints[0].price,
    printCount: s.printCount,
    commonSize: s.commonSize,
    commonPct: Math.round(s.commonPct * 100) / 100,
    dark: darkN * 2 >= prints.length,
  }
}

/**
 * Qualifying 2-minute windows, then overlapping / touching windows merged into one cluster.
 * A merged cluster is kept only if it still meets the print-count, uniformity and share rules.
 */
export function detectSplitClusters(
  prints: readonly SplitPrint[],
  sessionDate: string,
  ticker: string,
  p: SplitParams = DEFAULT_SPLIT_PARAMS,
  buckets?: readonly SplitBucket[],
): SplitCluster[] {
  const list = [...prints].sort((a, b) => a.ms - b.ms || (a.sip < b.sip ? -1 : a.sip > b.sip ? 1 : 0))
  if (list.length < p.minPrints) return []
  const hist = buckets ?? bucketsFromPrints(list, sessionDate, (list[list.length - 1]?.ms ?? 0) + p.windowMs, p)

  const windows: { i: number; j: number }[] = []
  let j = 0
  for (let i = 0; i < list.length; i++) {
    if (j < i) j = i
    while (j < list.length && list[j].ms - list[i].ms <= p.windowMs) j++
    if (windowQualifies(list.slice(i, j), sessionDate, hist, p)) windows.push({ i, j })
  }
  if (!windows.length) return []

  const merged: { i: number; j: number }[] = []
  for (const w of windows) {
    const last = merged[merged.length - 1]
    // Overlap or touch: next window starts at or before the previous window's last print.
    if (last && list[w.i].ms <= list[last.j - 1].ms) {
      const end = list[Math.max(last.j, w.j) - 1].ms
      // Cap duration: close this cluster and start another once the merge would run past maxClusterMs.
      if (end - list[last.i].ms <= p.maxClusterMs) last.j = Math.max(last.j, w.j)
      else merged.push({ ...w })
    } else merged.push({ ...w })
  }

  const out: SplitCluster[] = []
  for (const m of merged) {
    const slice = list.slice(m.i, m.j)
    if (clusterQualifies(slice, sessionDate, hist, p)) out.push(clusterOf(sessionDate, ticker, slice))
    else {
      // Merge broke uniformity: keep the original qualifying windows that still stand alone and meet the share floor.
      for (const w of windows) {
        if (w.i >= m.i && w.j <= m.j && clusterQualifies(list.slice(w.i, w.j), sessionDate, hist, p)) {
          const c = clusterOf(sessionDate, ticker, list.slice(w.i, w.j))
          if (!out.some(x => x.tradeId === c.tradeId)) out.push(c)
        }
      }
    }
  }
  return out
}

export function clusterToBlock(c: SplitCluster, o: {
  ticker: string; sessionDate: string; adv: number | null
  side: BlockSide; sideMethod: BlockSideMethod
  correction: BlockTrade['correction']
}): BlockTrade {
  const ms = Math.round(c.weightedMs)
  return {
    tradeId: c.tradeId,
    ticker: o.ticker,
    timestamp: iso(ms),
    size: c.size,
    price: c.price,
    notional: Math.round(c.size * c.price * 100) / 100,
    exchange: null,
    isDarkPool: c.dark,
    conditions: [],
    pctAdv: o.adv ? Math.round((c.size / o.adv) * 1e6) / 1e4 : null,
    source: 'massive-rest',
    session: blockSession(ms),
    side: o.side,
    sideMethod: o.sideMethod,
    correction: o.correction,
    kind: 'split',
    windowStart: iso(c.windowStartMs),
    windowEnd: iso(c.windowEndMs),
    printCount: c.printCount,
    commonSize: c.commonSize,
    commonPct: c.commonPct,
  }
}

/** Candidate from a Massive print, or null when it must not count toward an S. */
export function candidateOf(t: RawTrade, tradeId: string, p: SplitParams = DEFAULT_SPLIT_PARAMS): SplitPrint | null {
  if (!isSplitCandidate(t, p)) return null
  return {
    tradeId, sip: t.sip_timestamp, ms: nsToMs(t.sip_timestamp), size: t.size, price: t.price,
    exchange: t.exchange ?? null, dark: !!t.trf_id,
  }
}

export function mergeSplitParams(over: Partial<SplitParams> = {}): SplitParams {
  const out = { ...DEFAULT_SPLIT_PARAMS }
  for (const k of Object.keys(DEFAULT_SPLIT_PARAMS) as (keyof SplitParams)[]) {
    const v = over[k]
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}
