// Watchlist Heatmap II: the volume gauge inside each news box. Pure functions, no React
// (docs/volume/HEATMAP_II_DESIGN.md sections 3 and 4).

import type { VolumeFeed } from './useVolumeFeed'
import { normTicker, thresholdFor, THIN_BASE, tierOf, TIER_NAME, WATCH_ON, type Phase, type Tier } from './volumeModel'

// ── Scale (3.1) ──────────────────────────────────────────────────────────────
//
// fill = clamp(0.5 + log2(ratio) / 4, 0, 1): log2, centred on 1.0x, from 0.25x (empty) to 4x (full).
//
// This is deliberately NOT barFraction() from volumeModel. That one is the Volume page's square-root scale to 6x,
// which puts 1.0x at 41%; the stripe must put 1.0x at exactly half (Michael's rule) and treat 2x and 0.5x as equally
// far from normal. Do not swap one for the other.

/** Top of the stripe: 4x or more is full. Michael may change the range: change this one constant. */
export const STRIPE_MAX = 4
/** Bottom of the stripe: 0.25x or less is empty. Kept at 1 / STRIPE_MAX so 1.0x stays at exactly half. */
export const STRIPE_MIN = 1 / STRIPE_MAX
/** Height in px of the lighter cap notch drawn when the ratio is above STRIPE_MAX. */
export const STRIPE_CAP = 3

/** Stripe fill 0..1 for a volume ratio; null when there is no usable ratio (never 0.5: half means "normal"). */
export function stripeFill(ratio: number | null | undefined): number | null {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return null
  const f = (Math.log2(ratio) - Math.log2(STRIPE_MIN)) / (Math.log2(STRIPE_MAX) - Math.log2(STRIPE_MIN))
  return Math.min(1, Math.max(0, f))
}

/** True above the top of the scale (the fill is capped and the cap notch is drawn). Exactly 4x is full, not capped. */
export const stripeCapped = (ratio: number | null | undefined): boolean =>
  ratio !== null && ratio !== undefined && Number.isFinite(ratio) && ratio > STRIPE_MAX

// ── Geometry (3.3) ───────────────────────────────────────────────────────────
//
// The gauge sits INSIDE the coloured news area, inset from the box edges, so the box's own colour shows on all four
// sides and the gaps between boxes look exactly like Watchlist Heatmap I. The news sections keep their full size;
// only the centred count/label is shifted left by the reserved width (stripe.css).

/** The heatmap's .viz-secs inset: the coloured area starts 2 px inside the box. */
export const BOX_PAD = 2
/** How far the bold 1.0x line extends beyond each side of the track. */
export const ONE_EXT = 4
/** Gap between the gauge (with its 1.0x line) and the centred news text. */
export const GAUGE_GAP = 4
/** Width of the ruler-label column to the left of the gauge ("4x"). */
export const LABEL_W = 18
/** Labels: "1x" from this box height, "2x" and "4x" too from LABEL_ALL_MIN_H; never on boxes narrower than LABEL_MIN_W. */
export const LABEL_ONE_MIN_H = 120
export const LABEL_ALL_MIN_H = 240
export const LABEL_MIN_W = 100

/** Gauge width in px: 8 / 10 / 14 by box width; 0 (no gauge) where the ticker label is dropped (<= 44 wide or <= 28 high). */
export function stripeWidth(boxW: number, boxH: number): number {
  if (!(boxW > 44 && boxH > 28)) return 0
  return boxW <= 80 ? 8 : boxW <= 140 ? 10 : 14
}

/** Inset of the gauge from the coloured area's right, top and bottom edges: 12 px on large boxes, down to 4 px. */
export const STRIPE_INSET_MAX = 12
export const stripeInset = (boxW: number, boxH: number) =>
  Math.max(4, Math.min(STRIPE_INSET_MAX, Math.round(Math.min(boxW, boxH) / 12)))

export interface GaugeGeom {
  /** Track width, px. 0 = no gauge on this box. */
  width: number
  /** Offsets of the track from the box's own edges, px (CSS right / top / bottom of the .vstripe element). */
  right: number
  top: number
  bottom: number
  /** Track height, px (ticks and labels are hidden on short tracks). */
  trackH: number
  /** Ruler labels drawn to the left of the gauge (ratios). */
  labels: number[]
  /** Room the gauge takes from the box's right edge, px: the centred news text is kept clear of it. */
  reserve: number
}

/** Same formula as the ticker badge in WatchlistHeatmap.tsx (font size), used to keep the gauge clear of the badge. */
export const badgeFont = (boxW: number, boxH: number) => Math.max(12, Math.min(28, Math.min(boxW, boxH) / 5))

/** Estimated ticker badge width (left 8 + padding 8+8 + bold caps ~0.7em each), px. */
export const badgeWidth = (boxW: number, boxH: number, tickerLen: number) => 8 + 16 + 0.7 * badgeFont(boxW, boxH) * tickerLen

/** Font size of the day change inside the badge: about half the ticker's, at least 11 px. */
export const badgePctFont = (boxW: number, boxH: number) => Math.max(11, Math.round(badgeFont(boxW, boxH) * 0.55))

/** Estimated extra badge width for the day change text ("▲ +2.4%"): its characters plus the gap before it, px. */
export const badgePctWidth = (boxW: number, boxH: number, text: string) =>
  0.62 * badgePctFont(boxW, boxH) * text.length + 0.35 * badgeFont(boxW, boxH)

/**
 * Where the gauge goes in a box. tickerLen is the length of the badge text: on a box too narrow for badge and gauge
 * side by side, the gauge starts below the badge (when that still leaves a usable track).
 */
export function gaugeGeom(boxW: number, boxH: number, tickerLen = 0, badgeExtra = 0): GaugeGeom {
  const width = stripeWidth(boxW, boxH)
  if (width === 0) return { width: 0, right: 0, top: 0, bottom: 0, trackH: 0, labels: [], reserve: 0 }
  const inset = stripeInset(boxW, boxH)
  const right = BOX_PAD + inset
  const bottom = BOX_PAD + inset
  let top = BOX_PAD + inset
  if (tickerLen > 0) {
    const f = badgeFont(boxW, boxH)
    const badgeRight = 8 + 16 + 0.7 * f * tickerLen + badgeExtra // left 8 + padding 8+8 + bold caps ~0.7em each (+ day change)
    const badgeBottom = 8 + 1.25 * f + 4
    const gaugeLeft = boxW - right - width - ONE_EXT
    const below = Math.ceil(badgeBottom + 4)
    if (badgeRight + 4 > gaugeLeft && boxH - below - bottom >= 24) top = Math.max(top, below)
  }
  const trackH = Math.max(0, boxH - top - bottom)
  const labels = boxW < LABEL_MIN_W ? []
    : boxH >= LABEL_ALL_MIN_H && trackH >= 150 ? [1, 2, 4]
      : boxH >= LABEL_ONE_MIN_H && trackH >= 60 ? [1]
        : []
  const reserve = right + width + ONE_EXT + GAUGE_GAP + (labels.length ? LABEL_W : 0)
  return { width, right, top, bottom, trackH, labels, reserve }
}

/** Track height for a box when the gauge is not moved below the badge. */
export const stripeHeight = (boxW: number, boxH: number) => gaugeGeom(boxW, boxH).trackH

/**
 * The ruler: 'one' = the bold 1.0x reference line (extends past the track); 'minor' = thin lines at 0.5x and 2x across
 * the track only (4x is the top of the track); 'flag' = the name's flag level, a small notch on the track's left edge.
 */
export type TickKind = 'one' | 'flag' | 'minor'
export interface StripeTick { kind: TickKind; ratio: number; pos: number }

/** Below these track heights the 0.5x/2x lines and the flag notch would crowd the 1.0x line, so they are hidden. */
export const MINOR_TICK_MIN_H = 40
export const FLAG_TICK_MIN_H = 90

/** Ruler for a name: 1.0x (always), 0.5x and 2x, and its flag level (1.2x on the watchlist, 2.0x off it). */
export function stripeTicks(threshold: number): StripeTick[] {
  const at = (kind: TickKind, ratio: number): StripeTick => ({ kind, ratio, pos: stripeFill(ratio)! })
  return [at('one', 1), at('minor', 0.5), at('minor', 2), at('flag', threshold)]
}

export const tickVisible = (kind: TickKind, trackH: number): boolean =>
  kind === 'one' || (kind === 'flag' ? trackH >= FLAG_TICK_MIN_H : trackH >= MINOR_TICK_MIN_H)

/** Ruler label text for a ratio ("1x", "2x", "4x"). */
export const rulerLabel = (r: number) => `${r}x`

// ── Colours (3.2), checked for >= 3:1 in src/volume/__tests__/stripeModel.test.ts ──
// The gauge is a dark instrument in both themes: it always sits on the news red / amber (which do not change with
// the theme), so a light track would vanish on amber. Tier fills are the Volume page's dark-theme ramp (tier 0 slate).
// Never red or amber. stripe.css holds the same values (the test checks the two agree).

export const NEWS_COLORS = { high: '#dc2626', mid: '#f59e0b' } as const

export const STRIPE_COLORS = {
  track: '#151923', outline: '#e2e8f0', hatch: '#3a4152',
  tickOnTrack: '#e2e8f0', tickOnFill: '#0d0f14',
  one: '#ffffff', halo: '#0d0f14',
  fill: { 0: '#94a3b8', 1: '#67e8f9', 2: '#06b6d4', 3: '#e879f9' } as Record<Tier, string>,
} as const

// ── Per-ticker state (3.2, 3.4, 4) ───────────────────────────────────────────

export type StripeState = 'ok' | 'nodata' | 'warmup' | 'stale' | 'closed' | 'offline'

/**
 * A watchlist name ticks about once a minute; an event this much older than the feed's latest poll (status.asOf)
 * while the feed is live = this name is delayed. Measured against the feed's own clock, not the browser's, so a
 * replay or a simulated time does not fade every stripe (whole-feed delay is phase 'stale', from browser receipt).
 */
export const STRIPE_STALE_MS = 150_000

export interface StripeInfo {
  state: StripeState
  /** 0..1, or null when nothing is drawn (no data, warm-up, offline). */
  fill: number | null
  tier: Tier
  capped: boolean
  ratio: number | null
  /** Baseline below THIN_BASE shares: the ratio is noisy (dashed outline). */
  thin: boolean
  /** detectedAt of the newest event for this name (ms), null without one. */
  asOfMs: number | null
  /** Flag level that applies: 1.2 on the viewer's watchlist, 2.0 otherwise. */
  threshold: number
  isWatch: boolean
  firstCrossed: { at12: number | null; at2: number | null; at5: number | null }
  ticks: StripeTick[]
  /** Sentence appended to the box's aria-label and title. */
  label: string
  /** The stripe's own title (the same volume sentence). */
  tooltip: string
}

/** The part of VolumeFeed the stripe reads. */
export type StripeFeed = Pick<VolumeFeed, 'state' | 'watch' | 'phase'>

const fmtX = (r: number) => `${r.toFixed(1)}x`
const fmtEt = (ms: number) =>
  `${new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} ET`
const msOf = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : null
}
const minsAgo = (ms: number, nowMs: number) => {
  const m = Math.max(0, Math.round((nowMs - ms) / 60000))
  return m < 1 ? 'just now' : `${m} min ago`
}
const shortTicker = (t: string) => t.replace(/ US$/, '')

/** Feed phases where nothing is scored yet today. */
const WARMING: Phase[] = ['premarket', 'warmup']

/**
 * Everything the stripe and the box's label need for one ticker. Reads only cumRatio, detectedAt,
 * firstCrossedAt12/2/5 and baseCumVol of the newest cumVolume event (never pctChange / dayChangePct).
 * Thresholds come from the viewer's own watchlist (feed.watch), not the event's onWatchlist.
 */
export function stripeInfo(feed: StripeFeed, ticker: string, nowMs: number): StripeInfo {
  const t = normTicker(ticker)
  const isWatch = feed.watch.has(t)
  const threshold = thresholdFor(isWatch).on
  const alert = feed.state.latest.get(t)
  const rawRatio = alert?.cumRatio ?? null
  const ratio = rawRatio !== null && Number.isFinite(rawRatio) && rawRatio > 0 ? rawRatio : null
  const asOfMs = msOf(alert?.detectedAt)
  const firstCrossed = { at12: msOf(alert?.firstCrossedAt12), at2: msOf(alert?.firstCrossedAt2), at5: msOf(alert?.firstCrossedAt5) }
  const thin = ratio !== null && alert?.baseCumVol != null && alert.baseCumVol < THIN_BASE
  const ticks = stripeTicks(threshold)
  const blank = (state: StripeState, label: string): StripeInfo => ({
    state, fill: null, tier: 0, capped: false, ratio: null, thin: false, asOfMs, threshold, isWatch, firstCrossed, ticks,
    label, tooltip: label,
  })

  if (feed.phase === 'loading') return blank('offline', 'Volume feed connecting.')
  if (feed.phase === 'offline') return blank('offline', 'Volume feed not connected.')
  if (WARMING.includes(feed.phase)) return blank('warmup', 'Volume is scored from 9:45 AM ET.')
  if (ratio === null) {
    if (!isWatch) return blank('nodata', `Not tracked: below ${fmtX(threshold)} or not on the volume watchlist.`)
    return blank('nodata', feed.phase === 'closed' ? `No volume data for ${shortTicker(t)} today.` : `No volume data yet for ${shortTicker(t)}.`)
  }

  const feedAsOf = msOf(feed.state.status?.asOf) ?? nowMs
  const state: StripeState = feed.phase === 'closed' ? 'closed'
    : feed.phase === 'stale' || (asOfMs !== null && feedAsOf - asOfMs > STRIPE_STALE_MS) ? 'stale'
      : 'ok'
  // "(3 min ago)": against the browser clock when the whole feed is delayed, else against the feed's latest poll.
  const agoRef = feed.phase === 'stale' ? nowMs : feedAsOf
  const tier = tierOf(ratio)
  const capped = stripeCapped(ratio)

  const parts = [`Volume ${fmtX(ratio)} normal`]
  if (ratio >= threshold) {
    parts.push(`${TIER_NAME[tier]} (${capped ? `gauge full at ${STRIPE_MAX}x and above` : `${isWatch ? 'watchlist' : 'market'} flag ${fmtX(threshold)}`})`)
    const crossed = threshold === WATCH_ON ? firstCrossed.at12 : firstCrossed.at2
    if (crossed !== null) parts.push(`first at or above ${fmtX(threshold)} at ${fmtEt(crossed)}`)
    if (state === 'ok' && asOfMs !== null) parts.push(`as of ${fmtEt(asOfMs)}`)
  }
  if (state === 'stale') parts.push(asOfMs !== null ? `as of ${fmtEt(asOfMs)} (${minsAgo(asOfMs, agoRef)})` : 'delayed')
  if (state === 'closed') parts.push(asOfMs !== null ? `final as of ${fmtEt(asOfMs)}` : 'final')
  let label = `${parts.join(', ')}.`
  if (thin) label += ' Thin baseline, ratio is noisy.'

  return { state, fill: stripeFill(ratio), tier, capped, ratio, thin, asOfMs, threshold, isWatch, firstCrossed, ticks, label, tooltip: label }
}

// ── Legend / status line (section 2) ─────────────────────────────────────────

export function feedStatusLine(feed: StripeFeed & { error?: string | null }, nowMs: number): string {
  const last = feed.state.lastUpdateMs
  switch (feed.phase) {
    case 'live': return last ? `Volume: live, updated ${fmtEt(Math.min(last, nowMs))}` : 'Volume: live'
    case 'warmup': case 'premarket': return 'Volume: warming up (scored from 9:45 AM ET)'
    case 'closed': return 'Volume: market closed, final ratios'
    case 'stale': return last ? `Volume: delayed, last update ${fmtEt(last)}` : 'Volume: delayed'
    case 'loading': return 'Volume: connecting…'
    default: return 'Volume feed not connected'
  }
}
