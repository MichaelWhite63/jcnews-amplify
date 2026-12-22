// Volume detail chart overlays: SPY / QQQ and the same-sector peer median, drawn on the stock's own share axis as
// benchmarkRatio(t) x stock.normalCumVol(t). Above an overlay line the stock runs hotter than the market / sector.
// Pure functions, no React.
import type { CurvePoint } from './volumeModel'
import { normTicker } from './volumeModel'

/** Index benchmarks requested with every snapshot (never added to the viewer's watchlist). */
export const BENCHMARK_TICKERS: readonly string[] = ['SPY US', 'QQQ US']
export const isBenchmarkTicker = (t: string) => BENCHMARK_TICKERS.includes(normTicker(t))

/** Backend requestedTickers keeps at most this many requested tickers. */
export const SNAPSHOT_TICKER_LIMIT = 500

/**
 * Snapshot request tickers: the watchlist, then the benchmarks it does not already hold (only while under the
 * backend's 500-ticker cap, so no watchlist name is ever pushed out).
 */
export function snapshotRequestTickers(watch: Iterable<string>): string[] {
  const out = [...watch]
  const have = new Set(out.map(normTicker))
  for (const b of BENCHMARK_TICKERS) {
    if (have.has(b) || out.length >= SNAPSHOT_TICKER_LIMIT) continue
    out.push(b)
    have.add(b)
  }
  return out
}

export const MIN_SECTOR_PEERS = 5
/** A peer curve counts as a full intraday curve when it starts by this minute ET (10:00) ... */
export const FULL_CURVE_START_MAX = 600
/** ... and has at least this share of the 5-minute buckets from its first point to its last. */
export const FULL_CURVE_MIN_DENSITY = 0.6
const STEP = 5

export interface RatioPoint { m: number; ratio: number }
export interface OverlayPoint { m: number; v: number }

// Curves are stamped at the update minute, typically 4 minutes into a 5-minute slot (09:49, 09:54, ...). Key by the
// nearest 5-minute mark so 09:49 and 09:51 land in the same slot, and the end-of-overlay check uses the same slots.
const bucket = (m: number) => Math.round(m / STEP) * STEP

/** Ratio cum / normal at each curve point with a positive normal; sorted by minute, one point per 5-minute bucket. */
export function benchmarkRatioCurve(points: readonly CurvePoint[] | null | undefined): RatioPoint[] {
  if (!points?.length) return []
  const byBucket = new Map<number, RatioPoint>()
  for (const p of [...points].sort((a, b) => a.m - b.m)) {
    if (!Number.isFinite(p.m) || !Number.isFinite(p.cum) || !Number.isFinite(p.base) || !(p.base > 0) || p.cum < 0) continue
    byBucket.set(bucket(p.m), { m: p.m, ratio: p.cum / p.base })
  }
  return [...byBucket.values()].sort((a, b) => a.m - b.m)
}

/** True when a curve covers the day from near the open in regular 5-minute steps (not a sparse market-only curve). */
export function isFullCurve(points: readonly CurvePoint[] | null | undefined): boolean {
  if (!points || points.length < 2) return false
  const ms = points.map(p => p.m).filter(Number.isFinite).sort((a, b) => a - b)
  if (ms.length < 2 || ms[0] > FULL_CURVE_START_MAX) return false
  const buckets = new Set(ms.map(bucket)).size
  const span = (bucket(ms[ms.length - 1]) - bucket(ms[0])) / STEP + 1
  return span > 0 && buckets / span >= FULL_CURVE_MIN_DENSITY
}

const NO_SECTOR = new Set(['', 'unknown', 'n/a', 'none', 'other', 'etf', 'fund'])
export const hasSector = (s: string | null | undefined): s is string => !!s && !NO_SECTOR.has(s.trim().toLowerCase())

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y)
  const mid = a.length >> 1
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

export interface SectorMedian {
  sector: string
  points: RatioPoint[]
  /** Peers with a valid ratio at the latest overlay point. */
  peerCount: number
  latestRatio: number | null
  /** Largest peer count seen at any bucket (for the "< 5 peers" note). */
  maxPeerCount: number
}

/**
 * Median ratio (cum / normal) of the other tickers in `stockSector` at each 5-minute bucket, only at buckets with at
 * least `minPeers` valid peers. Peers must have a full intraday curve and a known sector. Buckets are keyed by the
 * 5-minute bucket (floor to 5) so curves stamped at different minutes inside a bucket line up. null when the stock has
 * no usable sector.
 */
export function sectorPeerMedianCurve(
  stockTicker: string,
  stockSector: string | null | undefined,
  curvesByTicker: ReadonlyMap<string, readonly CurvePoint[]>,
  tickerSectorMap: ReadonlyMap<string, string>,
  minPeers = MIN_SECTOR_PEERS,
): SectorMedian | null {
  if (!hasSector(stockSector)) return null
  const sector = stockSector.trim()
  const self = normTicker(stockTicker)
  const sectorOf = (t: string) => tickerSectorMap.get(t) ?? tickerSectorMap.get(normTicker(t))
  const perBucket = new Map<number, { m: number; ratios: number[] }>()
  for (const [rawT, curve] of curvesByTicker) {
    const t = normTicker(rawT)
    if (t === self) continue
    const ps = sectorOf(rawT) ?? sectorOf(t)
    if (!hasSector(ps) || ps.trim().toLowerCase() !== sector.toLowerCase()) continue
    if (!isFullCurve(curve)) continue
    for (const r of benchmarkRatioCurve(curve)) {
      const b = bucket(r.m)
      const e = perBucket.get(b)
      if (e) { e.ratios.push(r.ratio); e.m = Math.max(e.m, r.m) }
      else perBucket.set(b, { m: r.m, ratios: [r.ratio] })
    }
  }
  const points: RatioPoint[] = []
  let peerCount = 0
  let maxPeerCount = 0
  for (const b of [...perBucket.keys()].sort((x, y) => x - y)) {
    const e = perBucket.get(b)!
    maxPeerCount = Math.max(maxPeerCount, e.ratios.length)
    if (e.ratios.length < minPeers) continue
    points.push({ m: e.m, ratio: median(e.ratios) })
    peerCount = e.ratios.length
  }
  return { sector, points, peerCount, latestRatio: points.length ? points[points.length - 1].ratio : null, maxPeerCount }
}

/**
 * Overlay on the stock's share axis: for each stock point, ratio(t) x stock normal(t). The ratio is interpolated
 * between the ratio curve's points; stock points before its first or after its last point get no overlay value
 * (never extrapolated), except a stock point in the same 5-minute bucket as the last ratio point.
 */
export function scaleOverlayToStockNormal(
  stockPoints: readonly CurvePoint[],
  ratioCurve: readonly RatioPoint[],
): OverlayPoint[] {
  if (!stockPoints.length || !ratioCurve.length) return []
  const rc = [...ratioCurve].sort((a, b) => a.m - b.m)
  const first = rc[0].m
  const last = rc[rc.length - 1].m
  const ratioAt = (m: number): number | null => {
    if (m < first) return bucket(m) === bucket(first) ? rc[0].ratio : null
    if (m > last) return bucket(m) === bucket(last) ? rc[rc.length - 1].ratio : null
    for (let i = 1; i < rc.length; i++) {
      const a = rc[i - 1], b = rc[i]
      if (m <= b.m) return b.m === a.m ? b.ratio : a.ratio + ((b.ratio - a.ratio) * (m - a.m)) / (b.m - a.m)
    }
    return rc[rc.length - 1].ratio
  }
  const out: OverlayPoint[] = []
  for (const p of [...stockPoints].sort((a, b) => a.m - b.m)) {
    if (!Number.isFinite(p.base) || p.base < 0) continue
    const r = ratioAt(p.m)
    if (r === null || !Number.isFinite(r)) continue
    out.push({ m: p.m, v: r * p.base })
  }
  return out
}

// ── Toggle preference (localStorage) ─────────────────────────────────────────

export type OverlayKey = 'sector' | 'spy' | 'qqq'
export type OverlayToggles = Record<OverlayKey, boolean>
export const OVERLAY_KEYS: OverlayKey[] = ['sector', 'spy', 'qqq']
export const OVERLAY_DEFAULTS: OverlayToggles = { sector: true, spy: true, qqq: false }
export const OVERLAY_PREF_KEY = 'volume.chartOverlays'

export function loadOverlayToggles(storage?: Pick<Storage, 'getItem'>): OverlayToggles {
  try {
    const raw = (storage ?? localStorage).getItem(OVERLAY_PREF_KEY)
    if (!raw) return { ...OVERLAY_DEFAULTS }
    const p = JSON.parse(raw) as Record<string, unknown>
    const out = { ...OVERLAY_DEFAULTS }
    for (const k of OVERLAY_KEYS) if (typeof p?.[k] === 'boolean') out[k] = p[k] as boolean
    return out
  } catch { return { ...OVERLAY_DEFAULTS } }
}

export function saveOverlayToggles(t: OverlayToggles, storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? localStorage).setItem(OVERLAY_PREF_KEY, JSON.stringify(t)) } catch { /* storage unavailable */ }
}

// ── Security metadata (getSecurityMeta) cache ────────────────────────────────

export interface SecurityMetaLike { ticker?: string | null; sector?: string | null }
export type FetchSecurityMeta = (tickers: string[]) => Promise<SecurityMetaLike[]>

/** getSecurityMeta caps a request at 250 tickers; stay under it. */
export const META_BATCH = 200

const metaSectors = new Map<string, string>()
const metaAttempted = new Set<string>()

export const sectorMapSnapshot = (): ReadonlyMap<string, string> => new Map(metaSectors)
export function resetSectorCache(): void { metaSectors.clear(); metaAttempted.clear() }

/**
 * Looks up sectors for tickers not tried yet this session (both "AAPL US" and "AAPL" spellings are accepted by
 * getSecurityMeta; results are keyed normalized). Failures are swallowed: the sector overlay is simply unavailable.
 * Returns true when a sector was added.
 */
export async function loadSectors(fetchMeta: FetchSecurityMeta, tickers: readonly string[]): Promise<boolean> {
  const missing = [...new Set(tickers.map(normTicker))].filter(t => t && !metaAttempted.has(t))
  let added = false
  for (let i = 0; i < missing.length; i += META_BATCH) {
    const batch = missing.slice(i, i + META_BATCH)
    for (const t of batch) metaAttempted.add(t)
    try {
      const rows = await fetchMeta(batch)
      for (const row of rows ?? []) {
        if (!row?.ticker) continue
        const sector = (row.sector ?? '').trim()
        const key = normTicker(row.ticker)
        metaSectors.set(key, sector)
        if (!key.includes(' ')) metaSectors.set(key + ' US', sector)
        added = true
      }
    } catch {
      for (const t of batch) metaAttempted.delete(t)
    }
  }
  return added
}

/** Sector of a ticker from the cache (normalized, or bare spelling). */
export function sectorOfTicker(map: ReadonlyMap<string, string>, ticker: string): string | null {
  const t = normTicker(ticker)
  return map.get(t) ?? map.get(t.replace(/ US$/, '')) ?? null
}
