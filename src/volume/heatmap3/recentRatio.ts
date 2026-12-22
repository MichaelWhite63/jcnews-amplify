// Watchlist Heatmap III: volume in the last 15 minutes vs normal (HEATMAP_III_DESIGN.md, item 4). Pure, no React.
//
// The cumulative ratio is blind to a late burst (a 10-minute burst at 14:00 barely moves a ratio counted since 09:30).
// The 5-minute curve carries cumulative shares (cum) and the normal cumulative shares (base) per point, so:
//
//   ratio15 = (cum(now) - cum(now - 15 min)) / (normal(now) - normal(now - 15 min))
//
// using the nearest curve points at or before each time (no interpolation).

import type { CurvePoint } from '../volumeModel'
import { fmtRatio } from '../volumeModel'
import { CLOSE_MIN } from '../../../amplify/functions/volume-ingest/volumeCore'
import { MIN_NORMAL_SHARES } from './newsVolume'

export const RECENT_SPAN_MIN = 15
/** At least this many curve points today. */
export const RECENT_MIN_POINTS = 4
/** Not before 10:00 ET (the first point is about 09:45). */
export const RECENT_FROM_MIN = 600
/** The tile tag "15m 6.1x" shows from this ratio, and only when above the cumulative ratio. */
export const RECENT_TAG_MIN = 3

export interface RecentRatio {
  ratio: number | null
  /** "Last 15 min 6.1x" / "Last 15 min n/a" (the span is `spanMin`). */
  label: string
  /** Normal shares in the window (null when not measured). */
  normal?: number | null
  /** Why there is no ratio (null when there is one). */
  reason: null | 'prevSession' | 'early' | 'fewPoints' | 'thin'
}

const at = (points: readonly CurvePoint[], m: number): CurvePoint | null => {
  let v: CurvePoint | null = null
  for (const p of points) { if (p.m <= m) v = p; else break }
  return v
}

/**
 * @param nowMinute minutes since 00:00 ET now (clamped to 16:00, so after the close it is the session's last 15 min)
 * @param prev the stored values are the previous session's (before the open): no ratio
 * @param spanMin window length (15 for the heatmap tag; the Volume page trend arrow uses 30)
 * @param minNormal fewest normal shares in the window for a ratio ('thin' below it)
 */
export function recentRatio(
  points: readonly CurvePoint[], nowMinute: number, prev: boolean, spanMin = RECENT_SPAN_MIN, minNormal = MIN_NORMAL_SHARES,
): RecentRatio {
  const na = (reason: RecentRatio['reason']): RecentRatio => ({ ratio: null, label: `Last ${spanMin} min n/a`, reason })
  if (prev) return na('prevSession')
  const now = Math.min(nowMinute, CLOSE_MIN)
  if (now < RECENT_FROM_MIN) return na('early')
  if (points.length < RECENT_MIN_POINTS) return na('fewPoints')
  const b = at(points, now), a = at(points, now - spanMin)
  if (!a || !b || b.m <= a.m) return na('fewPoints')
  const dN = b.base - a.base
  if (!(dN >= minNormal)) return na('thin')
  const ratio = Math.max(0, b.cum - a.cum) / dN
  return { ratio, label: `Last ${spanMin} min ${fmtRatio(ratio)}`, normal: dN, reason: null }
}

/** The small tile tag ("15m 6.1x"), or null: only for a burst at RECENT_TAG_MIN or more that is above the day's ratio. */
export function recentTag(r: RecentRatio, cumRatio: number | null): string | null {
  if (r.ratio === null || r.ratio < RECENT_TAG_MIN) return null
  if (cumRatio !== null && !(r.ratio > cumRatio)) return null
  return `15m ${fmtRatio(r.ratio)}`
}
