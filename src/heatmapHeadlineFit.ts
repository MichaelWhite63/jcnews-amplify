// Watchlist Heatmap III: the newest headline in a box's High / Medium section.
// Pure, no React: decides whether a headline fits a section and how many lines it may use (CSS line-clamp does the
// ellipsis). The full headline is always in the section's tooltip (heatmapHeadlineTip.ts).

/** Where a High / Medium section sits in its box (box coordinates, px), for fitting a label into it. */
export interface HeatmapSectionGeom {
  x: number
  y: number
  w: number
  h: number
  /** Box x where the gauge's reserved room starts (the box width when there is no gauge). */
  gaugeLeft: number
  /** px the section's centred content is moved left to clear the gauge (stripe.css), 0 when not. */
  shift: number
  /** Bottom-right corner of the ticker badge (top-left of the box), null when the badge is not drawn. */
  badge: { right: number; bottom: number } | null
  /** Height of the price slot above the label, px. */
  nSize: number
}

/** Narrower sections show the count only. */
export const HL_MIN_SECTION_W = 80
/** Narrowest headline column worth drawing (after clearing the gauge, its labels and the side padding). */
export const HL_MIN_TEXT_W = 60
/** Widest headline column: longer lines read badly when centred. */
export const HL_MAX_TEXT_W = 320
/** Fewer lines than this fit: the count only. */
export const HL_MIN_LINES = 2
export const HL_MAX_LINES = 6
/** Side / top-bottom padding inside the section, px. */
export const HL_PAD_X = 8
export const HL_PAD_Y = 6
/** Line height (em) and the gap between count and headline (.viz-sec gap), px. */
export const HL_LINE = 1.2
export const HL_GAP = 2
/** Font: the old "High" label's 12 px, 13 px on big sections. */
export const HL_FONT = 12
export const HL_FONT_BIG = 13
export const HL_BIG_W = 160
export const HL_BIG_H = 120

export interface HeadlineFit { lines: number; fontSize: number; maxWidth: number }

export function fitHeadline(g: HeatmapSectionGeom): HeadlineFit | null {
  if (g.w < HL_MIN_SECTION_W) return null
  const fontSize = g.w >= HL_BIG_W && g.h >= HL_BIG_H ? HL_FONT_BIG : HL_FONT
  // Horizontal: centred on the (shifted) section centre, inside the side padding and left of the gauge's room.
  const centre = g.x + g.w / 2 - g.shift
  const left = g.x + HL_PAD_X
  const right = Math.min(g.x + g.w - HL_PAD_X, g.gaugeLeft)
  const maxWidth = Math.min(HL_MAX_TEXT_W, Math.floor(2 * Math.min(centre - left, right - centre)))
  if (maxWidth < HL_MIN_TEXT_W) return null
  // Vertical: count + headline are centred; keep them below the ticker badge when it is over this column.
  let top = g.y + HL_PAD_Y
  const overBadge = g.badge !== null && g.y < g.badge.bottom && centre - maxWidth / 2 < g.badge.right
  if (overBadge) top = Math.max(top, g.badge!.bottom + 2)
  const mid = g.y + g.h / 2
  const room = 2 * Math.min(mid - top, g.y + g.h - HL_PAD_Y - mid) - g.nSize - HL_GAP
  const lines = Math.min(HL_MAX_LINES, Math.floor(room / (fontSize * HL_LINE)))
  if (lines < HL_MIN_LINES) return null
  return { lines, fontSize, maxWidth }
}
