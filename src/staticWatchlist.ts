/**
 * Parse a `?watchlist=ORCL,CRWV,...` query param into normalized watchlist tickers
 * (e.g. `ORCL` -> `ORCL US`, while preserving explicit country codes like `VOD LN`).
 * Returns `null` when the param is absent or yields no valid tickers.
 */
export function parseStaticWatchlist(raw: string | null, defaultCountryCode = 'US'): string[] | null {
  if (!raw) return null
  const country = defaultCountryCode.trim().toUpperCase() || 'US'
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(',')) {
    const cleaned = part.trim().replace(/\s+/g, ' ').toUpperCase()
    if (!cleaned) continue
    const normalized = cleaned.includes(' ') ? cleaned : `${cleaned} ${country}`
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out.length > 0 ? out : null
}
