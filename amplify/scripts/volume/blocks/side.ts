/** Buy / sell side of a print (TIMELINE_BLOCK_TRADES_DESIGN.md section 9): the quote test, else the tick test. */
import type { BlockSide, BlockSideMethod } from '../../../functions/volume-ingest/blockTrades'
import { nsToMs, type RawQuote } from './source'

/** An older quote does not describe the market at the print. */
export const STALE_QUOTE_MS = 5 * 60_000

/** Last trade of a ticker: its price and its own tick-test side. */
export interface Tick { price: number; side: BlockSide }

/** Higher than the previous trade = buy, lower = sell, unchanged = the previous trade's side. */
export function tickSide(price: number, prev: Tick | null): BlockSide {
  if (!prev) return 'unknown'
  return price > prev.price ? 'buy' : price < prev.price ? 'sell' : prev.side
}

/** Bid and ask when the quote is recent and neither crossed nor locked, else null. */
export function usableQuote(q: RawQuote | null, atNs: string): { bid: number; ask: number } | null {
  const bid = q?.bid_price ?? 0
  const ask = q?.ask_price ?? 0
  if (!q || !(bid > 0) || !(ask > bid)) return null
  return nsToMs(atNs) - nsToMs(q.sip_timestamp) <= STALE_QUOTE_MS ? { bid, ask } : null
}

/** Strictly inside the spread the side is unknown, and the method stays "nbbo": the quote test did answer. */
export function classifySide(price: number, atNs: string, quote: RawQuote | null, prev: Tick | null): { side: BlockSide; sideMethod: BlockSideMethod } {
  const q = usableQuote(quote, atNs)
  if (q) return { side: price >= q.ask ? 'buy' : price <= q.bid ? 'sell' : 'unknown', sideMethod: 'nbbo' }
  const side = tickSide(price, prev)
  return { side, sideMethod: side === 'unknown' ? 'unknown' : 'tick' }
}
