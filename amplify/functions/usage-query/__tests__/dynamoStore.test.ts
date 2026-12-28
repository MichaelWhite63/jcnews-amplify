import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DynamoApi } from '../../volume-ingest/dynamoHttp'
import { DynamoError } from '../../volume-ingest/dynamoHttp'
import { DynamoUsageStore } from '../dynamoStore'
import { USAGE_TTL_DAYS } from '../dates'

test('DynamoUsageStore writes an idempotency marker with 90-day TTL and increments the day row', async () => {
  const calls: [string, any][] = []
  const api: DynamoApi = {
    async call(op, input) {
      calls.push([op, input])
      return {}
    },
  }
  const now = Date.parse('2026-12-28T17:00:00Z')
  const store = new DynamoUsageStore(api, 'UsageT', () => now)
  const applied = await store.record({
    eventId: 'evt-open-99',
    personId: 9,
    email: 'a@example.com',
    screen: 'timeline',
    kind: 'open',
    visibleMs: 0,
    atMs: now,
  })
  assert.equal(applied, true)
  assert.equal(calls[0][0], 'PutItem')
  assert.equal(calls[0][1].Item.pk.S, 'EVT#evt-open-99')
  assert.equal(calls[0][1].ConditionExpression, 'attribute_not_exists(pk)')
  const ttl = Number(calls[0][1].Item.ttl.N)
  assert.equal(ttl, Math.floor(now / 1000) + USAGE_TTL_DAYS * 86400)
  assert.equal(calls[1][0], 'UpdateItem')
  assert.equal(calls[1][1].Key.pk.S, 'DAY#2026-12-28')
  assert.equal(calls[1][1].Key.sk.S, 'USER#9')
  assert.match(calls[1][1].UpdateExpression, /ADD/)
})

test('a duplicate event marker is not applied again', async () => {
  const api: DynamoApi = {
    async call(op) {
      if (op === 'PutItem') throw new DynamoError('ConditionalCheckFailedException', 'exists')
      throw new Error('should not write aggregates')
    },
  }
  const store = new DynamoUsageStore(api, 'UsageT')
  const applied = await store.record({
    eventId: 'evt-dup-99', personId: 1, email: 'a@example.com', screen: 'volume', kind: 'open', visibleMs: 0, atMs: Date.now(),
  })
  assert.equal(applied, false)
})

test('listDay queries one partition and maps screen counters', async () => {
  const api: DynamoApi = {
    async call(op, input) {
      assert.equal(op, 'Query')
      assert.equal((input as any).ExpressionAttributeValues[':pk'].S, 'DAY#2026-12-28')
      return {
        Items: [{
          personId: { N: '3' },
          email: { S: 'c@example.com' },
          date: { S: '2026-12-28' },
          lastAt: { N: '1000' },
          o_heatmap: { N: '2' },
          t_heatmap: { N: '45000' },
          l_heatmap: { N: '1000' },
        }],
      }
    },
  }
  const rows = await new DynamoUsageStore(api, 'UsageT').listDay('2026-12-28')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].email, 'c@example.com')
  assert.deepEqual(rows[0].screens, [{ screen: 'heatmap', opens: 2, visibleMs: 45000, lastAt: 1000 }])
})
