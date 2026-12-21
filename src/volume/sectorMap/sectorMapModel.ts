// Concept 3: Hierarchical Sector Treemap with Volume Bars & News Badges.
// Pure data model, no React.

import type { NewsArticle } from '../../djStory'
import { displayTimeOf } from '../../djStory'
import { levelOf, type Level } from '../../watchlistViz'
import { preMarketPriceFor } from '../preMarketPrice'
import { normTicker, type FeedState, type Phase } from '../volumeModel'

export type UniverseMode = 'watchlist' | 'market'
export type AreaMode = 'mcap' | 'rvol'
export type SpotlightFilter = 'all' | 'high_news' | 'unexplained_vol' | 'movers'
export type NewsBadge = 'unexplained' | 'high' | 'medium' | null

export interface SecurityMetaInput {
  ticker?: string | null
  companyName?: string | null
  sector?: string | null
  marketCap?: string | number | null
}

export interface SecurityMetaRecord {
  ticker: string
  companyName: string
  sector: string
  marketCap: number | null
  marketCapRaw: string
}

export interface SectorHeadline {
  id?: number
  headline: string
  level: Level
  publishedAtMs: number | null
  source?: string
}

export interface SectorTile {
  ticker: string
  displayTicker: string
  companyName: string
  sector: string
  marketCap: number | null
  price: number | null
  pctChange: number | null
  relVol: number | null
  badge: NewsBadge
  unexplainedVol: boolean
  highNewsCount: number
  medNewsCount: number
  hasNewsPrior120m: boolean
  headlines: SectorHeadline[]
  /** Positive numeric weight used to size the tile within its sector. */
  areaWeight: number
  /** Percentage of this sector's total weight (0..100). */
  areaSharePct: number
  /** True when a spotlight filter is active and this tile does not match. */
  dimmed: boolean
  onWatchlist: boolean
  isPreMarket: boolean
  preLabel: string | null
}

export interface SectorGroup {
  sector: string
  tiles: SectorTile[]
  count: number
  sectorPctChange: number | null
  weightedByMcap: boolean
  totalWeight: number
  unexplainedCount: number
  highNewsCount: number
}

export const UNEXPLAINED_VOL_MIN = 2.0
export const HIGH_VOL_BAR_MIN = 2.5
export const MOVER_PCT_MIN = 2.0
export const FALLBACK_MCAP = 10_000_000_000 // $10B neutral fallback when no mcap data is known
export const FALLBACK_RVOL = 0.75

export function stripUsSuffix(ticker: string): string {
  return ticker.replace(/ US$/i, '')
}

export function parseMarketCap(raw: string | number | null | undefined): number | null {
  if (raw == null || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim())
  return Number.isFinite(n) && n > 0 ? n : null
}

export function toMetaRecord(input: SecurityMetaInput): SecurityMetaRecord | null {
  const tk = input.ticker ? normTicker(input.ticker) : ''
  if (!tk) return null
  const raw = input.marketCap == null ? '' : String(input.marketCap).trim()
  return {
    ticker: tk,
    companyName: (input.companyName || '').trim(),
    sector: (input.sector || '').trim(),
    marketCap: parseMarketCap(input.marketCap),
    marketCapRaw: raw,
  }
}

export function formatCompactMcap(mcap: number | null): string {
  if (mcap == null || !Number.isFinite(mcap) || mcap <= 0) return '—'
  if (mcap >= 1e12) return '$' + (mcap / 1e12).toFixed(2) + 'T'
  if (mcap >= 1e9) return '$' + (mcap / 1e9).toFixed(1) + 'B'
  if (mcap >= 1e6) return '$' + (mcap / 1e6).toFixed(0) + 'M'
  return '$' + Math.round(mcap).toLocaleString('en-US')
}

export function formatPct(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return '—'
  const sign = pct > 0 ? '+' : ''
  return sign + pct.toFixed(2) + '%'
}

export function formatPctShort(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return '—'
  const sign = pct > 0 ? '+' : ''
  return sign + pct.toFixed(1) + '%'
}

export function formatRvol(rvol: number | null): string {
  if (rvol == null || !Number.isFinite(rvol) || rvol <= 0) return '—'
  return rvol.toFixed(1) + 'x'
}

export function formatPrice(price: number | null): string {
  if (price == null || !Number.isFinite(price) || price <= 0) return '—'
  return '$' + price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** Mini 4px volume-ratio bar width (0..100%), capped at 4.0x. */
export function volBarPercent(relVol: number | null): number {
  if (relVol == null || !Number.isFinite(relVol) || relVol <= 0) return 0
  return Math.min(100, Math.max(4, Math.round((relVol / 4.0) * 100)))
}

/** True when the mini volume bar should render in amber (>= 2.5x). */
export function isHighVolBar(relVol: number | null): boolean {
  return relVol != null && Number.isFinite(relVol) && relVol >= HIGH_VOL_BAR_MIN
}

/** CSS bucket class encoding intraday price return % (red-to-green scale). */
export type ReturnBucket =
  | 'ret-none'
  | 'ret-dn3'
  | 'ret-dn2'
  | 'ret-dn1'
  | 'ret-flat'
  | 'ret-up1'
  | 'ret-up2'
  | 'ret-up3'

export function returnBucket(pctChange: number | null): ReturnBucket {
  if (pctChange == null || !Number.isFinite(pctChange)) return 'ret-none'
  if (pctChange <= -3.0) return 'ret-dn3'
  if (pctChange <= -1.5) return 'ret-dn2'
  if (pctChange <= -0.3) return 'ret-dn1'
  if (pctChange < 0.3) return 'ret-flat'
  if (pctChange < 1.5) return 'ret-up1'
  if (pctChange < 3.0) return 'ret-up2'
  return 'ret-up3'
}

export function matchesSpotlight(
  tile: Pick<SectorTile, 'highNewsCount' | 'unexplainedVol' | 'pctChange'>,
  spotlight: SpotlightFilter,
): boolean {
  switch (spotlight) {
    case 'all': return true
    case 'high_news': return tile.highNewsCount > 0
    case 'unexplained_vol': return tile.unexplainedVol
    case 'movers': return tile.pctChange != null && Number.isFinite(tile.pctChange) && Math.abs(tile.pctChange) >= MOVER_PCT_MIN
  }
}

/** Normalized unique tickers for the chosen universe. */
export function universeTickers(
  universe: UniverseMode,
  watching: readonly string[],
  state: Pick<FeedState, 'latest' | 'pre'>,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (raw: string) => {
    const k = normTicker(raw)
    if (k && !seen.has(k)) {
      seen.add(k)
      out.push(k)
    }
  }
  if (universe === 'watchlist') {
    for (const w of watching) add(w)
  } else {
    for (const k of state.latest.keys()) add(k)
    for (const k of state.pre.keys()) add(k)
    for (const w of watching) add(w)
  }
  return out
}

function medianPositive(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export interface BuildSectorMapOptions {
  universe: UniverseMode
  areaMode: AreaMode
  spotlight: SpotlightFilter
  watching: readonly string[]
  volumeFeed: { state: FeedState; phase: Phase }
  interestFeed: readonly NewsArticle[]
  metaByTicker: ReadonlyMap<string, SecurityMetaRecord>
  nowMs: number
  displayTicker?: (t: string) => string
}

export function buildSectorMap(opts: BuildSectorMapOptions): SectorGroup[] {
  const { universe, areaMode, spotlight, watching, volumeFeed, interestFeed, metaByTicker, nowMs } = opts
  const fmtTicker = opts.displayTicker ?? stripUsSuffix
  const state = volumeFeed.state

  const watchSet = new Set(watching.map(normTicker).filter(Boolean))
  const tickers = universeTickers(universe, watching, state)
  if (tickers.length === 0) return []

  // Index live interestFeed articles by normalized ticker (newest first).
  const articlesByTicker = new Map<string, SectorHeadline[]>()
  for (const a of interestFeed) {
    const tk = normTicker(a.ticker || '')
    if (!tk) continue
    const ts = Date.parse(displayTimeOf(a))
    const item: SectorHeadline = {
      id: a.id,
      headline: a.headline,
      level: levelOf(a.importance),
      publishedAtMs: Number.isFinite(ts) ? ts : null,
      source: a.source || undefined,
    }
    const list = articlesByTicker.get(tk)
    if (list) list.push(item)
    else articlesByTicker.set(tk, [item])
  }
  for (const list of articlesByTicker.values()) {
    list.sort((a, b) => (b.publishedAtMs ?? -Infinity) - (a.publishedAtMs ?? -Infinity))
  }

  // Fallback market cap when some or all tiles lack metadata: use median known mcap so unknown tiles stay proportional.
  const knownMcaps: number[] = []
  for (const tk of tickers) {
    const meta = metaByTicker.get(tk) ?? metaByTicker.get(stripUsSuffix(tk))
    if (meta?.marketCap != null && meta.marketCap > 0) knownMcaps.push(meta.marketCap)
  }
  const mcapFallback = medianPositive(knownMcaps) ?? FALLBACK_MCAP

  // Build raw tiles.
  const rawTiles: Omit<SectorTile, 'areaSharePct'>[] = tickers.map(tk => {
    const alert = state.latest.get(tk)
    const preQuote = preMarketPriceFor(volumeFeed, tk, nowMs)
    const meta = metaByTicker.get(tk) ?? metaByTicker.get(stripUsSuffix(tk))

    const isPreMarket = preQuote != null
    const price = preQuote
      ? preQuote.price
      : (alert?.price != null && Number.isFinite(alert.price) ? alert.price : null)
    const pctChange = preQuote
      ? preQuote.pct
      : (alert?.pctChange != null && Number.isFinite(alert.pctChange)
        ? alert.pctChange
        : (state.dayChange.get(tk)?.pct ?? null))
    const relVol = alert?.cumRatio != null && Number.isFinite(alert.cumRatio) ? alert.cumRatio : null

    const feedHeadlines = [...(articlesByTicker.get(tk) ?? [])]
    if (alert?.newsHeadline) {
      const text = alert.newsHeadline.trim()
      if (text && !feedHeadlines.some(h => h.headline.trim().toLowerCase() === text.toLowerCase())) {
        const atMs = alert.newsAt ? Date.parse(alert.newsAt) : NaN
        feedHeadlines.push({
          headline: text,
          level: 'Medium',
          publishedAtMs: Number.isFinite(atMs) ? atMs : null,
          source: 'Detector',
        })
      }
    }

    let highNewsCount = 0
    let medNewsCount = 0
    for (const h of feedHeadlines) {
      if (h.level === 'High') highNewsCount++
      else if (h.level === 'Medium') medNewsCount++
    }
    const hasNewsPrior120m = alert?.newsPrior120m === true

    const unexplainedVol =
      relVol != null &&
      relVol >= UNEXPLAINED_VOL_MIN &&
      highNewsCount === 0 &&
      medNewsCount === 0 &&
      !hasNewsPrior120m

    const badge: NewsBadge = unexplainedVol
      ? 'unexplained'
      : highNewsCount > 0
        ? 'high'
        : medNewsCount > 0
          ? 'medium'
          : null

    const marketCap = meta?.marketCap ?? null
    const areaWeight = areaMode === 'mcap'
      ? (marketCap ?? mcapFallback)
      : (relVol != null && relVol > 0 ? Math.max(relVol, 0.25) : FALLBACK_RVOL)

    const partial = {
      ticker: tk,
      displayTicker: fmtTicker(tk),
      companyName: meta?.companyName || '',
      sector: meta?.sector || 'Other',
      marketCap,
      price,
      pctChange,
      relVol,
      badge,
      unexplainedVol,
      highNewsCount,
      medNewsCount,
      hasNewsPrior120m,
      headlines: feedHeadlines,
      areaWeight,
      dimmed: false,
      onWatchlist: watchSet.has(tk),
      isPreMarket,
      preLabel: preQuote?.short ?? null,
    }
    partial.dimmed = !matchesSpotlight(partial, spotlight)
    return partial
  })

  // Group by GICS sector.
  const bySector = new Map<string, Omit<SectorTile, 'areaSharePct'>[]>()
  for (const t of rawTiles) {
    const list = bySector.get(t.sector)
    if (list) list.push(t)
    else bySector.set(t.sector, [t])
  }

  const groups: SectorGroup[] = []
  for (const [sector, list] of bySector.entries()) {
    list.sort((a, b) => (b.areaWeight - a.areaWeight) || a.displayTicker.localeCompare(b.displayTicker))
    const totalWeight = list.reduce((s, t) => s + t.areaWeight, 0) || 1
    const tiles: SectorTile[] = list.map(t => ({
      ...t,
      areaSharePct: (t.areaWeight / totalWeight) * 100,
    }))

    // Sector return: market-cap weighted when positive market caps are available among priced tiles, else equal-weighted.
    const priced = tiles.filter(t => t.pctChange != null && Number.isFinite(t.pctChange))
    const pricedWithMcap = priced.filter(t => t.marketCap != null && t.marketCap > 0)
    let sectorPctChange: number | null = null
    let weightedByMcap = false
    if (pricedWithMcap.length > 0) {
      const capSum = pricedWithMcap.reduce((s, t) => s + t.marketCap!, 0)
      if (capSum > 0) {
        sectorPctChange = pricedWithMcap.reduce((s, t) => s + t.pctChange! * t.marketCap!, 0) / capSum
        weightedByMcap = true
      }
    } else if (priced.length > 0) {
      sectorPctChange = priced.reduce((s, t) => s + t.pctChange!, 0) / priced.length
    }

    groups.push({
      sector,
      tiles,
      count: tiles.length,
      sectorPctChange,
      weightedByMcap,
      totalWeight,
      unexplainedCount: tiles.filter(t => t.unexplainedVol).length,
      highNewsCount: tiles.filter(t => t.highNewsCount > 0).length,
    })
  }

  // Sort sectors: "Other" last, others by totalWeight descending, tie-break alphabetically.
  groups.sort((a, b) => {
    if (a.sector === 'Other' && b.sector !== 'Other') return 1
    if (b.sector === 'Other' && a.sector !== 'Other') return -1
    return (b.totalWeight - a.totalWeight) || a.sector.localeCompare(b.sector)
  })

  return groups
}
