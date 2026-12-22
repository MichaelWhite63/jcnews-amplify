import { prependTake, type NewsArticle } from './djStory'
import { shownMs } from './watchlistViz'

export const BACKFILL_WINDOW_MS = 24 * 60 * 60 * 1000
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

/**
 * Watchlist tickers still needing a backfill: every ticker, in watchlist order, that has not
 * already been backfilled successfully and is not being fetched right now. No cap.
 */
export function pendingBackfillTickers(
  watchlist: readonly string[],
  done: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of watchlist) {
    if (!t || done.has(t) || inFlight.has(t) || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

/**
 * Record one finished backfill batch. Every ticker leaves inFlight; only tickers whose own
 * request succeeded are marked done. Failed tickers stay pending, so a later run (watchlist
 * change or reload) retries them, but nothing retries inside the current run.
 * Returns the articles from the successful requests.
 */
export function settleBackfillBatch<T>(
  batch: readonly string[],
  results: readonly PromiseSettledResult<T[]>[],
  done: Set<string>,
  inFlight: Set<string>,
): T[] {
  const fetched: T[] = []
  batch.forEach((t, i) => {
    inFlight.delete(t)
    const r = results[i]
    if (r && r.status === 'fulfilled') {
      done.add(t)
      fetched.push(...r.value)
    }
  })
  return fetched
}
