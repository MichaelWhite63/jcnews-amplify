// Pre-market price ticks (NPT-16, docs/volume/DETECTOR_PUBLISHER_INTERFACE.md section 6) in the backend: the six
// fields are kept, stored and returned; today's first pre tick makes today the newest session (the UI keeps the prior
// session's volume, CLAUDE_PROMPT_PREMARKET_TICKS.md 3.1); null-ratio rows rank last and never break selection.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingestBatch, readSnapshot } from '../service'
import { MemoryVolumeStore } from '../store'
import { _setStoreForTests, handler } from '../handler'
import type { VolumeAlert, VolumeBatch } from '../types'
import { byRatioDesc, selectSnapshotStates, validateBatch } from '../volumeCore'
import { cum, preTick, status } from './fixtures'

const D0 = '2026-12-15'
const D1 = '2026-12-16'
const SIX = ['prevClose', 'session', 'priceSource', 'priceAt', 'preMarketVol', 'preMarketChangePct'] as const

const closeBatch = (): VolumeBatch => ({
  status: status(`${D0}T21:29:50Z`, { sessionDate: D0, session: 'closed' }),
  alerts: [
    cum('NVDA US', `${D0}T21:29:40Z`, { alertId: `${D0}:NVDA:cumVolume:tick:21:29:40`, cumRatio: 2.4, price: 119.13, pctChange: -3.6, minuteEt: 989 }),
    cum('AAPL US', `${D0}T21:29:40Z`, { alertId: `${D0}:AAPL:cumVolume:tick:21:29:40`, cumRatio: 0.8, price: 250, pctChange: 0.4, minuteEt: 989 }),
  ],
})

const preBatch = (hhmmss = '12:34:05'): VolumeBatch => ({
  status: status(`${D1}T${hhmmss}Z`, { sessionDate: D1, session: 'pre', universeCount: 2, countAtOrAbove: { '1.2': 0, '1.5': 0, '2.0': 0 } }),
  alerts: [
    preTick('NVDA US', `${D1}T${hhmmss}Z`, { alertId: `${D1}:NVDA:cumVolume:tick:${hhmmss}`, priceAt: `${D1}T12:34:01Z` }),
    preTick('AAPL US', `${D1}T${hhmmss}Z`, { alertId: `${D1}:AAPL:cumVolume:tick:${hhmmss}`, price: 251.1, prevClose: 250.0, preMarketChangePct: 0.44, pctChange: 0.44, priceAt: `${D0}T23:59:00Z` }),
  ],
})

test('validateBatch keeps the six fields; a bad new field becomes null and the batch is accepted', () => {
  const b = preBatch()
  const v = validateBatch(b)
  assert.ok(v.ok)
  for (const k of SIX) assert.deepEqual(v.batch.alerts[0][k], b.alerts[0][k], k)
  const bad = validateBatch({ ...b, alerts: [{ ...b.alerts[0], session: 'premarket', priceAt: 'yesterday', prevClose: -1, preMarketVol: 'lots' }] })
  assert.ok(bad.ok, 'never rejected for a bad new field')
  assert.equal(bad.batch.alerts[0].session, null)
  assert.equal(bad.batch.alerts[0].priceAt, null)
  assert.equal(bad.batch.alerts[0].prevClose, null)
  assert.equal(bad.batch.alerts[0].preMarketVol, null)
  // An older row without the fields (stored before the change) reads as null.
  const { prevClose, session, priceSource, priceAt, preMarketVol, preMarketChangePct, ...old } = b.alerts[0]
  void prevClose; void session; void priceSource; void priceAt; void preMarketVol; void preMarketChangePct
  const o = validateBatch({ ...b, alerts: [old] })
  assert.ok(o.ok)
  for (const k of SIX) assert.equal(o.batch.alerts[0][k], null, k)
})

test('session switch: the first pre tick makes today the newest session; the prior session stays readable by date', async () => {
  const store = new MemoryVolumeStore()
  await ingestBatch(store, closeBatch())
  assert.equal((await readSnapshot(store, {})).sessionDate, D0)
  await ingestBatch(store, preBatch())
  const today = await readSnapshot(store, { tickers: ['NVDA US', 'AAPL US'] })
  assert.equal(today.sessionDate, D1, 'getVolumeSnapshot without a date now returns today (unchanged rule)')
  assert.equal(today.status!.session, 'pre')
  assert.equal(today.latest.length, 2)
  const nvda = today.latest.find(a => a.ticker === 'NVDA US')!
  assert.equal(nvda.cumRatio, null)
  assert.equal(nvda.prevClose, 119.22)
  assert.equal(nvda.session, 'pre')
  assert.equal(nvda.priceSource, 'lastTrade')
  assert.equal(nvda.priceAt, `${D1}T12:34:01Z`)
  assert.equal(nvda.preMarketVol, 812_000)
  assert.equal(nvda.preMarketChangePct, 1.694)
  assert.deepEqual(today.curves, [], 'no curve points from null volumes')
  const prior = await readSnapshot(store, { tickers: ['NVDA US'], sessionDate: D0 })
  assert.equal(prior.sessionDate, D0)
  assert.equal(prior.latest.find(a => a.ticker === 'NVDA US')!.cumRatio, 2.4, 'the prior closing ratios are still there')
  assert.equal(prior.status!.session, 'closed')
  const none = await readSnapshot(store, { sessionDate: '2026-12-13' })
  assert.equal(none.status, null, 'a day with no data (weekend): no status, so the UI walks back further')
})

test('09:35 handover: a regular tick with a ratio replaces the pre tick as the latest state', async () => {
  const store = new MemoryVolumeStore()
  await ingestBatch(store, preBatch())
  await ingestBatch(store, {
    status: status(`${D1}T14:35:10Z`, { sessionDate: D1, session: 'open' }),
    alerts: [cum('NVDA US', `${D1}T14:35:05Z`, { alertId: `${D1}:NVDA:cumVolume:tick:14:35:05`, eventType: 'tick', cumRatio: 1.4, cumVol: 80_000, baseCumVol: 50_000, minuteEt: 575, prevClose: 119.22, session: 'rth', priceSource: 'min' })],
  })
  const snap = await readSnapshot(store, { tickers: ['NVDA US'] })
  const nvda = snap.latest.find(a => a.ticker === 'NVDA US')!
  assert.equal(nvda.cumRatio, 1.4)
  assert.equal(nvda.minuteEt, 575)
  assert.deepEqual(snap.curves.find(c => c.ticker === 'NVDA US')!.points, [{ m: 575, cum: 80_000, base: 50_000 }])
})

test('09:45 handover: a regular tick replaces the pre tick as the latest state', async () => {
  const store = new MemoryVolumeStore()
  await ingestBatch(store, preBatch())
  await ingestBatch(store, {
    status: status(`${D1}T14:45:10Z`, { sessionDate: D1, session: 'open' }),
    alerts: [cum('NVDA US', `${D1}T14:45:05Z`, { alertId: `${D1}:NVDA:cumVolume:tick:14:45:05`, eventType: 'tick', cumRatio: 1.3, minuteEt: 585, prevClose: 119.22, session: 'rth', priceSource: 'min' })],
  })
  const snap = await readSnapshot(store, { tickers: ['NVDA US'] })
  const nvda = snap.latest.find(a => a.ticker === 'NVDA US')!
  assert.equal(nvda.cumRatio, 1.3)
  assert.equal(nvda.session, 'rth')
  assert.equal(nvda.priceAt, null)
  assert.equal(snap.curves.find(c => c.ticker === 'NVDA US')!.points.length, 1)
})

test('ranking and selection: null-ratio pre rows sort after every ratio; market scope never favours them', () => {
  const at = `${D1}T14:50:00Z`
  const rows: VolumeAlert[] = [
    preTick('PRE1 US', at), preTick('PRE2 US', at),
    cum('LOW US', at, { cumRatio: 0.2 }), cum('HIGH US', at, { cumRatio: 4 }),
  ]
  assert.deepEqual(rows.slice().sort(byRatioDesc).map(a => a.ticker), ['HIGH US', 'LOW US', 'PRE1 US', 'PRE2 US'])
  // Requested (watchlist) pre rows are always returned; unrequested ones only after every name with a ratio.
  const sel = selectSnapshotStates(rows, { tickers: ['PRE2 US'], marketLimit: 2 })
  assert.deepEqual(sel.map(a => a.ticker), ['HIGH US', 'LOW US', 'PRE2 US'])
  assert.deepEqual(selectSnapshotStates(rows, { scope: 'watchlist', tickers: ['PRE1 US', 'HIGH US'] }).map(a => a.ticker), ['HIGH US', 'PRE1 US'])
})

test('handler: a pre batch is returned with the six fields (what onVolumeBatch pushes) and the snapshot has them', async () => {
  const s = new MemoryVolumeStore()
  _setStoreForTests(s)
  process.env.VOLUME_ALLOW_ANY_PUBLISHER = 'true' // local/test switch
  try {
    const out: any = await handler({ fieldName: 'publishVolumeBatch', arguments: preBatch() })
    for (const k of SIX) assert.ok(k in out.alerts[0], k)
    assert.equal(out.alerts[0].session, 'pre')
    const snap: any = await handler({ fieldName: 'getVolumeSnapshot', arguments: { tickers: ['NVDA US'] } })
    assert.equal(snap.sessionDate, D1)
    const nvda = snap.latest.find((a: any) => a.ticker === 'NVDA US')
    assert.equal(nvda.preMarketChangePct, 1.694)
    assert.equal(nvda.priceAt, `${D1}T12:34:01Z`)
  } finally {
    delete process.env.VOLUME_ALLOW_ANY_PUBLISHER
    _setStoreForTests(undefined)
  }
})
