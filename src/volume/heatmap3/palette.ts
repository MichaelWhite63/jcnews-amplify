// Watchlist Heatmap III palette (HEATMAP_III_DESIGN.md, item 5; Michael, Dec 15: the red / amber fill is not a customer
// requirement). Importance is an indigo scale; red / green mean ONLY the price move (arrow + day change value), never
// a fill. heatmap3.css holds the same values; a test checks the two agree and that every text / background pair meets
// WCAG 4.5:1 (graphics 3:1), in both themes, including hover and selected states (the fills do not change on hover:
// an outline does).

export const HM3 = {
  high: { fill: '#4338ca', text: '#ffffff' },
  mid: { fill: '#c7d2fe', text: '#1e1b4b' },
  /** The ticker badge and the meta pill: this colour at BADGE_ALPHA over the fill (same as Heatmap I/II's badge). */
  badge: { bg: '#0d0f14', alpha: 0.78, text: '#f0f2f8', up: '#4ade80', down: '#fda4af', flat: '#f0f2f8' },
  /** "NEW" / "2 new" marker (own background, on the badge, the strip chips and the side panel). */
  newMark: { bg: '#fde047', text: '#1e1b4b' },
  /**
   * Rings drawn on the fill (graphics, 3:1): selected / hover = a dark and a white ring together, alert = yellow and
   * dark; on each fill at least one ring of the pair reaches 3:1.
   */
  ring: { dark: '#0d0f14', light: '#ffffff', alert: '#fde047' },
  /** Theme backgrounds (index.css) and text, for the strip, the side panel and the legend. */
  dark: { card: '#181b25', page: '#0d0f14', panel: '#0d1320', text: '#f0f2f8', up: '#4ade80', down: '#fb7185', flagHigh: '#a5b4fc', flagMid: '#e0e7ff' },
  light: { card: '#ffffff', page: '#f4f5f9', panel: '#ffffff', text: '#111827', up: '#15803d', down: '#be123c', flagHigh: '#4338ca', flagMid: '#6366f1' },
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
