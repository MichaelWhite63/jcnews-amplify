// Watchlist Heatmap III: direction and colours of the day's price change. Pure, no React.

import { fmtDayChange } from '../heatmapBadge'

/** Direction of a day change after rounding to one decimal (so "0.0%" is flat), as the arrow shows it. */
export type DayChangeDir = 'up' | 'down' | 'flat'
export function dayChangeDir(pct: number): DayChangeDir {
  const { arrow } = fmtDayChange(pct)
  return arrow === '▲' ? 'up' : arrow === '▼' ? 'down' : 'flat'
}
/** The colour class for the change text on a "Volume, no news" tile: vdc-up / vdc-down / vdc-flat (dayChange.css). */
export const dayChangeClass = (pct: number) => `vdc-${dayChangeDir(pct)}`

/**
 * Text colours on the "Volume, no news" tiles (dayChange.css; a test checks they agree and checks WCAG contrast): they
 * sit on the theme's tile background, so light mode uses darker shades. The news boxes' colours are in
 * heatmap3/palette.ts.
 */
export const DAY_CHANGE_COLORS = {
  tileDark: { up: '#86efac', down: '#fca5a5', flat: '#f0f2f8', bg: '#13161e', hover: '#181b25' },
  tileLight: { up: '#166534', down: '#b91c1c', flat: '#111827', bg: '#eceef4', hover: '#ffffff' },
} as const
