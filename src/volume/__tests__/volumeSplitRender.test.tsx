// Split detail chart (start after the open): two sections on one Y scale, the right one restarting at 0.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { VolumeSparkline } from '../volumeParts'
import type { CurvePoint } from '../volumeModel'
import {
  canSplitChart, curveAt, leftOverlayPoints, periodRatioCurve, rightOverlayPoints, sectorPeerPeriodMedianCurve, splitCurveAtStart,
} from '../volumeSplit'

const DATE = '2026-12-11'
// 09:30 -> 13:00, 5-min points: volume 2x normal.
const curve = (k = 2, from = 570, to = 780): CurvePoint[] => {
  const out: CurvePoint[] = []
  for (let m = from; m <= to; m += 5) out.push({ m, cum: k * 1000 * (m - 565), base: 1000 * (m - 565) })
  return out
}

test('canSplitChart: only a start after the open with curve data at or before it', () => {
  const pts = curve()
  assert.equal(canSplitChart(pts, null), false)
  assert.equal(canSplitChart(pts, 570), false, 'the open itself does not split')
  assert.equal(canSplitChart(pts, 660), true)
  assert.equal(canSplitChart(curve(2, 700), 660), false, 'no point before the start')
  assert.equal(canSplitChart(pts, 960), false)
})

test('splitCurveAtStart: left ends at the interpolated start; right restarts at 0 and is later minus start', () => {
  const pts = curve()
  const sp = splitCurveAtStart(pts, 662)!
  const at = curveAt(pts, 662)!
  assert.deepEqual(sp.atStart, at)
  assert.deepEqual(sp.left[sp.left.length - 1], { m: 662, cum: at.cum, base: at.base })
  assert.ok(sp.left.every(p => p.m <= 662))
  assert.deepEqual(sp.right[0], { m: 662, cum: 0, base: 0 })
  const p700 = pts.find(p => p.m === 700)!
  const r700 = sp.right.find(p => p.m === 700)!
  assert.equal(r700.cum, p700.cum - at.cum)
  assert.equal(r700.base, p700.base - at.base)
})

test('period ratio: since-start ratio, and the right overlay starts at 0 on the stock normal since the start', () => {
  const bm = curve(1)
  const ratios = periodRatioCurve(bm, 660)
  assert.ok(ratios.length > 0 && ratios.every(r => r.m > 660 && Math.abs(r.ratio - 1) < 1e-9))
  const sp = splitCurveAtStart(curve(), 660)!
  const right = rightOverlayPoints(sp.right, ratios, 660)
  assert.deepEqual(right[0], { m: 660, v: 0 })
  const last = right[right.length - 1]
  const stockLast = sp.right[sp.right.length - 1]
  assert.ok(Math.abs(last.v - stockLast.base) / stockLast.base < 0.02, 'a 1.0x benchmark lies on the rebased normal line')
  assert.equal(leftOverlayPoints([{ m: 600, v: 1 }, { m: 700, v: 3 }], 650).at(-1)!.v, 2)
})

test('sector peers since the start: median of full-curve same-sector peers, null without a sector', () => {
  const curves = new Map<string, CurvePoint[]>([['X US', curve()], ...['A', 'B', 'C', 'D', 'E'].map(t => [`${t} US`, curve(3)] as [string, CurvePoint[]])])
  const sectors = new Map<string, string>([['X US', 'Energy'], ...['A', 'B', 'C', 'D', 'E'].map(t => [`${t} US`, 'Energy'] as [string, string])])
  const med = sectorPeerPeriodMedianCurve('X US', 'Energy', curves, sectors, 660)!
  assert.equal(med.peerCount, 5)
  assert.ok(med.points.every(p => Math.abs(p.ratio - 3) < 1e-9))
  assert.equal(sectorPeerPeriodMedianCurve('X US', '', curves, sectors, 660), null)
  assert.equal(sectorPeerPeriodMedianCurve('X US', 'Energy', curves, sectors, 660, 6)!.points.length, 0, 'under the peer minimum')
})

test('render: split markup with both sections, divider, captions and right-section overlay', () => {
  const pts = curve()
  const sp = splitCurveAtStart(pts, 660)!
  const right = rightOverlayPoints(sp.right, periodRatioCurve(curve(1), 660), 660)
  const html = renderToStaticMarkup(<VolumeSparkline points={pts} spikes={[]} sessionDate={DATE} ticker="KBR" startMin={660}
    overlays={[{ id: 'spy', title: 'spy', points: pts.map(p => ({ m: p.m, v: p.base })) }]} split splitOverlays={[{ id: 'spy', title: 'spy since', points: right }]} />)
  assert.match(html, /vol-spark--split/)
  assert.match(html, /data-section="before"/)
  assert.match(html, /data-section="after"/)
  assert.match(html, /11:00 AM/)
  assert.match(html, /BEFORE 11:00 AM/)
  assert.match(html, /RESTARTS AT 0/)
  assert.equal((html.match(/vol-spark-ovl--spy/g) ?? []).length, 2, 'left full-day SPY line and right since-start SPY line')
  assert.match(html, /restarting at 0/, 'aria label says the right section restarts')
})

test('render: no split without the flag, at the open, or with no start', () => {
  const pts = curve()
  for (const html of [
    renderToStaticMarkup(<VolumeSparkline points={pts} spikes={[]} sessionDate={DATE} ticker="KBR" startMin={660} />),
    renderToStaticMarkup(<VolumeSparkline points={pts} spikes={[]} sessionDate={DATE} ticker="KBR" startMin={570} split />),
    renderToStaticMarkup(<VolumeSparkline points={pts} spikes={[]} sessionDate={DATE} ticker="KBR" startMin={null} split />),
  ]) assert.ok(!html.includes('vol-spark--split'))
})
