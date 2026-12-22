import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyTrend, volumeTrend, TREND_ARROW } from '../volumeTrend'
import { recentRatio } from '../heatmap3/recentRatio'

// 5-minute points from 09:45 (585) to `last`; `rate(m)` = today's shares in the 5 min ending at m, normal = 20k / 5 min.
function curve(last: number, rate: (m: number) => number) {
  const pts = []
  let cum = 0, base = 0
  for (let m = 585; m <= last; m += 5) { cum += rate(m); base += 20_000; pts.push({ m, cum, base }) }
  return pts
}

test('classifyTrend bands', () => {
  assert.equal(classifyTrend(0.1, 6.4), 'stalled')
  assert.equal(classifyTrend(0.6, 2), 'fading')
  assert.equal(classifyTrend(1.0, 2), 'normal')
  assert.equal(classifyTrend(1.5, 2.1), 'sustained')
  assert.equal(classifyTrend(4, 2.1), 'accelerating')
  assert.equal(classifyTrend(1.3, 0.6), 'accelerating', 'picking up after a quiet day')
  assert.equal(classifyTrend(1.3, null), 'sustained')
})

test('late surge (NPO-like): accelerating', () => {
  const pts = curve(945, m => (m > 915 ? 100_000 : 30_000))
  const t = volumeTrend(pts, 945, false, 2.1)
  assert.equal(t.trend, 'accelerating')
  assert.equal(TREND_ARROW[t.trend!], '↑')
  assert.match(t.text, /^Accelerating: last 30 min at 5\.0x normal, above its 2\.1x so far/)
})

test('steady above normal all day (GSK-like): sustained', () => {
  const t = volumeTrend(curve(945, () => 26_000), 945, false, 1.3)
  assert.equal(t.trend, 'sustained')
})

test('early burst then quiet (POWWP-like): stalled', () => {
  const pts = curve(945, m => (m <= 610 ? 400_000 : 1_000))
  const t = volumeTrend(pts, 945, false, 6.4)
  assert.equal(t.trend, 'stalled')
  assert.match(t.text, /earlier surge is not continuing/)
})

test('slowing below normal: fading', () => {
  const pts = curve(945, m => (m <= 900 ? 60_000 : 12_000))
  assert.equal(volumeTrend(pts, 945, false, 2.5).trend, 'fading')
})

test('n/a before the open, before 10:00 and with too few points', () => {
  const pts = curve(945, () => 20_000)
  assert.equal(volumeTrend(pts, 945, true, 1).trend, null)
  assert.equal(volumeTrend(pts, 590, false, 1).reason, 'early')
  assert.equal(volumeTrend(curve(600, () => 20_000), 605, false, 1).reason, 'fewPoints')
})

test('recentRatio keeps its 15-minute default for the heatmap', () => {
  const pts = curve(945, m => (m > 930 ? 60_000 : 20_000))
  assert.equal(recentRatio(pts, 945, false).label, 'Last 15 min 3.0x')
  assert.equal(recentRatio(pts, 945, false, 30).label, 'Last 30 min 2.0x')
})

test('thin names still get an arrow, marked noisy (POWWP: tiny baseline, burst then quiet)', () => {
  const pts = []
  let cum = 0, base = 0
  for (let m = 585; m <= 945; m += 5) { cum += m <= 610 ? 1_200 : 0; base += 15; pts.push({ m, cum, base }) }
  const t = volumeTrend(pts, 945, false, 6.4)
  assert.equal(t.trend, 'stalled')
  assert.equal(t.noisy, true)
  assert.match(t.text, /Small baseline: noisy\.$/)
  assert.equal(volumeTrend(curve(945, () => 26_000), 945, false, 1.3).noisy, false)
})

test('n/a when the window has no normal volume at all', () => {
  const pts = [585, 590, 595, 600, 605, 610, 615, 620].map(m => ({ m, cum: 100, base: 0 }))
  assert.equal(volumeTrend(pts, 620, false, 1).reason, 'thin')
})
