/**
 * Names the block-trade poller should cover: the union of one or more watchlist files, plus today's crossed /
 * flagged tickers. Pure helpers; the CLI reads the files and the optional snapshot / alerts.
 *
 * Volume page Watchlist scope is the viewer's own product watchlist (`interestTickers`). The detector and the
 * poller historically read `extra_symbols.txt`, which is the watchlist consumer's union of every user's list
 * when that consumer is pointed at the same file. A second file (the consumer's default output, or a hand list)
 * can be unioned so a name that is on the Volume page is still polled.
 */
import { normalizeTicker } from '../../../functions/volume-ingest/volumeCore'
import { parseWatchlist, type WatchName } from './symbols'

export const DEFAULT_WATCHLIST_CAP = 400
export const DEFAULT_CROSSED_REFRESH_MS = 3 * 60_000

/** Watchlist flag (1.2x) — a name at or above this has crossed for a watchlist viewer. */
const WATCH_CROSS = 1.2

export function unionWatchNames(lists: readonly WatchName[][], cap = DEFAULT_WATCHLIST_CAP): WatchName[] {
  const byMassive = new Map<string, WatchName>()
  for (const list of lists) {
    for (const n of list) if (!byMassive.has(n.massive)) byMassive.set(n.massive, n)
  }
  const all = [...byMassive.values()]
  return cap > 0 ? all.slice(0, cap) : all
}

export function unionWatchlistTexts(texts: readonly (string | null)[], extra: readonly WatchName[] = [], cap = DEFAULT_WATCHLIST_CAP): WatchName[] {
  return unionWatchNames([...texts.map(t => parseWatchlist(t ?? '')), [...extra]], cap)
}

export function namesToWatchlistText(names: readonly WatchName[]): string {
  return names.map(n => n.ticker.replace(/ US$/, '')).join('\n')
}

const bareOf = (ticker: string) => ticker.replace(/ US$/i, '').trim()

function addTicker(into: Map<string, WatchName>, raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) return
  const ticker = normalizeTicker(raw.includes(' ') ? raw : `${raw.trim()} US`)
  if (!ticker) return
  const parsed = parseWatchlist(bareOf(ticker))
  for (const n of parsed) if (!into.has(n.massive)) into.set(n.massive, n)
}

/**
 * Tickers that crossed or are flagged in a getVolumeSnapshot-shaped object: latest cumRatio >= 1.2, or a
 * spike / cross event today.
 */
export function crossedFromSnapshot(snap: unknown): WatchName[] {
  const into = new Map<string, WatchName>()
  const s = snap && typeof snap === 'object' ? snap as Record<string, unknown> : {}
  for (const row of Array.isArray(s.latest) ? s.latest : []) {
    if (!row || typeof row !== 'object') continue
    const a = row as Record<string, unknown>
    const ratio = typeof a.cumRatio === 'number' ? a.cumRatio : null
    if (ratio !== null && ratio >= WATCH_CROSS) addTicker(into, a.ticker)
  }
  for (const row of Array.isArray(s.spikes) ? s.spikes : []) {
    if (row && typeof row === 'object') addTicker(into, (row as Record<string, unknown>).ticker)
  }
  return [...into.values()]
}

/**
 * Tickers that crossed in detector JSONL (`alerts_cum/D.jsonl` and optional `D_spike5m.jsonl`): a `cross`
 * event, or a later line whose cumRatio is still at or above 1.2.
 */
export function crossedFromAlerts(text: string): WatchName[] {
  const into = new Map<string, WatchName>()
  const latest = new Map<string, number>()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    let raw: Record<string, unknown>
    try { raw = JSON.parse(line) } catch { continue }
    const ticker = typeof raw.ticker === 'string' ? raw.ticker : ''
    if (!ticker) continue
    const event = raw.eventType === 'spike' ? 'cross' : raw.eventType
    if (event === 'cross') addTicker(into, ticker)
    const ratio = typeof raw.cumRatio === 'number' ? raw.cumRatio
      : typeof raw.ratio === 'number' ? raw.ratio : null
    if (ratio !== null) latest.set(ticker, ratio)
  }
  for (const [ticker, ratio] of latest) if (ratio >= WATCH_CROSS) addTicker(into, ticker)
  return [...into.values()]
}
