/** appsyncTransport against a fake Gen 2 client (same call shapes as generateClient<Schema>()). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appsyncTransport, type TransportHandlers } from '../volumeTransport'

const DATE = '2026-12-11'
const AUTH = { authMode: 'lambda', authToken: 'session-jwt-for-tests' }
const authOpts = () => ({ ...AUTH })

const status = (asOf: string, counts: unknown = '{"1.2":10,"1.5":5,"2.0":2}') => ({
  sessionDate: DATE, asOf, session: 'open', universeCount: 2812, medianRatio: 1.08, countAtOrAbove: counts,
  baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2,
})
const alert = (ticker: string, extra: Record<string, unknown> = {}) => ({
  alertId: `${DATE}:${ticker}:cumVolume:cross:154203`, alertKind: 'cumVolume', eventType: 'cross', ticker,
  onWatchlist: true, detectedAt: `${DATE}T15:42:03Z`, minuteEt: 642, cumVol: 18452300, baseCumVol: 5421900, cumRatio: 3.4,
  price: 142.1, pctChange: 2.1, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null, newsPrior120m: null,
  newsHeadline: null, newsAt: null, volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null,
  baseVol5: null, strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null, ...extra,
})

function handlers() {
  const got = { batches: [] as any[], errors: [] as string[], reconnects: 0 }
  const h: TransportHandlers = {
    onBatch: (b) => got.batches.push(b), onError: (m) => got.errors.push(m), onReconnect: () => { got.reconnects++ },
  }
  return { got, h }
}

/** A minimal Observable like the Amplify client's. */
function fakeSubscription() {
  const calls: unknown[][] = []
  let observer: { next: (v: unknown) => void; error: (e: unknown) => void } | null = null
  let unsubscribed = 0
  const fn = (...args: unknown[]) => {
    calls.push(args)
    return { subscribe(o: any) { observer = o; return { unsubscribe() { unsubscribed++ } } } }
  }
  return { fn, calls, emit: (v: unknown) => observer!.next(v), fail: (e: unknown) => observer!.error(e), unsubscribed: () => unsubscribed }
}

test('snapshot: arguments and the lambda auth options pass through; AWSJSON string and null lists are accepted', async () => {
  const calls: unknown[][] = []
  const client = {
    queries: {
      getVolumeSnapshot: async (...args: unknown[]) => {
        calls.push(args)
        return {
          data: {
            sessionDate: DATE, status: status(`${DATE}T15:42:15Z`),
            latest: [alert('NVDA US'), null], curves: [{ ticker: 'NVDA US', points: [{ m: 640, cum: 1, base: 1 }, null] }, null], spikes: null,
          },
          errors: undefined,
        }
      },
    },
  }
  const t = appsyncTransport(client, authOpts)
  assert.equal(t.kind, 'appsync')
  const snap = await t.snapshot({ tickers: ['NVDA US'] })
  assert.deepEqual(calls, [[{ tickers: ['NVDA US'], scope: null, sessionDate: null }, AUTH]])
  assert.deepEqual(snap.status?.countAtOrAbove, { '1.2': 10, '1.5': 5, '2.0': 2 })
  assert.equal(snap.latest.length, 1)
  assert.deepEqual(snap.curves, [{ ticker: 'NVDA US', points: [{ m: 640, cum: 1, base: 1 }] }])
  assert.deepEqual(snap.spikes, [])
  await t.snapshot({ tickers: [], scope: 'watchlist', sessionDate: DATE })
  assert.deepEqual(calls[1][0], { tickers: [], scope: 'watchlist', sessionDate: DATE })
})

test('snapshot: an empty backend (all null) and GraphQL errors', async () => {
  const empty = appsyncTransport({ queries: { getVolumeSnapshot: async () => ({ data: null }) } }, authOpts)
  assert.deepEqual(await empty.snapshot({ tickers: [] }), { sessionDate: null, status: null, latest: [], curves: [], spikes: [] })
  const bad = appsyncTransport({ queries: { getVolumeSnapshot: async () => ({ data: null, errors: [{ message: 'Unauthorized' }] }) } }, authOpts)
  await assert.rejects(bad.snapshot({ tickers: [] }), /Unauthorized/)
})

test('subscription: the three accepted payload shapes; invalid batches are dropped; unsubscribe works', () => {
  const sub = fakeSubscription()
  const { got, h } = handlers()
  const t = appsyncTransport({ subscriptions: { onVolumeBatch: sub.fn } }, authOpts)
  const stop = t.subscribe(h)
  assert.deepEqual(sub.calls, [[AUTH]], 'only the auth options are passed')
  const b = { status: status(`${DATE}T15:42:15Z`), alerts: [alert('NVDA US')] }
  sub.emit({ data: { onVolumeBatch: b } })          // GraphQL result shape
  sub.emit({ onVolumeBatch: b })                    // field shape
  sub.emit(b)                                       // the Gen 2 client's unwrapped data
  assert.equal(got.batches.length, 3)
  assert.deepEqual(got.batches[0].status.countAtOrAbove, { '1.2': 10, '1.5': 5, '2.0': 2 }, 'AWSJSON string parsed')
  const warn = console.warn
  console.warn = () => {}
  try {
    sub.emit({ status: { sessionDate: 'x' }, alerts: [] })
    sub.emit({ data: { onVolumeBatch: { status: status(`${DATE}T15:42:15Z`), alerts: [alert('nvda')] } } })
  } finally { console.warn = warn }
  assert.equal(got.batches.length, 3, 'invalid batches dropped')
  assert.deepEqual(got.errors, [])
  stop()
  assert.equal(sub.unsubscribed(), 1)
})

test('subscription errors reach onError (setup and stream)', () => {
  const sub = fakeSubscription()
  const { got, h } = handlers()
  appsyncTransport({ subscriptions: { onVolumeBatch: sub.fn } }, authOpts).subscribe(h)
  sub.fail(new Error('Connection failed: Unauthorized'))
  assert.deepEqual(got.errors, ['Volume subscription error'])
  const throwing = appsyncTransport({ subscriptions: { onVolumeBatch: () => { throw new Error('no') } } }, authOpts)
  const h2 = handlers()
  const stop = throwing.subscribe(h2.h)
  assert.deepEqual(h2.got.errors, ['Volume subscription setup failed'])
  stop()
})

test('operations missing (production outputs today): unavailable, no call made', async () => {
  let authCalls = 0
  const t = appsyncTransport({ queries: {}, subscriptions: {} }, () => { authCalls++; return AUTH })
  const { got, h } = handlers()
  const stop = t.subscribe(h)
  assert.deepEqual(got.errors, ['Volume API not available on this backend'])
  stop()
  await assert.rejects(t.snapshot({ tickers: [] }), /not available/)
  assert.equal(authCalls, 0, 'no auth token is even requested')
  const none = appsyncTransport(undefined, authOpts)
  none.subscribe(h)
  await assert.rejects(none.snapshot({ tickers: [] }), /not available/)
})
