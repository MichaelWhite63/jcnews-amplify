// Watchlist Timeline: the live volume and day price change beside a lane's ticker. Pure, no React.
// The rules are Heatmap III's (viewModel.ts stripeFor / pctFor, boxPrice.ts), so both views show the same numbers.

import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { etParts } from '../../../amplify/functions/volume-ingest/volumeCore'
import { fmtDayChange } from '../../heatmapBadge'
import { blockMs } from './blockModel'
import { boxPriceFor, priceSentence } from '../boxPrice'
import { dayChangeDir, type DayChangeDir } from '../boxDayChange'
import { sessionBasis } from '../heatmap3/preMarket'
import { changeLabel, pctFor, stripeFor, type ViewCtx } from '../heatmap3/viewModel'
import { preMarketPriceFor } from '../preMarketPrice'
import type { VolumeFeed } from '../useVolumeFeed'
import { fmtRatio, fmtVol, normTicker, tierOf, type FeedState, type Tier } from '../volumeModel'

export interface LaneMetrics {
  /** "3.2x", or the shares traded ("1.2M") while there is no usable ratio; null: no volume. */
  vol: string | null
  /** Volume tier (0..3) for the oval pill colour; 0 when dimmed/below threshold. */
  volTier: Tier
  /** The volume is delayed or the previous session's: drawn muted. */
  volDim: boolean
  /** "+2.4%" / "−1.1%" / "0.0%"; null: not known. */
  pct: string | null
  dir: DayChangeDir
  /** Tooltip: ratio against normal, shares, price and change. */
  title: string
}

/**
 * The feed's spelling of a lane's ticker, or null when the feed has nothing for it: as written, with or without the
 * " US" suffix, and with the share class written "." or "/" ("BRK.B US" / "BRK/B US").
 */
export function feedKey(state: Pick<FeedState, 'latest' | 'pre'>, ticker: string): string | null {
  const t = normTicker(ticker)
  const spellings = [t, t.endsWith(' US') ? t.slice(0, -3) : t.includes(' ') ? t : `${t} US`]
  const all = spellings.flatMap(s => [s, s.replace('/', '.'), s.replace('.', '/')])
  return all.find(s => state.latest.has(s) || state.pre.has(s)) ?? null
}

const isCount = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && n > 0
const shares = (n: number) => Math.round(n).toLocaleString('en-US')

/** True once at least one block trade from today's ET calendar date has arrived. */
export function hasBlocksForDay(blocks: readonly BlockTrade[], nowMs: number): boolean {
  if (!blocks.length) return false
  const today = etParts(nowMs).date
  return blocks.some(b => {
    const ms = blockMs(b)
    return Number.isFinite(ms) && etParts(ms).date === today
  })
}

export interface LaneMetricsOpts {
  /** When true and the volume feed is still showing the previous session, omit the prior-day volume pill. */
  hidePrevVol?: boolean
}

/** What to show beside a lane's ticker; null = the ticker alone (feed off, no row, or nothing usable in it). */
export function laneMetrics(
  feed: VolumeFeed | undefined,
  ticker: string,
  nowMs: number,
  opts?: LaneMetricsOpts,
): LaneMetrics | null {
  if (!feed?.enabled) return null
  const key = feedKey(feed.state, ticker)
  if (key === null) return null

  const ctx: ViewCtx = { state: feed.state, watch: feed.watch, phase: feed.phase, nowMs, basis: sessionBasis(feed, nowMs), seen: {} }
  const suppressPrevVol = ctx.basis.prev && !!opts?.hidePrevVol
  const info = stripeFor(ctx, key)
  const alert = feed.state.latest.get(key)
  const cumVol = suppressPrevVol ? null : (isCount(alert?.cumVol) ? alert.cumVol : null)
  // A ratio that rounds to 0.0x would read as "no volume".
  const vol = suppressPrevVol
    ? null
    : info.ratio !== null ? (info.ratio < 0.05 ? '<0.1x' : fmtRatio(info.ratio)) : cumVol !== null ? fmtVol(cumVol) : null
  const pct = pctFor(ctx, key)
  if (vol === null && pct === null) return null

  const quote = preMarketPriceFor(feed, key, nowMs)
  const normal = isCount(alert?.baseCumVol) ? ` (normal by then: ${shares(alert.baseCumVol)})` : ''
  const title = [
    suppressPrevVol ? '' : info.label,
    cumVol !== null ? `${shares(cumVol)} shares${normal}.` : '',
    priceSentence(boxPriceFor(feed, key, nowMs)),
    pct !== null ? `${changeLabel({ quote })} ${fmtDayChange(pct).num}.` : '',
  ].filter(Boolean).join(' ')
  const volDim = ctx.basis.prev || info.state === 'stale' || feed.phase === 'stale'
  return {
    vol, volTier: volDim ? 0 : tierOf(info.ratio), volDim,
    pct: pct === null ? null : fmtDayChange(pct).num, dir: pct === null ? 'flat' : dayChangeDir(pct), title,
  }
}
