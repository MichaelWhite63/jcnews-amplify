import { HEATMAP_III_ON } from './flag'

/**
 * The one owner of document.title (design doc 3.4). App sets the base title ("JC News - AAPL"), the Volume feed
 * sets a prefix ("(3)"), and the single-tab handoff flash shows transient titles through show(). The flash ends
 * by showing the plain base title, which restores the prefixed one instead of a stale title.
 *
 * With no prefix (VITE_VOLUME_PAGE off) every write is exactly what the code wrote before.
 *
 * Watchlist Heatmap III adds its visual-alert count ("⚑2") in front of the volume prefix: "⚑2 (3) JC News - AAPL".
 * Only with VITE_HEATMAP_III on; otherwise setAlertPrefix does nothing and the title is exactly as before.
 */
export interface TitleOwner {
  setBaseTitle(title: string): void
  setPrefix(prefix: string): void
  /** Transient title (handoff flash). Showing the base title restores the composed title. */
  show(title: string): void
  current(): string
  /** Heatmap III's alert count ("⚑2"; '' = none), shown before the volume prefix. A no-op unless VITE_HEATMAP_III is on. */
  setAlertPrefix(prefix: string): void
}

export function createTitleOwner(write: (title: string) => void, initial = ''): TitleOwner {
  let base = initial
  let prefix = ''
  let override: string | null = null
  let alert = ''
  const composed = () => {
    const pre = HEATMAP_III_ON && alert ? (prefix ? `${alert} ${prefix}` : alert) : prefix
    return pre ? `${pre} ${base}` : base
  }
  return {
    setBaseTitle(title) { base = title; override = null; write(composed()) },
    setPrefix(p) {
      if (p === prefix) return
      prefix = p
      if (override === null) write(composed())
    },
    show(title) {
      if (title === base) { override = null; write(composed()) }
      else { override = title; write(title) }
    },
    current: () => override ?? composed(),
    setAlertPrefix(p) {
      if (!HEATMAP_III_ON || p === alert) return
      alert = p
      if (override === null) write(composed())
    },
  }
}

export const titleOwner: TitleOwner = createTitleOwner(
  (t) => { if (typeof document !== 'undefined') document.title = t },
  typeof document !== 'undefined' ? document.title : '',
)
