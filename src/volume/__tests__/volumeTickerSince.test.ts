// Per-ticker start time overrides (tickerSince).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyBatch, buildRow, emptyFeed, isVolumeSince, loadTickerSince, recomputeFlags, resolveTickerSince, saveTickerSince,
  selectRows, sinceChoiceText, spikesByTicker, TICKER_SINCE_KEY, volumeSinceBadge, withTickerSince,
  type CurvePoint, type FeedState, type RowQuery, type TickerSinceMap, type VolumeAlert, type VolumeBatch, type VolumeStatus,
} from '../volumeModel'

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
const spike = (ticker: string, at: string, minuteEt: number): VolumeAlert => ({
  ...cum(ticker, at), alertId: DATE + ':' + ticker + ':spike5m:' + at, alertKind: 'spike5m', eventType: 'cross',
  cumVol: null, baseCumVol: null, cumRatio: null, volMult: 6.8, ret5ExcessPct: 5.8, minuteEt,
})
const status = (asOf: string): VolumeStatus => ({
  sessionDate: DATE, asOf, session: 'open', universeCount: 2812, medianRatio: 1.08,
  countAtOrAbove: { '2.0': 506 }, baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2,
})
const batch = (asOf: string, alerts: VolumeAlert[]): VolumeBatch => ({ status: status(asOf), alerts })

// Curve every 15 min from 09:45 (585) to 13:00 (780). 11:00 anchor: cum 3.0M, base 2.0M.
const CURVE: CurvePoint[] = [
  { m: 585, cum: 1_000_000, base: 900_000 },
  { m: 600, cum: 1_500_000, base: 1_200_000 },
  { m: 630, cum: 2_200_000, base: 1_600_000 },
  { m: 660, cum: 3_000_000, base: 2_000_000 },
  { m: 675, cum: 3_300_000, base: 2_200_000 },
  { m: 690, cum: 3_600_000, base: 2_500_000 },
  { m: 720, cum: 4_200_000, base: 3_000_000 },
  { m: 780, cum: 5_000_000, base: 3_500_000 },
]

/**
 * AAA, BBB, DDD share one curve and one day: 2.0x for the day, 1.333x since 11:00.
 * AAA has spikes at 10:30 and 12:15. News flag on DDD.
 */
function scenario() {
  const watch = new Set(['AAA US', 'BBB US', 'DDD US'])
  const at = { minuteEt: 780, cumVol: 5_000_000, baseCumVol: 3_500_000, cumRatio: 2.0, firstCrossedAt12: T('15:00:00') }
  const s: FeedState = applyBatch(emptyFeed(), batch(T('18:02:15'), [
    cum('AAA US', T('18:00:00'), { ...at, price: 20 }),
    cum('BBB US', T('18:00:00'), { ...at, price: 5 }),
    cum('DDD US', T('18:00:00'), { ...at, price: 8, newsPrior120m: true }),
    spike('AAA US', T('15:30:00'), 630),
    spike('AAA US', T('17:15:00'), 735),
  ]), Date.parse(T('18:02:15')))
  s.loaded = true
  recomputeFlags(s, watch)
  for (const t of watch) s.curves.set(t, CURVE)
  return { s, watch }
}
const Q: RowQuery = { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 }
const rowsOf = (sel: ReturnType<typeof selectRows>) => [...sel.rows, ...sel.quiet]
const find = (sel: ReturnType<typeof selectRows>, t: string) => rowsOf(sel).find(r => r.ticker === t)!

test('resolveTickerSince: own override, else global; normalized and bare keys; invalid values ignored', () => {
  assert.deepEqual(resolveTickerSince('AAA US', 'open', undefined), { value: 'open', overridden: false })
  assert.deepEqual(resolveTickerSince('AAA US', 'open', {}), { value: 'open', overridden: false })
  assert.deepEqual(resolveTickerSince('AAA US', 'open', { 'AAA US': 660 }), { value: 660, overridden: true })
  assert.deepEqual(resolveTickerSince('aaa us', 660, { 'AAA US': 'open' }), { value: 'open', overridden: true })
  assert.deepEqual(resolveTickerSince('AAA US', 'open', { AAA: 'last1h' }), { value: 'last1h', overridden: true })
  assert.deepEqual(resolveTickerSince('BBB US', 660, { 'AAA US': 'open' }), { value: 660, overridden: false })
  assert.deepEqual(resolveTickerSince('AAA US', 'open', { 'AAA US': 662 as number }), { value: 'open', overridden: false })
  assert.deepEqual(resolveTickerSince('AAA US', 'open', JSON.parse('{"constructor": 660}')), { value: 'open', overridden: false })
})

test('isVolumeSince, volumeSinceBadge, sinceChoiceText', () => {
  for (const v of ['open', 'last1h', 575, 660, 955]) assert.ok(isVolumeSince(v), String(v))
  for (const v of [570, 960, 662, 660.5, '660', null, undefined, NaN, 'OPEN']) assert.ok(!isVolumeSince(v), String(v))
  assert.deepEqual([660, 615, 780, 'open', 'last1h'].map(v => volumeSinceBadge(v as never)), ['11:00', '10:15', '1:00', 'Open', 'Last 1h'])
  assert.deepEqual([660, 'open', 'last1h'].map(v => sinceChoiceText(v as never)), ['11:00 AM', 'Open', 'Last 1h'])
})

test('no overrides (absent or empty tickerSince): rows exactly as before, no override metadata', () => {
  const { s, watch } = scenario()
  for (const since of [undefined, 'open', 660, 'last1h'] as const) {
    const base = selectRows(s, watch, { ...Q, since })
    assert.deepEqual(selectRows(s, watch, { ...Q, since, tickerSince: {} }), base)
    for (const r of rowsOf(base)) { assert.equal(r.sinceOverridden, undefined); assert.equal(r.sinceSpec, undefined) }
  }
})

test('different start times per ticker in one selectRows call: ratio, flag, crossed, $ vol, spikes, metadata', () => {
  const { s, watch } = scenario()
  // Global Open; AAA overridden to 11:00; DDD overridden to Open (explicit); BBB follows global.
  const sel = selectRows(s, watch, { ...Q, since: 'open', tickerSince: { 'AAA US': 660, 'DDD US': 'open' } })
  const aaa = find(sel, 'AAA US'), bbb = find(sel, 'BBB US'), ddd = find(sel, 'DDD US')

  assert.equal(aaa.sinceOverridden, true)
  assert.equal(aaa.sinceSpec, 660)
  assert.equal(aaa.sinceMin, 660)
  assert.ok(Math.abs(aaa.ratio! - 2_000_000 / 1_500_000) < 1e-12)
  assert.equal(aaa.flagged, true)
  assert.equal(aaa.dollarVol, 20 * 2_000_000)
  assert.equal(aaa.crossedAtMs, Date.parse(T('16:15:00')))
  assert.deepEqual(aaa.spikes.map(x => x.minuteEt), [735])

  // BBB follows the global Open: whole-day values, detector crossing time, both spikes.
  assert.equal(bbb.sinceOverridden, undefined)
  assert.equal(bbb.sinceMin, undefined)
  assert.equal(bbb.ratio, 2.0)
  assert.equal(bbb.dollarVol, 5 * 5_000_000)
  assert.equal(bbb.crossedAtMs, Date.parse(T('15:00:00')))

  // Explicit 'open' override while global is Open: same numbers as Open, but marked as overridden.
  assert.equal(ddd.sinceOverridden, true)
  assert.equal(ddd.sinceSpec, 'open')
  assert.equal(ddd.ratio, 2.0)
  assert.equal(ddd.sinceMin, undefined)

  // Same rows built directly with the resolved start.
  assert.equal(buildRow(s, 'AAA US', watch, spikesByTicker(s.spikes), 660).ratio, aaa.ratio)
})

test("global 11:00 with one ticker overridden back to 'open' keeps that ticker on the whole day", () => {
  const { s, watch } = scenario()
  const sel = selectRows(s, watch, { ...Q, since: 660, tickerSince: { 'BBB US': 'open' } })
  const aaa = find(sel, 'AAA US'), bbb = find(sel, 'BBB US')
  assert.equal(aaa.sinceMin, 660)
  assert.equal(aaa.sinceOverridden, undefined)
  assert.ok(Math.abs(aaa.ratio! - 4 / 3) < 1e-12)
  assert.equal(bbb.sinceOverridden, true)
  assert.equal(bbb.sinceSpec, 'open')
  assert.equal(bbb.sinceMin, undefined)
  assert.equal(bbb.ratio, 2.0)
  assert.equal(bbb.dollarVol, 5 * 5_000_000)
  assert.equal(bbb.crossedAtMs, Date.parse(T('15:00:00')))
})

test("sorting, filtering and counts use each ticker's own start time", () => {
  const { s, watch } = scenario()
  // BBB: 1.0x for the day (quiet), 0.1x since 11:00.
  s.curves.set('BBB US', [
    { m: 585, cum: 800_000, base: 500_000 }, { m: 660, cum: 1_900_000, base: 1_000_000 },
    { m: 720, cum: 1_950_000, base: 1_500_000 }, { m: 780, cum: 2_000_000, base: 2_000_000 },
  ])
  s.latest.set('BBB US', { ...s.latest.get('BBB US')!, cumVol: 2_000_000, baseCumVol: 2_000_000, cumRatio: 1.0 })
  s.flags.delete('BBB US')
  recomputeFlags(s, watch)
  // DDD: 2.0x for the day; give it a curve that is 3.0x since 11:00 (1.5M / 0.5M).
  s.curves.set('DDD US', [
    { m: 585, cum: 1_000_000, base: 900_000 }, { m: 660, cum: 3_500_000, base: 3_000_000 },
    { m: 780, cum: 5_000_000, base: 3_500_000 },
  ])
  const ov = { 'DDD US': 660 }   // global Open; only DDD measured since 11:00
  const byRatio = selectRows(s, watch, { ...Q, sort: 'ratio', tickerSince: ov })
  // DDD 3.0x (since 11:00) ahead of AAA 2.0x (day); BBB quiet.
  assert.deepEqual(byRatio.rows.map(r => r.ticker), ['DDD US', 'AAA US'])
  assert.deepEqual(byRatio.quiet.map(r => r.ticker), ['BBB US'])
  assert.equal(find(byRatio, 'DDD US').ratio, 3)
  // Without the override DDD is 2.0x like AAA, ordered by $ vol (AAA 20 * 5M > DDD 8 * 5M).
  assert.deepEqual(selectRows(s, watch, { ...Q, sort: 'ratio' }).rows.map(r => r.ticker), ['AAA US', 'DDD US'])

  const dollar = selectRows(s, watch, { ...Q, sort: 'dollar', tickerSince: ov })
  assert.equal(find(dollar, 'DDD US').dollarVol, 8 * 1_500_000)
  assert.equal(find(dollar, 'AAA US').dollarVol, 20 * 5_000_000)
  assert.deepEqual(dollar.rows.map(r => r.ticker), ['AAA US', 'DDD US'])

  const crossed = selectRows(s, watch, { ...Q, sort: 'crossed', tickerSince: ov })
  assert.equal(find(crossed, 'DDD US').crossedAtMs, Date.parse(T('18:00:00')))
  assert.equal(find(crossed, 'AAA US').crossedAtMs, Date.parse(T('15:00:00')))
  assert.deepEqual(crossed.rows.map(r => r.ticker), ['DDD US', 'AAA US'])

  assert.deepEqual(rowsOf(selectRows(s, watch, { ...Q, sort: 'az', tickerSince: ov })).map(r => r.ticker).sort(), ['AAA US', 'BBB US', 'DDD US'])
  const newsFirst = selectRows(s, watch, { ...Q, sort: 'news', tickerSince: ov })
  assert.equal(newsFirst.rows[0].ticker, 'DDD US') // tier 2 + news

  // Flagged filter uses DDD's window flag; BBB stays out.
  const flagged = selectRows(s, watch, { ...Q, show: 'flagged', tickerSince: ov })
  assert.deepEqual(flagged.rows.map(r => r.ticker).sort(), ['AAA US', 'DDD US'])
  assert.equal(flagged.quiet.length, 0)
  assert.deepEqual(rowsOf(selectRows(s, watch, { ...Q, news: 'with', tickerSince: ov })).map(r => r.ticker), ['DDD US'])
  assert.deepEqual(rowsOf(selectRows(s, watch, { ...Q, news: 'without', tickerSince: ov })).map(r => r.ticker).sort(), ['AAA US', 'BBB US'])

  // Market scope: same per-ticker windows.
  const market = selectRows(s, watch, { ...Q, scope: 'market', tickerSince: ov })
  assert.equal(find(market, 'DDD US').sinceMin, 660)
  assert.equal(find(market, 'DDD US').ratio, 3)
  assert.equal(find(market, 'AAA US').sinceMin, undefined)
  assert.equal(market.marketTotal, 3)
})

test('withTickerSince: set, replace, and Default (null) removes only that ticker', () => {
  let m: TickerSinceMap = {}
  m = withTickerSince(m, 'aaa us', 660)
  m = withTickerSince(m, 'BBB US', 'open')
  assert.deepEqual(m, { 'AAA US': 660, 'BBB US': 'open' })
  m = withTickerSince(m, 'AAA US', 'last1h')
  assert.deepEqual(m, { 'AAA US': 'last1h', 'BBB US': 'open' })
  const before = { ...m }
  assert.deepEqual(withTickerSince(m, 'AAA US', null), { 'BBB US': 'open' })
  assert.deepEqual(m, before, 'input not mutated')
  assert.deepEqual(withTickerSince(m, 'AAA US', 661), m, 'invalid value ignored')
})

function memStorage(initial: Record<string, string> = {}) {
  const data = { ...initial }
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => { data[k] = v },
    removeItem: (k: string) => { delete data[k] },
  }
}

test('localStorage: saved per sessionDate, validated on load, cleared on a new trading day', () => {
  const st = memStorage()
  saveTickerSince(DATE, { 'AAA US': 660, 'BBB US': 'open', 'DDD US': 'last1h' }, st)
  assert.deepEqual(JSON.parse(st.data[TICKER_SINCE_KEY]), { date: DATE, overrides: { 'AAA US': 660, 'BBB US': 'open', 'DDD US': 'last1h' } })
  assert.deepEqual(loadTickerSince(DATE, st), { 'AAA US': 660, 'BBB US': 'open', 'DDD US': 'last1h' })
  // Next trading day: yesterday's overrides are not used.
  assert.deepEqual(loadTickerSince('2026-12-14', st), {})
  assert.deepEqual(loadTickerSince(null, st), {})
  // Clearing all removes the entry.
  saveTickerSince(DATE, {}, st)
  assert.equal(st.data[TICKER_SINCE_KEY], undefined)

  const bad = (raw: string) => loadTickerSince(DATE, memStorage({ [TICKER_SINCE_KEY]: raw }))
  assert.deepEqual(bad('{not json'), {})
  assert.deepEqual(bad('null'), {})
  assert.deepEqual(bad('[]'), {})
  assert.deepEqual(bad(JSON.stringify({ date: DATE })), {})
  assert.deepEqual(bad(JSON.stringify({ date: DATE, overrides: [] })), {})
  assert.deepEqual(bad(JSON.stringify({ date: DATE, overrides: 'x' })), {})
  assert.deepEqual(bad(JSON.stringify({ overrides: { 'AAA US': 660 } })), {})
  // Malformed entries are skipped, valid ones kept and normalized.
  assert.deepEqual(bad(JSON.stringify({ date: DATE, overrides: {
    'aaa us': 660, 'BBB US': 'open', 'CCC US': 'last1h', 'D US': 662, 'E US': 570, 'F US': 960, 'G US': '660',
    'H US': null, 'I US': 'yesterday', ' ': 660, 'J US': 660.5,
  } })), { 'AAA US': 660, 'BBB US': 'open', 'CCC US': 'last1h' })
})

test('localStorage unavailable (throws) is safe', () => {
  const throwing = {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('denied') },
    removeItem: () => { throw new Error('denied') },
  }
  assert.deepEqual(loadTickerSince(DATE, throwing), {})
  saveTickerSince(DATE, { 'AAA US': 660 }, throwing)
  // No storage argument and no global localStorage (Node): also safe.
  assert.deepEqual(loadTickerSince(DATE), {})
  saveTickerSince(DATE, { 'AAA US': 660 })
})
