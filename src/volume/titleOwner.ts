/**
 * The one owner of document.title (design doc 3.4). App sets the base title ("JC News - AAPL"), the Volume feed
 * sets a prefix ("(3)"), and the single-tab handoff flash shows transient titles through show(). The flash ends
 * by showing the plain base title, which restores the prefixed one instead of a stale title.
 *
 * With no prefix (VITE_VOLUME_PAGE off) every write is exactly what the code wrote before.
 */
export interface TitleOwner {
  setBaseTitle(title: string): void
  setPrefix(prefix: string): void
  /** Transient title (handoff flash). Showing the base title restores the composed title. */
  show(title: string): void
  current(): string
}

export function createTitleOwner(write: (title: string) => void, initial = ''): TitleOwner {
  let base = initial
  let prefix = ''
  let override: string | null = null
  const composed = () => (prefix ? `${prefix} ${base}` : base)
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
  }
}

export const titleOwner: TitleOwner = createTitleOwner(
  (t) => { if (typeof document !== 'undefined') document.title = t },
  typeof document !== 'undefined' ? document.title : '',
)
