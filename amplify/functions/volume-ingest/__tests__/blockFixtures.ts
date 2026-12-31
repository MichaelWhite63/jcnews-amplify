import type { BlockTrade } from '../blockTrades'

export const BLOCK_DATE = '2026-12-17'

/** One valid block (10:42 ET on BLOCK_DATE unless told otherwise). */
export function block(seq: number | string, extra: Partial<BlockTrade> = {}): BlockTrade {
  const ticker = extra.ticker ?? 'NVDA US'
  const size = extra.size ?? 120_000
  const price = extra.price ?? 180.5
  return {
    tradeId: `${BLOCK_DATE}:${ticker}:4:${seq}`, ticker, timestamp: `${BLOCK_DATE}T15:42:00Z`, size, price, notional: size * price,
    exchange: 4, isDarkPool: true, conditions: [12], pctAdv: 0.06, source: 'massive-rest', session: 'rth',
    side: 'buy', sideMethod: 'nbbo', correction: null,
    kind: null, windowStart: null, windowEnd: null, printCount: null, commonSize: null, commonPct: null, ...extra,
  }
}
