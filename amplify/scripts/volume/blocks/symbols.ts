/**
 * Watchlist file -> names to poll. The file holds bare US symbols, one per line ("AAPL", "BRK/B"), with "#" comments
 * and the watchlist consumer's managed block. It is only ever read.
 */
import { normalizeTicker } from '../../../functions/volume-ingest/volumeCore'

export interface WatchName {
  /** As the app writes it: "BRK/B US" (BlockTrade.ticker, the lane). */
  ticker: string
  /** As Massive writes it: "BRK.B". */
  massive: string
}

/** Massive separates a share class with a dot. */
export const toMassiveSymbol = (bare: string) => bare.toUpperCase().replace(/[/-]/g, '.')

export function parseWatchlist(text: string): WatchName[] {
  const byMassive = new Map<string, WatchName>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0].trim()
    if (!line) continue
    const bare = line.toUpperCase().replace(/\s+US$/, '')
    const ticker = normalizeTicker(`${bare} US`)
    if (!ticker || /\s/.test(bare)) continue // other countries and junk
    const massive = toMassiveSymbol(bare)
    if (!byMassive.has(massive)) byMassive.set(massive, { ticker, massive })
  }
  return [...byMassive.values()]
}
