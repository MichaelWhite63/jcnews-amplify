import test from 'node:test'
import assert from 'node:assert/strict'
import { INTEREST_TICKERS_TTL_MS, recentStoredInterestTickers } from '../interestTickersStorage.ts'

const HOUR = 60 * 60 * 1000

test('saved watchlist TTL is 24 hours', () => {
  assert.equal(INTEREST_TICKERS_TTL_MS, 24 * HOUR)
})

test('saved watchlist keeps entries younger than 24h and drops entries 24h or older', () => {
  const now = Date.parse('2026-12-22T14:00:00Z')
  const stored = [
    { ticker: 'KO US', ts: now - 1 * HOUR },
    { ticker: 'BA US', ts: now - 23 * HOUR },
    { ticker: 'CB US', ts: now - 24 * HOUR }, // exactly 24h: expired
    { ticker: 'AMZN US', ts: now - 30 * HOUR }, // kept under the old 72h window
    { ticker: 'PFE US', ts: now - 71 * HOUR },
  ]
  assert.deepEqual(recentStoredInterestTickers(stored, now), ['KO US', 'BA US'])
})

test('saved watchlist loader tolerates an empty store and rejects malformed data', () => {
  assert.deepEqual(recentStoredInterestTickers([], Date.now()), [])
  assert.throws(() => recentStoredInterestTickers({}))
})

const memStore = (initial?: unknown) => {
  const m = new Map<string, string>()
  if (initial !== undefined) m.set('interestTickers', JSON.stringify(initial))
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, read: () => JSON.parse(m.get('interestTickers') ?? 'null') }
}

test('save replaces the watchlist; load keeps the last 24 hours and tolerates junk', async () => {
  const { saveInterestTickers, loadInterestTickers } = await import('../interestTickersStorage.ts')
  const now = Date.parse('2026-12-22T14:00:00Z')
  const s = memStore([{ ticker: 'OLD US', ts: now }])
  saveInterestTickers(['KO US', 'BA US'], s, now)
  assert.deepEqual(s.read(), [{ ticker: 'KO US', ts: now }, { ticker: 'BA US', ts: now }])
  assert.deepEqual(loadInterestTickers(s, now + 23 * HOUR), ['KO US', 'BA US'])
  assert.deepEqual(loadInterestTickers(s, now + 24 * HOUR), [])
  assert.deepEqual(loadInterestTickers(memStore({}), now), [])
  const broken = { getItem: () => '{not json', setItem() {} }
  assert.deepEqual(loadInterestTickers(broken, now), [])
})

test('touch restamps the given tickers and keeps the others as they were', async () => {
  const { touchInterestTickers } = await import('../interestTickersStorage.ts')
  const now = Date.parse('2026-12-22T14:00:00Z')
  const s = memStore([{ ticker: 'KO US', ts: now - 5 * HOUR }, { ticker: 'BA US', ts: now - 2 * HOUR }])
  touchInterestTickers(['KO US', 'MU US'], s, now)
  assert.deepEqual(s.read(), [
    { ticker: 'BA US', ts: now - 2 * HOUR },
    { ticker: 'KO US', ts: now },
    { ticker: 'MU US', ts: now },
  ])
  const failing = { getItem: () => '[]', setItem() { throw new Error('quota') } }
  assert.doesNotThrow(() => touchInterestTickers(['X US'], failing, now))
})
