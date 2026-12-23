// Volume detail chart split at the start time (Volume page only). When the effective start is after the open, the
// detail chart shows two sections on one Y scale:
//   left  (09:30 -> start): cum(t), normal(t)                                    -- volume traded before the start
//   right (start -> now):   cum(t) - cum(start), normal(t) - normal(start)         -- volume traded after the start, from 0
// cum(start) / normal(start) are the curve linearly interpolated at the start minute.
// Overlays (SPY / QQQ / sector peer median):
//   left:  the full-day overlay, ratio(t) x normal(t)
//   right: periodRatio(t) x normal_right(t), with
//          periodRatio(t) = (bm_cum(t) - bm_cum(start)) / (bm_norm(t) - bm_norm(start))
//          so a benchmark at 1.0x since the start lies on the stock's rebased normal line, and every line starts at 0.
// Pure functions, no React.
import { CLOSE_MIN, OPEN_MIN } from '../../amplify/functions/volume-ingest/volumeCore'
import { normTicker, type CurvePoint } from './volumeModel'
import {
  hasSector, isBenchmarkTicker, isFullCurve, MIN_SECTOR_PEERS, scaleOverlayToStockNormal,
  type OverlayPoint, type RatioPoint,
} from './volumeOverlay'

const STEP = 5
const bucket = (m: number) => Math.round(m / STEP) * STEP

/** True when the detail chart should split: a start after the open, and the curve has a point at or before it. */
export function canSplitChart(points: readonly CurvePoint[], startMin: number | null): boolean {
  if (startMin === null || !(startMin > OPEN_MIN) || !(startMin < CLOSE_MIN) || points.length < 2) return false
  return points.some(p => p.m <= startMin)
}

/** cum and normal interpolated at minute m; null before the first point. After the last point: the last point. */
export function curveAt(points: readonly CurvePoint[], m: number): { cum: number; base: number } | null {
  if (!points.length || m < points[0].m) return null
  const last = points[points.length - 1]
  if (m >= last.m) return { cum: last.cum, base: last.base }
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (m <= b.m) {
      const f = b.m === a.m ? 0 : (m - a.m) / (b.m - a.m)
      return { cum: a.cum + (b.cum - a.cum) * f, base: a.base + (b.base - a.base) * f }
    }
  }
  return null
}

export interface SplitCurve {
  start: number
  /** Value of the full-day curve at the start (interpolated). */
  atStart: { cum: number; base: number }
  /** Points up to and including the start. */
  left: CurvePoint[]
  /** (start, 0, 0) then every later point minus the value at the start. */
  right: CurvePoint[]
}

/** Split a full-day curve at startMin. null when it cannot be split (see canSplitChart). */
export function splitCurveAtStart(points: readonly CurvePoint[], startMin: number | null): SplitCurve | null {
  if (!canSplitChart(points, startMin)) return null
  const start = startMin!
  const pts = [...points].sort((a, b) => a.m - b.m)
  const at = curveAt(pts, start)
  if (!at) return null
  const left: CurvePoint[] = pts.filter(p => p.m < start)
  left.push({ m: start, cum: at.cum, base: at.base })
  const right: CurvePoint[] = [
    { m: start, cum: 0, base: 0 },
    ...pts.filter(p => p.m > start).map(p => ({ m: p.m, cum: Math.max(0, p.cum - at.cum), base: Math.max(0, p.base - at.base) })),
  ]
  return { start, atStart: at, left, right }
}

/** Full-day overlay points up to the start, ending with the overlay interpolated at the start. */
export function leftOverlayPoints(points: readonly OverlayPoint[], startMin: number): OverlayPoint[] {
  const pts = [...points].sort((a, b) => a.m - b.m)
  if (!pts.length || startMin < pts[0].m) return []
  const out = pts.filter(p => p.m < startMin)
  let v: number | null = null
  if (startMin >= pts[pts.length - 1].m) v = pts[pts.length - 1].v
  else if (startMin === pts[0].m) v = pts[0].v
  else {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]
      if (startMin <= b.m) { v = b.m === a.m ? b.v : a.v + ((b.v - a.v) * (startMin - a.m)) / (b.m - a.m); break }
    }
  }
  if (v !== null) out.push({ m: startMin, v })
  return out
}

/** Benchmark ratio since the start: (cum - cum(start)) / (normal - normal(start)) at each point after the start. */
export function periodRatioCurve(points: readonly CurvePoint[] | null | undefined, startMin: number): RatioPoint[] {
  if (!points?.length) return []
  const pts = [...points].sort((a, b) => a.m - b.m)
  const at = curveAt(pts, startMin)
  if (!at) return []
  const byBucket = new Map<number, RatioPoint>()
  for (const p of pts) {
    if (p.m <= startMin) continue
    if (!Number.isFinite(p.cum) || !Number.isFinite(p.base) || p.cum < 0) continue
    const db = p.base - at.base
    if (!(db > 0)) continue
    byBucket.set(bucket(p.m), { m: p.m, ratio: Math.max(0, p.cum - at.cum) / db })
  }
  return [...byBucket.values()].sort((a, b) => a.m - b.m)
}

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y)
  const mid = a.length >> 1
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

export interface SectorPeriodMedian { points: RatioPoint[]; peerCount: number }

/** Median since-start ratio of the other same-sector tickers (same peer rules as sectorPeerMedianCurve). */
export function sectorPeerPeriodMedianCurve(
  stockTicker: string,
  stockSector: string | null | undefined,
  curvesByTicker: ReadonlyMap<string, readonly CurvePoint[]>,
  tickerSectorMap: ReadonlyMap<string, string>,
  startMin: number,
  minPeers = MIN_SECTOR_PEERS,
): SectorPeriodMedian | null {
  if (!hasSector(stockSector) || isBenchmarkTicker(stockTicker)) return null
  const sector = stockSector.trim().toLowerCase()
  const self = normTicker(stockTicker)
  const sectorOf = (t: string) => tickerSectorMap.get(t) ?? tickerSectorMap.get(normTicker(t))
  const perBucket = new Map<number, { m: number; ratios: number[] }>()
  for (const [rawT, curve] of curvesByTicker) {
    const t = normTicker(rawT)
    if (t === self) continue
    const ps = sectorOf(rawT) ?? sectorOf(t)
    if (!hasSector(ps) || ps.trim().toLowerCase() !== sector) continue
    if (!isFullCurve(curve)) continue
    for (const r of periodRatioCurve(curve, startMin)) {
      const b = bucket(r.m)
      const e = perBucket.get(b)
      if (e) { e.ratios.push(r.ratio); e.m = Math.max(e.m, r.m) }
      else perBucket.set(b, { m: r.m, ratios: [r.ratio] })
    }
  }
  const points: RatioPoint[] = []
  let peerCount = 0
  for (const b of [...perBucket.keys()].sort((x, y) => x - y)) {
    const e = perBucket.get(b)!
    if (e.ratios.length < minPeers) continue
    points.push({ m: e.m, ratio: median(e.ratios) })
    peerCount = e.ratios.length
  }
  return { points, peerCount }
}

/**
 * Right-section overlay: (start, 0) then periodRatio(t) x stock normal since the start, at the stock's later points.
 * Empty when there is nothing after the start to draw.
 */
export function rightOverlayPoints(rightStock: readonly CurvePoint[], periodRatios: readonly RatioPoint[], startMin: number): OverlayPoint[] {
  if (!periodRatios.length) return []
  const scaled = scaleOverlayToStockNormal(rightStock.filter(p => p.m > startMin), periodRatios)
  if (!scaled.length) return []
  return [{ m: startMin, v: 0 }, ...scaled]
}
