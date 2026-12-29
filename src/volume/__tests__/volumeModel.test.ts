import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyBatch, applySnapshot, barFraction, BAR_BELOW_ONE, chipFor, contrastRatio, cumAt, dayChangeOf, emptyFeed, fmtDayChange, formatTitle, isVolumePageEnabled,
  marketPhase, nextFlag, pruneMarket, ratioBuckets, recomputeFlags, selectRows, sparkGeometry, stableOrder,
  SPARK_PAD_TOP, HEAT_BUCKETS, heatCellClass, latestCurveMin, tierOf, TIER_TEXT, visibleHeatBuckets, titleCount, watchFlaggedCount, type FeedState, type RowQuery, type VolumeAlert,
  type VolumeBatch, type VolumeStatus,
} from '../volumeModel'

const DATE = '2026-12-11'
const T = (hhmmss: string, date = DATE) => `${date}T${hhmmss}Z`
const ms = (hhmmss: string, date = DATE) => Date.parse(T(hhmmss, date))

function cum(ticker: string, at: string, x: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    alertId: `${DATE}:${ticker}:cumVolume:update:${at}`, alertKind: 'cumVolume', eventType: 'update', ticker,
    onWatchlist: false, detectedAt: at, minuteEt: 630, cumVol: 1_000_000, baseCumVol: 500_000, cumRatio: 2,
    price: 10, pctChange: 1, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: false, newsHeadline: null, newsAt: null, volMult: null, moveMult: null, ret5ExcessPct: null,
    ret5RawPct: null, vol5: null, baseVol5: null, strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    ...x,
  }
}
const spike = (ticker: string, at: string, x: Partial<VolumeAlert> = {}): VolumeAlert => ({
  ...cum(ticker, at), alertId: `${DATE}:${ticker}:spike5m:${at}`, alertKind: 'spike5m', eventType: 'cross',
  cumVol: null, baseCumVol: null, cumRatio: null, volMult: 6.8, ret5ExcessPct: 5.8, minuteEt: 612, ...x,
})
const status = (asOf: string, x: Partial<VolumeStatus> = {}): VolumeStatus => ({
  sessionDate: DATE, asOf, session: 'open', universeCount: 2812, medianRatio: 1.08,
  countAtOrAbove: { '2.0': 506 }, baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2, ...x,
})
const batch = (asOf: string, alerts: VolumeAlert[], x: Partial<VolumeStatus> = {}): VolumeBatch => ({ status: status(asOf, x), alerts })

function feed(alerts: VolumeAlert[], watch: Set<string>, asOf = '15:42:15'): FeedState {
  const s = applyBatch(emptyFeed(), batch(T(asOf), alerts), ms(asOf))
  s.loaded = true
  recomputeFlags(s, watch)
  return s
}

const Q: RowQuery = { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 }

// ── flag ─────────────────────────────────────────────────────────────────────

test('flag: only the exact value "true" turns the page on', () => {
  assert.deepEqual(['true', 'TRUE', '1', 'yes', '', undefined, null, 'false'].map(isVolumePageEnabled),
    [true, false, false, false, false, false, false, false])
})

// ── thresholds and hysteresis ────────────────────────────────────────────────

test('watchlist names: flag at 1.2, stay flagged down to 1.1, clear below 1.1', () => {
  const walk = (ratios: number[]) => {
    let m: ReturnType<typeof nextFlag> | undefined
    return ratios.map(r => (m = nextFlag(m, r, true)).flagged)
  }
  assert.deepEqual(walk([1.19, 1.2, 1.15, 1.1, 1.09, 1.15, 1.2]), [false, true, true, true, false, false, true])
})

test('other names: flag at 2.0, stay flagged down to 1.8, clear below 1.8', () => {
  let m: ReturnType<typeof nextFlag> | undefined
  const seq = [1.5, 1.99, 2.0, 1.85, 1.8, 1.79, 1.9].map(r => (m = nextFlag(m, r, false)).flagged)
  assert.deepEqual(seq, [false, false, true, true, true, false, false])
  assert.equal(nextFlag(undefined, null, true).flagged, false, 'no data is never flagged')
})

test('membership change re-decides the flag under the new threshold', () => {
  // 1.5x, not on the watchlist: not flagged. Joins the watchlist: flagged at once.
  const a = nextFlag(undefined, 1.5, false)
  assert.equal(a.flagged, false)
  assert.equal(nextFlag(a, 1.5, true).flagged, true)
  // 1.9x flagged as a watchlist name, then leaves the watchlist: below 2.0, so not flagged (no 1.8 hysteresis).
  const b = nextFlag(nextFlag(undefined, 1.9, true), 1.9, true)
  assert.equal(b.flagged, true)
  assert.equal(nextFlag(b, 1.9, false).flagged, false)
})

// ── tiers, bars, colors ──────────────────────────────────────────────────────

test('tiers: 1.2 / 2 / 5 boundaries', () => {
  assert.deepEqual([null, 0.7, 1.19, 1.2, 1.99, 2, 4.99, 5, 12].map(tierOf), [0, 0, 0, 1, 1, 2, 2, 3, 3])
})

test('bar: 0x..1.0x squeezed into the first 9%, square-root 1.0x..6x after, capped at 6x', () => {
  assert.equal(barFraction(0), 0)
  assert.equal(barFraction(null), 0)
  assert.equal(barFraction(6), 1)
  assert.equal(barFraction(20), 1)
  assert.ok(Math.abs(barFraction(1) - BAR_BELOW_ONE) < 1e-9, '1.0x at 9%')
  assert.ok(BAR_BELOW_ONE <= 0.10, 'below 1.0x takes at most 10% (was ~41%)')
  assert.ok(Math.abs(barFraction(0.5) - BAR_BELOW_ONE / 2) < 1e-9, 'below 1.0x linear in the narrow stretch')
  // Above 1.0x the spacing keeps the old square-root shape, stretched over the remaining 91%.
  const oldScale = (r: number) => Math.sqrt(Math.min(r, 6)) / Math.sqrt(6)
  for (const r of [1.2, 1.5, 2, 3, 5]) {
    const want = BAR_BELOW_ONE + (oldScale(r) - oldScale(1)) / (1 - oldScale(1)) * (1 - BAR_BELOW_ONE)
    assert.ok(Math.abs(barFraction(r) - want) < 1e-9, String(r))
  }
  const xs = [0, 0.5, 0.9, 1, 1.1, 1.2, 1.5, 2, 2.4, 3, 4, 5, 6].map(barFraction)
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] > xs[i - 1], 'monotonic')
  assert.ok(barFraction(1.2) - barFraction(1) > 0.04, 'watchlist threshold clear of the 1.0x mark')
  assert.ok(barFraction(2) - barFraction(1) > 0.2, 'market threshold clear of the 1.0x mark')
})


test('tier text colors meet 4.5:1 in both themes and step in lightness', () => {
  for (const theme of ['dark', 'light'] as const) {
    const c = TIER_TEXT[theme]
    for (const t of [1, 2, 3] as const) assert.ok(contrastRatio(c[t], c.bg) >= 4.5, `${theme} tier ${t}: ${contrastRatio(c[t], c.bg).toFixed(2)}`)
    assert.ok(Math.abs(contrastRatio(c[1], c.bg) - contrastRatio(c[2], c.bg)) > 1, `${theme}: tiers 1 and 2 differ in lightness`)
  }
})

// ── batch reduction and snapshot merge ───────────────────────────────────────

test('batches: latest state per ticker, curve points, deduped spikes; older session ignored', () => {
  const s = emptyFeed()
  applyBatch(s, batch(T('15:30:15'), [cum('AAPL US', T('15:30:00'), { cumRatio: 1.25, firstCrossedAt12: T('15:30:00'), minuteEt: 630 })]), 1)
  applyBatch(s, batch(T('15:42:15'), [
    cum('AAPL US', T('15:42:00'), { eventType: 'tick', cumRatio: 1.3, minuteEt: 642 }),
    spike('MEI US', T('15:41:02')),
  ]), 2)
  applyBatch(s, batch(T('15:42:30'), [spike('MEI US', T('15:41:02'))]), 3)
  assert.equal(s.latest.get('AAPL US')!.cumRatio, 1.3)
  assert.equal(s.latest.get('AAPL US')!.firstCrossedAt12, T('15:30:00'))
  assert.deepEqual(s.curves.get('AAPL US')!.map(p => p.m), [630, 642])
  assert.equal(s.spikes.length, 1)
  assert.equal(s.lastUpdateMs, 3)
  applyBatch(s, { ...batch(T('20:00:00', '2026-12-10'), [cum('OLD US', T('20:00:00', '2026-12-10'))]), status: status(T('20:00:00', '2026-12-10'), { sessionDate: '2026-12-10' }) }, 4)
  assert.ok(!s.latest.has('OLD US'), 'a batch from an earlier session is ignored')
})

test('snapshot then buffered events; a new session date resets everything', () => {
  const s = emptyFeed()
  applySnapshot(s, {
    sessionDate: DATE, status: status(T('15:40:00')),
    latest: [cum('NVDA US', T('15:40:00'), { cumRatio: 3.0, minuteEt: 640 })],
    curves: [{ ticker: 'NVDA US', points: [{ m: 600, cum: 5, base: 4 }, { m: 640, cum: 9, base: 4 }] }],
    spikes: [spike('MEI US', T('15:00:00'))],
  }, ms('15:40:05'))
  assert.equal(s.loaded, true)
  assert.equal(s.lastUpdateMs, ms('15:40:00'), 'until a live batch arrives, staleness counts from the snapshot asOf')
  // buffered live event newer than the snapshot
  applyBatch(s, batch(T('15:41:00'), [cum('NVDA US', T('15:41:00'), { cumRatio: 3.4, minuteEt: 641 })]), ms('15:41:01'))
  assert.equal(s.latest.get('NVDA US')!.cumRatio, 3.4)
  assert.deepEqual(s.curves.get('NVDA US')!.map(p => p.m), [600, 641], '640 and 641 share a bucket')
  // a refetched (older) snapshot does not roll the state back
  applySnapshot(s, { sessionDate: DATE, status: status(T('15:40:00')), latest: [cum('NVDA US', T('15:40:00'), { cumRatio: 3.0 })], curves: [], spikes: [] }, ms('15:41:30'))
  assert.equal(s.latest.get('NVDA US')!.cumRatio, 3.4)
  // next trading day
  applyBatch(s, { status: status('2026-12-14T14:45:15Z', { sessionDate: '2026-12-14' }), alerts: [] }, ms('15:42:00'))
  assert.equal(s.sessionDate, '2026-12-14')
  assert.equal(s.latest.size, 0)
  assert.equal(s.spikes.length, 0)
})

test('prune keeps watchlist names and the top 300 market names', () => {
  const watch = new Set(['LOW US'])
  const s = feed([cum('LOW US', T('15:00:00'), { cumRatio: 0.5 }), ...Array.from({ length: 400 }, (_, i) => cum(`M${i} US`, T('15:00:00'), { cumRatio: 1 + i / 100 }))], watch)
  pruneMarket(s, watch)
  assert.equal(s.latest.size, 301)
  assert.ok(s.latest.has('LOW US') && s.latest.has('M399 US') && !s.latest.has('M99 US'))
})

// ── title count, nav count, resets ───────────────────────────────────────────

test('title count = watchlist names flagged; market names and spikes never count', () => {
  const watch = new Set(['AAPL US', 'NVDA US', 'IBM US'])
  const s = feed([
    cum('AAPL US', T('15:42:00'), { cumRatio: 1.3 }),
    cum('NVDA US', T('15:42:00'), { cumRatio: 3.4 }),
    cum('IBM US', T('15:42:00'), { cumRatio: 0.7 }),
    cum('MEI US', T('15:42:00'), { cumRatio: 6.8 }),        // market name
    spike('IBM US', T('15:41:00')),                         // spike on a quiet watchlist name
  ], watch)
  assert.equal(watchFlaggedCount(s, watch), 2)
  const phase = marketPhase(s, ms('15:42:20'))
  assert.equal(phase, 'live')
  assert.equal(titleCount(s, watch, phase), 2)
  assert.equal(formatTitle('JC News - AAPL', 2), '(2) JC News - AAPL')
  assert.equal(formatTitle('JC News - AAPL', 0), 'JC News - AAPL')

  // AAPL falls to 1.15: still flagged (clear level 1.1). Then 1.05: cleared, count drops.
  applyBatch(s, batch(T('15:43:00'), [cum('AAPL US', T('15:43:00'), { cumRatio: 1.15 })]), ms('15:43:00'))
  recomputeFlags(s, watch)
  assert.equal(watchFlaggedCount(s, watch), 2)
  applyBatch(s, batch(T('15:44:00'), [cum('AAPL US', T('15:44:00'), { eventType: 'clear', cumRatio: 1.05 })]), ms('15:44:00'))
  recomputeFlags(s, watch)
  assert.equal(watchFlaggedCount(s, watch), 1)

  // Session close: prefix removed even though names are still above 1.2.
  applyBatch(s, batch(T('21:05:00'), [], { session: 'closed' }), ms('21:05:00'))
  assert.equal(titleCount(s, watch, marketPhase(s, ms('21:05:10'))), 0)
})

test('recomputeFlags reports new watchlist crosses once', () => {
  const watch = new Set(['AAPL US'])
  const s = feed([cum('AAPL US', T('15:42:00'), { cumRatio: 1.0 })], watch)
  applyBatch(s, batch(T('15:43:00'), [cum('AAPL US', T('15:43:00'), { eventType: 'cross', cumRatio: 1.25 })]), 1)
  assert.deepEqual(recomputeFlags(s, watch), ['AAPL US'])
  assert.deepEqual(recomputeFlags(s, watch), [], 'not reported twice')
})

// ── phases ───────────────────────────────────────────────────────────────────

test('phases: loading, offline, warm-up, live, stale, closed, pre-market, yesterday data', () => {
  assert.equal(marketPhase(emptyFeed(), ms('15:00:00')), 'loading')
  const none = emptyFeed(); none.loaded = true
  assert.equal(marketPhase(none, ms('15:00:00')), 'offline')

  // 09:40 ET: a heartbeat alone is pre-open data (the previous session stays until the first ratio or 09:45); a spike starts the day.
  const hb = feed([], new Set(), '14:40:00')
  assert.equal(marketPhase(hb, ms('14:40:10')), 'premarket')
  assert.equal(hb.sessionDate, null, 'no new day from a heartbeat before 09:45')
  const early = feed([], new Set(), '14:32:00')
  assert.equal(marketPhase(early, ms('14:32:10')), 'premarket')
  const warm = feed([spike('MEI US', T('14:31:30'))], new Set(), '14:32:00')
  assert.equal(marketPhase(warm, ms('14:32:10')), 'warmup')
  const s = feed([spike('MEI US', T('14:39:30'))], new Set(), '14:40:00')
  assert.equal(marketPhase(s, ms('14:40:10')), 'live', 'scoring has started at 09:35')
  applyBatch(s, batch(T('15:42:15'), []), ms('15:42:15'))
  assert.equal(marketPhase(s, ms('15:43:44')), 'live', '89 s')
  assert.equal(marketPhase(s, ms('15:43:46')), 'stale', 'no batch for more than 90 s')

  const pre = feed([], new Set(), '14:20:00'); pre.status = status(T('14:20:00'), { session: 'pre' })
  assert.equal(marketPhase(pre, ms('14:20:05')), 'premarket')

  // Yesterday's closing data, viewed on Monday 2026-12-14 at 09:00 ET (pre-market), 11:00 ET (detector
  // offline today) and on Saturday (closed).
  const old = feed([], new Set(), '21:00:00'); old.status = status(T('21:00:00'), { session: 'closed' })
  assert.equal(marketPhase(old, Date.parse('2026-12-14T14:00:00Z')), 'premarket')
  assert.equal(marketPhase(old, Date.parse('2026-12-14T16:00:00Z')), 'offline')
  assert.equal(marketPhase(old, Date.parse('2026-12-12T16:00:00Z')), 'closed')
})

// ── rows: ranking, caps, sort, filter ────────────────────────────────────────

test('watchlist scope: every watchlist name; flagged first; spikes never hidden; quiet group greyed', () => {
  const watch = new Set(['AAPL US', 'NVDA US', 'IBM US', 'DELL US', 'NODATA US'])
  const s = feed([
    cum('AAPL US', T('15:42:00'), { cumRatio: 1.3 }),
    cum('NVDA US', T('15:42:00'), { cumRatio: 3.4, newsPrior120m: true }),
    cum('IBM US', T('15:42:00'), { cumRatio: 0.7 }),
    cum('DELL US', T('15:42:00'), { cumRatio: 1.0 }),
    spike('DELL US', T('15:30:00')),
  ], watch)
  const r = selectRows(s, watch, Q)
  assert.deepEqual(r.rows.map(x => x.ticker), ['NVDA US', 'AAPL US', 'DELL US'])
  assert.equal(r.rows[2].flagged, false, 'DELL shows for its spike but is not flagged')
  assert.deepEqual(r.quiet.map(x => x.ticker), ['IBM US', 'NODATA US'])
  assert.equal(r.quiet[1].noData, true)
  assert.equal(r.rows[0].signal, 'newsvol')
  assert.equal(r.rows[1].signal, 'unexplained')

  assert.deepEqual(selectRows(s, watch, { ...Q, show: 'flagged' }).rows.map(x => x.ticker), ['NVDA US', 'AAPL US'])
  assert.deepEqual(selectRows(s, watch, { ...Q, show: 'flagged' }).quiet, [])
  assert.deepEqual(selectRows(s, watch, { ...Q, spikes: 'off' }).rows.map(x => x.ticker), ['NVDA US', 'AAPL US'])
  assert.deepEqual(selectRows(s, watch, { ...Q, news: 'with' }).rows.map(x => x.ticker), ['NVDA US'])
  assert.deepEqual(selectRows(s, watch, { ...Q, news: 'without' }).rows.map(x => x.ticker), ['AAPL US', 'DELL US'])
  assert.deepEqual(selectRows(s, watch, { ...Q, search: 'nv' }).rows.map(x => x.ticker), ['NVDA US'])
})

test('market scope: top 100 by ratio, 2.0x for other names, 1.2x for watchlist names, show more up to 300', () => {
  const watch = new Set(['W US'])
  const s = feed([
    cum('W US', T('15:42:00'), { cumRatio: 1.5 }),
    ...Array.from({ length: 350 }, (_, i) => cum(`M${i} US`, T('15:42:00'), { cumRatio: 0.5 + i / 100 })),
  ], watch)
  const q: RowQuery = { ...Q, scope: 'market' }
  const top = selectRows(s, watch, q)
  assert.equal(top.rows.length, 100)
  assert.equal(top.marketTotal, 351)
  assert.equal(top.rows[0].ticker, 'M349 US')
  assert.equal(selectRows(s, watch, { ...q, marketLimit: 300 }).rows.length, 300)
  assert.equal(selectRows(s, watch, { ...q, marketLimit: 1000 }).rows.length, 300, 'capped at 300')
  const w = selectRows(s, watch, { ...q, marketLimit: 300 }).rows.find(r => r.ticker === 'W US')!
  assert.equal(w.flagged, true)
  assert.equal(w.threshold, 1.2)
  const m160 = selectRows(s, watch, { ...q, marketLimit: 300 }).rows.find(r => r.ticker === 'M100 US')!
  assert.equal(m160.ratio, 1.5)
  assert.equal(m160.flagged, false, 'same ratio, not on the watchlist: below 2.0')
  assert.equal(m160.threshold, 2.0)
  assert.ok(selectRows(s, watch, { ...q, show: 'flagged', marketLimit: 300 }).rows.every(r => r.flagged))
})

test('sorting: thin names after normal ones; crossed, dollar volume, % change, A-Z, news-first', () => {
  const watch = new Set(['A US', 'B US', 'C US', 'THIN US'])
  const s = feed([
    cum('A US', T('15:42:00'), { cumRatio: 2.5, price: 10, cumVol: 1e6, pctChange: -3, firstCrossedAt2: T('15:00:00') }),
    cum('B US', T('15:42:00'), { cumRatio: 1.5, price: 100, cumVol: 1e6, pctChange: 4, newsPrior120m: true, firstCrossedAt12: T('15:30:00') }),
    cum('C US', T('15:42:00'), { cumRatio: 1.6, price: 1, cumVol: 1e6, pctChange: 1, firstCrossedAt12: T('15:10:00') }),
    cum('THIN US', T('15:42:00'), { cumRatio: 9, baseCumVol: 1000, cumVol: 9000 }),
  ], watch)
  const order = (sort: RowQuery['sort']) => selectRows(s, watch, { ...Q, sort }).rows.map(r => r.ticker)
  assert.deepEqual(order('ratio'), ['A US', 'C US', 'B US', 'THIN US'])
  assert.deepEqual(order('crossed'), ['B US', 'C US', 'A US', 'THIN US'])
  assert.deepEqual(order('dollar'), ['B US', 'A US', 'C US', 'THIN US'])
  assert.deepEqual(order('pct'), ['B US', 'C US', 'THIN US', 'A US'], 'C and THIN tie at +1%: thin last')
  assert.deepEqual(order('az'), ['A US', 'B US', 'C US', 'THIN US'])
  assert.deepEqual(order('news'), ['THIN US', 'A US', 'B US', 'C US'], 'tier*2 + news: 6, 4, 3, 2')
})

test('stable order: rows keep their place until a re-sort; new rows appended', () => {
  const watch = new Set(['A US', 'B US', 'C US'])
  const s = feed([cum('A US', T('15:42:00'), { cumRatio: 3 }), cum('B US', T('15:42:00'), { cumRatio: 2 })], watch)
  const first = selectRows(s, watch, Q).rows
  const prev = first.map(r => r.ticker)
  applyBatch(s, batch(T('15:43:00'), [cum('B US', T('15:43:00'), { cumRatio: 4 }), cum('C US', T('15:43:00'), { cumRatio: 5 })]), 1)
  recomputeFlags(s, watch)
  const sorted = selectRows(s, watch, Q).rows
  assert.deepEqual(sorted.map(r => r.ticker), ['C US', 'B US', 'A US'])
  assert.deepEqual(stableOrder(prev, sorted, false).map(r => r.ticker), ['A US', 'B US', 'C US'])
  assert.deepEqual(stableOrder(prev, sorted, true).map(r => r.ticker), ['C US', 'B US', 'A US'])
  assert.equal(stableOrder(prev, sorted, false)[1].ratio, 4, 'values update in place')
})

test('chips: shown only at or above the threshold that applies', () => {
  const watch = new Set(['AAPL US'])
  const s = feed([
    cum('AAPL US', T('15:42:00'), { cumRatio: 1.4, firstCrossedAt12: T('15:05:00') }),
    cum('NVDA US', T('15:42:00'), { cumRatio: 1.9 }),
    cum('MEI US', T('15:42:00'), { cumRatio: 2.4 }),
  ], watch)
  assert.deepEqual(chipFor(s, 'aapl us', watch), { ratio: 1.4, tier: 1, text: 'Vol 1.4x', title: 'Volume 1.4x normal since 10:05 AM ET' })
  assert.equal(chipFor(s, 'NVDA US', watch), null)
  assert.equal(chipFor(s, 'MEI US', watch)!.text, 'Vol 2.4x')
  assert.equal(chipFor(s, 'NONE US', watch), null)
})

// ── sparkline and heatmap ────────────────────────────────────────────────────

test('spike markers sit on the cumulative curve at the spike minute', () => {
  const pts = [{ m: 600, cum: 100, base: 100 }, { m: 620, cum: 300, base: 150 }, { m: 640, cum: 500, base: 200 }]
  assert.equal(cumAt(pts, 610), 200)
  assert.equal(cumAt(pts, 500), 100, 'clamped before the first point')
  assert.equal(cumAt(pts, 900), 500, 'clamped after the last point')
  const g = sparkGeometry(pts, [spike('X US', T('15:10:00'), { minuteEt: 610 })], 390 + 8, 108, 4)
  assert.equal(g.markers.length, 1)
  assert.equal(g.markers[0].x, g.xOf(610))
  assert.equal(g.xOf(570), 4)
  assert.equal(g.xOf(960), 394)
  assert.equal(g.markers[0].y, 108 - 4 - (200 / 500) * (108 - 4 - SPARK_PAD_TOP), 'y of the interpolated cum at 10:10')
  assert.equal(g.above.length, 1, 'one shaded run where today is above normal')
})

test('heatmap slices: each 15-minute cell is the standalone ratio of that slice, empty after the latest data', () => {
  const pts = [{ m: 590, cum: 12, base: 10 }, { m: 600, cum: 30, base: 15 }, { m: 625, cum: 60, base: 20 }]
  const b = ratioBuckets(pts)
  assert.equal(b.length, 26)
  assert.equal(HEAT_BUCKETS[0], 570)
  assert.equal(HEAT_BUCKETS[HEAT_BUCKETS.length - 1], 945)
  // 09:30 slice: first point is 09:50, after 09:45, so this slice stays empty
  // 09:45 slice: from the open (0, 0) to 10:00 -> 30 / 15 = 2
  // 10:00 slice: no point in (10:00, 10:15] -> gap, null (not the stale cumulative 2)
  // 10:15 slice (in progress, latest 10:25): start interpolated at 10:15 = (48, 18), end (60, 20) -> 12 / 2 = 6
  assert.deepEqual(b.slice(0, 5), [null, 2, null, 6, null])
})

// Curve with a point every 5 minutes from 09:49, plus a point on every 15-minute slice edge; normal grows 1 per
// minute from the open; sliceRatios[k] is the volume-vs-normal pace of slice k (0 = open..10:00, 1 = 10:00..10:15, ...).
function paced(sliceRatios: number[], until: number): { m: number; cum: number; base: number }[] {
  const paceAt = (t: number) => sliceRatios[Math.min(t < 600 ? 0 : Math.floor((t - 600) / 15) + 1, sliceRatios.length - 1)]
  const cumAtMin = (m: number) => { let c = 0; for (let t = 570; t < m; t++) c += paceAt(t); return c }
  const mins = new Set<number>()
  for (let m = 589; m <= until; m += 5) mins.add(m)
  for (let e = 600; e <= until; e += 15) mins.add(e)
  return [...mins].sort((x, y) => x - y).map(m => ({ m, cum: cumAtMin(m), base: m - 570 }))
}

test('heatmap slices: a 5x open followed by 1.0x trading is elevated only in the first slice', () => {
  const b = ratioBuckets(paced([5, 1, 1, 1], 660))
  assert.equal(b[0], null, '09:49 start leaves 09:30-09:45 empty')
  assert.equal(b[1], 5)
  assert.equal(b[2], 1)
  assert.equal(tierOf(b[2]), tierOf(1))
  assert.deepEqual(b.slice(3, 6), [1, 1, 1])
  assert.ok(b.slice(6).every(v => v === null), 'future slices are empty')
})

test('heatmap slices: a quiet morning with a 13:00-13:15 surge lights up only that slice', () => {
  const ratios = Array.from({ length: 25 }, () => 0.8)
  ratios[13] = 4 // 13:00 is paced slice 13 (open..10:00 -> 0, 10:00 -> 1, ...)
  assert.equal(585 + 13 * 15, 780)
  const b = ratioBuckets(paced(ratios, 960))
  assert.equal(b[0], null, '09:49 start leaves 09:30-09:45 empty')
  assert.equal(b[14], 4) // 13:00 is heatmap index 14 (09:30 -> 0, 09:45 -> 1, ...)
  b.forEach((v, i) => { if (i !== 0 && i !== 14) assert.equal(v, 0.8, 'slice ' + i) })
})

test('heatmap slices: live 09:49 start, 5-minute cadence, in-progress current slice', () => {
  const pts = paced([2, 1.5, 3], 609) // latest 10:09, inside 10:00-10:15
  assert.equal(pts[0].m, 589)
  const b = ratioBuckets(pts)
  assert.equal(b[0], null, '09:30-09:45 stays empty when the curve starts at 09:49')
  assert.equal(b[1], 2)
  assert.equal(b[2], 1.5, 'in-progress slice uses the latest point inside it')
  assert.ok(b.slice(3).every(v => v === null))
  // latest exactly on a slice edge: that slice is complete, the next one has no data yet
  const edge = ratioBuckets(paced([2, 1.5, 3], 615))
  assert.equal(edge[2], 1.5)
  assert.equal(edge[3], null)
  // pure 5-minute cadence with no edge points (09:49, 09:54, ... 10:09): edges are interpolated, close to the pace
  const off = [589, 594, 599, 604, 609].map(m => ({ m, cum: 0, base: m - 570 }))
  let c = 0
  for (let k = 0; k < off.length; k++) {
    if (k > 0) for (let t = off[k - 1].m; t < off[k].m; t++) c += t < 600 ? 2 : 1.5
    else c = 2 * (589 - 570)
    off[k].cum = c
  }
  const o = ratioBuckets(off)
  assert.equal(o[0], null)
  assert.ok(o[1] !== null && Math.abs(o[1] - 2) < 0.1, '09:45 slice ' + o[1])
  assert.ok(o[2] !== null && Math.abs(o[2] - 1.5) < 0.1, 'in-progress slice ' + o[2])
})

test('heatmap slices: sparse curves leave unmeasured gaps empty', () => {
  const pts = [{ m: 590, cum: 40, base: 20 }, { m: 690, cum: 200, base: 120 }, { m: 695, cum: 210, base: 125 }]
  const b = ratioBuckets(pts)
  assert.equal(b[0], null, '09:30-09:45 empty: first point is 09:50')
  // 09:45 slice ends at 10:00, interpolated across 09:50 -> 11:30: (56, 30) -> 56 / 30 = 1.87
  assert.equal(b[1], 1.87)
  for (let i = 2; i <= 6; i++) assert.equal(b[i], null, 'gap slice ' + i)
  // 11:15-11:30 contains 11:30: start interpolated at 11:15 between 09:50 and 11:30
  const f = (675 - 590) / (690 - 590)
  const sCum = 40 + 160 * f, sBase = 20 + 100 * f
  assert.equal(b[7], Math.round(((200 - sCum) / (120 - sBase)) * 100) / 100)
  assert.equal(b[8], 2, '11:30-11:45 in progress: (210-200)/(125-120)')
  assert.ok(b.slice(9).every(v => v === null))
  // a curve that starts after the first slice: later slices with no point at or before their start are empty
  const late = ratioBuckets([{ m: 700, cum: 100, base: 50 }, { m: 705, cum: 110, base: 55 }])
  assert.ok(late.every(v => v === null))
  assert.ok(ratioBuckets([]).every(v => v === null))
})

test('heatmap slices: a 09:45 snapshot immediately colors 09:30-09:45 and leaves 09:45-10:00 empty', () => {
  // DJT-style: only the 09:45 cumulative snapshot, ratio 4.0x from the open.
  const b = ratioBuckets([{ m: 585, cum: 40, base: 10 }])
  assert.equal(b[0], 4)
  assert.equal(b[1], null, '09:45-10:00 has no point in (09:45, 10:00]')
  assert.ok(b.slice(2).every(v => v === null))
})

test('heatmap slices: 09:45 and 09:55 give separate 09:30-09:45 and 09:45-10:00 ratios', () => {
  const b = ratioBuckets([{ m: 585, cum: 40, base: 10 }, { m: 595, cum: 50, base: 20 }])
  assert.equal(b[0], 4, '09:30-09:45 from (0, 0) to the 09:45 point')
  assert.equal(b[1], 1, '09:45-10:00 in progress: (50-40)/(20-10)')
  assert.ok(b.slice(2).every(v => v === null))
})

test('heatmap slices: first point at 09:49 leaves 09:30-09:45 empty and starts 09:45-10:00 from (0, 0)', () => {
  const b = ratioBuckets([{ m: 589, cum: 38, base: 19 }])
  assert.equal(b[0], null)
  assert.equal(b[1], 2, '09:45-10:00 from the open through the 09:49 point')
  assert.ok(b.slice(2).every(v => v === null))
})

test('heatmap slices: a 09:35 point colors 09:30-09:45 in progress; 09:40 and 09:45 update it', () => {
  const at35 = ratioBuckets([{ m: 575, cum: 20, base: 10 }])
  assert.equal(at35[0], 2, '09:30-09:45 from (0, 0) to the 09:35 point')
  assert.equal(at35[1], null, '09:45-10:00 has no point in (09:45, 10:00]')
  const at40 = ratioBuckets([{ m: 575, cum: 20, base: 10 }, { m: 580, cum: 30, base: 12 }])
  assert.equal(at40[0], 2.5, 'later 09:40 point updates the in-progress 09:30 slice')
  assert.equal(at40[1], null)
  const at45 = ratioBuckets([{ m: 575, cum: 20, base: 10 }, { m: 580, cum: 30, base: 12 }, { m: 585, cum: 40, base: 16 }])
  assert.equal(at45[0], 2.5, '09:45 snapshot completes 09:30-09:45')
  assert.equal(at45[1], null, '09:45-10:00 still empty until a later point')
  const first40 = ratioBuckets([{ m: 580, cum: 24, base: 8 }])
  assert.equal(first40[0], 3, 'first point at 09:40 colors 09:30-09:45')
  assert.equal(first40[1], null)
})

// ── Day price change ─────────────────────────────────────────────────────────

test('day change: the newest non-null pctChange wins, from any cumVolume event; null never erases it', () => {
  const T0 = ms('15:41:00')
  const at = (t: number) => new Date(t).toISOString()
  const s = emptyFeed()
  applyBatch(s, batch(at(T0), [cum('MSFT US', at(T0 - 120_000), { cumRatio: 2.5, eventType: 'cross', pctChange: 1.2 })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), 1.2)
  applyBatch(s, batch(at(T0), [cum('MSFT US', at(T0 - 60_000), { cumRatio: 2.6, eventType: 'tick', pctChange: 2.3 })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), 2.3)
  applyBatch(s, batch(at(T0), [cum('MSFT US', at(T0), { cumRatio: 2.7, eventType: 'update', pctChange: null })]), T0)
  assert.equal(s.latest.get('MSFT US')!.pctChange, null, 'latest itself is unchanged (Volume page reads it)')
  assert.equal(dayChangeOf(s, 'MSFT US'), 2.3, 'a newer null does not hide the last known change')
  applyBatch(s, batch(at(T0), [cum('MSFT US', at(T0 - 300_000), { cumRatio: 2.7, pctChange: 9 })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), 2.3, 'an older event does not overwrite a newer change')
  applyBatch(s, batch(at(T0), [cum('MSFT US', at(T0 + 60_000), { cumRatio: 1.0, eventType: 'clear', pctChange: -0.4 })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), -0.4, 'clear events count too')
  applyBatch(s, batch(at(T0), [cum('MSFT US', at(T0 + 120_000), { cumRatio: null, alertKind: 'spike5m', eventType: 'cross', pctChange: 7 })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), -0.4, 'spike5m events are ignored')
  assert.equal(dayChangeOf(s, 'AAPL US'), null)
  // Snapshot keeps it too; a new session date resets it.
  const snap = emptyFeed()
  applySnapshot(snap, { sessionDate: '2026-12-11', status: status(at(T0)), latest: [cum('AAPL US', at(T0), { pctChange: -1.4 })], curves: [], spikes: [] } as any, T0)
  assert.equal(dayChangeOf(snap, 'AAPL US'), -1.4)
  applyBatch(snap, batch(at(T0), [], { sessionDate: '2026-12-12' }), T0)
  assert.equal(dayChangeOf(snap, 'AAPL US'), null)
})

test('day change formatting: one decimal, arrow for direction, real minus sign, 0.0% without an arrow', () => {
  assert.deepEqual(fmtDayChange(2.3), { arrow: '▲', num: '+2.3%' })
  assert.deepEqual(fmtDayChange(2.25), { arrow: '▲', num: '+2.3%' })
  assert.deepEqual(fmtDayChange(-1.4), { arrow: '▼', num: '−1.4%' })
  assert.deepEqual(fmtDayChange(0), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(0.04), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(-0.04), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(-0.05), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(-0.06), { arrow: '▼', num: '−0.1%' })
  assert.deepEqual(fmtDayChange(123.45), { arrow: '▲', num: '+123.5%' })
})

const hm = (h: number, m: number) => h * 60 + m
const lastLabel = (bs: number[]) => String(Math.floor(bs[bs.length - 1] / 60)) + ':' + String(bs[bs.length - 1] % 60).padStart(2, '0')

test('visibleHeatBuckets: shows 09:30 through 30 minutes after the current bucket, capped at 15:45', () => {
  const open = visibleHeatBuckets(hm(9, 45))
  assert.equal(open[0], 570)
  assert.deepEqual(open, [570, 585, 600, 615], '09:45 includes 09:30, the current slice, and 30 minutes ahead')
  const morning = visibleHeatBuckets(hm(10, 55))
  assert.equal(morning[0], 570)
  assert.equal(lastLabel(morning), '11:15')
  assert.equal(morning.length, 8)
  const noon = visibleHeatBuckets(hm(12, 5))
  assert.equal(lastLabel(noon), '12:30')
  assert.equal(noon.length, 13)
  const empty = visibleHeatBuckets(null)
  assert.equal(empty[0], 570)
  assert.equal(lastLabel(empty), '10:00')
  assert.equal(visibleHeatBuckets(hm(9, 20)).length, empty.length)
  assert.equal(lastLabel(visibleHeatBuckets(hm(9, 50))), '10:15')
  assert.equal(lastLabel(visibleHeatBuckets(hm(10, 0))), '10:30')
  assert.equal(lastLabel(visibleHeatBuckets(hm(15, 0))), '15:30')
  const late = visibleHeatBuckets(hm(15, 20))
  assert.equal(lastLabel(late), '15:45')
  assert.equal(late.length, 26)
  assert.equal(visibleHeatBuckets(hm(16, 30)).length, 26)
  assert.deepEqual(late, HEAT_BUCKETS)
})

test('latestCurveMin: latest minute across the listed tickers only', () => {
  const curves = new Map([['A US', [{ m: 590, cum: 1, base: 1 }, { m: 655, cum: 2, base: 1 }]], ['B US', [{ m: 640, cum: 1, base: 1 }]], ['C US', [{ m: 900, cum: 1, base: 1 }]]])
  assert.equal(latestCurveMin(curves, ['A US', 'B US']), 655)
  assert.equal(latestCurveMin(curves, ['Z US']), null)
})

test('ratioBuckets: a bucket subset gives the same values as the full day', () => {
  const pts = [{ m: 590, cum: 12, base: 10 }, { m: 600, cum: 30, base: 15 }, { m: 625, cum: 60, base: 20 }, { m: 655, cum: 70, base: 30 }]
  const all = ratioBuckets(pts)
  const sub = visibleHeatBuckets(655)
  assert.deepEqual(ratioBuckets(pts, sub), all.slice(0, sub.length))
  assert.deepEqual(ratioBuckets(pts, HEAT_BUCKETS), all)
})

test('heatCellClass: empty, normal slate, green/red/flat by day change, lighter for smaller spikes', () => {
  assert.equal(heatCellClass(null, 2), 'empty')
  assert.equal(heatCellClass(1.19, 2), 'vol-bg0')
  assert.equal(heatCellClass(0.4, -3), 'vol-bg0')
  assert.equal(heatCellClass(1.2, 1.5), 'vol-heat-up1')
  assert.equal(heatCellClass(1.99, 1.5), 'vol-heat-up1')
  assert.equal(heatCellClass(2, 1.5), 'vol-heat-up2')
  assert.equal(heatCellClass(4.99, 1.5), 'vol-heat-up2')
  assert.equal(heatCellClass(5, 1.5), 'vol-heat-up3')
  assert.equal(heatCellClass(1.5, -1.5), 'vol-heat-down1')
  assert.equal(heatCellClass(3, -1.5), 'vol-heat-down2')
  assert.equal(heatCellClass(7, -1.5), 'vol-heat-down3')
  for (const pct of [0, 0.04, -0.04, null, undefined, NaN]) {
    assert.equal(heatCellClass(1.5, pct), 'vol-heat-flat1')
    assert.equal(heatCellClass(3, pct), 'vol-heat-flat2')
    assert.equal(heatCellClass(7, pct), 'vol-heat-flat3')
  }
  assert.equal(heatCellClass(1.5, 0.05), 'vol-heat-up1')
  assert.equal(heatCellClass(1.5, -0.05), 'vol-heat-down1')
})
