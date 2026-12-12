// Watchlist Heatmap (I and II): the ticker badge in the top-left of a box, and the day's price change after the ticker.
// Pure, no React. The estimates keep the gauge (Heatmap II) and the section headline clear of the badge.

/** Badge font size, px (the ticker text). */
export const badgeFont = (boxW: number, boxH: number) => Math.max(12, Math.min(28, Math.min(boxW, boxH) / 5))

/** Estimated ticker badge width (left 8 + padding 8+8 + bold caps ~0.7em each), px. */
export const badgeWidth = (boxW: number, boxH: number, tickerLen: number) => 8 + 16 + 0.7 * badgeFont(boxW, boxH) * tickerLen

/** Estimated badge bottom (top 8 + ~1.25em line + padding 2+2), px. */
export const badgeBottom = (boxW: number, boxH: number) => 8 + 1.25 * badgeFont(boxW, boxH) + 4

/** Font size of the day change inside the badge: about half the ticker's, at least 11 px. */
export const badgePctFont = (boxW: number, boxH: number) => Math.max(11, Math.round(badgeFont(boxW, boxH) * 0.55))

/** Estimated extra badge width for the day change text ("▲ +2.4%"): its characters plus the gap before it, px. */
export const badgePctWidth = (boxW: number, boxH: number, text: string) =>
  0.62 * badgePctFont(boxW, boxH) * text.length + 0.35 * badgeFont(boxW, boxH)

/** "▲ +2.3%" / "▼ −1.4%" / "0.0%": one decimal, a real minus sign; the arrow carries the direction (no colour). */
export function fmtDayChange(pct: number): { arrow: '▲' | '▼' | ''; num: string } {
  const r = Math.round(pct * 10) / 10
  if (r === 0) return { arrow: '', num: '0.0%' }
  return r > 0 ? { arrow: '▲', num: `+${r.toFixed(1)}%` } : { arrow: '▼', num: `\u2212${Math.abs(r).toFixed(1)}%` }
}

/** The badge text for a day change: "▲ +2.4%" (or "0.0%"). */
export const dayChangeBadgeText = (pct: number) => {
  const { arrow, num } = fmtDayChange(pct)
  return arrow ? `${arrow} ${num}` : num
}

/**
 * The day change in the badge, or null when it would not fit: the wider badge must end at least 4 px left of
 * `rightLimit` (the gauge's reserved room in Heatmap II, the box's right edge less 8 px otherwise).
 */
export function badgePct(boxW: number, boxH: number, tickerLen: number, pct: number | null, rightLimit: number) {
  if (pct === null || !(boxW > 44 && boxH > 28)) return null
  const text = dayChangeBadgeText(pct)
  const width = badgePctWidth(boxW, boxH, text)
  if (badgeWidth(boxW, boxH, tickerLen) + width + 4 > rightLimit) return null
  return { text, width, font: badgePctFont(boxW, boxH) }
}
