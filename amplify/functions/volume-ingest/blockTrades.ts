/**
 * Block trades for the Watchlist Timeline: the source-agnostic BlockTrade contract, validation and corrections.
 * Pure (no I/O, no Node or browser APIs): the AppSync handler, the dev server, the producer and the UI share it.
 *
 * Nothing here depends on where a block came from. `source` is for diagnostics only, so a producer can be replaced
 * without a backend or UI change as long as it follows the same fields and the same tradeId rule (blockTradeId).
 */
import { etParts, normalizeTicker, OPEN_MIN, CLOSE_MIN } from './volumeCore'

export type BlockSide = 'buy' | 'sell' | 'unknown'
export type BlockSideMethod = 'nbbo' | 'tick' | 'unknown'
export type BlockSession = 'pre' | 'rth' | 'post'
export type BlockCorrection = 'cancel' | 'correct'
/** Absent / null / 'block' = a single large print (X). 'split' = a cluster of small prints from an order splitter (S). */
export type BlockKind = 'block' | 'split'

export interface BlockTrade {
  /** "<sessionDate>:<ticker>:<exchange>:<sequence or source trade id>" (blockTradeId); the dedupe key. */
  tradeId: string
  /** "XXX US" */
  ticker: string
  /** SIP time of the print, UTC ISO ending in Z. */
  timestamp: string
  /** Shares. What counts as a block is always decided by shares, never by dollars. */
  size: number
  price: number
  /** size x price, information only. */
  notional: number | null
  /** SIP exchange id. */
  exchange: number | null
  /** Reported off-exchange through a FINRA TRF. */
  isDarkPool: boolean | null
  conditions: number[] | null
  /** size as % of the 20-day average daily volume; null without a baseline. */
  pctAdv: number | null
  source: string | null
  session: BlockSession | null
  side: BlockSide
  sideMethod: BlockSideMethod | null
  correction: BlockCorrection | null
  /** 'split' for an order-splitter cluster; omitted or 'block' for a true block. Additive, so old producers stay valid. */
  kind?: BlockKind | null
  /** Split cluster: first candidate print, UTC ISO. */
  windowStart?: string | null
  /** Split cluster: last candidate print, UTC ISO. */
  windowEnd?: string | null
  /** Split cluster: number of candidate prints. */
  printCount?: number | null
  /** Split cluster: most common candidate print size (shares). */
  commonSize?: number | null
  /** Split cluster: percent of candidate prints at `commonSize` (0–100). */
  commonPct?: number | null
}

export const isSplit = (b: { kind?: BlockKind | null }): boolean => b.kind === 'split'

export interface BlockTradeBatch { sessionDate: string | null; blocks: BlockTrade[] }

/** Every contract field, in schema order (checked against the type below and the generated schema in the tests). */
export const BLOCK_FIELDS = [
  'tradeId', 'ticker', 'timestamp', 'size', 'price', 'notional', 'exchange', 'isDarkPool', 'conditions', 'pctAdv',
  'source', 'session', 'side', 'sideMethod', 'correction',
  'kind', 'windowStart', 'windowEnd', 'printCount', 'commonSize', 'commonPct',
] as const satisfies readonly (keyof BlockTrade)[]
const complete: Exclude<keyof BlockTrade, typeof BLOCK_FIELDS[number]> extends never ? true : never = true
void complete

/** Smaller true-block prints are never stored (shares). The UI's own default filter is 50,000. */
export const MIN_STORED_SHARES = 25_000
/** Split clusters may be smaller than a block; the detector's absolute floor is 10,000 shares. */
export const MIN_SPLIT_SHARES = 10_000
export const MAX_BLOCKS_PER_BATCH = 2000

export const blockTradeId = (sessionDate: string, ticker: string, exchange: number | null, sequence: string | number) =>
  `${sessionDate}:${ticker}:${exchange ?? 0}:${sequence}`

/** 'pre' before 09:30 ET, 'rth' to 16:00 ET, then 'post'. */
export function blockSession(ms: number): BlockSession {
  const { minute } = etParts(ms)
  return minute < OPEN_MIN ? 'pre' : minute < CLOSE_MIN ? 'rth' : 'post'
}

export const isDateOnly = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v))

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const blank = (v: unknown) => v === undefined || v === null || v === ''

/** Why a block was dropped. Names the field only, never a value. */
export type DropReason =
  'not an object' | 'tradeId' | 'ticker' | 'timestamp' | 'session date' | 'size' | 'price' | 'side' | 'session' | 'correction' |
  'kind' | 'below minimum size'

export function validateBlock(v: unknown, sessionDate: string): { ok: true; block: BlockTrade } | { ok: false; reason: DropReason } {
  const no = (reason: DropReason) => ({ ok: false as const, reason })
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return no('not an object')
  const b = v as Record<string, unknown>
  if (typeof b.tradeId !== 'string' || !b.tradeId.trim() || b.tradeId.length > 200) return no('tradeId')
  const ticker = normalizeTicker(b.ticker)
  if (!ticker) return no('ticker')
  // Same normalisation as the volume times: fractional seconds dropped, +00:00 written as Z.
  const timestamp = typeof b.timestamp === 'string' ? b.timestamp.trim().replace(/(\.\d+)?(Z|\+00:00)$/, 'Z') : ''
  const ms = ISO_UTC.test(timestamp) ? Date.parse(timestamp) : NaN
  if (!Number.isFinite(ms)) return no('timestamp')
  if (etParts(ms).date !== sessionDate) return no('session date')
  if (!finite(b.size) || b.size <= 0) return no('size')
  if (!finite(b.price) || b.price <= 0) return no('price')
  const side = blank(b.side) ? 'unknown' : b.side
  if (side !== 'buy' && side !== 'sell' && side !== 'unknown') return no('side')
  const session = blank(b.session) ? blockSession(ms) : b.session
  if (session !== 'pre' && session !== 'rth' && session !== 'post') return no('session')
  let correction: BlockCorrection | null = null
  if (!blank(b.correction)) {
    if (b.correction !== 'cancel' && b.correction !== 'correct') return no('correction')
    correction = b.correction
  }
  let kind: BlockKind | null = null
  if (!blank(b.kind)) {
    if (b.kind !== 'block' && b.kind !== 'split') return no('kind')
    kind = b.kind
  }
  const floor = kind === 'split' ? MIN_SPLIT_SHARES : MIN_STORED_SHARES
  if (b.size < floor) {
    if (correction === null) return no('below minimum size')
    // A print corrected to under the minimum is no longer a block: the stored one goes away.
    correction = 'cancel'
  }
  const iso = (v: unknown): string | null => {
    if (typeof v !== 'string') return null
    const t = v.trim().replace(/(\.\d+)?(Z|\+00:00)$/, 'Z')
    return ISO_UTC.test(t) && Number.isFinite(Date.parse(t)) ? t : null
  }
  const method = b.sideMethod
  const split = kind === 'split'
  return {
    ok: true,
    block: {
      tradeId: b.tradeId, ticker, timestamp, size: b.size, price: b.price,
      notional: finite(b.notional) ? b.notional : Math.round(b.size * b.price * 100) / 100,
      exchange: Number.isInteger(b.exchange) ? b.exchange as number : null,
      isDarkPool: typeof b.isDarkPool === 'boolean' ? b.isDarkPool : null,
      conditions: Array.isArray(b.conditions) ? b.conditions.filter(c => Number.isInteger(c)).slice(0, 20) : null,
      pctAdv: finite(b.pctAdv) && b.pctAdv >= 0 ? b.pctAdv : null,
      source: typeof b.source === 'string' && b.source ? b.source.slice(0, 40) : null,
      session, side,
      sideMethod: method === 'nbbo' || method === 'tick' || method === 'unknown' ? method : null,
      correction,
      kind,
      windowStart: split ? iso(b.windowStart) : null,
      windowEnd: split ? iso(b.windowEnd) : null,
      printCount: split && Number.isInteger(b.printCount) && (b.printCount as number) > 0 ? b.printCount as number : null,
      commonSize: split && finite(b.commonSize) && b.commonSize > 0 ? b.commonSize : null,
      commonPct: split && finite(b.commonPct) && b.commonPct >= 0 && b.commonPct <= 100 ? b.commonPct : null,
    },
  }
}

export type BlockBatchResult =
  | { ok: true; sessionDate: string; blocks: BlockTrade[]; dropped: Partial<Record<DropReason, number>>; droppedCount: number }
  | { ok: false; errors: string[] }

/** Only a malformed envelope rejects the batch. A bad block is dropped and counted; the others go through. */
export function validateBlockBatch(input: unknown): BlockBatchResult {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  if (!isDateOnly(i.sessionDate)) return { ok: false, errors: ['sessionDate: expected YYYY-MM-DD'] }
  const raw = i.blocks ?? []
  if (!Array.isArray(raw)) return { ok: false, errors: ['blocks: expected an array'] }
  if (raw.length > MAX_BLOCKS_PER_BATCH) return { ok: false, errors: [`blocks: at most ${MAX_BLOCKS_PER_BATCH} per batch`] }
  const blocks: BlockTrade[] = []
  const dropped: Partial<Record<DropReason, number>> = {}
  let droppedCount = 0
  for (const v of raw) {
    const r = validateBlock(v, i.sessionDate)
    if (r.ok) blocks.push(r.block)
    else { dropped[r.reason] = (dropped[r.reason] ?? 0) + 1; droppedCount++ }
  }
  return { ok: true, sessionDate: i.sessionDate, blocks, dropped, droppedCount }
}

/**
 * Does `next` change what is stored under its tradeId (`prev`)? A repeat does not. A correction replaces, a
 * cancellation wins for good: the cancelled entry is kept as a marker, so a late copy of the original (a resend, or a
 * second producer) cannot bring the block back.
 */
export function supersedes(prev: BlockTrade | undefined, next: BlockTrade): boolean {
  if (!prev) return true
  if (prev.correction === 'cancel') return false
  if (next.correction === null) return false
  return next.correction === 'cancel' || BLOCK_FIELDS.some(k => JSON.stringify(prev[k]) !== JSON.stringify(next[k]))
}

/** Oldest first; prints of the same second by tradeId (sequence numbers compare as numbers). */
export const byBlockTime = (a: BlockTrade, b: BlockTrade) =>
  a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : a.tradeId.localeCompare(b.tradeId, 'en', { numeric: true })
