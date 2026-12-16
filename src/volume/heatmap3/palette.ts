// Watchlist Heatmap III palette (HEATMAP_III_DESIGN.md, section 8). Michael, Dec 16: High and Medium use Heatmap II's
// colours (red / amber, from src/watchlistViz.css .viz-sec.high / .viz-sec.mid and .lvl-high / .lvl-mid), replacing
// the indigo scale of Dec 15. Red / green values (the price move) always sit on the dark badge or meta pill, never
// directly on a red fill. heatmap3.css holds the same values; a test checks the two agree, that the fills and level
// colours equal watchlistViz.css, and that every text / background pair meets WCAG 4.5:1 (graphics 3:1), in both
// themes, including hover, selected and alert states (the fills do not change on hover: a ring does).

export const HM3 = {
  /** Heatmap II's section fills and their text (watchlistViz.css :61-62), the same in both themes. */
  high: { fill: '#dc2626', text: '#ffffff' },
  mid: { fill: '#f59e0b', text: '#1c1206' },
  /** The ticker badge and the meta pill: this colour at BADGE_ALPHA over the fill (same as Heatmap I/II's badge). */
  badge: { bg: '#0d0f14', alpha: 0.78, text: '#f0f2f8', up: '#4ade80', down: '#fda4af', flat: '#f0f2f8' },
  /** "NEW" / "2 new" marker: white with a dark outline (the old yellow was too close to the amber Medium fill). */
  newMark: { bg: '#ffffff', text: '#0d0f14', outline: '#0d0f14' },
  /** "Alert" tag in Needs attention: dark with white text (distinct from NEW and from both fills). */
  alertTag: { bg: '#0d0f14', text: '#ffffff' },
  /**
   * Rings drawn on the fill (graphics, 3:1). Selected / hover: a dark and a white ring. Alert: a white band between
   * two dark rings, pulsing (no single colour reaches 3:1 on red, amber and the dark page; white shows on red and the
   * page, the dark edges on amber). On each fill at least one ring of each set reaches 3:1.
   */
  ring: { dark: '#0d0f14', light: '#ffffff', alert: '#ffffff' },
  /**
   * Theme backgrounds (index.css) and text, for the strip, the side panel and the legend. Curve flags: dark = Heatmap
   * II's level colours (.lvl-high / .lvl-mid); light = the High fill, and amber-700 for Medium (the #f59e0b fill is
   * 2.15:1 on white, under 3:1 for a graphic; Heatmap II has no light-theme level colours).
   */
  dark: { card: '#181b25', page: '#0d0f14', panel: '#0d1320', text: '#f0f2f8', up: '#4ade80', down: '#fb7185', flagHigh: '#f87171', flagMid: '#fbbf24' },
  light: { card: '#ffffff', page: '#f4f5f9', panel: '#ffffff', text: '#111827', up: '#15803d', down: '#be123c', flagHigh: '#dc2626', flagMid: '#b45309' },
} as const

const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
const lum = (hex: string) => { const [r, g, b] = rgb(hex).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b }

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** `top` at `alpha` over `under`, as #rrggbb. */
export function over(top: string, alpha: number, under: string): string {
  const t = rgb(top), u = rgb(under)
  return '#' + t.map((c, i) => Math.round((c * alpha + u[i] * (1 - alpha)) * 255).toString(16).padStart(2, '0')).join('')
}
