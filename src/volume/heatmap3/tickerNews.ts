// Watchlist Heatmap III: the bottom news ticker (HEATMAP_III_DESIGN.md, item 3; Michael, Dec 17). Pure, no React.
// The High / Medium stories on the watchlist in the selected window, newest first; as many as the line shows (no fixed
// count). An item is a story (a story group as the tiles count it), not a ticker: one name with two recent stories may
// appear twice. The line stands still; a new story moves it one slot to come in at the front (NewsTicker.tsx), and
// nothing is shown twice or run through again.

import type { NewsArticle } from '../../djStory'
import { levelOf, shownMs, type TickerCount } from '../../watchlistViz'
import type { HeadlineTip } from './headlineTip'
import type { NewsLevel } from './newsVolume'

/** At most this many items are rendered (far more than one line shows; the rest are cut at the right edge). */
export const TICKER_MAX = 30
/** Headlines are cut with an ellipsis at this many characters (the full headline is the tooltip). */
export const TICKER_HEADLINE_MAX = 48

export interface TickerItem {
  /** Story key and ticker: unique per item. */
  key: string
  /** As the feed spells it (the map's key). */
  ticker: string
  level: NewsLevel | 'Low'
  /** Story time, as the tiles use it (shownMs of the latest update). */
  ms: number
  headline: string
}

/** Every story behind the tiles, one item per story and ticker. */
export const tickerItemsOf = (counts: readonly TickerCount<NewsArticle>[], tip: Pick<HeadlineTip, 'headlineOf'>): TickerItem[] =>
  counts.flatMap(c => c.stories.map(g => ({
    key: `${g.key}:${c.ticker}`, ticker: c.ticker, level: levelOf(g.importance) as TickerItem['level'], ms: shownMs(g.latest), headline: tip.headlineOf(g),
  })))

const RANK: Record<string, number> = { High: 0, Medium: 1 }

/**
 * The newest `n` High / Medium items shown at or after `sinceMs` (the selected window), newest first; ties High
 * before Medium, then ticker A-Z. Low never appears.
 */
export function latestNews(items: readonly TickerItem[], sinceMs: number, n = TICKER_MAX): TickerItem[] {
  return items
    .filter(i => (i.level === 'High' || i.level === 'Medium') && Number.isFinite(i.ms) && i.ms >= sinceMs)
    .sort((a, b) => (b.ms - a.ms) || (RANK[a.level] - RANK[b.level]) || a.ticker.localeCompare(b.ticker) || a.key.localeCompare(b.key))
    .slice(0, n)
}

/**
 * How many stories at the front of `keys` are new since `known` (the keys shown before): the line moves by that many
 * slots. 0 on the first showing (`known` null), so a page load or a new window does not move anything. A story that
 * arrives behind one already shown (an older time) is not at the front and does not move the line; nor does a story
 * leaving the window at the end.
 */
export function arrivals(known: ReadonlySet<string> | null, keys: readonly string[]): number {
  if (!known) return 0
  let n = 0
  while (n < keys.length && !known.has(keys[n])) n++
  // Nothing shown before is still there (the whole line was replaced): a new list, not an arrival. An empty line
  // getting its first story is an arrival.
  if (n === keys.length && known.size > 0) return 0
  return n
}

/** "Boeing wins a large order fr…" (at most `max` characters, ellipsis included). */
export function clipHeadline(h: string, max = TICKER_HEADLINE_MAX): string {
  const t = h.trim().replace(/\s+/g, ' ')
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}
