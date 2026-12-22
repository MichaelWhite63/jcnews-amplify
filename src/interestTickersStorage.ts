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

const KEY = 'interestTickers'

type Entry = { ticker: string; ts: number }
type Store = Pick<Storage, 'getItem' | 'setItem'>

const readEntries = (store: Store): Entry[] => JSON.parse(store.getItem(KEY) || '[]')

/** Tickers saved within the last 24 hours; [] when nothing is saved or the store is unreadable. */
export function loadInterestTickers(store: Store = localStorage, nowMs: number = Date.now()): string[] {
  try {
    return recentStoredInterestTickers(readEntries(store), nowMs)
  } catch {
    return []
  }
}

/** Replace the saved watchlist with `tickers`, all stamped now. Storage errors are ignored. */
export function saveInterestTickers(tickers: string[], store: Store = localStorage, nowMs: number = Date.now()): void {
  try {
    store.setItem(KEY, JSON.stringify(tickers.map((ticker): Entry => ({ ticker, ts: nowMs }))))
  } catch { /* storage full or blocked */ }
}

/**
 * Add or refresh `tickers` in the saved watchlist (each stamped now, so its 24-hour window restarts) and keep
 * every other entry as it is. Storage errors are ignored.
 */
export function touchInterestTickers(tickers: string[], store: Store = localStorage, nowMs: number = Date.now()): void {
  try {
    const kept = readEntries(store).filter(e => !tickers.includes(e.ticker))
    store.setItem(KEY, JSON.stringify([...kept, ...tickers.map((ticker): Entry => ({ ticker, ts: nowMs }))]))
  } catch { /* storage full, blocked or unreadable */ }
}
