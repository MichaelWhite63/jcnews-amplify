/** Browser-saved watchlist: localStorage key `interestTickers` = `[{ ticker, ts }]`. */
export const INTEREST_TICKERS_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Tickers from the stored entries that were saved within the last 24 hours (strictly newer
 * than the cutoff). Throws on malformed entries, as the inline loader did, so the caller
 * keeps its try/catch.
 */
export function recentStoredInterestTickers(stored: unknown, nowMs: number = Date.now()): string[] {
  const cutoff = nowMs - INTEREST_TICKERS_TTL_MS
  return (stored as { ticker: string; ts: number }[])
    .filter(e => e.ts > cutoff)
    .map(e => e.ticker)
}
