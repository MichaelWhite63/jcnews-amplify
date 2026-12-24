// Watchlist Heatmap III: the news-to-volume sequence (docs/volume/HEATMAP_III_DESIGN.md, item 1). Pure, no React.
//
// Per ticker: the lead headline (newest High story, else newest Medium), its age, and the volume added since that
// headline compared with the normal volume for the same stretch, from the 5-minute cumulative curve:
//
//   vol since headline = (cum(now) - cum(tStory)) / (normal(now) - normal(tStory))
//
// TIMING ONLY: the ratio says how much traded after the headline, never that the headline caused it.

import type { CurvePoint } from '../volumeModel'
import { fmtRatio, fmtTimeEtMs } from '../volumeModel'
import { CLOSE_MIN, etParts, OPEN_MIN } from '../../../amplify/functions/volume-ingest/volumeCore'

/** No ratio until this many minutes of curve after the story (two 5-minute points). */
export const NEWS_MIN_ELAPSED_MIN = 10
/**
 * No ratio when the normal volume for the stretch since the headline is below this many shares: the ratio of two
 * small numbers is noise. Half of THIN_BASE (20,000 normal shares by now, volumeModel.ts), because it applies to a
 * stretch of the day rather than the whole day so far. Also used by the last-15-minute ratio (recentRatio.ts).
 */
export const MIN_NORMAL_SHARES = 10_000

// ── Lead story and its age ───────────────────────────────────────────────────

export interface SessionStory { ms: number; level: NewsLevel; headline: string }

/**
 * Per ticker, the lead High / Medium story from today's ET calendar date (same YYYY-MM-DD in America/New_York as
 * nowMs), so a 7:00 AM pre-market or 9:03 AM story stays active for the whole trading day. The lead story is the newest
 * High story, else the newest Medium one. Stories more than a minute in the future (clock skew) are ignored.
 */
export function sessionStories(rows: readonly { ticker: string; level: 'High' | 'Medium' | 'Low'; ms: number; headline?: string }[], nowMs: number):
  Map<string, SessionStory> {
  const today = etParts(nowMs).date
  const byTicker = new Map<string, SessionStory[]>()
  for (const r of rows) {
    if (r.level === 'Low' || !Number.isFinite(r.ms) || r.ms - nowMs > 60000) continue
    if (etParts(r.ms).date !== today) continue
    const list = byTicker.get(r.ticker) ?? []
    list.push({ ms: r.ms, level: r.level, headline: r.headline ?? '' })
    byTicker.set(r.ticker, list)
  }
  const out = new Map<string, SessionStory>()
  for (const [t, list] of byTicker) {
    const lead = leadStory(list)
    if (lead) out.set(t, lead)
  }
  return out
}

export type NewsLevel = 'High' | 'Medium'
export interface LeadStory { level: NewsLevel; ms: number; headline: string }

/** The lead story: the newest High story, else the newest Medium one (null when there is neither). */
export function leadStory(stories: readonly LeadStory[]): LeadStory | null {
  const newest = (level: NewsLevel) => stories.filter(s => s.level === level && Number.isFinite(s.ms))
    .reduce<LeadStory | null>((a, s) => (a === null || s.ms > a.ms ? s : a), null)
  return newest('High') ?? newest('Medium')
}

/** A headline is "fresh" (bold age on the tile) for this long. */
export const FRESH_MS = 15 * 60000

/** "<1m", "12m", "1h 05m", "2d" (negative ages, i.e. clock skew, count as 0). */
export function fmtAge(ageMs: number): string {
  const m = Math.floor(Math.max(0, ageMs) / 60000)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h >= 24) return `${Math.floor(h / 24)}d`
  return `${h}h ${String(m % 60).padStart(2, '0')}m`
}

/** The clock time of a headline, "10:12 AM" (ET). */
export const fmtClock = (ms: number) => fmtTimeEtMs(ms)

// ── Curve values at a minute ─────────────────────────────────────────────────

type Key = 'cum' | 'base'

/**
 * The curve's value at a minute, interpolated linearly between points. Before the first point: when `fromOpen`, the
 * value rises linearly from 0 at 09:30 to the first point (approximate); otherwise the first point's value. After the
 * last point: the last point's value.
 */
export function curveAt(points: readonly CurvePoint[], minuteEt: number, key: Key, fromOpen = false): number | null {
  if (!points.length) return null
  const first = points[0]
  if (minuteEt <= first.m) {
    if (!fromOpen || minuteEt >= first.m || first.m <= OPEN_MIN) return first[key]
    const f = Math.max(0, minuteEt - OPEN_MIN) / (first.m - OPEN_MIN)
    return first[key] * f
  }
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (minuteEt <= b.m) return a[key] + ((b[key] - a[key]) * (minuteEt - a.m)) / (b.m - a.m || 1)
  }
  return points[points.length - 1][key]
}

// ── Volume since the headline ────────────────────────────────────────────────

/**
 * since: a ratio from the curve; approx: a ratio for a story between 09:30 and the first curve point (the curve is
 * taken as 0 at 09:30); preopen: a story before 09:30, so the day's cumulative ratio is the reaction; tooSoon: less
 * than NEWS_MIN_ELAPSED_MIN of curve after the story; noBaseline: no curve, no normal volume, or under
 * MIN_NORMAL_SHARES of it since the story; prevSession: before the open the values are the previous session's (no
 * ratio); afterClose: the story came after 16:00.
 */
export type NewsVolumeKind = 'since' | 'approx' | 'preopen' | 'tooSoon' | 'noBaseline' | 'prevSession' | 'afterClose'

export interface NewsVolume {
  kind: NewsVolumeKind
  ratio: number | null
  /** Full sentence for the tooltip, side panel and aria-label, e.g. "Vol 2.4x since 10:12 AM headline". */
  label: string
  /** Tile text, e.g. "vol 2.4x since" / "vol ≈2.4x since" / "vol 2.4x since open"; null when there is no ratio. */
  short: string | null
}

export interface NewsVolumeInput {
  /** The ticker's 5-minute curve for the stored session (cum and normal shares). */
  points: readonly CurvePoint[]
  storyMs: number
  /** The stored session's ET date (YYYY-MM-DD), null before any volume data. */
  sessionDate: string | null
  /** The day's cumulative ratio (for pre-open stories). */
  cumRatio: number | null
  /** The stored values are the previous session's (before the open, weekend, holiday): no ratio. */
  prev: boolean
}

const none = (kind: NewsVolumeKind, label: string): NewsVolume => ({ kind, ratio: null, label, short: null })

export function volSinceHeadline(a: NewsVolumeInput): NewsVolume {
  if (a.prev) return none('prevSession', 'Vol since headline: market not open yet')
  if (!a.sessionDate || !Number.isFinite(a.storyMs)) return none('noBaseline', 'Vol since headline: no baseline')
  const sp = etParts(a.storyMs)
  if (sp.date > a.sessionDate) return none('prevSession', 'Vol since headline: market not open yet')
  if (sp.date < a.sessionDate || sp.minute < OPEN_MIN) {
    const r = a.cumRatio
    if (r === null || !Number.isFinite(r) || r <= 0) return none('noBaseline', 'Vol since headline: no baseline')
    return { kind: 'preopen', ratio: r, label: `Vol ${fmtRatio(r)} since open (pre-open news)`, short: `vol ${fmtRatio(r)} since open` }
  }
  if (sp.minute >= CLOSE_MIN) return none('afterClose', 'Vol since headline: after the close')
  const pts = a.points
  if (!pts.length) return none('noBaseline', 'Vol since headline: no baseline')
  const last = pts[pts.length - 1]
  const t = sp.minute
  if (last.m - t < NEWS_MIN_ELAPSED_MIN) return none('tooSoon', 'Vol since headline: too soon')
  const approx = t < pts[0].m
  const c0 = curveAt(pts, t, 'cum', approx)!
  const n0 = curveAt(pts, t, 'base', approx)!
  const dN = last.base - n0
  if (!(dN >= MIN_NORMAL_SHARES)) return none('noBaseline', 'Vol since headline: no baseline')
  const ratio = Math.max(0, last.cum - c0) / dN
  const x = `${approx ? '≈' : ''}${fmtRatio(ratio)}`
  return {
    kind: approx ? 'approx' : 'since', ratio,
    label: `Vol ${x} since ${fmtClock(a.storyMs)} headline`,
    short: `vol ${x} since`,
  }
}

// ── Volume page: "News + Vol" from the stories the page already holds ────────

/** The Volume page's news window (same 120 minutes as the detector's newsPrior120m). */
export const NEWS_WINDOW_MS = 120 * 60000

/**
 * Per ticker, the newest High / Medium story shown in the last NEWS_WINDOW_MS (stories in the future by more than a
 * minute, i.e. clock skew, are ignored). `rows` are watchlist news rows (ticker, importance, shown time in ms).
 */
export function recentStories(rows: readonly { ticker: string; level: 'High' | 'Medium' | 'Low'; ms: number }[], nowMs: number):
  Map<string, { ms: number; level: NewsLevel }> {
  const out = new Map<string, { ms: number; level: NewsLevel }>()
  for (const r of rows) {
    if (r.level === 'Low' || !Number.isFinite(r.ms) || nowMs - r.ms > NEWS_WINDOW_MS || r.ms - nowMs > 60000) continue
    const prev = out.get(r.ticker)
    if (!prev || r.ms > prev.ms) out.set(r.ticker, { ms: r.ms, level: r.level })
  }
  return out
}
