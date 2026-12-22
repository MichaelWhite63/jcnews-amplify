// Detail chart overlays: SPY / QQQ ratio curves, sector peer median, scaling to the stock's normal, snapshot tickers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  benchmarkRatioCurve, isFullCurve, loadOverlayToggles, OVERLAY_DEFAULTS, saveOverlayToggles, scaleOverlayToStockNormal,
  sectorPeerMedianCurve, snapshotRequestTickers,
} from '../volumeOverlay'
import type { CurvePoint } from '../volumeModel'

/** Curve from 09:49 every 5 min: ratio r(i) applied to base. */
const curve = (ratios: number[], base = 1000, start = 589): CurvePoint[] =>
  ratios.map((r, i) => ({ m: start + 5 * i, cum: r * base, base }))

test('benchmarkRatioCurve: cum / normal per point, skips zero or missing normal', () => {
  const pts: CurvePoint[] = [
    { m: 589, cum: 150, base: 100 },
    { m: 594, cum: 50, base: 0 },
    { m: 599, cum: 90, base: 100 },
    { m: 604, cum: 10, base: Number.NaN },
  ]
  assert.deepEqual(benchmarkRatioCurve(pts), [{ m: 589, ratio: 1.5 }, { m: 599, ratio: 0.9 }])
  assert.deepEqual(benchmarkRatioCurve(undefined), [])
  assert.deepEqual(benchmarkRatioCurve([]), [])
})

test('isFullCurve: full from near the open vs sparse / late curves', () => {
  assert.equal(isFullCurve(curve(Array(20).fill(1))), true)
  assert.equal(isFullCurve([{ m: 800, cum: 1, base: 1 }]), false)
  assert.equal(isFullCurve(curve([1, 1], 1000, 700)), false)
  // sparse: starts early but only a few points across a long span
  assert.equal(isFullCurve([{ m: 589, cum: 1, base: 1 }, { m: 700, cum: 1, base: 1 }, { m: 830, cum: 1, base: 1 }]), false)
})

const sectors = new Map<string, string>()
const curves = new Map<string, CurvePoint[]>()
function add(t: string, sector: string, ratios: number[], full = true) {
  sectors.set(t, sector)
  curves.set(t, full ? curve(ratios) : [{ m: 820, cum: ratios[0] * 100, base: 100 }])
}
add('STK US', 'Technology', [3, 3])
add('P1 US', 'Technology', [1, 1])
add('P2 US', 'Technology', [2, 2])
add('P3 US', 'technology', [3, 5])
add('P4 US', 'Technology', [4, 4])
add('P5 US', 'Technology', [10, 3])
add('LATE US', 'Technology', [50], false)        // sparse market-only curve: ignored
add('NOSEC US', '', [40, 40])                    // no sector: ignored
add('FIN US', 'Financial Services', [30, 30])    // other sector

test('sectorPeerMedianCurve: median of peers, odd count, excludes the stock itself', () => {
  const m = sectorPeerMedianCurve('STK US', 'Technology', curves, sectors)!
  assert.ok(m)
  assert.equal(m.sector, 'Technology')
  assert.equal(m.peerCount, 5)
  // peers at first bucket: 1,2,3,4,10 -> 3 (stock's own 3 and the ignored ones excluded)
  assert.equal(m.points[0].ratio, 3)
  // second bucket: 1,2,5,4,3 -> 3
  assert.equal(m.points[1].ratio, 3)
  assert.equal(m.latestRatio, 3)
})

test('sectorPeerMedianCurve: even peer count averages the two middle values; aligns buckets stamped at different minutes', () => {
  const c = new Map(curves)
  c.delete('P5 US')
  // P4 stamped 2 minutes later inside the same 5-minute buckets
  c.set('P4 US', curve([4, 4]).map(p => ({ ...p, m: p.m + 2 })))
  const m = sectorPeerMedianCurve('STK US', 'Technology', c, sectors, 4)!
  assert.equal(m.peerCount, 4)
  assert.equal(m.points.length, 2)
  assert.equal(m.points[0].ratio, 2.5) // 1,2,3,4
})

test('sectorPeerMedianCurve: hidden below 5 peers, null without a sector or for a benchmark ETF', () => {
  const c = new Map(curves)
  c.delete('P5 US')
  const m = sectorPeerMedianCurve('STK US', 'Technology', c, sectors)!
  assert.equal(m.points.length, 0)
  assert.equal(m.maxPeerCount, 4)
  assert.equal(sectorPeerMedianCurve('STK US', null, curves, sectors), null)
  assert.equal(sectorPeerMedianCurve('STK US', '', curves, sectors), null)
  assert.equal(sectorPeerMedianCurve('STK US', 'Unknown', curves, sectors), null)
})

test('scaleOverlayToStockNormal: ratio x stock normal, interpolated, never past the benchmark end', () => {
  const stock: CurvePoint[] = [580, 589, 591, 594, 599, 604, 610].map(m => ({ m, cum: 0, base: 200 }))
  const rc = [{ m: 589, ratio: 1 }, { m: 594, ratio: 2 }, { m: 599, ratio: 1 }]
  const out = scaleOverlayToStockNormal(stock, rc)
  assert.deepEqual(out.map(p => p.m), [589, 591, 594, 599])
  assert.equal(out[0].v, 200)
  assert.equal(out[1].v, 280) // interpolated 1.4 x 200
  assert.equal(out[2].v, 400)
  assert.equal(out[3].v, 200)
  // same 5-minute bucket as the last benchmark point: allowed
  const same = scaleOverlayToStockNormal([{ m: 599, cum: 0, base: 100 }, { m: 601, cum: 0, base: 100 }], rc)
  assert.deepEqual(same, [{ m: 599, v: 100 }, { m: 601, v: 100 }])
  assert.deepEqual(scaleOverlayToStockNormal(stock, []), [])
})

test('snapshotRequestTickers adds SPY US / QQQ US without duplicates and within the 500 cap', () => {
  assert.deepEqual(snapshotRequestTickers(['AAPL US']), ['AAPL US', 'SPY US', 'QQQ US'])
  assert.deepEqual(snapshotRequestTickers(['SPY US', 'AAPL US']), ['SPY US', 'AAPL US', 'QQQ US'])
  const big = Array.from({ length: 500 }, (_, i) => `T${i} US`)
  assert.equal(snapshotRequestTickers(big).length, 500)
  assert.equal(snapshotRequestTickers(big.slice(0, 498)).length, 500)
})

test('overlay toggles: defaults Sector + SPY on, QQQ off; saved preference restored; bad JSON ignored', () => {
  const store = new Map<string, string>()
  const st = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  assert.deepEqual(loadOverlayToggles(st), { sector: true, spy: true, qqq: false })
  assert.deepEqual(OVERLAY_DEFAULTS, { sector: true, spy: true, qqq: false })
  saveOverlayToggles({ sector: false, spy: true, qqq: true }, st)
  assert.deepEqual(loadOverlayToggles(st), { sector: false, spy: true, qqq: true })
  store.set('volume.chartOverlays', '{bad')
  assert.deepEqual(loadOverlayToggles(st), OVERLAY_DEFAULTS)
})
