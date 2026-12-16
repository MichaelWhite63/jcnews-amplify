// Watchlist Heatmap II: the stock's last price on each news box, in place of the High / Medium story count
// (docs/volume/HEATMAP_II_DESIGN.md, "Price on the boxes"). Pure, no React.
//
// The box size already says how many stories there are, so the count is gone from Heatmap II; the price takes its
// slot (same height, same font size rule) in the box's largest section, once per box. Heatmap I keeps its counts.
//
// Source: the price of the ticker's newest cumVolume event in the App-level volume feed (state.latest): about once a
// minute for watchlist names that tick, or the last cross / update / clear for other names. Names with no volume
// record have no price anywhere in the client: they show a dash.

import type { HeatmapSectionGeom } from '../WatchlistHeatmap'
import { fitHeadline, HL_GAP, HL_LINE, HL_PAD_X, HL_PAD_Y } from '../heatmapHeadlineFit'
import { etParts } from '../../amplify/functions/volume-ingest/volumeCore'
import { normTicker, type FeedState, type Phase } from './volumeModel'
import { boxDayChange, fitAroundPill, type BoxDayChange } from './boxDayChange'
import { fmtEtClock, preMarketPriceFor } from './preMarketPrice'

/** Shown when no price is known or it cannot fit: never "0" or "$0.00". */
export const PRICE_DASH = '–'

const USD = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true })

/** A usable price: a finite number > 0. */
export const isPrice = (p: unknown): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0

/** "$37.73", "$1,234.50"; null / undefined / 0 / negative / NaN: "–". */
export const fmtPrice = (p: number | null | undefined): string => (isPrice(p) ? `$${USD.format(p)}` : PRICE_DASH)

/**
 * live: today's price, shown normally (also after today's close). prevClose: from an earlier session (before the
 * open, or a weekend / offline day showing the last trading day): dimmed, labelled "prev close". stale: today's
 * price while the feed is delayed: dimmed, no label. none: no price known: a dash. preMarket: today's pre-market (or
 * 09:30-09:44) trade before volume scoring starts (preMarketPrice.ts): shown normally, labelled "pre-mkt 7:34".
 */
export type PriceKind = 'live' | 'prevClose' | 'stale' | 'none' | 'preMarket'
export interface BoxPrice {
  text: string
  kind: PriceKind
  price: number | null
  /** The label above the price (prevClose / preMarket): "prev close", "pre-mkt 7:34". Default PREV_LABEL. */
  label?: string
  /** Full wording for the tooltip ("prev close · no pre-market trade yet", "pre-mkt 7:34 AM ET"). */
  long?: string
  /** preMarket: the trade time (aria-label). */
  atMs?: number | null
  /** prevClose: today's pre-market ticks are arriving but this name has no trade yet. */
  noTradeYet?: boolean
  /** preMarket: "live" from 09:30 to 09:44. */
  live?: boolean
}

/** Today's date in New York, YYYY-MM-DD. */
export const todayEt = (nowMs: number) => etParts(nowMs).date

/**
 * The price a box shows and how. Not gated on cumRatio (unlike the day change): a record with a price but no
 * usable ratio still has a price.
 *   - no record, or price not a finite number > 0: none;
 *   - the stored session is an earlier day than today (ET), or the phase is premarket: prevClose;
 *   - phase stale (feed delayed), offline or loading with today's data: stale;
 *   - otherwise (live, warm-up, closed today): live.
 */
export function priceFor(feed: { state: FeedState; phase: Phase }, ticker: string, today: string): BoxPrice {
  const p = feed.state.latest.get(normTicker(ticker))?.price
  if (!isPrice(p)) return { text: PRICE_DASH, kind: 'none', price: null }
  const text = fmtPrice(p)
  const sd = feed.state.sessionDate
  if ((sd !== null && sd < today) || feed.phase === 'premarket') return { text, kind: 'prevClose', price: p }
  if (feed.phase === 'stale' || feed.phase === 'offline' || feed.phase === 'loading') return { text, kind: 'stale', price: p }
  return { text, kind: 'live', price: p }
}

/**
 * The price every view shows (preMarketPrice.ts before the open, else priceFor): before the open, today's pre-market
 * price with its time, or the previous close (never yesterday's change shown as today's).
 */
export function boxPriceFor(feed: { state: FeedState; phase: Phase }, ticker: string, nowMs: number): BoxPrice {
  const q = preMarketPriceFor(feed, ticker, nowMs)
  if (!q) return priceFor(feed, ticker, todayEt(nowMs))
  if (!isPrice(q.price)) return { text: PRICE_DASH, kind: 'none', price: null }
  const text = fmtPrice(q.price)
  if (q.kind === 'pre') return { text, kind: 'preMarket', price: q.price, label: q.short, long: q.long, atMs: q.atMs, live: q.word === 'live' }
  return { text, kind: 'prevClose', price: q.price, label: PREV_LABEL, long: q.long, noTradeYet: q.noTradeYet }
}

/**
 * Words for the box's aria-label: "Price $123.45." / "Previous close $123.45." / "Price $123.45, delayed." /
 * "Pre-market price $121.24 at 7:34 AM ET." / "Previous close $119.22, no pre-market trade yet." / ''.
 */
export function priceSentence(p: BoxPrice): string {
  if (p.kind === 'none') return ''
  if (p.kind === 'preMarket') return `${p.live ? 'Live price' : 'Pre-market price'} ${p.text}${p.atMs != null ? ` at ${fmtEtClock(p.atMs)} ET` : ''}.`
  if (p.kind === 'prevClose') return `Previous close ${p.text}${p.noTradeYet ? ', no pre-market trade yet' : ''}.`
  return p.kind === 'stale' ? `Price ${p.text}, delayed.` : `Price ${p.text}.`
}

// ── Layout ───────────────────────────────────────────────────────────────────

/** Estimated advance per character of the bold price, em: "$" and tabular digits, and the narrower "," and ".". */
export const PRICE_CHAR_EM = 0.62
export const PRICE_PUNCT_EM = 0.32
/** Estimated width of a price text in em. */
export const priceEm = (text: string) => [...text].reduce((n, c) => n + (c === '.' || c === ',' ? PRICE_PUNCT_EM : PRICE_CHAR_EM), 0)
/** Below this font the price is not drawn (dash instead), px. */
export const PRICE_MIN_FONT = 12
/** The label above the price ("prev close", or "pre-mkt 7:34" from BoxPrice.label): text, font (px), line height (em), estimated advance per character (em), gap above the price (px). */
export const PREV_LABEL = 'prev close'
export const LABEL_FONT = 10
export const LABEL_LINE = 1.1
export const LABEL_CHAR_EM = 0.62
export const LABEL_GAP = 1
/** Height the label adds above the price slot, px. */
export const LABEL_ROOM = Math.ceil(LABEL_FONT * LABEL_LINE) + LABEL_GAP
/** Clear space kept between the price (or label) and the ticker badge, px (as fitHeadline). */
export const BADGE_GAP = 2

export type Level = 'High' | 'Medium'
export type Sections = Partial<Record<Level, HeatmapSectionGeom>>

/**
 * The sections the price may go in, in order: the largest; on a tie (same story count, so the same size) High, then
 * Medium. The caller takes the first where the price fits (so a tie only goes to Medium when the price fits there but
 * not in High, e.g. a tall box whose High half is under the ticker badge). [] when the box has no section.
 */
export function priceLevels(secs: Sections): Level[] {
  const area = (g?: HeatmapSectionGeom) => (g ? g.w * g.h : -1)
  const hi = area(secs.High), md = area(secs.Medium)
  if (hi < 0 && md < 0) return []
  if (Math.abs(hi - md) < 1e-6) return ['High', 'Medium']
  return [hi > md ? 'High' : 'Medium']
}

/** The price carries a label above it (a previous close or a pre-market trade). */
export const hasLabel = (p: BoxPrice) => p.kind === 'prevClose' || p.kind === 'preMarket'
/** The label's text: "prev close" or "pre-mkt 7:34" (it falls back to the tooltip when it does not fit). */
export const priceLabel = (p: BoxPrice) => p.label ?? PREV_LABEL
/** The price's tooltip when it says more than the label ("$119.22 prev close · no pre-market trade yet", "$121.24 pre-mkt 7:34 AM ET"); else none. */
export const priceTitle = (p: BoxPrice): string | undefined =>
  (p.long && p.long !== priceLabel(p) ? `${p.text} ${p.long}` : undefined)

export interface PriceLayout {
  /** What is drawn: the price, or the dash when it does not fit. */
  text: string
  /** Font size, px (nSize unless shrunk to fit). The slot is always nSize tall (line height), as the count's was. */
  font: number
  /** The slot height (= the section's nSize). */
  slot: number
  /** Draw the "prev close" label above the price. */
  label: boolean
  /** Estimated rectangles in box coordinates (tests), the label's null when not drawn. */
  rect: { x: number; y: number; w: number; h: number }
  labelRect: { x: number; y: number; w: number; h: number } | null
}

/**
 * How the price is drawn in its section.
 *   plain: the section's geometry (WatchlistHeatmap geomOf); fit: the geometry the headline fitting uses (shrunk
 *   around a day-change pill, same centre); hasHeadline: the section has a headline to draw.
 * Width: centred like the count (shifted left with the section's text when there is a gauge), inside the side padding
 * and left of the gauge's room; the font shrinks to fit, and below PRICE_MIN_FONT the dash is drawn instead. With no
 * headline the price sits alone in the middle of the section and also keeps clear of the ticker badge (with a
 * headline, fitHeadline has already moved the block below the badge).
 * The label (prevClose only) goes above the price block, outside the space the headline fitting counts, so it never
 * changes the headline; it is dropped when it would leave the (fitted) section's padding, touch the badge or not fit
 * the width.
 */
export function layoutPrice(plain: HeatmapSectionGeom, fit: HeatmapSectionGeom, hasHeadline: boolean, p: BoxPrice): PriceLayout {
  const slot = plain.nSize
  const centre = plain.x + plain.w / 2 - plain.shift
  const left = plain.x + HL_PAD_X
  const right = Math.min(plain.x + plain.w - HL_PAD_X, plain.gaugeLeft)
  let half = Math.min(centre - left, right - centre)
  const mid = plain.y + plain.h / 2
  const hl = hasHeadline ? fitHeadline(fit) : null
  const blockH = slot + (hl ? HL_GAP + hl.lines * hl.fontSize * HL_LINE : 0)
  const blockTop = mid - blockH / 2
  const b = plain.badge
  const underBadge = (top: number) => b !== null && top < b.bottom + BADGE_GAP
  // Alone in the section and level with the badge: only the room right of the badge counts.
  if (!hl && underBadge(blockTop)) half = Math.min(half, centre - (b!.right + BADGE_GAP))

  let text = p.text
  let font = slot
  if (p.kind !== 'none' && priceEm(text) * font > 2 * half) {
    font = Math.floor((2 * half) / priceEm(text))
    if (font < PRICE_MIN_FONT) { text = PRICE_DASH; font = slot }
  }
  const pw = priceEm(text) * font
  const rect = { x: centre - pw / 2, y: blockTop, w: pw, h: slot }

  let labelRect: PriceLayout['labelRect'] = null
  if (hasLabel(p) && text !== PRICE_DASH) {
    const lw = LABEL_CHAR_EM * LABEL_FONT * priceLabel(p).length
    const lh = LABEL_ROOM - LABEL_GAP
    const top = blockTop - LABEL_ROOM
    const lx = centre - lw / 2
    const inWidth = lw <= 2 * Math.min(centre - left, right - centre)
    const inHeight = top >= Math.max(plain.y, fit.y) + HL_PAD_Y
    const clearOfBadge = !(b !== null && lx < b.right + BADGE_GAP && top < b.bottom + BADGE_GAP)
    if (inWidth && inHeight && clearOfBadge) labelRect = { x: lx, y: top, w: lw, h: lh }
  }
  return { text, font, slot, label: labelRect !== null, rect, labelRect }
}

export interface BoxPlan {
  /** Where the day change goes (boxDayChange.ts), with the price's label room taken into account. */
  day: BoxDayChange
  /** Section geometry for the headline fitting (around the pill when there is one). */
  fit: Sections
  /** The section that draws the price (null: the box has no section). */
  level: Level | null
  /** How the price is drawn there (null with level). */
  layout: PriceLayout | null
}

/**
 * One box's day change and price together (WatchlistHeatmapII's stripe.box): the pill is placed clear of the price's
 * slot and, for a previous close, of the label room above it in every section the price may use; then the price is
 * laid out in the first candidate section (priceLevels) where it fits, around the pill.
 */
export function planBox(a: { boxW: number; boxH: number; tickerLen: number; pct: number | null; reserve: number; secs: Sections; price: BoxPrice }): BoxPlan {
  const { secs, price } = a
  const levels = priceLevels(secs)
  const above = hasLabel(price) ? Object.fromEntries(levels.map(l => [l, LABEL_ROOM])) : {}
  const day = boxDayChange({ boxW: a.boxW, boxH: a.boxH, tickerLen: a.tickerLen, pct: a.pct, reserve: a.reserve, secs, above })
  const fit = day.where === 'pill' ? fitAroundPill(secs, day.rect) : secs
  const lay = (l: Level) => layoutPrice(secs[l]!, fit[l]!, true, price)
  const level = levels.find(l => lay(l).text !== PRICE_DASH) ?? levels[0] ?? null
  return { day, fit, level, layout: level ? lay(level) : null }
}

/** The text and label colours of the price (WatchlistHeatmap's .viz-sec colours, kept at full opacity; a test checks contrast). */
export const PRICE_COLORS = {
  high: { bg: '#dc2626', text: '#ffffff' },
  mid: { bg: '#f59e0b', text: '#1c1206' },
} as const
