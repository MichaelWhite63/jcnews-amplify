/** Block trades: validation, dedupe and corrections (memory and DynamoDB stores), reads, and who may call what. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chunkBlocks, dedupeBlocks, fitBlocks, ingestBlocks, readBlocks } from '../blockService'
import { blockSession, blockTradeId, BLOCK_FIELDS, supersedes, validateBlockBatch } from '../blockTrades'
import { DynamoError, type DynamoApi } from '../dynamoHttp'
import { DynamoVolumeStore } from '../dynamoStore'
import { _setStoreForTests, handler } from '../handler'
import { APPSYNC_RESPONSE_LIMIT_BYTES, CHUNK_BUDGET_BYTES, jsonBytes } from '../payloadLimits'
import { MemoryVolumeStore, type VolumeStore } from '../store'
import { block, BLOCK_DATE as D } from './blockFixtures'

const valid = (...blocks: unknown[]) => {
  const r = validateBlockBatch({ sessionDate: D, blocks })
  assert.ok(r.ok)
  return r
}

test('validation: a good block passes unchanged; unknown fields are ignored', () => {
  const r = valid({ ...block(1), feed: 'x' })
  assert.deepEqual(r.blocks, [block(1)])
  assert.deepEqual(Object.keys(r.blocks[0]), [...BLOCK_FIELDS])
  assert.equal(r.droppedCount, 0)
})

test('validation: a split cluster may be under the 25k block floor, down to 10,000 shares', () => {
  const split = block(1, {
    tradeId: `${D}:FRAF US:0:split-1`, ticker: 'FRAF US', kind: 'split', size: 14_951,
    windowStart: `${D}T20:01:14Z`, windowEnd: `${D}T20:03:40Z`, printCount: 91, commonSize: 100, commonPct: 55,
  })
  assert.equal(valid(split).blocks[0].size, 14_951)
  assert.equal(valid(block(2, { kind: 'split', size: 9_999 })).dropped['below minimum size'], 1)
})

test('validation: a split cluster keeps additive fields; a bad kind is dropped', () => {
  const split = block(1, {
    tradeId: `${D}:NVDA US:0:split-1`, kind: 'split', size: 50_000, windowStart: `${D}T15:00:00Z`, windowEnd: `${D}T15:02:00Z`,
    printCount: 25, commonSize: 100, commonPct: 80, exchange: null, isDarkPool: false,
  })
  assert.deepEqual(valid(split).blocks[0], split)
  const r = valid(block(2, { kind: 'algo' as any }))
  assert.equal(r.dropped.kind, 1)
  assert.equal(r.blocks.length, 0)
})

test('validation: normalises ticker and time, fills notional, session and side', () => {
  const { notional, session, side, sideMethod, ...rest } = block(1, { size: 30_000, price: 10.005 })
  const b = valid({ ...rest, ticker: ' nvda  us ', timestamp: `${D}T14:29:59.123456789+00:00` }).blocks[0]
  assert.deepEqual([b.ticker, b.timestamp, b.notional, b.session, b.side, b.sideMethod],
    ['NVDA US', `${D}T14:29:59Z`, 300_150, 'pre', 'unknown', null])
  assert.equal(blockSession(Date.parse(`${D}T14:30:00Z`)), 'rth')
  assert.equal(blockSession(Date.parse(`${D}T21:00:00Z`)), 'post')
})

test('validation: bad blocks are dropped with a counted reason, the good one goes through', () => {
  const without = (k: string) => { const b: any = block(9); delete b[k]; return b }
  const r = valid(
    block(1), without('tradeId'), without('ticker'), without('timestamp'), without('size'), without('price'),
    block(2, { size: Infinity }), block(3, { size: 0 }), block(4, { side: 'long' as any }), block(5, { session: 'open' as any }),
    block(6, { correction: 'bust' as any }), block(7, { size: 24_999 }), block(8, { timestamp: '2026-12-16T15:00:00Z' }),
    block(10, { timestamp: `${D} 15:00` }), null, block(11, { size: 25_000 }))
  assert.deepEqual(r.blocks.map(b => b.tradeId), [block(1).tradeId, block(11).tradeId])
  assert.deepEqual(r.dropped, {
    tradeId: 1, ticker: 1, timestamp: 2, size: 3, price: 1, side: 1, session: 1, correction: 1, 'below minimum size': 1,
    'session date': 1, 'not an object': 1,
  })
  assert.equal(r.droppedCount, 14)
})

test('validation: a bad envelope rejects the batch', () => {
  for (const bad of [null, {}, { sessionDate: '12/17/2026', blocks: [] }, { sessionDate: D, blocks: 'x' }, { sessionDate: D, blocks: Array(2001).fill(block(1)) }]) {
    assert.equal(validateBlockBatch(bad).ok, false)
  }
})

test('a print corrected to under 25,000 shares becomes a cancellation', () => {
  assert.equal(valid(block(1, { size: 900, correction: 'correct' })).blocks[0].correction, 'cancel')
})

test('tradeId rule; supersedes: repeats never, corrections once, cancellations for good', () => {
  assert.equal(blockTradeId(D, 'NVDA US', 4, 77), `${D}:NVDA US:4:77`)
  const b = block(1), fix = block(1, { price: 181, correction: 'correct' }), bust = block(1, { correction: 'cancel' })
  assert.deepEqual([supersedes(undefined, b), supersedes(b, b), supersedes(b, fix), supersedes(fix, fix), supersedes(fix, b)], [true, false, true, false, false])
  assert.deepEqual([supersedes(b, bust), supersedes(bust, bust), supersedes(bust, b), supersedes(bust, fix)], [true, false, false, false])
})

/** In-memory DynamoDB for the calls and conditions putBlocks / getBlocks use. */
function fakeDynamo() {
  const items = new Map<string, any>()
  const key = (k: any) => `${k.pk.S}|${k.sk.S}`
  const api: DynamoApi = {
    async call(op, i: any) {
      if (op === 'GetItem') return { Item: items.get(key(i.Key)) }
      if (op === 'PutItem') {
        const cur = items.get(key(i.Item))
        const v = i.ExpressionAttributeValues ?? {}
        const conditions: Record<string, () => boolean> = {
          'attribute_not_exists(sk)': () => !cur,
          'attribute_not_exists(sk) OR c <> :x': () => !cur || cur.c.S !== v[':x'].S,
          'attribute_not_exists(sk) OR (c <> :x AND #data <> :data)': () => !cur || (cur.c.S !== v[':x'].S && cur.data.S !== v[':data'].S),
          'attribute_not_exists(d) OR d < :d': () => !cur || cur.d.S < v[':d'].S,
        }
        assert.ok(conditions[i.ConditionExpression], `condition ${i.ConditionExpression}`)
        if (!conditions[i.ConditionExpression]()) throw new DynamoError('ConditionalCheckFailedException', 'no')
        items.set(key(i.Item), i.Item)
        return {}
      }
      if (op === 'Query') {
        const v = i.ExpressionAttributeValues
        return { Items: [...items.values()].filter(x => x.pk.S === v[':pk'].S && x.sk.S.startsWith(v[':p'].S)) }
      }
      throw new Error(`fake: ${op}`)
    },
  }
  return { api, items }
}

const stores: [string, () => VolumeStore][] = [
  ['memory', () => new MemoryVolumeStore()],
  ['dynamo', () => new DynamoVolumeStore(fakeDynamo().api, 't')],
]

for (const [name, make] of stores) {
  test(`${name} store: a repeat is a no-op; reads filter by ticker, oldest first`, async () => {
    const s = make()
    const late = block(10, { timestamp: `${D}T16:00:00Z` })
    const first = await ingestBlocks(s, D, [late, block(2), block(9), block(1, { ticker: 'AMD US' }), block(2)])
    assert.equal(first.blocks.length, 4)
    // Another producer, same print, other source and time precision: same tradeId, nothing new.
    assert.deepEqual((await ingestBlocks(s, D, [block(2, { source: 'tfa-ws', timestamp: `${D}T15:42:01Z` })])).blocks, [])
    const r = await readBlocks(s, { sessionDate: D, tickers: ['nvda us', 'XYZ US'] })
    assert.deepEqual(r.blocks.map(b => b.tradeId.split(':')[3]), ['2', '9', '10'])
    assert.equal(r.blocks[0].source, 'massive-rest')
    assert.deepEqual((await readBlocks(s, { sessionDate: D, tickers: [] })).blocks, [])
    assert.deepEqual((await readBlocks(s, { sessionDate: '2026-12-16', tickers: ['NVDA US'] })).blocks, [])
  })

  test(`${name} store: correct replaces, cancel removes, a late copy of the original does not come back`, async () => {
    const s = make()
    const read = async () => (await readBlocks(s, { sessionDate: D, tickers: ['NVDA US'] })).blocks
    await ingestBlocks(s, D, [block(1), block(2)])
    const fix = block(1, { price: 181, timestamp: `${D}T15:43:00Z`, correction: 'correct' })
    assert.deepEqual((await ingestBlocks(s, D, [fix, fix])).blocks, [fix])
    assert.deepEqual(await ingestBlocks(s, D, [block(1)]), { sessionDate: D, blocks: [] })
    assert.deepEqual((await read()).map(b => b.price), [180.5, 181], 'one block per tradeId')
    const bust = block(1, { correction: 'cancel' })
    assert.deepEqual((await ingestBlocks(s, D, [bust])).blocks, [bust], 'viewers are told to remove it')
    await ingestBlocks(s, D, [block(1), fix])
    assert.deepEqual((await read()).map(b => b.tradeId), [block(2).tradeId])
    // A block and its cancellation in one batch.
    await ingestBlocks(s, D, [block(3), block(3, { correction: 'cancel' })])
    assert.equal((await read()).length, 1)
  })

  test(`${name} store: without a date, the newest block session (the getVolumeSnapshot rule)`, async () => {
    const s = make()
    assert.deepEqual(await readBlocks(s, { tickers: ['NVDA US'] }), { sessionDate: null, blocks: [] })
    await ingestBlocks(s, D, [block(1)])
    await ingestBlocks(s, '2026-12-16', [block(5, { tradeId: 'old' })])
    const r = await readBlocks(s, { tickers: ['NVDA US'] })
    assert.equal(r.sessionDate, D)
    assert.equal(r.blocks.length, 1)
  })
}

test('dynamo items: own partition, key without a time, 3-day TTL', async () => {
  const f = fakeDynamo()
  await new DynamoVolumeStore(f.api, 't', () => 1_000_000_000).putBlocks(D, [block(1)])
  const item = f.items.get(`BLK#${D}|BLK#NVDA US#${D}:NVDA US:4:1`)
  assert.equal(item.ttl.N, String(1_000_000 + 3 * 86400))
})

test('readBlocks: duplicate tradeIds collapse to one row so a re-send flood still returns the day', async () => {
  const a = block(1), b = block(2)
  const store = {
    putBlocks: async () => [],
    getBlocks: async () => [a, a, b, { ...a, price: 181, correction: 'correct' as const }, a],
    latestBlockDate: async () => D,
  }
  const r = await readBlocks(store, { sessionDate: D, tickers: ['NVDA US'] })
  assert.deepEqual(r.blocks.map(x => [x.tradeId, x.price]), [[a.tradeId, 181], [b.tradeId, 180.5]])
  assert.equal(dedupeBlocks([a, a, b]).length, 2)
})

test('payload budgets: chunks stay under the subscription budget; an oversized read drops the smallest blocks', () => {
  const many = Array.from({ length: 4000 }, (_, i) => block(i, { size: 25_000 + i }))
  const chunks = chunkBlocks(many)
  assert.equal(chunks.flat().length, 4000)
  for (const c of chunks) assert.ok(jsonBytes({ sessionDate: D, blocks: c }) < CHUNK_BUDGET_BYTES)
  const fit = fitBlocks(many)
  assert.ok(fit.length < 4000 && jsonBytes({ sessionDate: D, blocks: fit }) < APPSYNC_RESPONSE_LIMIT_BYTES)
  assert.equal(Math.min(...fit.map(b => b.size)), 25_000 + 4000 - fit.length)
})

// ── Handler ──
const PUB = 'arn:aws:iam::111111111111:user/VolumeStack-VolumePublisher-ABC123'
const guest = { cognitoIdentityPoolId: 'us-east-2:pool', cognitoIdentityId: 'us-east-2:id', userArn: PUB }
const session = { resolverContext: { personId: '1' } }
const publish = (identity: unknown) => handler({ fieldName: 'publishBlockTrades', identity, arguments: { sessionDate: D, blocks: [block(1), block(2, { size: 5 })] } })

test('handler: only the configured publisher may publish; guests may not read or subscribe', async () => {
  const saved = { arns: process.env.VOLUME_PUBLISHER_ARNS, any: process.env.VOLUME_ALLOW_ANY_PUBLISHER }
  const warn = console.warn
  console.warn = () => {}
  delete process.env.VOLUME_ALLOW_ANY_PUBLISHER
  _setStoreForTests(new MemoryVolumeStore())
  try {
    delete process.env.VOLUME_PUBLISHER_ARNS
    await assert.rejects(publish({ userArn: PUB }), /Unauthorized/, 'fails closed')
    process.env.VOLUME_PUBLISHER_ARNS = PUB
    for (const id of [guest, session, undefined, { userArn: `${PUB}x` }]) await assert.rejects(publish(id), /Unauthorized/)
    const read = (identity: unknown) => handler({ fieldName: 'getBlockTrades', identity, arguments: { sessionDate: D, tickers: ['NVDA US'] } })
    assert.deepEqual((await read(session) as any).blocks, [], 'nothing stored by the rejected calls')
    assert.equal((await publish({ userArn: PUB }) as any).blocks.length, 1)
    assert.equal((await publish({ userArn: PUB }) as any).blocks.length, 0, 'repeat')
    assert.equal((await read(session) as any).blocks[0].tradeId, block(1).tradeId)
    await assert.rejects(read(guest), /Unauthorized/)
    for (const typeName of ['Subscription', undefined]) {
      await assert.rejects(handler({ typeName, fieldName: 'onBlockTrades', identity: guest }), /Unauthorized/)
      assert.equal(await handler({ typeName, fieldName: 'onBlockTrades', identity: session }), null)
    }
  } finally {
    _setStoreForTests(undefined)
    console.warn = warn
    for (const [k, v] of [['VOLUME_PUBLISHER_ARNS', saved.arns], ['VOLUME_ALLOW_ANY_PUBLISHER', saved.any]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  }
})

test('handler: a failed store write fails the publish, so the producer sends it again', async () => {
  process.env.VOLUME_ALLOW_ANY_PUBLISHER = 'true'
  _setStoreForTests(new DynamoVolumeStore({ call: async () => { throw new Error('down') } }, 't'))
  try { await assert.rejects(publish({ userArn: PUB }), /down/) } finally {
    delete process.env.VOLUME_ALLOW_ANY_PUBLISHER
    _setStoreForTests(undefined)
  }
})
