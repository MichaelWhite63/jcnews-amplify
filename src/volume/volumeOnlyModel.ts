// Watchlist Heatmap III: the "Volume, no news" row under the map. Pure functions, no React.
// A watchlist name with no High/Medium news in the current window (so no box) but heavy volume gets a small grey tile.

import { normTicker, OTHER_OFF, OTHER_ON, type Phase } from './volumeModel'
import { dayChangeNow } from './preMarketPrice'
import { stripeInfo, type StripeFeed, type StripeInfo } from './stripeModel'

/**
 * A name becomes a tile at this ratio or above. The same 2.0x / 1.8x pair as the detector's market (non-watchlist)
 * flag, OTHER_ON / OTHER_OFF in volumeModel: "heavy volume" means the same thing here as on the Volume page.
 */
export const VOLUME_ONLY_MIN_RATIO = OTHER_ON
/** A name already showing stays while its ratio is at or above this (hysteresis, so tiles do not flicker around 2.0x). */
export const VOLUME_ONLY_KEEP_RATIO = OTHER_OFF
/** At most this many tiles are drawn; the rest are summed up in a "+N more" item. */
export const VOLUME_ONLY_MAX_TILES = 12

/** Feed phases with tiles. Loading, offline, pre-market and warm-up have no usable ratios: no tiles. */
const TILE_PHASES: Phase[] = ['live', 'stale', 'closed']

export interface VolumeOnlyTile {
  /** The ticker exactly as it appears in the quiet list (used for selection and to filter the quiet line). */
  ticker: string
  /** normTicker(ticker): the key of the volume feed and of the hysteresis memory. */
  key: string
  ratio: number
  /** More than STRIPE_STALE_MS behind the feed's latest poll, or the whole feed is delayed: drawn faded. */
  stale: boolean
  /** Newest non-null day price change in percent (null = none: nothing is drawn). */
  dayChangePct: number | null
  info: StripeInfo
}

/**
 * The tiles for one window.
 * @param quiet the heatmap's quiet names for this window (watching + feed tickers without a High/Medium box), in order
 * @param watching the viewer's watchlist (interestTickers); names not on it never get a tile
 * @param showing normTicker keys that were tiles on the previous render of this window (hysteresis memory)
 * @returns tiles sorted by ratio descending, ties by ticker A-Z (all of them: cap with splitTiles)
 */
export function selectVolumeOnly(
  feed: StripeFeed, quiet: readonly string[], watching: readonly string[], showing: ReadonlySet<string>, nowMs: number,
): VolumeOnlyTile[] {
  if (!TILE_PHASES.includes(feed.phase)) return []
  const watch = new Set(watching.map(normTicker))
  const seen = new Set<string>()
  const tiles: VolumeOnlyTile[] = []
  for (const ticker of quiet) {
    const key = normTicker(ticker)
    if (seen.has(key) || !watch.has(key)) continue
    seen.add(key)
    if (feed.state.latest.get(key)?.eventType === 'clear') continue
    const info = stripeInfo(feed, key, nowMs)
    const ratio = info.ratio
    if (ratio === null) continue
    const min = showing.has(key) ? VOLUME_ONLY_KEEP_RATIO : VOLUME_ONLY_MIN_RATIO
    if (ratio < min) continue
    tiles.push({ ticker, key, ratio, stale: info.state === 'stale', dayChangePct: dayChangeNow(feed, key, nowMs), info })
  }
  return tiles.sort((a, b) => b.ratio - a.ratio || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** The first `max` tiles are drawn; the rest go into "+N more". */
export function splitTiles<T>(tiles: readonly T[], max = VOLUME_ONLY_MAX_TILES): { shown: T[]; more: T[] } {
  return { shown: tiles.slice(0, max), more: tiles.slice(max) }
}
