import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStaticWatchlist } from '../staticWatchlist.ts'

test('parseStaticWatchlist returns null when absent or empty', () => {
  assert.equal(parseStaticWatchlist(null), null)
  assert.equal(parseStaticWatchlist(''), null)
  assert.equal(parseStaticWatchlist(' , , '), null)
})

test('parseStaticWatchlist normalizes bare tickers, preserves country codes, and dedupes', () => {
  assert.deepEqual(
    parseStaticWatchlist('orcl, CRWV, VOD LN, ORCL US,  intc '),
    ['ORCL US', 'CRWV US', 'VOD LN', 'INTC US'],
  )
})

test('parseStaticWatchlist respects custom default country code', () => {
  assert.deepEqual(parseStaticWatchlist('VOD, AAPL US', 'LN'), ['VOD LN', 'AAPL US'])
})
