// One pre-market price rule for every view (CLAUDE_PROMPT_PREMARKET_TICKS.md 3.2). Pure, no React.
//
// Before the open the volume values are the previous session's (heatmap3/preMarket.ts isPrevSession), but the price
// and its change must be today's pre-market, from NPT's pre-market ticks (FeedState.pre), never yesterday's day
// change shown as today's:
//   - a name with a pre-market trade today: its price, the change vs the previous close, and the trade time
//     ("pre-mkt 7:34"; "live 9:34" from 09:30 to 09:44, when the ticks say session "rth");
//   - otherwise: the previous close, no change ("prev close", plus "no pre-market trade yet" while today's pre-market
//     ticks are arriving for other names).
// After the open (today's regular data, isPrevSession false) the rule does not apply: preMarketPriceFor returns null
// and every view keeps its regular behaviour.

import { etParts } from '../../amplify/functions/volume-ingest/volumeCore'
import { isPrevSession } from './heatmap3/preMarket'
import { dayChangeFor, normTicker, type FeedState, type Phase } from './volumeModel'

export interface PreQuote {
  /** pre: a pre-market (or 09:30-09:44) trade today; prevClose: no trade today, the previous close. */
  kind: 'pre' | 'prevClose'
  /** null: no price known at all. */
  price: number | null
  /** Change vs the previous close in percent; always null for prevClose. */
  pct: number | null
  /** The trade's time (priceAt, else detectedAt); null for prevClose. */
  atMs: number | null
  /** "pre-mkt" before 09:30, "live" from 09:30 (session "rth"); null for prevClose. */
  word: 'pre-mkt' | 'live' | null
  /** Box label: "pre-mkt 7:34" / "live 9:34" / "prev close". */
  short: string
  /** Tooltip / aria wording: "pre-mkt 7:34 AM ET" / "prev close · no pre-market trade yet" / "prev close". */
  long: string
  /** prevClose while today's pre-market ticks are arriving for other names. */
  noTradeYet: boolean
}

const isPrice = (p: unknown): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0

const clockFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })
/** "7:34 AM" (ET). */
export const fmtEtClock = (ms: number) => clockFmt.format(new Date(ms))
/** "7:34" (ET, no AM / PM: the box label). */
export const fmtEtClockShort = (ms: number) => fmtEtClock(ms).replace(/\s?[AP]M$/, '')

/** Today's pre-market ticks are arriving (at least one name has one for today's ET date). */
export const preMarketRunning = (state: Pick<FeedState, 'pre' | 'preDate'>, nowMs: number): boolean =>
  state.preDate === etParts(nowMs).date && state.pre.size > 0

/** The pre-market price and change for a name before the open; null when the regular rule applies (after the open). */
export function preMarketPriceFor(feed: { state: FeedState; phase: Phase }, ticker: string, nowMs: number): PreQuote | null {
  if (!isPrevSession(feed, nowMs)) return null
  const s = feed.state
  const k = normTicker(ticker)
  const today = etParts(nowMs).date
  const running = preMarketRunning(s, nowMs)
  const tick = s.preDate === today ? s.pre.get(k) : undefined

  if (tick && isPrice(tick.price)) {
    const priceAt = tick.priceAt ? Date.parse(tick.priceAt) : NaN
    const at = Number.isFinite(priceAt) ? priceAt : Date.parse(tick.detectedAt)
    // A trade today: priceAt on today's ET date (a last trade from an earlier day is not a pre-market trade).
    if (Number.isFinite(at) && etParts(at).date === today) {
      const prevClose = tick.prevClose ?? null
      const pct = tick.preMarketChangePct != null && Number.isFinite(tick.preMarketChangePct) ? tick.preMarketChangePct
        : isPrice(prevClose) ? (tick.price / prevClose - 1) * 100 : null
      const word = tick.session === 'rth' || (tick.session == null && etParts(at).minute >= 570) ? 'live' : 'pre-mkt'
      return {
        kind: 'pre', price: tick.price, pct, atMs: at, word,
        short: `${word} ${fmtEtClockShort(at)}`, long: `${word} ${fmtEtClock(at)} ET`, noTradeYet: false,
      }
    }
  }
  const prevClose = tick?.prevClose
  const price = isPrice(prevClose) ? prevClose : (isPrice(s.latest.get(k)?.price) ? s.latest.get(k)!.price : null)
  return {
    kind: 'prevClose', price, pct: null, atMs: null, word: null,
    short: 'prev close', long: running ? 'prev close · no pre-market trade yet' : 'prev close', noTradeYet: running,
  }
}

/**
 * The price change every view shows for a name: before the open, today's pre-market change (or none); after the open,
 * the regular day change (volumeModel dayChangeFor: only with a usable ratio).
 */
export function dayChangeNow(feed: { state: FeedState; phase: Phase }, ticker: string, nowMs: number): number | null {
  const q = preMarketPriceFor(feed, ticker, nowMs)
  return q ? q.pct : dayChangeFor(feed, ticker)
}

/** "Pre-market change" while the change is the pre-market one, else "Day change". */
export function changeWord(feed: { state: FeedState; phase: Phase }, ticker: string, nowMs: number): string {
  return preMarketPriceFor(feed, ticker, nowMs)?.kind === 'pre' ? 'Pre-market change' : 'Day change'
}
