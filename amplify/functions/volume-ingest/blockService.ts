/**
 * Block trades against a store: shared by the AppSync handler and the local dev server, like service.ts for volume.
 */
import type { BlockTrade, BlockTradeBatch } from './blockTrades'
import { byBlockTime, isDateOnly, MAX_BLOCKS_PER_BATCH, supersedes } from './blockTrades'
import { CHUNK_BUDGET_BYTES, jsonBytes, SNAPSHOT_BUDGET_BYTES } from './payloadLimits'
import { normalizeTicker } from './volumeCore'

export interface BlockStore {
  /**
   * Stores blocks by tradeId and returns the ones that changed something (blockTrades.ts `supersedes`): a repeat is a
   * no-op and is not returned.
   */
  putBlocks(sessionDate: string, blocks: BlockTrade[]): Promise<BlockTrade[]>
  /** Everything stored for these tickers, cancellation markers included. */
  getBlocks(sessionDate: string, tickers: string[]): Promise<BlockTrade[]>
  /** Newest session date that has blocks, or null. */
  latestBlockDate(): Promise<string | null>
}

/** Requested tickers honoured per query. */
export const MAX_BLOCK_TICKERS = 1000

/** Stores validated blocks; the result (new, corrected and cancelled blocks only) is what subscribers receive. */
export async function ingestBlocks(store: BlockStore, sessionDate: string, blocks: BlockTrade[]): Promise<BlockTradeBatch> {
  return { sessionDate, blocks: blocks.length ? await store.putBlocks(sessionDate, blocks) : [] }
}

/**
 * Keeps the answer under AppSync's response limit. Over the budget the smallest prints go first (the UI's default
 * filter hides those under 50,000 shares anyway).
 */
export function fitBlocks(blocks: BlockTrade[], budget = SNAPSHOT_BUDGET_BYTES): BlockTrade[] {
  const sized = blocks.map(b => ({ b, n: jsonBytes(b) + 1 })).sort((x, y) => y.b.size - x.b.size || byBlockTime(y.b, x.b))
  let used = 300
  const keep: BlockTrade[] = []
  for (const { b, n } of sized) {
    if (used + n > budget) break
    used += n
    keep.push(b)
  }
  return keep.sort(byBlockTime)
}

/**
 * The session's blocks for the requested tickers, oldest first. Without a date: the newest stored block session, the
 * same rule as getVolumeSnapshot (readSnapshot). The UI always sends today's date.
 */
export async function readBlocks(store: BlockStore, args: { sessionDate?: unknown; tickers?: unknown }): Promise<BlockTradeBatch> {
  const date = isDateOnly(args.sessionDate) ? args.sessionDate : await store.latestBlockDate()
  const tickers = [...new Set((Array.isArray(args.tickers) ? args.tickers : []).map(normalizeTicker).filter((t): t is string => !!t))]
    .slice(0, MAX_BLOCK_TICKERS)
  if (!date || !tickers.length) return { sessionDate: date, blocks: [] }
  const live = dedupeBlocks(await store.getBlocks(date, tickers)).filter(b => b.correction !== 'cancel')
  const blocks = fitBlocks(live)
  if (blocks.length < live.length) console.warn(`[blocks] answer trimmed: ${live.length - blocks.length} smallest block(s) left out`)
  return { sessionDate: date, blocks }
}

/** One row per tradeId: a later correction or cancel wins, a repeat does not. */
export function dedupeBlocks(blocks: BlockTrade[]): BlockTrade[] {
  const byId = new Map<string, BlockTrade>()
  for (const b of blocks) {
    const prev = byId.get(b.tradeId)
    if (!prev || supersedes(prev, b)) byId.set(b.tradeId, b)
  }
  return [...byId.values()]
}

/** Splits blocks so each publish (and the subscription message it causes) stays under the payload budget. */
export function chunkBlocks(blocks: BlockTrade[], budget = CHUNK_BUDGET_BYTES): BlockTrade[][] {
  const out: BlockTrade[][] = []
  let cur: BlockTrade[] = []
  let size = 300
  for (const b of blocks) {
    const n = jsonBytes(b) + 1
    if (cur.length && (size + n > budget || cur.length >= MAX_BLOCKS_PER_BATCH)) { out.push(cur); cur = []; size = 300 }
    cur.push(b)
    size += n
  }
  if (cur.length) out.push(cur)
  return out
}
