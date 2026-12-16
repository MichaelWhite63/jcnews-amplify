// Watchlist Heatmap III: values from the previous session (HEATMAP_III_DESIGN.md, item 8). Pure, no React.
//
// Before the open, until today's first detector data, and on weekends / holidays, the volume state still holds the
// previous session. Every volume-derived value then comes from that session: shown dimmed with "prev close" (or
// "Dec 14 close"), never as live, and never used for alerts or the attention score's volume factor.
//
// One rule, the same as Heatmap II's price (boxPrice.ts priceFor): the stored session is an earlier ET day than
// today, or the feed phase is premarket. (A test checks the two agree.)

import { etParts, OPEN_MIN } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { FeedState, Phase } from '../volumeModel'

export interface SessionBasis {
  /** The stored values are the previous session's. */
  prev: boolean
  /** "Dec 14 close" (side panel), or "prev close" when the date is unknown. */
  closeLabel: string
  /** The pre-open banner, or null. */
  banner: string | null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "2026-12-14" -> "Dec 14". */
export const fmtSessionDate = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1] ?? '?'} ${Number(d.slice(8, 10))}`
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/**
 * "2026-12-15" -> "Tue Dec 15". The session date is already an ET calendar day, so its weekday is that date's
 * weekday (computed in UTC, which never shifts the day). Used by the Volume page's prior-session banner.
 */
export const fmtSessionDay = (d: string) => {
  const day = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))).getUTCDay()
  return `${WEEKDAYS[day] ?? '?'} ${fmtSessionDate(d)}`
}

/** The previous-session rule (same as boxPrice.priceFor). */
export const isPrevSession = (feed: { state: Pick<FeedState, 'sessionDate'>; phase: Phase }, nowMs: number): boolean => {
  const sd = feed.state.sessionDate
  return (sd !== null && sd < etParts(nowMs).date) || feed.phase === 'premarket'
}

export function sessionBasis(feed: { state: Pick<FeedState, 'sessionDate'> & Partial<Pick<FeedState, 'pre' | 'preDate'>>; phase: Phase }, nowMs: number): SessionBasis {
  const prev = isPrevSession(feed, nowMs)
  const sd = feed.state.sessionDate
  const closeLabel = sd ? `${fmtSessionDate(sd)} close` : 'prev close'
  if (!prev) return { prev, closeLabel, banner: null }
  const now = etParts(nowMs)
  const weekday = now.weekday >= 1 && now.weekday <= 5
  const close = sd ? `the ${fmtSessionDate(sd)} close` : null
  // Today's pre-market ticks are arriving (NPT-16): prices are live, the volume is still the previous session's.
  const live = feed.state.preDate === now.date && (feed.state.pre?.size ?? 0) > 0
  const banner = live
    ? `Pre-market. Prices are live pre-market; ${close ? `volume values are ${close}` : 'no volume values yet'} (scored from 9:45 AM ET).`
    : (weekday && now.minute < OPEN_MIN) || feed.phase === 'premarket'
    ? `Pre-market. Volume is scored from 9:45 AM ET; ${close ? `values shown are ${close}.` : 'no volume values yet.'}`
    : `Market closed today. ${close ? `Volume values shown are ${close}.` : 'No volume values.'}`
  return { prev, closeLabel, banner }
}
