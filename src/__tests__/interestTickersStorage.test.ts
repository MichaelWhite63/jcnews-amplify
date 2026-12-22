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
