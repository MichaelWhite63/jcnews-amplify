/** Dev server: publish block trades, receive them over SSE, read them back; the volume routes are separate. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { block, BLOCK_DATE as D } from '../../../functions/volume-ingest/__tests__/blockFixtures'
import { MemoryVolumeStore } from '../../../functions/volume-ingest/store'
import { createVolumeDevServer } from '../devServerApp'
import { JsonFileVolumeStore } from '../jsonFileStore'

test('dev server round trip: publish, SSE "blocks" event, read back, repeat is silent', async () => {
  const srv = createVolumeDevServer({ store: new MemoryVolumeStore(), storeKind: 'memory', origin: 'http://localhost:5173', log: () => {} })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) })
    return { status: r.status, body: await r.json() as any }
  }
  const ac = new AbortController()
  try {
    const reader = (await fetch(`${base}/events`, { signal: ac.signal })).body!.getReader()
    let text = ''
    const until = async (done: () => boolean) => { while (!done()) text += new TextDecoder().decode((await reader.read()).value) }
    await until(() => text.includes('event: hello'))

    assert.equal((await post('/publishBlockTrades', { blocks: [] })).status, 400)
    const sent = [block(1), block(2, { ticker: 'AMD US', size: 30_000 }), block(3, { size: 100 })]
    const r = await post('/publishBlockTrades', { sessionDate: D, blocks: sent })
    assert.deepEqual([r.status, r.body.accepted, r.body.changed, r.body.dropped], [200, 2, 2, { 'below minimum size': 1 }])
    assert.equal((await post('/publishBlockTrades', { sessionDate: D, blocks: sent })).body.changed, 0)
    await post('/publishBlockTrades', { sessionDate: D, blocks: [block(1, { correction: 'cancel' })] })
    await until(() => (text.match(/event: blocks\ndata: .*\n\n/g) ?? []).length === 2)
    const events = [...text.matchAll(/event: blocks\ndata: (.*)\n\n/g)].map(m => JSON.parse(m[1]))
    assert.deepEqual(events.map(e => e.blocks.length), [2, 1], 'the repeat pushed nothing')
    assert.equal(events[1].blocks[0].correction, 'cancel')
    assert.ok(!text.includes('event: batch'))

    const got = await post('/getBlockTrades', { sessionDate: D, tickers: ['NVDA US', 'AMD US'] })
    assert.deepEqual(got.body, { sessionDate: D, blocks: [sent[1]] })
    assert.deepEqual((await post('/getVolumeSnapshot', { tickers: ['AMD US'] })).body.latest, [], 'volume data untouched')
  } finally {
    ac.abort()
    await new Promise(r => srv.close(r))
  }
})

test('JSON-file store keeps block trades over a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'block-store-'))
  try {
    const a = new JsonFileVolumeStore(join(dir, 's.json'))
    await a.putBlocks(D, [block(1)])
    a.flush()
    assert.deepEqual(await new JsonFileVolumeStore(join(dir, 's.json')).getBlocks(D, ['NVDA US']), [block(1)])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
