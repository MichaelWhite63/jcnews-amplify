import { prependTake, type NewsArticle } from './djStory'
import { shownMs } from './watchlistViz'

export const BACKFILL_WINDOW_MS = 24 * 60 * 60 * 1000
export const BACKFILL_MAX_TICKERS = 40
export const BACKFILL_BATCH_SIZE = 5

/**
 * Merge backfilled watchlist articles into the live interestFeed:
 * - Drops articles older than cutoffMs (e.g. 24h ago) or with invalid timestamps
 * - Dedupes against existing articles by id and DJ take key (prependTake)
 * - Returns newest-first by shownMs
 */
export function mergeBackfillArticles(
  existing: readonly NewsArticle[],
  incoming: readonly NewsArticle[],
  cutoffMs: number,
): NewsArticle[] {
  const recent = incoming.filter(a => {
    const ms = shownMs(a)
    return Number.isFinite(ms) && ms >= cutoffMs
  })
  if (recent.length === 0) return existing as NewsArticle[]
  let merged: NewsArticle[] = [...existing]
  for (const article of recent) {
    if (merged.some(m => m.id === article.id)) continue
    merged = prependTake(article, merged)
  }
  return merged.sort((a, b) => shownMs(b) - shownMs(a))
}
