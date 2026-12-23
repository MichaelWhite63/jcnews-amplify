import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  APPSYNC_RESPONSE_LIMIT_BYTES, APPSYNC_SUBSCRIPTION_LIMIT_BYTES, batchOutputBytes, CHUNK_BUDGET_BYTES, chunkBatch,
  fitSnapshot, jsonBytes, SNAPSHOT_BUDGET_BYTES, SNAPSHOT_FIT_SPIKES, snapshotOutputBytes,
} from '../payloadLimits'
import { readSnapshot } from '../service'
import { assembleSnapshot } from '../volumeCore'
import { batch, cum, DATE, spike, status } from './fixtures'
import { bigBatch, busyDayStore, tickerN } from './worstCase'

test('budgets sit below the AppSync limits', () => {
  assert.ok(CHUNK_BUDGET_BYTES < APPSYNC_SUBSCRIPTION_LIMIT_BYTES)
  assert.ok(SNAPSHOT_BUDGET_BYTES < APPSYNC_RESPONSE_LIMIT_BYTES)
})

for (const n of [1300, 5000]) {
  test(`chunkBatch: a ${n}-alert poll splits in order, every chunk under ${CHUNK_BUDGET_BYTES} bytes with the same status`, () => {
    const b = bigBatch(n)
    assert.ok(batchOutputBytes(b) > CHUNK_BUDGET_BYTES, 'the whole poll is too big for one subscription message')
    const chunks = chunkBatch(b)
    assert.ok(chunks.length > 1)
    for (const c of chunks) {
      assert.ok(batchOutputBytes(c) <= CHUNK_BUDGET_BYTES, `${batchOutputBytes(c)}`)
      assert.ok(c.alerts.length > 0)
      assert.equal(c.status, b.status)
    }
    assert.deepEqual(chunks.flatMap(c => c.alerts.map(a => a.alertId)), b.alerts.map(a => a.alertId))
  })
}

test('chunkBatch: no alerts gives one status-only chunk (heartbeat); a small batch stays whole', () => {
  const hb = chunkBatch(batch(`${DATE}T15:00:00Z`, []))
  assert.equal(hb.length, 1)
  assert.deepEqual(hb[0].alerts, [])
  const small = batch(`${DATE}T15:00:00Z`, [cum('A US', `${DATE}T15:00:00Z`)])
  assert.deepEqual(chunkBatch(small), [small])
})

test('snapshot size: realistic worst case stays under the budget; states are never dropped', async () => {
  const store = await busyDayStore(2800, 600)
  for (const watch of [0, 50, 100, 500]) {
    const tickers = Array.from({ length: watch }, (_, i) => tickerN(2000 + (i % 800)))
    const snap = await readSnapshot(store, { tickers })
    const size = snapshotOutputBytes(snap)
    assert.ok(size <= SNAPSHOT_BUDGET_BYTES, `watchlist ${watch}: ${size} bytes`)
    assert.equal(snap.latest.length, Math.min(300 + watch, 300 + 500), 'top 300 market names plus every watchlist name')
    // Every size keeps 200 spikes except 500 watchlist names (800 states): the oldest spikes make room (pre-market fields).
    if (watch < 500) assert.equal(snap.spikes.length, SNAPSHOT_FIT_SPIKES)
    else assert.ok(snap.spikes.length > 0 && snap.spikes.length < SNAPSHOT_FIT_SPIKES, `${snap.spikes.length} spikes`)
    // watchlist curves first
    const wanted = new Set(tickers)
    const firstMarket = snap.curves.findIndex(c => !wanted.has(c.ticker))
    if (firstMarket > 0) assert.ok(snap.curves.slice(firstMarket).every(c => !wanted.has(c.ticker)))
    // 84 since the six pre-market fields (NPT-16, ~100 bytes of nulls per state and spike); was >= 90 before.
    if (watch === 0) assert.ok(snap.curves.length >= 80, `top names keep curves (${snap.curves.length})`)
  }
})

test('fitSnapshot: nothing is trimmed when it fits; spikes of requested tickers are kept first', () => {
  const T = (s: string) => `${DATE}T15:${s}Z`
  const latest = [cum('A US', T('00:00')), cum('B US', T('00:00'))]
  const curves = [{ ticker: 'A US', points: [{ m: 600, cum: 1, base: 1 }] }, { ticker: 'B US', points: [{ m: 600, cum: 2, base: 1 }] }]
  const snap = assembleSnapshot({ status: status(T('01:00')), latest, curves, spikes: [spike('A US', T('00:30'))] })
  assert.deepEqual(fitSnapshot(snap, []), snap)
  const many = Array.from({ length: 400 }, (_, i) => spike(`S${i} US`, `${DATE}T15:${String(i % 60).padStart(2, '0')}:00Z`, { alertId: `s${i}` }))
  const mineOld = spike('A US', `${DATE}T14:00:00Z`, { alertId: 'mine' })
  const fitted = fitSnapshot({ ...snap, spikes: [...many, mineOld] }, ['A US'])
  assert.equal(fitted.spikes.length, SNAPSHOT_FIT_SPIKES)
  assert.ok(fitted.spikes.some(s => s.alertId === 'mine'), 'an old spike of a requested ticker survives')
  const tiny = fitSnapshot(snap, ['B US'], snapshotOutputBytes({ ...snap, curves: [] }) + jsonBytes(curves[1]) + 1)
  assert.deepEqual(tiny.curves.map(c => c.ticker), ['B US'], 'requested ticker curve first, then nothing that does not fit')
})

test('fitSnapshot: SPY and QQQ curves go first, ahead of requested tickers with a higher ratio', () => {
  const T = (s: string) => `${DATE}T15:${s}Z`
  const pts = (n: number) => Array.from({ length: n }, (_, i) => ({ m: 570 + i * 5, cum: 1000 * (i + 1), base: 900 * (i + 1) }))
  const names = ['A US', 'B US', 'SPY US', 'QQQ US', 'M US']
  const latest = names.map(t => cum(t, T('00:00')))
  const curves = names.map(t => ({ ticker: t, points: pts(40) }))
  const snap = assembleSnapshot({ status: status(T('01:00')), latest, curves, spikes: [] })
  // Room for exactly three curves: both benchmarks, then the first requested name.
  const room = snapshotOutputBytes({ ...snap, curves: [] }) + [2, 3, 0].reduce((n, i) => n + jsonBytes(curves[i]) + 1, 0)
  const fitted = fitSnapshot(snap, ['A US', 'B US', 'SPY US', 'QQQ US'], room)
  assert.deepEqual(fitted.curves.map(c => c.ticker), ['SPY US', 'QQQ US', 'A US'])
})
