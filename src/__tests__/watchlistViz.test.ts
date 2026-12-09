import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildLanes, heatmapCounts, levelOf, squarify, timeTicks } from '../watchlistViz'

const T0 = Date.parse('2026-12-09T16:30:00.000Z') // 11:30 AM ET
const row = (id: number, ticker: string, headline: string, min: number, importance: string) => ({
  id, ticker, headline, importance, publishedDate: new Date(T0 + min * 60000).toISOString(),
})

const FEED = [
  row(1, 'ASO US', 'Academy Target Cut', 0, '2'),
  row(2, 'SPCX US', 'AI Agents', 1, '5'),
  row(3, 'ANT US', 'AI Agents', 1, '5'),
  row(4, 'NVDA US', 'Micron Soaring', 11, '8'),
  row(5, 'CRWV US', 'Micron Soaring', 11, '8'),
  row(6, 'NVDA US', 'Micron Soaring', 17, '8'),
  row(7, 'CRWV US', 'Micron Soaring', 17, '8'),
  row(8, 'NVDA US', 'Fed Day Live', 5, '4'),
  row(9, 'NEE US', 'NextEra Target Raised', 27, '1'),
]

test('levelOf uses the badge cut and treats missing importance as Low', () => {
  assert.deepEqual(['1', '3', '4', '6', '7', '', 'x'].map(levelOf), ['High', 'High', 'Medium', 'Medium', 'Low', 'Low', 'Low'])
})

test('lanes: one per ticker, newest lane first, shared stories share a key', () => {
  const lanes = buildLanes(FEED, { startMs: T0, filter: 'all', sort: 'latest' })
  assert.deepEqual(lanes.map(l => l.ticker).slice(0, 3), ['NEE US', 'NVDA US', 'CRWV US'])
  assert.deepEqual(lanes.map(l => l.ticker).slice(3, 5).sort(), ['ANT US', 'SPCX US'], 'tie at 11:31, either order')
  assert.equal(lanes[5].ticker, 'ASO US')
  const nvda = lanes.find(l => l.ticker === 'NVDA US')!
  const crwv = lanes.find(l => l.ticker === 'CRWV US')!
  assert.equal(nvda.dots.length, 3)
  assert.equal(nvda.dots[0].storyKey, crwv.dots[0].storyKey)
})

test('lanes: window start and level filter drop dots; importance sort puts High lanes first', () => {
  const recent = buildLanes(FEED, { startMs: T0 + 10 * 60000, filter: 'all', sort: 'latest' })
  assert.ok(!recent.some(l => l.ticker === 'ASO US'))
  const hm = buildLanes(FEED, { startMs: T0, filter: 'hm', sort: 'importance' })
  assert.ok(!hm.some(l => l.ticker === 'CRWV US'))
  assert.deepEqual(hm.slice(0, 2).map(l => l.ticker), ['NEE US', 'ASO US'])
})

test('heatmap counts distinct High/Medium stories per ticker and skips Low', () => {
  const counts = heatmapCounts([...FEED, row(10, 'NVDA US', 'Nvidia Upgrade', 20, '2'), row(11, 'NVDA US', 'Nvidia Upgrade', 25, '2')])
  const nvda = counts.find(c => c.ticker === 'NVDA US')!
  assert.deepEqual([nvda.high, nvda.medium, nvda.total], [1, 1, 2], 'an updated story counts once')
  assert.equal(counts[0].ticker, 'NVDA US', 'biggest first')
  assert.ok(!counts.some(c => c.ticker === 'CRWV US'), 'Low-only tickers are left out')
  assert.ok(counts.some(c => c.ticker === 'SPCX US') && counts.some(c => c.ticker === 'ANT US'))
})

test('squarify fills the area exactly, inside the bounds', () => {
  const items = [9, 6, 5, 5, 4, 3, 3, 3, 2, 2, 2, 2, 1, 1].map((value, i) => ({ item: i, value }))
  const boxes = squarify(items, 900, 620)
  assert.equal(boxes.length, items.length)
  const area = boxes.reduce((a, b) => a + b.w * b.h, 0)
  assert.ok(Math.abs(area - 900 * 620) < 1)
  assert.ok(boxes.every(b => b.x >= -0.01 && b.y >= -0.01 && b.x + b.w <= 900.01 && b.y + b.h <= 620.01))
  assert.deepEqual(squarify([], 900, 620), [])
})

test('timeTicks picks a whole-minute step with at most 7 ticks', () => {
  const ticks = timeTicks(T0, T0 + 30 * 60000)
  assert.ok(ticks.length <= 7 && ticks.length >= 3)
  assert.equal((ticks[1] - ticks[0]) % 60000, 0)
  assert.deepEqual(timeTicks(T0, T0), [])
})

test('heatmapCounts only counts updates inside the window', () => {
  const at = (id: number, min: number, importance: string, headline: string) =>
    ({ id, ticker: 'NVDA US', headline, importance, publishedDate: new Date(Date.UTC(2026, 11, 9, 21, min)).toISOString() })
  const rows = [at(1, 0, '2', 'Old high'), at(2, 40, '5', 'Recent medium'), at(3, 45, '2', 'Updated story'), at(4, 10, '2', 'Updated story')]
  const since = Date.UTC(2026, 11, 9, 21, 30)
  const [all] = heatmapCounts(rows)
  assert.deepEqual([all.high, all.medium], [2, 1])
  const [recent] = heatmapCounts(rows, since)
  assert.deepEqual([recent.high, recent.medium], [1, 1])
})
