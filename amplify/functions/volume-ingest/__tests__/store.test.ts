import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AwsV4Signer } from 'aws4fetch'
import { DynamoVolumeStore, ensureLocalTable } from '../dynamoStore'
import { DynamoError, signPost, type DynamoApi } from '../dynamoHttp'
import { ingestBatch, readSnapshot } from '../service'
import { MemoryVolumeStore, type VolumeStore } from '../store'
import { _setStoreForTests, handler } from '../handler'
import { batch, cum, DATE, spike } from './fixtures'

const T = (hhmmss: string) => `${DATE}T${hhmmss}Z`

/**
 * In-memory stand-in for the DynamoDB JSON API (only what DynamoVolumeStore uses). Pages queries in 50s and
 * returns the first BatchWriteItem chunk as "unprocessed" once, so pagination and retries are exercised.
 */
function fakeDynamo(): DynamoApi & { items: Map<string, any>; calls: string[] } {
  const items = new Map<string, any>()
  const calls: string[] = []
  const key = (k: any) => `${k.pk.S}|${k.sk.S}`
  let throttledOnce = false
  return {
    items, calls,
    async call(op, input: any) {
      calls.push(op)
      switch (op) {
        case 'GetItem': return { Item: items.get(key(input.Key)) }
        case 'PutItem': {
          const cur = items.get(key(input.Item))
          if (input.ConditionExpression && cur && !(cur.d.S <= input.ExpressionAttributeValues[':d'].S)) {
            throw new DynamoError('ConditionalCheckFailedException', 'condition failed')
          }
          items.set(key(input.Item), input.Item)
          return {}
        }
        case 'BatchWriteItem': {
          const [[table, reqs]] = Object.entries(input.RequestItems) as [string, any[]][]
          assert.ok(reqs.length <= 25)
          if (!throttledOnce) { throttledOnce = true; return { UnprocessedItems: input.RequestItems } }
          for (const r of reqs) items.set(key(r.PutRequest.Item), r.PutRequest.Item)
          void table
          return { UnprocessedItems: {} }
        }
        case 'BatchGetItem': {
          const [[table, req]] = Object.entries(input.RequestItems) as [string, any][]
          assert.ok(req.Keys.length <= 100)
          return { Responses: { [table]: req.Keys.map((k: any) => items.get(key(k))).filter(Boolean) } }
        }
        case 'Query': {
          const pk = input.ExpressionAttributeValues[':pk'].S
          const p = input.ExpressionAttributeValues[':p'].S
          const all = [...items.values()].filter(i => i.pk.S === pk && i.sk.S.startsWith(p)).sort((a, b) => a.sk.S.localeCompare(b.sk.S))
          const start = input.ExclusiveStartKey ? all.findIndex(i => key(i) === key(input.ExclusiveStartKey)) + 1 : 0
          const page = all.slice(start, start + 50)
          return { Items: page, ...(start + 50 < all.length ? { LastEvaluatedKey: { pk: page[49].pk, sk: page[49].sk } } : {}) }
        }
        case 'DescribeTable': throw new DynamoError('ResourceNotFoundException', 'no table')
        case 'CreateTable': return {}
        default: throw new Error(`fake: ${op} not supported`)
      }
    },
  }
}

const stores: [string, () => VolumeStore][] = [
  ['memory', () => new MemoryVolumeStore()],
  ['dynamo (fake API)', () => new DynamoVolumeStore(fakeDynamo(), 'volume-test')],
]

for (const [name, make] of stores) {
  test(`${name}: ingest keeps latest per ticker, curve and spikes; snapshot reads them back`, async () => {
    const s = make()
    await ingestBatch(s, batch(T('15:30:15'), [
      cum('AAPL US', T('15:30:00'), { eventType: 'cross', cumRatio: 1.21, minuteEt: 630, firstCrossedAt12: T('15:30:00') }),
      cum('NVDA US', T('15:30:00'), { cumRatio: 2.5, minuteEt: 630 }),
    ]))
    await ingestBatch(s, batch(T('15:42:15'), [
      cum('AAPL US', T('15:42:00'), { eventType: 'tick', cumRatio: 1.3, minuteEt: 642 }),
      spike('MEI US', T('15:41:02')),
      ...Array.from({ length: 120 }, (_, i) => cum(`M${i} US`, T('15:42:00'), { cumRatio: 1 + i / 50, minuteEt: 642 })),
    ]))
    // a resend of the same spike stays one spike
    await ingestBatch(s, batch(T('15:42:30'), [spike('MEI US', T('15:41:02'))]))

    const snap = await readSnapshot(s, { tickers: ['AAPL US', 'QUIET US'] })
    assert.equal(snap.sessionDate, DATE)
    assert.equal(snap.status?.asOf, T('15:42:30'))
    const aapl = snap.latest.find(a => a.ticker === 'AAPL US')!
    assert.equal(aapl.cumRatio, 1.3)
    assert.equal(aapl.firstCrossedAt12, T('15:30:00'))
    assert.equal(snap.latest.length, 122, '120 market names + NVDA + AAPL, all under the 300 cap')
    assert.equal(snap.latest[0].ticker, 'M119 US', 'ranked by ratio')
    assert.deepEqual(snap.curves.find(c => c.ticker === 'AAPL US')!.points.map(p => p.m), [630, 642])
    assert.equal(snap.spikes.length, 1)

    const mine = await readSnapshot(s, { scope: 'watchlist', tickers: ['AAPL US'] })
    assert.deepEqual(mine.latest.map(a => a.ticker), ['AAPL US'])
  })

  test(`${name}: an older batch does not move the status back; the newest date is the default`, async () => {
    const s = make()
    await ingestBatch(s, batch(T('15:42:30'), []))
    await ingestBatch(s, batch(T('15:42:15'), []))
    assert.equal((await s.getStatus(DATE))?.asOf, T('15:42:30'))
    await ingestBatch(s, { ...batch('2026-12-10T20:59:00Z', []), status: { ...batch('2026-12-10T20:59:00Z', []).status, sessionDate: '2026-12-10' } })
    assert.equal(await s.latestSessionDate(), DATE)
    assert.equal((await readSnapshot(s, {})).sessionDate, DATE)
    assert.equal((await readSnapshot(s, { sessionDate: '2026-12-10' })).sessionDate, '2026-12-10')
  })
}

test('empty store: empty snapshot', async () => {
  const snap = await readSnapshot(new MemoryVolumeStore(), { tickers: ['AAPL US'] })
  assert.deepEqual(snap, { sessionDate: null, status: null, latest: [], curves: [], spikes: [] })
})

test('ensureLocalTable refuses any endpoint that is not on this machine', async () => {
  const api = fakeDynamo()
  assert.equal(await ensureLocalTable(api, 't', 'http://127.0.0.1:8000'), 'created')
  await assert.rejects(ensureLocalTable(api, 't', 'https://dynamodb.us-east-2.amazonaws.com'), /local only/)
})

test('SigV4 signer matches aws4fetch', async () => {
  const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', sessionToken: 'tok' }
  const now = new Date('2026-12-11T15:42:03Z')
  const body = JSON.stringify({ TableName: 'volume', Key: { pk: { S: 'VOL#2026-12-11' } } })
  const url = 'https://dynamodb.us-east-2.amazonaws.com/'
  const headers = { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'DynamoDB_20120810.GetItem' }
  const mine = signPost({ url, headers, body, region: 'us-east-2', service: 'dynamodb', creds, now })
  const ref = await new AwsV4Signer({
    url, method: 'POST', headers, body, service: 'dynamodb', region: 'us-east-2', datetime: '20261211T154203Z', ...creds,
  }).sign()
  assert.equal(mine.authorization, ref.headers.get('authorization'))
})

test('handler: publish validates, stores and returns the batch; subscription returns null; snapshot reads', async () => {
  const s = new MemoryVolumeStore()
  _setStoreForTests(s)
  process.env.VOLUME_ALLOW_ANY_PUBLISHER = 'true' // local/test switch: this test is about storage, not the caller check
  try {
    const b = batch(T('15:42:15'), [cum('NVDA US', T('15:42:03'), { cumRatio: 3.4 })])
    const out: any = await handler({ fieldName: 'publishVolumeBatch', arguments: b })
    assert.equal(out.alerts[0].ticker, 'NVDA US')
    assert.equal(typeof out.status.countAtOrAbove, 'string', 'AWSJSON returned as a JSON string')
    assert.equal(await handler({ typeName: 'Subscription', fieldName: 'onVolumeBatch' }), null)
    const snap: any = await handler({ fieldName: 'getVolumeSnapshot', arguments: { tickers: ['NVDA US'] } })
    assert.equal(snap.latest[0].cumRatio, 3.4)
    await assert.rejects(handler({ fieldName: 'publishVolumeBatch', arguments: { status: {} } }), /Invalid volume batch/)
    _setStoreForTests(null)
    const empty: any = await handler({ fieldName: 'getVolumeSnapshot', arguments: {} })
    assert.deepEqual(empty.latest, [])
  } finally {
    delete process.env.VOLUME_ALLOW_ANY_PUBLISHER
    _setStoreForTests(undefined)
  }
})
