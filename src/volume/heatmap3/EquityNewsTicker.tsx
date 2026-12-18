import { useMemo } from 'react'
import type { NewsArticle } from '../../djStory'
import { heatmapCounts } from '../../watchlistViz'
import type { HeadlineTip } from './headlineTip'
import { NewsTicker } from './NewsTicker'
import { latestNews, tickerItemsOf } from './tickerNews'

/** Heatmap's "Latest news" ticker at the bottom of Equity News: the watchlist's High / Medium stories this session. */
export default function EquityNewsTicker({ feed, nowMs, sel, onSelect, displayTicker, headlineOf }: {
  feed: NewsArticle[]
  nowMs: number
  /** The ticker open in Equity News. */
  sel: string
  onSelect: (ticker: string) => void
  displayTicker: (t: string) => string
  /** Passed in for bundling reasons (headlineTip.ts). */
  headlineOf: HeadlineTip['headlineOf']
}) {
  const items = useMemo(() => latestNews(tickerItemsOf(heatmapCounts(feed), { headlineOf }), -Infinity), [feed, headlineOf])
  return <NewsTicker items={items} nowMs={nowMs} sel={sel} onSelect={onSelect} displayTicker={displayTicker}
    span="this session" resetKey="session" />
}
