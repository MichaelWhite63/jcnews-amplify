// Watchlist Heatmap III: "new since you last looked" (HEATMAP_III_DESIGN.md, item 2b). Pure, no React.
//
// Per ticker, the time it was last SELECTED (opened in the side panel), kept in localStorage under one key and pruned
// to the names on today's watchlist. Stories shown after that time count as new; a name never opened counts every
// story in the window as new. Opening a tile, or "Mark all seen", clears its marker. Other tabs follow through the
// storage event (the app has no general BroadcastChannel: its only one is the single-tab handoff's).

import { normTicker } from '../volumeModel'

export const LAST_SEEN_KEY = 'heatmap3.lastSeen'

export type SeenMap = Readonly<Record<string, number>>

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** A stored map, keeping only finite times under normalised tickers ({} for anything unreadable). */
export function parseSeen(raw: string | null): SeenMap {
  if (!raw) return {}
  try {
    const o = JSON.parse(raw)
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(o)) if (typeof v === 'number' && Number.isFinite(v)) out[normTicker(k)] = v
    return out
  } catch { return {} }
}

export const loadSeen = (s: StorageLike | null): SeenMap => {
  try { return parseSeen(s?.getItem(LAST_SEEN_KEY) ?? null) } catch { return {} }
}

export const saveSeen = (s: StorageLike | null, seen: SeenMap): void => {
  try { s?.setItem(LAST_SEEN_KEY, JSON.stringify(seen)) } catch {}
}

/** Only the names on today's watchlist. */
export function pruneSeen(seen: SeenMap, names: Iterable<string>): SeenMap {
  const keep = new Set([...names].map(normTicker))
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(seen)) if (keep.has(k)) out[k] = v
  return out
}

/** The tickers seen at `ms` (never moves a time backwards). */
export function markSeen(seen: SeenMap, tickers: Iterable<string>, ms: number): SeenMap {
  const out: Record<string, number> = { ...seen }
  for (const t of tickers) { const k = normTicker(t); out[k] = Math.max(out[k] ?? -Infinity, ms) }
  return out
}

/** Stories shown after the ticker was last seen (all of them when never seen). */
export function newCount(storyMs: readonly number[], seenMs: number | undefined): number {
  return storyMs.filter(ms => seenMs === undefined || ms > seenMs).length
}

/** "" / "NEW" / "2 new". */
export const newLabel = (n: number): string => (n <= 0 ? '' : n === 1 ? 'NEW' : `${n} new`)
