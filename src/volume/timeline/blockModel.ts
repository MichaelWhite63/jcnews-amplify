// Block trades on the Watchlist Timeline: what each lane, tooltip and panel shows. Pure functions, no React.
// Timing only: nothing here says that a headline and a block are connected.

import { isSplit, type BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { etParts, normalizeTicker } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { NewsArticle } from '../../djStory'
import { buildLanes, levelOf, shownMs, type Lane, type LaneDot, type Level, type LevelFilter } from '../../watchlistViz'

export type Layers = 'all' | 'news' | 'blocks'
/** Smallest block shown, in shares (never dollars). */
export type MinBlock = '0' | '25000' | '50000' | '100000' | '250000'
export type Rows = 'show' | 'hide'

export const LAYERS: [Layers, string][] = [['all', 'All'], ['news', 'News only'], ['blocks', 'Blocks only']]
export const MIN_BLOCKS: [MinBlock, string][] =
  [['0', 'All blocks'], ['25000', '≥ 25k sh'], ['50000', '≥ 50k sh'], ['100000', '≥ 100k sh'], ['250000', '≥ 250k sh']]
export const ROWS: [Rows, string][] = [['show', 'Show'], ['hide', 'Hide']]
export const DEFAULT_LAYERS: Layers = 'all'
export const DEFAULT_MIN_BLOCK: MinBlock = '50000'
export const DEFAULT_ROWS: Rows = 'show'

/** News rows and blocks may spell a share class differently ("BRK/B US", "BRK.B US"): one key for both. */
export const laneKey = (ticker: string): string => (normalizeTicker(ticker) ?? ticker.trim().toUpperCase()).replace(/[/-]/g, '.')

export const blockMs = (b: BlockTrade): number => Date.parse(b.timestamp)

/** The Blocks size dropdown filters X marks only. Split-order S marks stay visible at every setting. */
export const passesMinBlock = (b: BlockTrade, minShares: number): boolean => isSplit(b) || b.size >= minShares

/** Width of the X in px, by shares. */
export const xSize = (shares: number): 11 | 14 | 17 | 20 =>
  shares >= 250_000 ? 20 : shares >= 100_000 ? 17 : shares >= 50_000 ? 14 : 11

export interface BlockMark { block: BlockTrade; ms: number; /** Moved up: a shown news dot is in the same minute. */ raised: boolean }

export interface TimelineLane {
  key: string
  ticker: string
  /** Shown dots, newest first (none with Layers = Blocks only). */
  dots: LaneDot<NewsArticle>[]
  /** Shown blocks, newest first. */
  blocks: BlockMark[]
  /** Newest headline within the window and the Show filter, for the last column. */
  latest: LaneDot<NewsArticle> | null
  /** This ticker has no headline today at all (else it only has none in the current view). */
  noNewsToday: boolean
}

const minuteOf = (ms: number) => Math.floor(ms / 60000)
const etDate = (ms: number) => etParts(ms).date

export function buildTimelineLanes(feed: NewsArticle[], blocks: BlockTrade[], o: {
  startMs: number; filter: LevelFilter; layers: Layers; minShares: number; blockOnlyRows: boolean
}): TimelineLane[] {
  const news = new Map<string, Lane<NewsArticle>>()
  for (const l of buildLanes(feed, o)) if (!news.has(laneKey(l.ticker))) news.set(laneKey(l.ticker), l)
  const shown = new Map<string, BlockTrade[]>()
  if (o.layers !== 'news') {
    for (const b of blocks) {
      if (!passesMinBlock(b, o.minShares) || !(blockMs(b) >= o.startMs)) continue
      const k = laneKey(b.ticker)
      const list = shown.get(k)
      if (list) list.push(b)
      else shown.set(k, [b])
    }
  }
  const today = new Map<string, Set<string>>() // lane key -> ET dates with a headline
  if (shown.size) {
    for (const r of feed) {
      const k = laneKey(r.ticker)
      const ms = shownMs(r)
      if (shown.has(k) && Number.isFinite(ms)) today.set(k, (today.get(k) ?? new Set()).add(etDate(ms)))
    }
  }

  const lanes: (TimelineLane & { rank: number; last: number })[] = []
  for (const key of new Set([...news.keys(), ...shown.keys()])) {
    const n = news.get(key)
    const list = shown.get(key) ?? []
    if (!n && !o.blockOnlyRows) continue
    if (o.layers === 'blocks' && !list.length) continue
    const dots = o.layers === 'blocks' ? [] : n?.dots ?? []
    const dotMinutes = new Set(dots.map(d => minuteOf(d.ms)))
    const marks = list.map(block => ({ block, ms: blockMs(block), raised: dotMinutes.has(minuteOf(blockMs(block))) })).sort((a, b) => b.ms - a.ms)
    lanes.push({
      key, ticker: n?.ticker ?? list[0].ticker, dots, blocks: marks, latest: n?.latest ?? null,
      noNewsToday: !n && !today.get(key)?.has(etDate(marks[0].ms)),
      rank: n?.bestRank ?? 3, last: Math.max(dots[0]?.ms ?? -Infinity, marks[0]?.ms ?? -Infinity),
    })
  }
  lanes.sort((a, b) => b.last - a.last || a.rank - b.rank)
  return lanes.map(({ rank, last, ...lane }) => lane)
}

/** First time the Session window has to reach back to. */
export function firstMarkMs(feed: NewsArticle[], blocks: BlockTrade[], layers: Layers, minShares: number): number {
  const times = [
    ...(layers === 'blocks' ? [] : feed.map(shownMs).filter(Number.isFinite)),
    ...(layers === 'news' ? [] : blocks.filter(b => passesMinBlock(b, minShares)).map(blockMs)),
  ]
  return times.reduce((a, b) => Math.min(a, b), Infinity)
}

// ── Tooltip: everything close together on one lane ──

export type Mark =
  | { kind: 'news'; key: string; ms: number; level: Level; row: NewsArticle }
  | { kind: 'block'; key: string; ms: number; block: BlockTrade }

export const newsKey = (id: number) => `n${id}`
export const blockKey = (tradeId: string) => `b${tradeId}`

export const CLUSTER_MS = 150_000

/** The mark under the pointer first, then the others within 2.5 minutes of it on its lane, oldest first. */
export function clusterOf(lane: TimelineLane, key: string): Mark[] {
  const all: Mark[] = [
    ...lane.dots.map((d): Mark => ({ kind: 'news', key: newsKey(d.row.id), ms: d.ms, level: d.level, row: d.row })),
    ...lane.blocks.map((b): Mark => ({ kind: 'block', key: blockKey(b.block.tradeId), ms: b.ms, block: b.block })),
  ].sort((a, b) => a.ms - b.ms)
  const at = all.find(m => m.key === key)
  return at ? [at, ...all.filter(m => m !== at && Math.abs(m.ms - at.ms) <= CLUSTER_MS)] : []
}

// ── Detail panel ──

/** One ticker's headlines (all of them) and blocks (from `minShares` up), newest first. */
export function streamOf(key: string, feed: NewsArticle[], blocks: BlockTrade[], minShares: number): Mark[] {
  const out: Mark[] = []
  for (const row of feed) {
    if (laneKey(row.ticker) === key) out.push({ kind: 'news', key: newsKey(row.id), ms: shownMs(row), level: levelOf(row.importance), row })
  }
  for (const block of blocks) {
    if (laneKey(block.ticker) === key && passesMinBlock(block, minShares)) out.push({ kind: 'block', key: blockKey(block.tradeId), ms: blockMs(block), block })
  }
  return out.sort((a, b) => b.ms - a.ms)
}

// ── Words ──

const span = (min: number) => (min < 60 ? `${min}m` : min % 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min / 60}h`)

/** When the block printed relative to the nearest headline on its ticker that day (any importance). */
export function timingText(block: BlockTrade, feed: NewsArticle[]): string {
  const at = blockMs(block)
  const day = etDate(at)
  const key = laneKey(block.ticker)
  let best: { ms: number; level: Level } | null = null
  for (const r of feed) {
    if (laneKey(r.ticker) !== key) continue
    const ms = shownMs(r)
    if (!Number.isFinite(ms) || (best && Math.abs(at - ms) >= Math.abs(at - best.ms)) || etDate(ms) !== day) continue
    best = { ms, level: levelOf(r.importance) }
  }
  if (!best) return 'No news on this ticker today'
  const diff = minuteOf(at) - minuteOf(best.ms)
  if (diff === 0) return `Same minute as ${best.level} headline`
  return diff < 0 ? `${span(-diff)} before ${best.level} headline` : `+${span(diff)} after ${best.level} headline`
}

export const sideWord = (b: BlockTrade) => (b.side === 'buy' ? 'Buy' : b.side === 'sell' ? 'Sell' : 'Side unknown')

/** The side and how it was classified. */
export function sideText(b: BlockTrade): string {
  const how = b.sideMethod === 'nbbo'
    ? (b.side === 'buy' ? 'at or above the ask' : b.side === 'sell' ? 'at or below the bid' : 'between bid and ask')
    : b.sideMethod === 'tick' ? (b.side === 'buy' ? 'tick test: uptick' : b.side === 'sell' ? 'tick test: downtick' : 'tick test')
      : b.side === 'unknown' ? 'not classifiable' : ''
  return how ? `${sideWord(b)} (${how})` : sideWord(b)
}

/** Massive / SIP exchange ids of US stocks. */
const EXCHANGES: Record<number, string> = {
  1: 'NYSE American', 2: 'Nasdaq BX', 3: 'NYSE National', 4: 'FINRA', 7: 'Cboe EDGA', 8: 'Cboe EDGX', 9: 'NYSE Chicago', 10: 'NYSE',
  11: 'NYSE Arca', 12: 'Nasdaq', 14: 'LTSE', 15: 'IEX', 17: 'Nasdaq PSX', 18: 'Cboe BYX', 19: 'Cboe BZX', 20: 'MIAX Pearl', 21: 'MEMX',
}
export const poolWord = (b: BlockTrade) => (b.isDarkPool ? 'dark pool' : 'lit')
export const venueText = (b: BlockTrade) =>
  `${b.exchange == null ? 'Venue not known' : EXCHANGES[b.exchange] ?? `Exchange ${b.exchange}`}, ${poolWord(b)}`

export const sharesText = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 0 })} shares`
export const priceText = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })}`
export function notionalText(b: BlockTrade): string {
  const n = b.notional ?? b.size * b.price
  return n >= 999_950_000 ? `$${(n / 1e9).toFixed(2)}B` : n >= 999_950 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1000)}K`
}
export const advText = (b: BlockTrade) =>
  (b.pctAdv == null ? 'Not available' : `${b.pctAdv < 0.1 ? b.pctAdv.toFixed(3) : b.pctAdv.toFixed(1)}%`)

const et12 = (ms: number) => {
  const { minute } = etParts(ms)
  const h = Math.floor(minute / 60)
  return ((h + 11) % 12 + 1) + ':' + String(minute % 60).padStart(2, '0') + (h < 12 ? ' AM' : ' PM')
}

/** Split tooltip: window start–end (ET), print count, total shares, common print size, % of prints at that size, side. */
export function splitTip(b: BlockTrade): string {
  const start = b.windowStart ? et12(Date.parse(b.windowStart)) : '?'
  const end = b.windowEnd ? et12(Date.parse(b.windowEnd)) : '?'
  const n = b.printCount ?? 0
  const common = b.commonSize ?? 0
  const pct = b.commonPct == null ? '?' : `${b.commonPct % 1 ? b.commonPct.toFixed(1) : b.commonPct.toFixed(0)}%`
  return `${start}–${end} ET, ${n} print${n === 1 ? '' : 's'}, ${sharesText(b.size)}, common size ${common.toLocaleString('en-US')} (${pct} of prints), ${sideWord(b)}`
}

/** "NVDA, 10:42 AM ET, buy block, 120,000 shares at $180.40, dark pool" */
export const blockLabel = (b: BlockTrade, ticker: string, time: string) =>
  isSplit(b)
    ? `${ticker}, ${time} ET, split order, ${splitTip(b)}`
    : `${ticker}, ${time} ET, ${b.side === 'unknown' ? 'block, side unknown' : `${b.side} block`}, ${sharesText(b.size)} at ${priceText(b.price)}, ${poolWord(b)}`
