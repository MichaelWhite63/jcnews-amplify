import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyBatch, buildRow, effectiveSinceMin, emptyFeed, fmtMinEt, latestDataMin, rebaseCurve, recomputeFlags, selectRows, sinceLabel,
  spikesByTicker, SINCE_CHOICES, type CurvePoint, type FeedState, type RowQuery, type VolumeAlert, type VolumeBatch, type VolumeStatus,
} from '../volumeModel'
import { fmtTimeET } from '../../timelineParts'

const DATE = '2026-12-11'
const T = (hhmmss: string) => DATE + 'T' + hhmmss + 'Z'

function cum(ticker: string, at: string, x: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    alertId: DATE + ':' + ticker + ':cumVolume:update:' + at, alertKind: 'cumVolume', eventType: 'update', ticker,
    onWatchlist: false, detectedAt: at, minuteEt: 630, cumVol: 1_000_000, baseCumVol: 500_000, cumRatio: 2,
    price: 10, pctChange: 1, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: false, newsHeadline: null, newsAt: null, volMult: null, moveMult: null, ret5ExcessPct: null,
    ret5RawPct: null, vol5: null, baseVol5: null, strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    ...x,
  }
}
const spike = (ticker: string, at: string, minuteEt: number | null): VolumeAlert => ({
  ...cum(ticker, at), alertId: DATE + ':' + ticker + ':spike5m:' + at, alertKind: 'spike5m', eventType: 'cross',
  cumVol: null, baseCumVol: null, cumRatio: null, volMult: 6.8, ret5ExcessPct: 5.8, minuteEt,
})
const status = (asOf: string, x: Partial<VolumeStatus> = {}): VolumeStatus => ({
  sessionDate: DATE, asOf, session: 'open', universeCount: 2812, medianRatio: 1.08,
  countAtOrAbove: { '2.0': 506 }, baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2, ...x,
})
const batch = (asOf: string, alerts: VolumeAlert[], x: Partial<VolumeStatus> = {}): VolumeBatch => ({ status: status(asOf, x), alerts })

function feed(alerts: VolumeAlert[], watch: Set<string>, asOf = '18:02:15'): FeedState {
  const s = applyBatch(emptyFeed(), batch(T(asOf), alerts), Date.parse(T(asOf)))
  s.loaded = true
  recomputeFlags(s, watch)
  return s
}

const Q: RowQuery = { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 }

// Curve every 15 min from 09:45 (585) to 13:00 (780). Anchor at 11:00 (660): cum 3.0M, base 2.0M.
const CURVE: CurvePoint[] = [
  { m: 585, cum: 1_000_000, base: 900_000 },
  { m: 600, cum: 1_500_000, base: 1_200_000 },
  { m: 630, cum: 2_200_000, base: 1_600_000 },
  { m: 660, cum: 3_000_000, base: 2_000_000 },
  { m: 675, cum: 3_300_000, base: 2_200_000 },   // since 11:00: 0.3M / 0.2M = 1.5x
  { m: 690, cum: 3_600_000, base: 2_500_000 },   // 0.6M / 0.5M = 1.2x
  { m: 720, cum: 4_200_000, base: 3_000_000 },   // 1.2M / 1.0M = 1.2x
  { m: 780, cum: 5_000_000, base: 3_500_000 },   // 2.0M / 1.5M = 1.333x
]

function scenario() {
  const watch = new Set(['AAA US', 'BBB US', 'CCC US'])
  const s = feed([
    // AAA: 2.0x for the day (flagged), 1.33x since 11:00 (still flagged at 1.2x)
    cum('AAA US', T('18:00:00'), { minuteEt: 780, cumVol: 5_000_000, baseCumVol: 3_500_000, cumRatio: 2.0, price: 20,
      firstCrossedAt12: T('15:00:00') }),
    // BBB: 1.0x for the day (quiet), but heavy since 11:00
    cum('BBB US', T('18:00:00'), { minuteEt: 780, cumVol: 2_000_000, baseCumVol: 2_000_000, cumRatio: 1.0, price: 5 }),
    // CCC: curve starts after 11:00 -> no anchor
    cum('CCC US', T('18:00:00'), { minuteEt: 780, cumVol: 900_000, baseCumVol: 300_000, cumRatio: 3.0 }),
    spike('AAA US', T('15:30:00'), 630),
    spike('AAA US', T('17:15:00'), 735),
    spike('AAA US', T('17:20:00'), null),
  ], watch)
  s.curves.set('AAA US', CURVE)
  s.curves.set('BBB US', [
    { m: 585, cum: 800_000, base: 500_000 }, { m: 660, cum: 1_000_000, base: 1_000_000 },
    { m: 720, cum: 1_600_000, base: 1_300_000 }, { m: 780, cum: 2_000_000, base: 2_000_000 },
  ])
  s.curves.set('CCC US', [{ m: 700, cum: 500_000, base: 150_000 }, { m: 780, cum: 900_000, base: 300_000 }])
  return { s, watch }
}

test('SINCE choices: 09:35 through 15:55 in 5-minute steps; labels', () => {
  assert.equal(SINCE_CHOICES[0], 575)
  assert.equal(SINCE_CHOICES[SINCE_CHOICES.length - 1], 955)
  assert.ok(SINCE_CHOICES.every((m, i) => i === 0 || m - SINCE_CHOICES[i - 1] === 5))
  assert.deepEqual([570, 575, 600, 660, 720, 780, 955].map(fmtMinEt), ['9:30 AM', '9:35 AM', '10:00 AM', '11:00 AM', '12:00 PM', '1:00 PM', '3:55 PM'])
  assert.equal(sinceLabel('last1h', 895), 'Last 1h · 2:55 PM')
  assert.equal(sinceLabel(660, 660), '11:00 AM')
})

test("'open' (or no since) leaves the rows exactly as before", () => {
  const { s, watch } = scenario()
  for (const scope of ['watchlist', 'market'] as const) {
    const before = selectRows(s, watch, { ...Q, scope })
    assert.deepEqual(selectRows(s, watch, { ...Q, scope, since: 'open' }), before)
  }
  const row = buildRow(s, 'AAA US', watch, spikesByTicker(s.spikes))
  assert.equal(row.ratio, 2.0)
  assert.equal(row.sinceMin, undefined)
  assert.equal(row.crossedAtMs, Date.parse(T('15:00:00')))
  assert.equal(effectiveSinceMin('open', 780), null)
  assert.equal(effectiveSinceMin(undefined, 780), null)
})

test("'last1h' is 60 min before the latest data, snapped down to 5 minutes, never before the open", () => {
  assert.equal(effectiveSinceMin('last1h', 957), 895)   // 3:57 PM -> 2:55 PM
  assert.equal(effectiveSinceMin('last1h', 955), 895)
  assert.equal(effectiveSinceMin('last1h', 662), 600)
  assert.equal(effectiveSinceMin('last1h', 631), null)  // 10:31, within the first hour: the open
  assert.equal(effectiveSinceMin('last1h', 630), null)
  assert.equal(effectiveSinceMin('last1h', null), null)
  assert.equal(effectiveSinceMin(660, 780), 660)
  const { s } = scenario()
  assert.equal(latestDataMin(s), 782) // status asOf 18:02:15Z = 13:02 ET
})

test('since 11:00: ratio = (cum - cum_11) / (base - base_11), re-flags, re-times the cross, filters spikes, $ vol from the window', () => {
  const { s, watch } = scenario()
  const sel = selectRows(s, watch, { ...Q, since: 660 })
  const all = [...sel.rows, ...sel.quiet]
  const aaa = all.find(r => r.ticker === 'AAA US')!
  assert.equal(aaa.sinceMin, 660)
  assert.ok(Math.abs(aaa.ratio! - 2_000_000 / 1_500_000) < 1e-12)
  assert.equal(aaa.windowCumVol, 2_000_000)
  assert.equal(aaa.windowBaseCumVol, 1_500_000)
  assert.equal(aaa.flagged, true)
  assert.equal(aaa.dollarVol, 20 * 2_000_000)
  // First curve point after 11:00 at or above 1.2x: 11:15 (675) at 1.5x.
  assert.equal(aaa.crossedAtMs, Date.parse(T('16:15:00')))
  assert.equal(fmtTimeET(aaa.crossedAtMs!), '11:15 AM')
  // Spikes: 10:30 dropped, 12:15 kept, 12:20 (no minuteEt, from detectedAt) kept.
  assert.deepEqual(aaa.spikes.map(x => x.detectedAt).sort(), [T('17:15:00'), T('17:20:00')])

  const bbb = all.find(r => r.ticker === 'BBB US')!
  assert.equal(bbb.ratio, 1.0 / 1.0)
  assert.equal(bbb.flagged, false)
  // BBB since 11:00 is in the quiet group (1.0x, no spike since 11:00).
  assert.ok(sel.quiet.some(r => r.ticker === 'BBB US'))
  // BBB since 10:30 (anchor 10:00): 1.2M / 1.5M = 0.8x. Since 11:15 (anchor 11:00): same window as 11:00.
  const bbb1030 = buildRow(s, 'BBB US', watch, new Map(), 630)
  assert.ok(Math.abs(bbb1030.ratio! - 1_200_000 / 1_500_000) < 1e-12)
  assert.equal(buildRow(s, 'BBB US', watch, new Map(), 675).ratio, bbb.ratio)
})

test('since 11:00: a ticker whose curve starts after 11:00 has no data (never subtracts 0)', () => {
  const { s, watch } = scenario()
  const ccc = [...selectRows(s, watch, { ...Q, since: 660 }).rows, ...selectRows(s, watch, { ...Q, since: 660 }).quiet]
    .find(r => r.ticker === 'CCC US')!
  assert.equal(ccc.noData, true)
  assert.equal(ccc.ratio, null)
  assert.equal(ccc.flagged, false)
  assert.equal(ccc.crossedAtMs, null)
  assert.equal(ccc.dollarVol, null)
  assert.equal(ccc.windowCumVol, null)
})

test('since at or after the latest minute, or no baseline growth in the window: no data', () => {
  const { s, watch } = scenario()
  const late = buildRow(s, 'AAA US', watch, new Map(), 780)
  assert.equal(late.noData, true)
  s.latest.set('AAA US', { ...s.latest.get('AAA US')!, baseCumVol: 2_000_000 })
  assert.equal(buildRow(s, 'AAA US', watch, new Map(), 660).noData, true)
})

test('non-watchlist names use the 2.0x threshold in the window', () => {
  const { s } = scenario()
  const row = buildRow(s, 'AAA US', new Set(), new Map(), 660)
  assert.equal(row.threshold, 2.0)
  assert.equal(row.flagged, false) // 1.33x
  assert.equal(row.crossedAtMs, null)
})

test('flagged now but no curve point crossed (latest minute inside the last bucket): crossed = latest detection', () => {
  const { s, watch } = scenario()
  s.curves.set('BBB US', [{ m: 660, cum: 1_000_000, base: 1_000_000 }, { m: 700, cum: 1_100_000, base: 1_100_000 }])
  s.latest.set('BBB US', { ...s.latest.get('BBB US')!, minuteEt: 704, cumVol: 1_500_000, baseCumVol: 1_200_000 })
  const row = buildRow(s, 'BBB US', watch, new Map(), 660)
  assert.ok(Math.abs(row.ratio! - 2.5) < 1e-12)
  assert.equal(row.flagged, true)
  assert.equal(row.crossedAtMs, Date.parse(T('18:00:00')))
})

test('rebaseCurve: unchanged for the open; otherwise (since, 0, 0) then later points minus the anchor', () => {
  assert.deepEqual(rebaseCurve(CURVE, null), { points: CURVE, anchor: null })
  const r = rebaseCurve(CURVE, 660)
  assert.deepEqual(r.anchor, { m: 660, cum: 3_000_000, base: 2_000_000 })
  assert.deepEqual(r.points[0], { m: 660, cum: 0, base: 0 })
  assert.deepEqual(r.points.map(p => p.m), [660, 675, 690, 720, 780])
  assert.deepEqual(r.points[r.points.length - 1], { m: 780, cum: 2_000_000, base: 1_500_000 })
  // Start between points: anchor is the last point at or before it.
  assert.deepEqual(rebaseCurve(CURVE, 665).anchor, { m: 660, cum: 3_000_000, base: 2_000_000 })
  assert.deepEqual(rebaseCurve(CURVE, 665).points[0], { m: 665, cum: 0, base: 0 })
  assert.deepEqual(rebaseCurve(CURVE, 580), { points: [], anchor: null })
})

test('real detector curve (PFE, 2026-12-15): since 11:00 matches the curve arithmetic', () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/heatmap3.curves.2026-12-15.json', import.meta.url), 'utf8'))
  const pts: CurvePoint[] = fx['PFE US'].points
  const at = (m: number) => pts.filter(p => p.m <= m).pop()!
  const last = pts[pts.length - 1]
  const anchor = at(660)
  const s = emptyFeed()
  s.sessionDate = '2026-12-15'
  s.curves.set('PFE US', pts)
  s.latest.set('PFE US', cum('PFE US', '2026-12-15T20:47:31Z', { minuteEt: last.m, cumVol: last.cum, baseCumVol: last.base }))
  const row = buildRow(s, 'PFE US', new Set(['PFE US']), new Map(), 660)
  assert.ok(Math.abs(row.ratio! - (last.cum - anchor.cum) / (last.base - anchor.base)) < 1e-12)
  assert.equal(row.windowCumVol, last.cum - anchor.cum)
})
