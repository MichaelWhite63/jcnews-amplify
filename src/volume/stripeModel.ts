// Watchlist Heatmap II: the volume stripe on each news box. Pure functions, no React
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

/** Stripe width in px: 5 / 8 / 10 by box width; 0 (no stripe) where the ticker label is dropped (<= 44 wide or <= 28 high). */
export function stripeWidth(boxW: number, boxH: number): number {
  if (!(boxW > 44 && boxH > 28)) return 0
  return boxW < 60 ? 5 : boxW <= 140 ? 8 : 10
}

/** The stripe sits inside the box's 2 px inset, so it is 4 px shorter than the box. */
export const stripeHeight = (boxH: number) => Math.max(0, boxH - 4)

export type TickKind = 'one' | 'flag' | 'minor'
export interface StripeTick { kind: TickKind; ratio: number; pos: number }

/** Below these stripe heights the flag-level / 2.0x ticks would merge with the 1.0x line, so they are hidden. */
export const FLAG_TICK_MIN_H = 60
export const MINOR_TICK_MIN_H = 80

/** Ticks for a name: 1.0x (always), its flag level, and 2.0x as a minor tick when the flag level is 1.2x. */
export function stripeTicks(threshold: number): StripeTick[] {
  const ticks: StripeTick[] = [{ kind: 'one', ratio: 1, pos: stripeFill(1)! }, { kind: 'flag', ratio: threshold, pos: stripeFill(threshold)! }]
  if (threshold === WATCH_ON) ticks.push({ kind: 'minor', ratio: 2, pos: stripeFill(2)! })
  return ticks
}

export const tickVisible = (kind: TickKind, stripeH: number): boolean =>
  kind === 'one' || (kind === 'flag' ? stripeH >= FLAG_TICK_MIN_H : stripeH >= MINOR_TICK_MIN_H)

// ── Colours (3.2), checked for >= 3:1 in src/volume/__tests__/stripeModel.test.ts ──
// Tier fills reuse the Volume page ramp (--vol-t1/t2/t3); tier 0 is a neutral slate. Never red or amber.
// stripe.css holds the same values (the test checks the two agree).

export const STRIPE_COLORS = {
  dark: {
    bg: '#0d0f14', track: '#262b3b', tickOnTrack: '#e2e8f0', tickOnFill: '#0d0f14',
    fill: { 0: '#94a3b8', 1: '#67e8f9', 2: '#06b6d4', 3: '#e879f9' } as Record<Tier, string>,
  },
  light: {
    bg: '#f4f5f9', track: '#e2e5ee', tickOnTrack: '#1f2937', tickOnFill: '#ffffff',
    fill: { 0: '#64748b', 1: '#0e7490', 2: '#155e75', 3: '#a21caf' } as Record<Tier, string>,
  },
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
    parts.push(`${TIER_NAME[tier]} (${capped ? `stripe full at ${STRIPE_MAX}x and above` : `${isWatch ? 'watchlist' : 'market'} flag ${fmtX(threshold)}`})`)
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
