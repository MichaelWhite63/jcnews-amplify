import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupStories } from '../watchlistGroups'

const row = (id: number, ticker: string, headline: string, min: number, o: Record<string, unknown> = {}) => ({
  id, ticker, headline, importance: '8',
  publishedDate: `2026-12-09T16:${String(min).padStart(2, '0')}:00.000Z`, ...o,
})

test('one story tagged to two tickers becomes one group with both tickers', () => {
  const groups = groupStories([
    row(2, 'IBM US', 'Google Quantum Push', 38),
    row(1, 'NVDA US', 'Google Quantum Push', 38),
  ])
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].tickers, ['IBM US', 'NVDA US'])
  assert.equal(groups[0].times.length, 1)
})

test('repeated takes fold together; times count the updates, newest first', () => {
  const groups = groupStories([
    row(4, 'NVDA US', 'Micron Soaring', 47),
    row(3, 'CRWV US', 'Micron Soaring', 47),
    row(2, 'NVDA US', 'Micron Soaring', 41),
    row(1, 'CRWV US', 'Micron Soaring', 41),
  ])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].latest.id, 4)
  assert.equal(groups[0].times.length, 2)
  assert.ok(groups[0].times[0] > groups[0].times[1])
  assert.deepEqual(groups[0].tickers, ['NVDA US', 'CRWV US'])
})

test('same accession and product joins takes whose headline changed', () => {
  const groups = groupStories([
    row(2, 'AAPL US', 'Update: Apple Wins Ruling', 50, { djAccessionNumber: 'acc1', djTakeId: '20261209:DN:2' }),
    row(1, 'AAPL US', 'Apple Wins Ruling', 40, { djAccessionNumber: 'acc1', djTakeId: '20261209:DN:1' }),
    row(3, 'AAPL US', 'Something Else', 45, { djAccessionNumber: 'acc1', djTakeId: '20261209:WSJ:1' }),
  ])
  assert.equal(groups.length, 2, 'a different product with the same accession number is a different story')
  assert.equal(groups.find(g => g.rows.length === 2)?.latest.headline, 'Update: Apple Wins Ruling')
})

test('groups sort newest first and take the most important level', () => {
  const groups = groupStories([
    row(1, 'A US', 'Old', 10, { importance: '7' }),
    row(2, 'B US', 'New', 20, { importance: '5' }),
    row(3, 'C US', 'New', 20, { importance: '2' }),
  ])
  assert.deepEqual(groups.map(g => g.latest.headline), ['New', 'Old'])
  assert.equal(groups[0].importance, '2')
})

test('rows with empty headlines and no accession number stay separate', () => {
  assert.equal(groupStories([row(1, 'A US', '', 10), row(2, 'B US', ' ', 11)]).length, 2)
})
