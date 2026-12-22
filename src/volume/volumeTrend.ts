// Volume trend arrow (Volume page rows and detail box). Pure, no React.
//
// The cumulative ratio says how far ahead of normal the day is, not where it is heading: a stock that burst at 10:00
// and then went quiet keeps a high ratio all afternoon. The arrow compares the recent pace (volume vs normal over the
// last TREND_SPAN_MIN minutes, recentRatio.ts) with normal and with the ratio so far:
//
//   ↑ accelerating  recent pace >= 1.2x normal and above the ratio so far (by 15%): volume is building
//   ↗ sustained     recent pace >= 1.2x normal: still running ahead of normal
//   → normal        recent pace 0.8x..1.2x: trading at a normal pace; the day's lead over normal holds, not grows
//   ↘ fading        recent pace 0.4x..0.8x: slower than normal; the ratio so far is falling
//   ↓ stalled       recent pace below 0.4x: little trading lately (e.g. after an early burst)
//
// Thin names are not left out (an early burst that went quiet matters most there): any normal volume in the window
// gives an arrow, and under MIN_NORMAL_SHARES the explanation says the reading is noisy.

import type { CurvePoint } from './volumeModel'
import { fmtRatio } from './volumeModel'
import { recentRatio, type RecentRatio } from './heatmap3/recentRatio'
import { MIN_NORMAL_SHARES } from './heatmap3/newsVolume'
import { CLOSE_MIN, etParts } from '../../amplify/functions/volume-ingest/volumeCore'

export const TREND_SPAN_MIN = 30
export const TREND_HOT = 1.2
export const TREND_NORMAL_LOW = 0.8
export const TREND_STALL = 0.4
/** Accelerating: recent pace above the ratio so far by at least this factor. */
export const TREND_ACCEL_FACTOR = 1.15

export type Trend = 'accelerating' | 'sustained' | 'normal' | 'fading' | 'stalled'

export const TREND_ARROW: Record<Trend, string> = {
  accelerating: '↑', sustained: '↗', normal: '→', fading: '↘', stalled: '↓',
}
export const TREND_NAME: Record<Trend, string> = {
  accelerating: 'Accelerating', sustained: 'Sustained', normal: 'Normal pace', fading: 'Fading', stalled: 'Stalled',
}

export interface VolumeTrend {
  trend: Trend | null
  /** Volume vs normal over the last TREND_SPAN_MIN minutes (null: n/a). */
  recent: number | null
  /** One sentence for the tooltip and the detail box. */
  text: string
  /** Under MIN_NORMAL_SHARES normal shares in the window: a noisy reading. */
  noisy: boolean
  reason: RecentRatio['reason']
}

export function classifyTrend(recent: number, soFar: number | null): Trend {
  if (recent < TREND_STALL) return 'stalled'
  if (recent < TREND_NORMAL_LOW) return 'fading'
  if (recent < TREND_HOT) return 'normal'
  return soFar !== null && recent > soFar * TREND_ACCEL_FACTOR ? 'accelerating' : 'sustained'
}

const WHY_NA: Record<NonNullable<RecentRatio['reason']>, string> = {
  prevSession: 'before the open',
  early: 'from about 10:15 AM ET',
  fewPoints: 'not enough recent data',
  thin: 'no normal volume in the window',
}

/**
 * @param soFar the ratio the row shows (since the open, or since the chosen start time)
 * @param nowMinute minutes since 00:00 ET (heatmap3 sessionMinute: 16:00 after the session)
 * @param prev the stored values are the previous session's
 */
export function volumeTrend(points: readonly CurvePoint[], nowMinute: number, prev: boolean, soFar: number | null): VolumeTrend {
  const r = recentRatio(points, nowMinute, prev, TREND_SPAN_MIN, 1)
  if (r.ratio === null) {
    return { trend: null, recent: null, reason: r.reason, noisy: false, text: `Volume trend n/a (${WHY_NA[r.reason ?? 'fewPoints']}).` }
  }
  const noisy = (r.normal ?? 0) < MIN_NORMAL_SHARES
  const trend = classifyTrend(r.ratio, soFar)
  const pace = `last ${TREND_SPAN_MIN} min at ${fmtRatio(r.ratio)} normal`
  const ahead = soFar !== null && soFar > 1
  const sentence =
    trend === 'accelerating' ? `Accelerating: ${pace}, above its ${fmtRatio(soFar)} so far. Volume is building.`
    : trend === 'sustained' ? `Sustained: ${pace}. Still running ahead of normal.`
    : trend === 'normal' ? `Normal pace: ${pace}.${ahead ? ' The lead over normal is holding, not growing.' : ''}`
    : trend === 'fading' ? `Fading: ${pace}. Slower than normal${ahead ? '; the lead over normal is shrinking' : ''}.`
    : `Stalled: ${pace}. Little trading lately${ahead ? '; the earlier surge is not continuing' : ''}.`
  const text = noisy ? `${sentence} Small baseline: noisy.` : sentence
  return { trend, recent: r.ratio, reason: null, noisy, text }
}

/** Minutes since 00:00 ET for the window's end: now, or 16:00 once the session's date has passed. */
export function trendMinute(sessionDate: string | null, nowMs: number): number {
  const now = etParts(nowMs)
  return sessionDate !== null && now.date > sessionDate ? CLOSE_MIN : now.minute
}
