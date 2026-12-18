// Watchlist Heatmap III: direction of the day's price change. Pure, no React (colours: heatmap3/palette.ts).

import { fmtDayChange } from '../heatmapBadge'

/** Direction of a day change after rounding to one decimal (so "0.0%" is flat), as the arrow shows it. */
export type DayChangeDir = 'up' | 'down' | 'flat'
export function dayChangeDir(pct: number): DayChangeDir {
  const { arrow } = fmtDayChange(pct)
  return arrow === '▲' ? 'up' : arrow === '▼' ? 'down' : 'flat'
}
