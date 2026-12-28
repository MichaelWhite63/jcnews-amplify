/**
 * ?view= in the page URL (and the optional view on a single-tab handoff message) picks the page to open.
 * Pure, so it can be unit-tested under node.
 */
import type { NavView } from '../NavMenu'

/** URL view names (lower case) -> NavView. 'volume' only opens when the Volume page is enabled. */
const VIEW_ALIASES: Record<string, NavView> = {
  db: 'db', news: 'db', equity_news: 'db',
  volume: 'volume',
  timeline: 'watchlist_timeline', watchlist_timeline: 'watchlist_timeline',
  watchlist: 'interest_list', interest_list: 'interest_list',
  sector: 'sector_map', sector_map: 'sector_map',
  heatmap: 'watchlist_heatmap3', watchlist_heatmap3: 'watchlist_heatmap3',
  usage: 'usage',
}

const VIEW_RE = /^[a-z0-9_]{1,32}$/

/** Trimmed lower-case view name if it is a short [a-z0-9_] word, else undefined. */
export function normalizeViewParam(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const v = raw.trim().toLowerCase()
  return VIEW_RE.test(v) ? v : undefined
}

/** Known view name -> NavView; missing, malformed or unknown -> 'db'. 'volume' -> 'db' when the Volume page is off. */
export function viewFromParam(raw: unknown, volumeOn: boolean): NavView {
  const v = normalizeViewParam(raw)
  const view = v ? VIEW_ALIASES[v] : undefined
  if (!view) return 'db'
  if (view === 'volume' && !volumeOn) return 'db'
  return view
}

/** The view named in a query string ("?ticker=AMZN+US&view=volume"), as a NavView. */
export function viewFromSearch(search: string, volumeOn: boolean): NavView {
  return viewFromParam(new URLSearchParams(search).get('view'), volumeOn)
}

/** The raw view name in a query string if it is a known alias, else undefined (what a NEW tab forwards). */
export function knownViewInSearch(search: string): string | undefined {
  const v = normalizeViewParam(new URLSearchParams(search).get('view'))
  return v && VIEW_ALIASES[v] ? v : undefined
}

/** True when a view name is a known alias (used to validate handoff messages). */
export function isKnownView(raw: unknown): boolean {
  const v = normalizeViewParam(raw)
  return !!v && !!VIEW_ALIASES[v]
}
