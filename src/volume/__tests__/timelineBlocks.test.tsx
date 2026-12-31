// Watchlist Timeline with block trades, rendered: marks, controls, block-only lanes, tooltip entries, the panel, and
// the news-only fallback.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import type { NewsArticle } from '../../djStory'
import WatchlistTimeline, { NewsTimeline } from '../../WatchlistTimeline'
import BlockTimeline from '../timeline/BlockTimeline'
import { TipEntry } from '../timeline/MarkDetails'
import { TimelinePanel } from '../timeline/TimelinePanel'
import type { Mark } from '../timeline/blockModel'

const D = '2026-12-17'
const at = (hhmm: string) => `${D}T${hhmm}:00Z` // UTC; ET is 5 hours earlier
const NOW = Date.parse(at('15:40'))
const news = (id: number, ticker: string, hhmm: string, importance: string, headline: string) =>
  ({ id, ticker, headline, importance, publishedDate: at(hhmm), source: 'Dow Jones', summary: '', article: '', url: '', category: '' }) as unknown as NewsArticle
const block = (id: string, ticker: string, hhmm: string, size: number, extra: Partial<BlockTrade> = {}): BlockTrade => ({
  tradeId: id, ticker, timestamp: at(hhmm), size, price: 180.4, notional: size * 180.4, exchange: 4, isDarkPool: true, conditions: [12, 37],
  pctAdv: 0.06, source: 'massive-rest', session: 'rth', side: 'buy', sideMethod: 'nbbo', correction: null, ...extra,
})
const FEED = [news(1, 'NVDA US', '15:30', '2', 'Nvidia wins order'), news(2, 'AMD US', '15:35', '5', 'AMD chip launch')]
const BLOCKS = [
  block('1', 'NVDA US', '15:30', 120_000), block('2', 'NVDA US', '15:33', 60_000, { side: 'sell', isDarkPool: false, exchange: 12 }),
  block('3', 'NVDA US', '15:20', 300_000, { side: 'unknown' }), block('4', 'COIN US', '15:38', 50_000), block('5', 'AMD US', '15:36', 30_000),
]
const props = { feed: FEED, nowMs: NOW, watching: ['NVDA US', 'AMD US', 'COIN US'], displayTicker: (t: string) => t.replace(/ US$/, ''), renderStory: (a: NewsArticle) => `STORY ${a.id}` }

function withStorage<T>(items: Record<string, string>, f: () => T): T {
  ;(globalThis as any).localStorage = { getItem: (k: string) => items[k] ?? null, setItem() {} }
  try { return f() } finally { delete (globalThis as any).localStorage }
}
const render = (storage: Record<string, string> = {}, p: object = {}) =>
  withStorage(storage, () => renderToStaticMarkup(createElement(BlockTimeline, { ...props, blocks: BLOCKS, ...p })))
const xs = (html: string) => [...html.matchAll(/<button class="viz-dot-btn tlb-btn( tlb-raised)?"[^>]*aria-label="([^"]*)"[^>]*><i><svg class="tlb-x ([^"]*)" width="(\d+)"/g)]
  .map(m => `${m[2]} | ${m[3]} | ${m[4]}${m[1] ? ' raised' : ''}`)
const lanes = (html: string) => [...html.matchAll(/<button class="tlb-tk"[^>]*>([^<]+)</g)].map(m => m[1])
const pressed = (html: string, label: string) => html.match(new RegExp(`aria-label="${label}">.*?aria-pressed="true">([^<]*)<`))![1]

test('X marks: colour by side, size by shares, dashed for dark pool, raised beside a dot, spoken label', () => {
  assert.deepEqual(xs(render()).sort(), [
    'COIN, 10:38 AM ET, buy block, 50,000 shares at $180.40, dark pool | tlb-buy tlb-dashed | 14',
    'NVDA, 10:20 AM ET, block, side unknown, 300,000 shares at $180.40, dark pool | tlb-unknown tlb-dashed | 20',
    'NVDA, 10:30 AM ET, buy block, 120,000 shares at $180.40, dark pool | tlb-buy tlb-dashed | 17 raised',
    'NVDA, 10:33 AM ET, sell block, 60,000 shares at $180.40, lit | tlb-sell | 14',
  ])
})

test('news dots are the same as in the news-only Timeline: classes, labels, latest headline', () => {
  const dots = (html: string) => [...html.matchAll(/<button class="viz-dot-btn" [^>]*aria-label="([^"]*)"[^>]*><i class="([^"]*)"/g)].map(m => [m[1], m[2]])
  const old = withStorage({}, () => renderToStaticMarkup(createElement(NewsTimeline, props)))
  assert.deepEqual(dots(render()), dots(old))
  assert.deepEqual(dots(old), [['AMD, 10:35 AM, Medium: AMD chip launch', 'viz-dot mid'], ['NVDA, 10:30 AM, High: Nvidia wins order', 'viz-dot high']])
  assert.match(render(), /<button class="viz-latest lvl-high" title="Nvidia wins order">/)
})

test('controls: defaults, options and saved choices', () => {
  const html = render()
  assert.deepEqual(['Window', 'Show', 'Layers', 'Min block'].map(l => pressed(html, l)), ['30 min', 'All', 'All', '≥ 50k sh'])
  assert.ok(!html.includes('aria-label="Sort"'), 'lanes are always newest first')
  const saved = render({ watchlistTimelineLayers: 'blocks', watchlistTimelineMinBlock: '25000', watchlistTimelineWindow: 'session' })
  assert.deepEqual(['Window', 'Layers', 'Min block'].map(l => pressed(saved, l)), ['Session', 'Blocks only', '≥ 25k sh'])
  assert.deepEqual(lanes(saved), ['COIN', 'AMD', 'NVDA'])
  assert.equal(xs(saved).length, 5)
  assert.ok(!/aria-label="NVDA, [^"]*High: /.test(saved), 'no dots with Blocks only')
})

test('S marks: split clusters use S, sized by total shares, coloured by side, and ignore Min block', () => {
  const split = block('s1', 'NVDA US', '15:32', 80_000, {
    kind: 'split', isDarkPool: false, exchange: null, windowStart: at('15:30'), windowEnd: at('15:34'),
    printCount: 40, commonSize: 100, commonPct: 75, side: 'sell',
  })
  const html = render({}, { blocks: [...BLOCKS, split] })
  assert.match(html, /tlb-s tlb-sell/)
  assert.match(html, /split order/)
  assert.ok(html.includes('S = split order'))
  const still = render({ watchlistTimelineMinBlock: '100000' }, { blocks: [split] })
  assert.ok(still.includes('tlb-s tlb-sell'), '80k S stays visible at 100k')
})

test('legend names every mark', () => {
  const legend = render().match(/<div class="viz-legend">.*?<\/div>/s)![0]
  for (const t of ['Buy, lit', 'Buy, dark pool', 'Sell (dashed = dark pool)', 'Midpoint / unknown side', 'X size = shares', 'S = split order (any size)']) assert.ok(legend.includes(t), t)
})

test('block-only lane: always shown with its label and no Block-only rows toggle', () => {
  const html = render()
  assert.deepEqual(lanes(html), ['COIN', 'AMD', 'NVDA'])
  assert.equal((html.match(/No news — blocks only/g) ?? []).length, 1)
  assert.ok(!html.includes('Block-only rows'))
})

test('empty states', () => {
  assert.deepEqual(lanes(render({}, { feed: [] })), ['COIN', 'NVDA'], 'blocks without any news')
  const newsOnly = render({ watchlistTimelineLayers: 'news' }, { feed: [] })
  assert.match(newsOnly, /No activity yet this session\./)
  assert.match(newsOnly, /aria-label="Layers"/, 'the choice can still be changed')
  assert.match(render({}, { feed: [], blocks: [] }), /^<p class="viz-empty">No activity yet this session\./)
  assert.match(render({ watchlistTimelineMinBlock: '250000', watchlistTimelineWindow: '30' }, { feed: [], blocks: [BLOCKS[3]] }), /No stories or blocks in this window/)
})

test('tooltip entries: every field of a headline and of a block', () => {
  const text = (mark: Mark) => renderToStaticMarkup(createElement(TipEntry, { mark, ticker: 'NVDA', feed: FEED, onSelect() {} })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  assert.equal(text({ kind: 'news', key: 'n1', ms: Date.parse(at('15:30')), level: 'High', row: FEED[0] }), 'NVDA 10:30 AM ET · High Nvidia wins order Dow Jones')
  assert.equal(text({ kind: 'block', key: 'b2', ms: Date.parse(at('15:33')), block: BLOCKS[1] }),
    'NVDA 10:33 AM ET · Block Side: Sell (at or below the bid) Size: 60,000 shares at $180.40 Notional: $10.8M Venue: Nasdaq, lit Conditions: 12, 37 % of ADV: 0.060% Timing: +3m after High headline')
  const split = block('s1', 'NVDA US', '15:32', 62_000, {
    kind: 'split', isDarkPool: false, exchange: null, windowStart: at('15:30'), windowEnd: at('15:34'),
    printCount: 420, commonSize: 100, commonPct: 71, side: 'sell',
  })
  assert.equal(text({ kind: 'block', key: 'bs', ms: Date.parse(at('15:32')), block: split }),
    'S S NVDA 10:32 AM ET · Split order Window: 10:30 AM–10:34 AM ET Prints: 420 Total shares: 62,000 shares Common size: 100 shares % at that size: 71% Side: Sell (at or below the bid) Notional: $11.2M % of ADV: 0.060% Timing: +2m after High headline')
})

test('panel: the ticker\'s headlines and blocks newest first; a story or a block opens on top', () => {
  const panel = (mark: string | null, lane = 'NVDA US') => renderToStaticMarkup(createElement(TimelinePanel, { ...props, panel: { lane, mark }, blocks: BLOCKS, minBlock: '50000', onSelect() {}, onClose() {} }))
  const html = panel(null)
  assert.match(html, /<h3>NVDA<\/h3><button class="viz-close">Close/)
  assert.deepEqual([...html.matchAll(/<button class="tlb-item( tlb-rule tlb-\w+)?" aria-pressed="false"><small>([^<]*)</g)].map(m => [m[2], m[1]?.trim()]), [
    ['10:33 AM ET', 'tlb-rule tlb-sell'], ['10:30 AM ET', undefined], ['10:30 AM ET', 'tlb-rule tlb-buy'], ['10:20 AM ET', 'tlb-rule tlb-unknown'],
  ])
  assert.match(html, /Sell, 60,000 shares, lit/)
  assert.ok(!html.includes('STORY'))
  assert.match(panel('n1'), /importance-high">High<.*Nvidia wins order<\/h3>STORY 1/)
  const b = panel('b1')
  assert.match(b, /tlb-open tlb-rule tlb-buy.*Buy \(at or above the ask\).*Same minute as High headline/)
  assert.ok(!b.includes('STORY'))
  assert.match(panel('b5', 'AMD US'), /30,000 shares at/, 'a block below Min block stays open once selected')
})

test('without block data: the news-only Timeline, with the story under the lanes and no new control', () => {
  const html = withStorage({}, () => renderToStaticMarkup(createElement(NewsTimeline, props)))
  assert.ok(!/tlb|Layers|Min block|Block/.test(html))
  assert.match(html, /Select a dot or a headline to open the story\./)
})

test('blocks passed by the parent show in the first render, without the hook', () => {
  // Rendered without an AccessProvider: useBlockTrades would throw here.
  const first = (blocks: BlockTrade[] | null) => withStorage({}, () => renderToStaticMarkup(createElement(WatchlistTimeline, { ...props, blocks })))
  assert.equal(first(BLOCKS), render())
  assert.equal(xs(first(BLOCKS)).length, 4)
  assert.equal(first(null), withStorage({}, () => renderToStaticMarkup(createElement(NewsTimeline, props))), 'null: news only')
  // Left out: the Timeline loads its own blocks (the hook runs, and asks for the session).
  assert.throws(() => withStorage({}, () => renderToStaticMarkup(createElement(WatchlistTimeline, props))), /AccessProvider/)
})

test('timing only: no wording that connects a headline and a block', () => {
  const dir = new URL('../timeline/', import.meta.url)
  for (const f of readdirSync(dir)) assert.ok(!/caused|because of|driven by/i.test(readFileSync(new URL(f, dir), 'utf8')), f)
})
