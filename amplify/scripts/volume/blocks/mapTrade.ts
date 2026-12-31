/** Massive trade record -> BlockTrade. */
import {
  blockSession, blockTradeId, MIN_STORED_SHARES, type BlockCorrection, type BlockSide, type BlockSideMethod, type BlockTrade,
} from '../../../functions/volume-ingest/blockTrades'
import { nsToMs, type RawTrade } from './source'

export const SOURCE = 'massive-rest'

/** Present and not 0: reported through a FINRA trade reporting facility. */
const trfOf = (t: RawTrade) => (t.trf_id ? t.trf_id : null)

/**
 * The last part of tradeId. The source trade id, not the sequence number, because a correction or cancellation record
 * is a new record with its own sequence number but names the original's trade id. Trade ids are unique per ticker,
 * exchange and TRF, and all TRFs share one exchange id, so a TRF print carries its TRF too: "202-71675".
 */
export function sourceTradeId(t: RawTrade): string {
  const trf = trfOf(t)
  return t.id ? (trf ? `${trf}-${t.id}` : t.id) : `seq${t.sequence_number ?? t.sip_timestamp}`
}

/**
 * The SIP correction indicator: 7 / 8 = a print later marked as an error / cancelled, 10 / 11 = the cancel / error
 * record, 12 = the correction record. 0 and 1 (an original that is corrected later by its own record) are prints.
 */
export function correctionOf(t: RawTrade): BlockCorrection | null {
  const c = t.correction ?? 0
  return c === 7 || c === 8 || c === 10 || c === 11 ? 'cancel' : c === 12 ? 'correct' : null
}

/** Shares only, never dollars. Corrections always pass: they may take back a stored block whatever their own size. */
export const isKept = (t: RawTrade) => t.size >= MIN_STORED_SHARES || correctionOf(t) !== null

export const tradeIdOf = (t: RawTrade, ticker: string, sessionDate: string) =>
  blockTradeId(sessionDate, ticker, t.exchange ?? null, sourceTradeId(t))

export function toBlock(t: RawTrade, o: {
  ticker: string; sessionDate: string; adv: number | null; side: BlockSide; sideMethod: BlockSideMethod
}): BlockTrade {
  const ms = nsToMs(t.sip_timestamp)
  return {
    tradeId: tradeIdOf(t, o.ticker, o.sessionDate),
    ticker: o.ticker, timestamp: new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'), size: t.size, price: t.price,
    notional: Math.round(t.size * t.price * 100) / 100, exchange: t.exchange ?? null, isDarkPool: trfOf(t) !== null,
    conditions: t.conditions ?? [], pctAdv: o.adv ? Math.round((t.size / o.adv) * 1e6) / 1e4 : null,
    source: SOURCE, session: blockSession(ms), side: o.side, sideMethod: o.sideMethod, correction: correctionOf(t),
    kind: null, windowStart: null, windowEnd: null, printCount: null, commonSize: null, commonPct: null,
  }
}
