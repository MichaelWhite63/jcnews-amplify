import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { MemoryVolumeStore } from '../../../functions/volume-ingest/store'
import { batch, cum, DATE, preTick, spike, status } from '../../../functions/volume-ingest/__tests__/fixtures'
import { createVolumeDevServer } from '../devServerApp'
import { JsonFileVolumeStore } from '../jsonFileStore'

const T = (hhmmss: string) => `${DATE}T${hhmmss}Z`
const ORIGIN = 'http://localhost:5173'

async function withServer(fn: (base: string, srv: ReturnType<typeof createVolumeDevServer>) => Promise<void>) {
  const srv = createVolumeDevServer({ store: new MemoryVolumeStore(), storeKind: 'memory', origin: ORIGIN, log: () => {} })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  try { await fn(base, srv) } finally { await new Promise(r => srv.close(r)) }
}

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) })

test('dev server: rejects bad batches with 400 and the reasons', async () => {
  await withServer(async (base) => {
    let r = await post(base, '/publishVolumeBatch', 'not json')
    assert.equal(r.status, 400)
    r = await post(base, '/publishVolumeBatch', batch(T('15:42:15'), [cum('nvda', T('15:42:03'))]))
    assert.equal(r.status, 400)
    const body = await r.json() as { errors: string[] }
    assert.match(body.errors[0], /ticker/)
    // nothing was stored
    const snap = await (await post(base, '/getVolumeSnapshot', { tickers: ['NVDA US'] })).json() as { latest: unknown[] }
    assert.equal(snap.latest.length, 0)
  })
})

test('dev server: publish stores, pushes over SSE, snapshot returns watchlist + market + spikes', async () => {
  await withServer(async (base, srv) => {
    const ac = new AbortController()
    const events = await fetch(`${base}/events`, { signal: ac.signal })
    assert.equal(events.headers.get('content-type'), 'text/event-stream')
    assert.equal(events.headers.get('access-control-allow-origin'), ORIGIN)
    const reader = events.body!.getReader()
    const dec = new TextDecoder()
    let text = ''
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read()
        if (done) throw new Error('stream ended')
        text += dec.decode(value)
      }
    }
    await readUntil('event: hello')
    for (let i = 0; i < 50 && srv.clientCount() === 0; i++) await new Promise(r => setTimeout(r, 10))

    const b = batch(T('15:42:15'), [
      cum('AAPL US', T('15:42:00'), { eventType: 'tick', cumRatio: 0.9, onWatchlist: true }),
      cum('NVDA US', T('15:42:03'), { eventType: 'cross', cumRatio: 3.4 }),
      spike('MEI US', T('15:41:02')),
    ])
    const r = await post(base, '/publishVolumeBatch', b)
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { ok: true, accepted: 3, clients: 1 })

    await readUntil('event: batch')
    await readUntil('\n\n', )
    const frame = text.slice(text.indexOf('event: batch'))
    const data = JSON.parse(frame.split('\n').find(l => l.startsWith('data: '))!.slice(6))
    assert.equal(data.alerts.length, 3)
    ac.abort()

    const snap = await (await post(base, '/getVolumeSnapshot', { tickers: ['AAPL US'] })).json() as any
    assert.deepEqual(snap.latest.map((a: any) => a.ticker), ['NVDA US', 'AAPL US'], 'market name + quiet watchlist name')
    assert.equal(snap.spikes[0].ticker, 'MEI US')
    assert.equal(snap.status.session, 'open')

    const opts = await fetch(`${base}/getVolumeSnapshot`, { method: 'OPTIONS' })
    assert.equal(opts.status, 204)
    assert.equal(opts.headers.get('access-control-allow-origin'), ORIGIN)
  })
})

test('dev server round trip: a pre-market tick batch comes back from the snapshot with all six fields', async () => {
  await withServer(async (base) => {
    const prior = batch(T('21:29:50'), [cum('NVDA US', T('21:29:40'), { cumRatio: 2.4, price: 119.13 })], { session: 'closed' })
    assert.equal((await post(base, '/publishVolumeBatch', prior)).status, 200)
    const D1 = '2026-12-12'
    const pre = {
      status: status(`${D1}T12:34:10Z`, { sessionDate: D1, session: 'pre' }),
      alerts: [preTick('NVDA US', `${D1}T12:34:05Z`, { alertId: `${D1}:NVDA:cumVolume:tick:12:34:05`, priceAt: `${D1}T12:34:01Z` })],
    }
    assert.equal((await post(base, '/publishVolumeBatch', pre)).status, 200)
    const snap = await (await post(base, '/getVolumeSnapshot', { tickers: ['NVDA US'] })).json() as any
    assert.equal(snap.sessionDate, D1)
    const a = snap.latest[0]
    assert.deepEqual(
      [a.prevClose, a.session, a.priceSource, a.priceAt, a.preMarketVol, a.preMarketChangePct],
      [119.22, 'pre', 'lastTrade', `${D1}T12:34:01Z`, 812_000, 1.694])
    assert.equal(a.cumRatio, null)
    const old = await (await post(base, '/getVolumeSnapshot', { tickers: ['NVDA US'], sessionDate: DATE })).json() as any
    assert.equal(old.latest[0].cumRatio, 2.4, 'the prior session by date')
  })
})

test('JSON-file store survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'volume-store-'))
  try {
    const file = join(dir, 'store.json')
    const a = new JsonFileVolumeStore(file, 5)
    await a.putLatest(DATE, [cum('NVDA US', T('15:42:03'), { cumRatio: 3.4 })])
    await a.putSpikes(DATE, [spike('MEI US', T('15:41:02'))])
    a.flush()
    const b = new JsonFileVolumeStore(file)
    assert.equal((await b.getLatest(DATE, ['NVDA US']))[0].cumRatio, 3.4)
    assert.equal((await b.getSpikes(DATE)).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
