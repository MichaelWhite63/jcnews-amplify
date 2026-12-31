// Volume page: block trade X marks (watchlist tickers only) on Ratio by time of day, the detail chart and Blocks today.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Detail, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, selectHeatmapRows, selectRows, type RowQuery } from '../volumeModel'
import { blocksBySlice, blocksByTicker, largestBlock, sliceOf, sliceOffsetPct } from '../volumeBlocks'

const DATE = '2026-12-11'
const at = (h: number, m: number, s = 0) => new Date(etToUtcMs(DATE, h * 60 + m) + s * 1000).toISOString()
const watchNames = ['U', 'QDEL', 'IMMR', 'EPRT', 'MUSA', 'YUM', 'AAPL', 'NVDA', 'TSLA', 'AMD', 'KO', 'BA']
const watch = new Set(watchNames.map(n => n + ' US'))
function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 300, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 60, 7) })
  const s = emptyFeed()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= untilMinute; m++) {
    last = etToUtcMs(DATE, m)
    applyBatch(s, sim.poll(last, watch), last)
    recomputeFlags(s, watch)
    pruneMarket(s, watch)
  }
  return {
    enabled: true, version: 1, state: s, watch, phase: marketPhase(s, last + 5000),
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  } as unknown as VolumeFeed
}
const block = (id: string, ticker: string, iso: string, size: number, o: Partial<BlockTrade> = {}): BlockTrade => ({
  tradeId: id, ticker, timestamp: iso, size, price: 180.4, notional: size * 180.4, exchange: 12, isDarkPool: false, conditions: null,
  pctAdv: 1.2, source: 'test', session: 'rth', side: 'buy', sideMethod: 'nbbo', correction: null, ...o,
} as BlockTrade)

function render(el: React.ReactElement, store = new Map<string, string>()) {
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  try { return renderToStaticMarkup(el) } finally { delete (globalThis as any).localStorage }
}
import type React from 'react'
const props = (feed: VolumeFeed, blocks: BlockTrade[] | null): VolumePageProps => ({
  feed, nowMs: etToUtcMs(DATE, 15 * 60), displayTicker: t => t.replace(/ US$/, ''), interestFeed: [],
  renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {}, focusTicker: null, onFocusHandled: () => {}, blocks,
})
const heatRow = (html: string, t: string) => html.split(/<div class="vol-heat-row vol-heat-pick[^"]*"[^>]*>/).slice(1)
  .find(p => p.startsWith('<span class="vol-heat-tk">' + t + '</span>')) ?? ''

test('slice bucketing: 15-minute ET slices, early prints in the first slice, largest print picked', () => {
  assert.equal(sliceOf(Date.parse(at(9, 31)), 570), 570)
  assert.equal(sliceOf(Date.parse(at(9, 44)), 570), 570)
  assert.equal(sliceOf(Date.parse(at(9, 45)), 570), 585)
  assert.equal(sliceOf(Date.parse(at(9, 20)), 570), 570, 'pre-market print clamps to 09:30')
  assert.equal(sliceOf(Date.parse(at(10, 2)), 570), 600)
  assert.equal(sliceOf(Date.parse(at(10, 0)), 570), 600)
  const list = [block('a', 'KO US', at(10, 1), 60_000), block('b', 'KO US', at(10, 12), 240_000), block('c', 'KO US', at(11, 0), 30_000)]
  const m = blocksBySlice(list, [570, 585, 600, 615, 630, 645, 660])
  assert.deepEqual([...m.keys()], [600, 660])
  assert.equal(largestBlock(m.get(600)!).tradeId, 'b')
  const grouped = blocksByTicker([...list, block('d', 'ZZZZ US', at(10, 3), 90_000), block('e', 'KO US', at(10, 4), 20_000)], watch, 50_000)
  assert.deepEqual(grouped.get('KO US')!.map(b => b.tradeId), ['a', 'b'], 'non-watchlist and small prints dropped')
  assert.equal(grouped.has('ZZZZ US'), false)
})

test('heatmap: X on slices with blocks (largest print, contrast halo), all blocks in the tooltip, legend beneath; watchlist only', () => {
  const feed = simulatedFeed(15 * 60)
  const q: RowQuery = { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 }
  const sel = selectRows(feed.state, feed.watch, q)
  const heat = selectHeatmapRows(sel.rows, sel.quiet, feed.state.curves)
  assert.ok(heat.length >= 1)
  const tk = heat[0].ticker
  const blocks = [
    block('a', tk, at(10, 1), 60_000), block('b', tk, at(10, 12), 240_000, { side: 'sell', isDarkPool: true }),
    block('c', tk, at(11, 5), 30_000),
    block('z', 'ZZZZ US', at(10, 3), 500_000),
  ]
  const html = render(<VolumePage {...props(feed, blocks)} />)
  const row = heatRow(html, tk.replace(' US', ''))
  assert.ok(row, 'row in heatmap')
  const cells = row.split('<span class="vol-heat-cell').slice(1)
  const withX = cells.filter(c => c.includes('tlb-x'))
  assert.equal(withX.length, 1, 'only the 10:00 slice has qualifying blocks (11:05 print is 30k < 50k)')
  assert.match(withX[0], /tlb-contrast/, 'contrast halo')
  assert.equal((withX[0].match(/class="vol-heat-x"/g) ?? []).length, 2, 'every print in the slice drawn')
  assert.match(withX[0], /tlb-sell tlb-contrast tlb-dashed/, '240k sell, dark pool drawn')
  assert.match(withX[0], /width="17"/, "4-step size for 240k shares")
  assert.ok(withX[0].includes('60,000 shares') && withX[0].includes('240,000 shares'), 'each X labelled with its own print')
  assert.ok(!withX[0].includes('title="AAPL') && !/title="[^"]*shares/.test(withX[0]), 'no native one-line title on the marks')
  assert.match(withX[0], /10:00\u201310:15 ET: [\d.]+x/, 'existing ratio info kept')
  const legendAt = html.indexOf('vol-block-legend')
  assert.ok(legendAt > html.indexOf('Ratio by time of day'), 'legend after the heatmap')
  for (const s of ['Buy, lit', 'Buy, dark pool', 'Sell (dashed = dark pool)', 'Midpoint / unknown side', 'X size = shares', 'S = split order (any size)']) assert.ok(html.slice(legendAt).includes(s), s)
  const none = render(<VolumePage {...props(feed, null)} />)
  assert.ok(!none.includes('tlb-x') && !none.includes('vol-block-legend'), 'no block data: no marks, no legend')
})

test('Blocks threshold: defaults to 50k, saved 25k shows a 25k print; toolbar control present', () => {
  const feed = simulatedFeed(15 * 60)
  const sel = selectRows(feed.state, feed.watch, { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 })
  const tk = selectHeatmapRows(sel.rows, sel.quiet, feed.state.curves)[0].ticker
  const blocks = [block('c', tk, at(11, 5), 30_000)]
  const def = render(<VolumePage {...props(feed, blocks)} />)
  assert.match(def, /aria-label="Blocks"/)
  assert.match(def, /aria-pressed="true"[^>]*>\u2265 50k sh</)
  assert.ok(!heatRow(def, tk.replace(' US', '')).includes('tlb-x'), '30k hidden at 50k')
  const low = render(<VolumePage {...props(feed, blocks)} />, new Map([['watchlistTimelineMinBlock', '25000']]))
  assert.ok(heatRow(low, tk.replace(' US', '')).includes('tlb-x'), '30k shown at 25k')
})

test('Detail: chart plots each block at its time with a contrast halo, and Blocks today lists them newest first', () => {
  const feed = simulatedFeed(15 * 60)
  const tk = 'KO US'
  const blocks = [block('a', tk, at(10, 1, 30), 60_000), block('b', tk, at(13, 12), 240_000, { side: 'sell' }), block('c', tk, at(11, 5), 30_000)]
  const html = render(<Detail {...props(feed, blocks)} ticker={tk} onClose={() => {}} spikesOn />)
  assert.equal((html.match(/class="vol-spark-block"/g) ?? []).length, 2)
  assert.match(html, /class="vol-spark-block"[^>]*aria-label="KO, 10:01 AM ET, buy block, 60,000 shares at \$180.40, lit, \$10.8M, 1.2% of ADV"/)
  assert.match(html, /tlb-contrast/)
  const list = html.slice(html.indexOf('Blocks today'))
  assert.match(html, /Blocks today \(2\)/)
  assert.ok(list.indexOf('1:12 PM ET') < list.indexOf('10:01 AM ET'), 'newest first')
  assert.ok(!list.includes('30,000 shares'), '30k below 50k')
  const low = render(<Detail {...props(feed, blocks)} ticker={tk} onClose={() => {}} spikesOn minBlock="25000" />)
  assert.equal((low.match(/class="vol-spark-block"/g) ?? []).length, 3)
  const empty = render(<Detail {...props(feed, [])} ticker={tk} onClose={() => {}} spikesOn />)
  assert.match(empty, /Blocks today<\/h4><p class="viz-sub">No block trades of 50k sh or more today.<\/p>/)
  const other = render(<Detail {...props(feed, blocks)} ticker="ZZZZ US" onClose={() => {}} spikesOn />)
  assert.ok(!other.includes('Blocks today'), 'non-watchlist ticker: no blocks section')
})

test('sliceOffsetPct: position by exact time within the slice, clamped to 8..92', () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, a + ' vs ' + b)
  const b07 = block('p1', 'AMZN US', at(10, 7), 55_000)
  const b13 = block('p2', 'AMZN US', at(10, 13), 55_000)
  near(sliceOffsetPct(b07, 600), 7 / 15 * 100)
  near(sliceOffsetPct(b13, 600), 13 / 15 * 100)
  assert.ok(sliceOffsetPct(b07, 600) < sliceOffsetPct(b13, 600))
  near(sliceOffsetPct(block('p3', 'AMZN US', at(10, 7, 30), 55_000), 600), 7.5 / 15 * 100)
  assert.equal(sliceOffsetPct(block('p4', 'AMZN US', at(10, 0), 55_000), 600), 8, 'slice start clamped')
  assert.equal(sliceOffsetPct(block('p5', 'AMZN US', at(10, 14, 59), 55_000), 600), 92, 'slice end clamped')
  assert.equal(sliceOffsetPct(block('p6', 'AMZN US', at(9, 31), 55_000), 570), 8, 'early print in the first slice clamped')
  assert.equal(sliceOffsetPct(block('p7', 'AMZN US', at(9, 20), 55_000), 570), 8, 'pre-9:30 print clamps to the first slice start')
})

test('blocksBySlice: each slice oldest first regardless of input order, ties by tradeId', () => {
  const list = [block('b', 'KO US', at(10, 13), 55_000), block('c', 'KO US', at(10, 7), 55_000), block('a', 'KO US', at(10, 7), 55_000)]
  assert.deepEqual(blocksBySlice(list, [570, 585, 600, 615]).get(600)!.map(b => b.tradeId), ['a', 'c', 'b'])
})

test('blocksBySlice: 09:30-09:45 prints land in the 09:30 slice in chronological order', () => {
  const list = [
    block('late', 'DJT US', at(9, 42), 80_000),
    block('early', 'DJT US', at(9, 33), 60_000),
    block('pre', 'DJT US', at(9, 20), 55_000),
    block('next', 'DJT US', at(9, 50), 70_000),
  ]
  const m = blocksBySlice(list, [570, 585, 600])
  assert.deepEqual(m.get(570)!.map(b => b.tradeId), ['pre', 'early', 'late'])
  assert.deepEqual(m.get(585)!.map(b => b.tradeId), ['next'])
  const xs = m.get(570)!.map(b => sliceOffsetPct(b, 570))
  assert.ok(xs[0] <= xs[1] && xs[1] < xs[2], 'chronological left offsets inside the 09:30 cell')
})

const lefts = (cell: string) => [...cell.matchAll(/class="vol-heat-x" style="left:([\d.]+)%"/g)].map(m => Number(m[1]))

test('heatmap: 09:33 and 09:42 land in the 09:30 cell in time order', () => {
  const feed = simulatedFeed(15 * 60)
  const blocks = [
    block('c', 'AAPL US', at(9, 50), 80_000),
    block('b', 'AAPL US', at(9, 42), 60_000),
    block('a', 'AAPL US', at(9, 33), 55_000),
  ]
  const html = render(<VolumePage {...props(feed, blocks)} />)
  const row = heatRow(html, 'AAPL')
  assert.ok(row, 'AAPL row in heatmap')
  const cells = row.split('<span class="vol-heat-cell').slice(1)
  const cell930 = cells.find(c => c.includes('9:33 AM') || c.includes('9:42 AM')) ?? ''
  const xs = lefts(cell930)
  assert.equal(xs.length, 2, 'both 09:30-09:45 prints drawn in one cell')
  assert.ok(Math.abs(xs[0] - 20) < 0.1 && Math.abs(xs[1] - 80) < 0.1, 'placed inside the 09:30 slice, not clamped into 09:45')
  assert.ok(cell930.indexOf('9:33 AM') < cell930.indexOf('9:42 AM'), 'oldest first in DOM')
  const cell945 = cells.find(c => c.includes('9:50 AM')) ?? ''
  assert.notEqual(cell945, cell930, '09:50 print is in the following slice')
  assert.ok(lefts(cell945).length === 1)
})

test('heatmap: AAPL 10:07 and 10:13 each get their own X in the 10:00-10:15 cell, in time order', () => {
  const feed = simulatedFeed(15 * 60)
  const blocks = [
    block('d', 'AAPL US', at(10, 20), 140_000, { side: 'sell', isDarkPool: true }),
    block('c', 'AAPL US', at(10, 13), 55_000),
    block('b', 'AAPL US', at(10, 7), 55_000, { side: 'sell', isDarkPool: true }),
    block('a', 'AAPL US', at(9, 53), 140_000, { side: 'sell' }),
  ]
  const html = render(<VolumePage {...props(feed, blocks)} />)
  const row = heatRow(html, 'AAPL')
  assert.ok(row, 'AAPL row in heatmap')
  const cells = row.split('<span class="vol-heat-cell').slice(1)
  const cell1000 = cells.find(c => c.includes('10:07 AM') || c.includes('10:13 AM')) ?? ''
  const xs = lefts(cell1000)
  assert.equal(xs.length, 2, 'both prints drawn')
  assert.ok(xs[0] < xs[1], 'left(10:07) < left(10:13)')
  assert.ok(cell1000.indexOf('10:07 AM') < cell1000.indexOf('10:13 AM'), 'oldest first in DOM')
  assert.match(cell1000, /aria-label="AAPL, 10:07 AM ET,[^"]*"/)
  assert.match(cell1000, /aria-label="AAPL, 10:13 AM ET,[^"]*"/)
  assert.ok(!cell1000.includes('title="AAPL, 10:07'), 'hover uses the Timeline card, not a native title')
})

test('heatmap: X marks still drawn in an uncolored (no volume yet) slice', () => {
  const feed = simulatedFeed(10 * 60 + 15)
  const blocks = [block('a', 'AMD US', at(10, 6), 60_000), block('b', 'AMD US', at(10, 17), 140_000), block('c', 'AMD US', at(10, 21), 55_000, { side: 'sell' })]
  const html = render(<VolumePage {...props(feed, blocks)} nowMs={etToUtcMs(DATE, 10 * 60 + 22)} />)
  const row = heatRow(html, 'AMD')
  assert.ok(row, 'AMD row')
  const cells = row.split('<span class="vol-heat-cell').slice(1)
  const late = cells.find(c => c.includes('10:17 AM')) ?? ''
  assert.ok(late, '10:17 print drawn')
  assert.match(late, /^ vol-heat-block empty"/, 'slice has no volume ratio yet')
  assert.equal(lefts(late).length, 2)
  assert.ok(lefts(late)[0] < lefts(late)[1])
})

test('heatmap, detail and Blocks today: S marks for split clusters stay visible when the Blocks dropdown hides small X marks', () => {
  const feed = simulatedFeed(15 * 60)
  const split = (id: string, ticker: string, iso: string, size: number, o: Partial<BlockTrade> = {}): BlockTrade =>
    block(id, ticker, iso, size, {
      kind: 'split', windowStart: at(14, 49), windowEnd: at(15, 8), printCount: 420, commonSize: 100, commonPct: 71,
      exchange: null, isDarkPool: false, ...o,
    })
  const blocks = [
    block('x', 'AAPL US', at(10, 7), 60_000),
    split('s', 'AAPL US', at(14, 58), 62_000, { side: 'sell' }),
    split('tiny', 'AAPL US', at(11, 0), 30_000),
  ]
  const html = render(<VolumePage {...props(feed, blocks)} />)
  const row = heatRow(html, 'AAPL')
  assert.ok(row.includes('tlb-x'), 'true block still an X')
  assert.ok(row.includes('tlb-s'), 'split cluster drawn as S')
  assert.ok(row.includes('split order'), 'S titled as a split order')
  assert.ok(row.includes('30,000 shares'), '30k split stays visible at the 50k Blocks setting')
  const cells = row.split('<span class="vol-heat-cell').slice(1)
  const withS = cells.filter(c => c.includes('tlb-s tlb-'))
  assert.equal(withS.length, 2, 'both split clusters drawn; Blocks size filters X only')
  assert.match(withS.find(c => c.includes('tlb-sell')) ?? '', /tlb-s tlb-sell/)
  const detail = render(<Detail {...props(feed, blocks)} ticker="AAPL US" onClose={() => {}} spikesOn />)
  assert.match(detail, /class="vol-spark-block"[^>]*aria-label="AAPL,[^"]*split order/)
  const list = detail.slice(detail.indexOf('Blocks today'))
  assert.match(detail, /Blocks today \(3\)/)
  assert.ok(list.includes('tlb-s') && list.includes('62,000 shares') && list.includes('30,000 shares'))
  const high = render(<VolumePage {...props(feed, blocks)} />, new Map([['watchlistTimelineMinBlock', '100000']]))
  assert.ok(heatRow(high, 'AAPL').includes('tlb-s'), 'S marks ignore the Blocks size dropdown')
  assert.ok(!heatRow(high, 'AAPL').includes('tlb-x'), '60k X hidden at 100k')
})

test('detail chart: marks rendered oldest first so newer prints layer on top', () => {
  const feed = simulatedFeed(15 * 60)
  const blocks = [block('d', 'AAPL US', at(10, 20), 140_000), block('c', 'AAPL US', at(10, 13), 55_000), block('b', 'AAPL US', at(10, 7), 55_000), block('a', 'AAPL US', at(9, 53), 140_000)]
  const html = render(<Detail {...props(feed, blocks)} ticker="AAPL US" onClose={() => {}} spikesOn />)
  const order = [...html.matchAll(/class="vol-spark-block"[^>]*aria-label="AAPL, ([^"]*?) ET,/g)].map(m => m[1])
  assert.deepEqual(order, ['9:53 AM', '10:07 AM', '10:13 AM', '10:20 AM'])
})
