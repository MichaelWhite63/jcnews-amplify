export interface TickerSearchDeps {
  processTicker: (raw: string) => string
  setTicker: (shortTicker: string) => void
  setSearchTicker: (fullTicker: string) => void
  fetchTickerNews: (fullTicker: string) => unknown
}

/**
 * What the Search button (and Enter key) do in App: normalise "AAPL" -> "AAPL US", show the short symbol in
 * the input, remember the full ticker, and load its news (fetchTickerNews also switches back to the news view).
 * Shared with the single-tab handoff so a ticker from another tab takes exactly the same path.
 */
export function applyTickerSearch(raw: string, d: TickerSearchDeps): string {
  const processed = d.processTicker(raw)
  d.setTicker(processed.split(' ')[0])
  d.setSearchTicker(processed)
  void d.fetchTickerNews(processed)
  return processed
}
