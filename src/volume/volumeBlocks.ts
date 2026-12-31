
// Block trades on the Volume page (watchlist tickers only): bucketing into the heatmap's 15-minute slices,
// the selected ticker's prints, and their tooltip / list text. Pure functions, no React.

import type { BlockTrade } from '../../amplify/functions/volume-ingest/blockTrades'
import { etParts, OPEN_MIN } from '../../amplify/functions/volume-ingest/volumeCore'
import { fmtTimeET } from '../timelineParts'
import { HEAT_STEP } from './volumeModel'
import { advText, blockLabel, blockMs, laneKey, notionalText, passesMinBlock, poolWord, priceText, sharesText, sideWord, splitTip } from './timeline/blockModel'

/** 09:00 ET: from this minute the Volume page shows today's block trades while the prior session is still on screen. */
export const BLOCKS_FROM_MIN = 9 * 60

/**
 * Which of today's blocks the Volume page draws. Same feed as the Timeline (`useBlockTrades` / getBlockTrades).
 *
 * - Prior session still on screen, before 09:00 ET: none (today's prints stay hidden; prior-session blocks are
 *   never loaded — `useBlockTrades` is keyed to today's ET date).
 * - Prior session from 09:00 ET: today's prints at/after 09:00, including pre-market.
 * - Today's open-market volume is on screen: today's prints at/after 09:30. Pre-market prints drop as soon as
 *   the first real ratio replaces the prior session (09:35, or the 09:45 fallback).
 */
export function volumePageBlocks(
  blocks: readonly BlockTrade[] | null | undefined,
  o: { nowMs: number; priorSession: boolean },
): BlockTrade[] | null {
  if (blocks == null) return null
  const now = etParts(o.nowMs)
  if (o.priorSession && now.minute < BLOCKS_FROM_MIN) return []
  const fromMin = o.priorSession ? BLOCKS_FROM_MIN : OPEN_MIN
  return blocks.filter(b => {
    const ms = blockMs(b)
    if (!Number.isFinite(ms)) return false
    const p = etParts(ms)
    return p.date === now.date && p.minute >= fromMin
  })
}

/** Qualifying blocks (size >= minShares) of watchlist tickers, grouped by laneKey, each list oldest first. */
export function blocksByTicker(blocks: readonly BlockTrade[] | null | undefined, watch: ReadonlySet<string>, minShares: number): Map<string, BlockTrade[]> {
  const keys = new Set([...watch].map(laneKey))
  const out = new Map<string, BlockTrade[]>()
  for (const b of blocks ?? []) {
    if (!passesMinBlock(b, minShares)) continue
    const k = laneKey(b.ticker)
    if (!keys.has(k) || !Number.isFinite(blockMs(b))) continue
    const list = out.get(k)
    if (list) list.push(b)
    else out.set(k, [b])
  }
  for (const list of out.values()) list.sort((a, b) => blockMs(a) - blockMs(b))
  return out
}

/** The selected ticker's qualifying blocks, newest first. */
export function tickerBlocks(blocks: readonly BlockTrade[] | null | undefined, ticker: string, watch: ReadonlySet<string>, minShares: number): BlockTrade[] {
  return [...(blocksByTicker(blocks, watch, minShares).get(laneKey(ticker)) ?? [])].reverse()
}

/** 15-minute slice start (ET minute) a print belongs to; bucket b covers [b, b + 15).
 *  Prints before the first bucket (pre-market) clamp to the first slice (09:30). */
export function sliceOf(ms: number, firstBucket: number): number {
  const m = etParts(ms).minute
  const b = Math.floor(m / 15) * 15
  return Math.max(firstBucket, b)
}

/** One ticker's blocks per visible slice start. */
export function blocksBySlice(list: readonly BlockTrade[], buckets: readonly number[]): Map<number, BlockTrade[]> {
  const out = new Map<number, BlockTrade[]>()
  if (!buckets.length) return out
  const last = buckets[buckets.length - 1]
  for (const b of list) {
    const s = sliceOf(blockMs(b), buckets[0])
    if (s > last) continue
    const arr = out.get(s)
    if (arr) arr.push(b)
    else out.set(s, [b])
  }
  // Oldest first, so later prints are drawn after (on top of) earlier ones.
  for (const arr of out.values()) arr.sort((a, b) => blockMs(a) - blockMs(b) || (a.tradeId < b.tradeId ? -1 : a.tradeId > b.tradeId ? 1 : 0))
  return out
}

/** Horizontal position (%) of a print inside its 15-minute slice [sliceStartMin, sliceStartMin + stepMin), by its
 *  exact ET minute and seconds. Clamped to 8..92 so an X near the slice start or end stays inside the cell. */
export function sliceOffsetPct(block: BlockTrade, sliceStartMin: number, stepMin = HEAT_STEP): number {
  const pct = ((blockMinute(block) - sliceStartMin) / stepMin) * 100
  if (!Number.isFinite(pct)) return 50
  return Math.round(Math.min(92, Math.max(8, pct)) * 100) / 100
}

/** The largest print (by shares) of a slice: the one the slice's X stands for. */
export const largestBlock = (list: readonly BlockTrade[]): BlockTrade =>
  list.reduce((best, b) => (b.size > best.size ? b : best), list[0])

const et12 = (m: number) => { const h = Math.floor(m / 60); return ((h + 11) % 12 + 1) + ':' + String(m % 60).padStart(2, '0') + (h < 12 ? ' AM' : ' PM') }

/** "10:42 AM ET, Buy, dark pool, 120,000 shares at $180.40" */
export function blockLine(b: BlockTrade): string {
  if (b.kind === 'split') return fmtTimeET(blockMs(b)) + ' ET, split order, ' + splitTip(b)
  return fmtTimeET(blockMs(b)) + ' ET, ' + sideWord(b) + ', ' + poolWord(b) + ', ' + sharesText(b.size) + ' at ' + priceText(b.price)
}
/** Slice tooltip: the volume ratio line, then every block in the slice (oldest first). */
export function sliceTitle(base: string | undefined, ticker: string, slice: number, list: readonly BlockTrade[]): string {
  const head = base ?? (ticker + ' ' + et12(slice) + '\u2013' + et12(slice + 15) + ' ET')
  const nSplit = list.filter(b => b.kind === 'split').length
  const nBlock = list.length - nSplit
  const bits = [nBlock ? nBlock + ' block' + (nBlock === 1 ? '' : 's') : '', nSplit ? nSplit + ' split order' + (nSplit === 1 ? '' : 's') : ''].filter(Boolean)
  return head + '\n' + bits.join(', ') + ':\n' + list.map(b => '\u2022 ' + blockLine(b)).join('\n')
}

/** Detail chart / list label: blockLabel plus notional and % ADV when present. */
export function blockDetailLabel(b: BlockTrade, ticker: string): string {
  const { minute } = etParts(blockMs(b))
  return blockLabel(b, ticker, et12(minute)) + ', ' + notionalText(b) + (b.pctAdv == null ? '' : ', ' + advText(b) + ' of ADV')
}

/** Minute of day ET with seconds, for exact placement on the detail chart. */
export function blockMinute(b: BlockTrade): number {
  const ms = blockMs(b)
  return etParts(ms).minute + new Date(ms).getUTCSeconds() / 60
}
