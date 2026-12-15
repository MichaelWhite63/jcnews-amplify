// Watchlist Heatmap II: where a news box shows the day's price change (docs/volume/HEATMAP_II_DESIGN.md, "Day price
// change on the boxes"). Pure, no React.
//
// One change per box: in the ticker badge when it fits there (heatmapBadge.ts badgePct, unchanged), otherwise in a
// small dark pill in the box's bottom-left corner, or just under the badge when the corner is taken, otherwise (box
// too small, or the pill would touch the badge, the gauge's room or a section's count) nowhere. Unknown change:
// nothing at all (no dash, no "0.0%").

import type { HeatmapSectionGeom } from '../WatchlistHeatmap'
import { badgeBottom, badgePct, badgePctFont, dayChangeBadgeText, fmtDayChange } from '../heatmapBadge'

/** Direction of a day change after rounding to one decimal (so "0.0%" is flat), as the arrow shows it. */
export type DayChangeDir = 'up' | 'down' | 'flat'
export function dayChangeDir(pct: number): DayChangeDir {
  const { arrow } = fmtDayChange(pct)
  return arrow === '▲' ? 'up' : arrow === '▼' ? 'down' : 'flat'
}
/** The colour class for the change text (pill, badge and tile): vdc-up / vdc-down / vdc-flat (dayChange.css). */
export const dayChangeClass = (pct: number) => `vdc-${dayChangeDir(pct)}`

/**
 * Text colours (dayChange.css; a test checks they agree and checks WCAG contrast). On the boxes the text sits on the
 * dark badge / pill background, PILL_BG at PILL_ALPHA over the red or amber fill, in both themes. On the tiles it sits
 * on the theme's tile background, so light mode uses darker shades.
 */
export const DAY_CHANGE_COLORS = {
  pillBg: '#0d0f14',
  pillAlpha: 0.78,
  box: { up: '#86efac', down: '#fca5a5', flat: '#f0f2f8' },
  tileDark: { up: '#86efac', down: '#fca5a5', flat: '#f0f2f8', bg: '#13161e', hover: '#181b25' },
  tileLight: { up: '#166534', down: '#b91c1c', flat: '#111827', bg: '#eceef4', hover: '#ffffff' },
} as const

// ── The pill ─────────────────────────────────────────────────────────────────

/** Pill offset from the box's left and bottom edges, px (the badge is 8 px from the top-left too). */
export const PILL_INSET = 8
/** Pill padding (dayChange.css .vdc-pill), px. */
export const PILL_PAD_X = 6
export const PILL_PAD_Y = 2
/** Pill line height, em (dayChange.css). */
export const PILL_LINE = 1.25
/** Pill font, px: the badge's change font, kept within 12..13 (it stands alone, so at least 12; at most 13 so it
 *  fits left of the gauge on mid-size boxes). */
export const PILL_MIN_FONT = 12
export const PILL_MAX_FONT = 13
/** Estimated advance per character, em (bold digits, sign, arrow, %): the estimate heatmapBadge.ts uses, rounded up. */
export const PILL_CHAR_EM = 0.62
/** Clear space between the pill and the badge, the gauge's room and a section's count, px. */
export const PILL_GAP = 4
/** Boxes this narrow or short have no ticker badge, so never a pill (WatchlistHeatmap: badge when w > 44 and h > 28). */
export const BADGE_MIN_W = 44
export const BADGE_MIN_H = 28
/** Boxes with min(w, h) below this draw no count or headline (WatchlistHeatmap "small"). */
export const SMALL_BOX = 70

export interface Rect { x: number; y: number; w: number; h: number }

export const pillFont = (boxW: number, boxH: number) =>
  Math.min(PILL_MAX_FONT, Math.max(PILL_MIN_FONT, badgePctFont(boxW, boxH)))

/** Where the pill goes: 'corner' = bottom-left (tried first), 'under' = left, PILL_GAP below the ticker badge. */
export type PillSpot = 'corner' | 'under'

/** The pill's rectangle in box coordinates, from the estimated text width. */
export function pillRect(boxW: number, boxH: number, text: string, spot: PillSpot = 'corner'): Rect {
  const f = pillFont(boxW, boxH)
  const w = Math.ceil(2 * PILL_PAD_X + PILL_CHAR_EM * f * text.length)
  const h = Math.ceil(PILL_LINE * f + 2 * PILL_PAD_Y)
  const y = spot === 'corner' ? boxH - PILL_INSET - h : Math.ceil(badgeBottom(boxW, boxH) + PILL_GAP)
  return { x: PILL_INSET, y, w, h }
}

const overlapsX = (a: { x: number; w: number }, b: { x: number; w: number }) => a.x < b.x + b.w && b.x < a.x + a.w

export type Sections = Partial<Record<'High' | 'Medium', HeatmapSectionGeom>>

export interface BoxDayChangeIn {
  boxW: number
  boxH: number
  /** Length of the displayed ticker (badge width). */
  tickerLen: number
  /** dayChangeFor(feed, ticker): the same value the badge uses (null = unknown). */
  pct: number | null
  /** Room the gauge takes from the box's right edge (HeatmapStripe.width), 0 = no gauge. */
  reserve: number
  /** Plain geometry of the box's drawn sections (WatchlistHeatmap geomOf). */
  secs: Sections
  /**
   * px the price adds above the count's slot, per section (boxPrice.ts: the "prev close" label). The price uses the
   * count's slot (centred, nSize tall), so absent / 0 is exactly the count check.
   */
  above?: Partial<Record<'High' | 'Medium', number>>
}

export type BoxDayChange =
  | { where: 'none'; why: 'nodata' | 'nobadge' | 'noroom' }
  | { where: 'badge'; text: string }
  | { where: 'pill'; text: string; font: number; rect: Rect; spot: PillSpot }

/**
 * Where a box shows its day change.
 *   1. pct null: nowhere ('nodata').
 *   2. Box w <= 44 or h <= 28 (no ticker badge): nowhere ('nobadge').
 *   3. The badge has room (badgePct with the same right limit WatchlistHeatmap uses): in the badge.
 *   4. Otherwise the pill, in the first spot where all of these hold: bottom-left corner, then just under the badge
 *      (none: nowhere, 'noroom'):
 *      - it stays inside the box (PILL_INSET from the bottom) and its top is at least PILL_GAP below the badge;
 *      - its right edge is at least PILL_GAP left of the gauge's room (or of the box's right inset when no gauge);
 *      - on boxes that draw counts (min(w, h) >= 70): every section it overlaps horizontally has its centred count
 *        (section mid +- nSize / 2, where the count sits when no headline fits; in Heatmap II the price, in the same
 *        slot, plus `above` for its label) at least PILL_GAP clear of it.
 *        Headlines are kept clear by fitAroundPill (a headline moves the count towards the centre, never past it).
 */
export function boxDayChange({ boxW: w, boxH: h, tickerLen, pct, reserve, secs, above = {} }: BoxDayChangeIn): BoxDayChange {
  if (pct === null) return { where: 'none', why: 'nodata' }
  if (!(w > BADGE_MIN_W && h > BADGE_MIN_H)) return { where: 'none', why: 'nobadge' }
  const right = reserve > 0 ? w - reserve : w - PILL_INSET
  if (badgePct(w, h, tickerLen, pct, right) !== null) return { where: 'badge', text: dayChangeBadgeText(pct) }
  const text = dayChangeBadgeText(pct)
  const fits = (r: Rect) => {
    if (r.y < badgeBottom(w, h) + PILL_GAP || r.y + r.h > h - PILL_INSET) return false
    if (r.x + r.w + PILL_GAP > right) return false
    if (Math.min(w, h) < SMALL_BOX) return true
    return (Object.entries(secs) as ['High' | 'Medium', HeatmapSectionGeom | undefined][]).every(([level, g]) => {
      if (!g || !overlapsX(g, r)) return true
      const mid = g.y + g.h / 2
      return mid + g.nSize / 2 + PILL_GAP <= r.y || mid - g.nSize / 2 - (above[level] ?? 0) - PILL_GAP >= r.y + r.h
    })
  }
  for (const spot of ['corner', 'under'] as const) {
    const rect = pillRect(w, h, text, spot)
    if (fits(rect)) return { where: 'pill', text, font: pillFont(w, h), rect, spot }
  }
  return { where: 'none', why: 'noroom' }
}

/**
 * The section geometry the headline fitting should use with a pill in the box: a section the pill overlaps
 * horizontally and reaches into (from below for the corner pill, from above for the one under the badge) is shrunk
 * by the same amount at the top and the bottom. The count and headline are centred, so the centre stays where CSS
 * puts it and the block (symmetric about it) stays at least PILL_GAP clear of the pill. Other sections are returned
 * as they are.
 */
export function fitAroundPill(secs: Sections, pill: Rect): Sections {
  const out: Sections = {}
  for (const [level, g] of Object.entries(secs) as ['High' | 'Medium', HeatmapSectionGeom | undefined][]) {
    if (!g) continue
    const below = pill.y + pill.h / 2 >= g.y + g.h / 2
    const over = below ? g.y + g.h - (pill.y - PILL_GAP) : pill.y + pill.h + PILL_GAP - g.y
    out[level] = overlapsX(g, pill) && over > 0 ? { ...g, y: g.y + over, h: Math.max(0, g.h - 2 * over) } : g
  }
  return out
}
