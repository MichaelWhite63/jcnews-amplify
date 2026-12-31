// Block trades on the Watchlist Timeline: the pure rules (blockModel.ts) and the data feed (blockTradesFeed.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import type { NewsArticle } from '../../djStory'
import * as M from '../timeline/blockModel'
import { appsyncBlockTransport, BlocksUnavailable, startBlockFeed, type BlockHandlers, type BlockTransport } from '../timeline/blockTradesFeed'

const D = '2026-12-17'
const ms = (hhmm: string) => Date.parse(`${D}T${hhmm.length === 5 ? `${hhmm}:00` : hhmm}-05:00`)
const news = (id: number, ticker: string, hhmm: string, importance: string, headline = `Story ${id}`) =>
  ({ id, ticker, headline, importance, publishedDate: new Date(ms(hhmm)).toISOString(), source: 'Dow Jones', summary: '', article: '', url: '', category: '' }) as unknown as NewsArticle
const block = (id: string, ticker: string, hhmm: string, size = 60_000, extra: Partial<BlockTrade> = {}): BlockTrade => ({
  tradeId: id, ticker, timestamp: new Date(ms(hhmm)).toISOString().replace('.000Z', 'Z'), size, price: 10, notional: size * 10, exchange: 12, isDarkPool: false,
  conditions: [], pctAdv: null, source: 'x', session: 'rth', side: 'buy', sideMethod: 'nbbo', correction: null, ...extra,
})
const opts = { startMs: -Infinity, filter: 'all', layers: 'all', minShares: 50_000, blockOnlyRows: true } as const

const FEED = [news(1, 'NVDA US', '10:00', '2'), news(2, 'NVDA US', '10:30', '8'), news(3, 'AMD US', '11:00', '5')]
const BLOCKS = [block('a', 'NVDA US', '10:00:40'), block('b', 'NVDA US', '10:05', 120_000), block('c', 'COIN US', '11:30'), block('d', 'AMD US', '09:00', 30_000)]

test('X size by shares, at every step', () => {
  assert.deepEqual([25_000, 49_999, 50_000, 99_999, 100_000, 249_999, 250_000, 9e6].map(M.xSize), [11, 11, 14, 14, 17, 17, 20, 20])
})

test('defaults: all layers, 50,000 shares, block-only rows shown', () => {
  assert.deepEqual([M.DEFAULT_LAYERS, M.DEFAULT_MIN_BLOCK, M.DEFAULT_ROWS], ['all', '50000', 'show'])
  assert.deepEqual(M.MIN_BLOCKS.map(([, t]) => t), ['All blocks', '≥ 25k sh', '≥ 50k sh', '≥ 100k sh', '≥ 250k sh'])
})

test('lanes: blocks join their ticker, block-only tickers get a lane, newest first counts both', () => {
  const lanes = M.buildTimelineLanes(FEED, BLOCKS, opts)
  assert.deepEqual(lanes.map(l => [l.ticker, l.dots.length, l.blocks.length, l.noNewsToday]), [['COIN US', 0, 1, true], ['AMD US', 1, 0, false], ['NVDA US', 2, 2, false]])
  assert.equal(lanes[0].latest, null)
})

test('lanes: an X in the same minute as a shown dot is raised, others are not', () => {
  const nvda = (o: object) => M.buildTimelineLanes(FEED, BLOCKS, { ...opts, ...o }).find(l => l.key === 'NVDA US')!
  assert.deepEqual(nvda({}).blocks.map(b => [b.block.tradeId, b.raised]), [['b', false], ['a', true]])
  assert.deepEqual(nvda({ layers: 'blocks' }).blocks.map(b => b.raised), [false, false], 'no dot shown, nothing to avoid')
})

test('lanes: Min block, Layers, window, rows toggle', () => {
  const t = (o: object) => M.buildTimelineLanes(FEED, BLOCKS, { ...opts, ...o }).map(l => `${l.ticker.slice(0, -3)} ${l.dots.length}/${l.blocks.length}`)
  assert.deepEqual(t({ minShares: 0 }), ['COIN 0/1', 'AMD 1/1', 'NVDA 2/2'])
  assert.deepEqual(t({ minShares: 100_000 }), ['AMD 1/0', 'NVDA 2/1'])
  assert.deepEqual(t({ layers: 'news' }), ['AMD 1/0', 'NVDA 2/0'])
  assert.deepEqual(t({ layers: 'blocks' }), ['COIN 0/1', 'NVDA 0/2'])
  assert.deepEqual(t({ blockOnlyRows: false }), ['AMD 1/0', 'NVDA 2/2'])
  assert.deepEqual(t({ startMs: ms('10:20') }), ['COIN 0/1', 'AMD 1/0', 'NVDA 1/0'])
})

test('lanes: a ticker whose news is only outside the view is not called "no news"', () => {
  const [l] = M.buildTimelineLanes([news(1, 'NVDA US', '10:00', '8')], [block('a', 'NVDA US', '10:05')], { ...opts, filter: 'high' })
  assert.deepEqual([l.dots.length, l.noNewsToday], [0, false])
})

test('share classes: "BRK/B US" news and "BRK.B US" blocks share a lane', () => {
  assert.equal(M.laneKey(' brk/b us'), 'BRK.B US')
  assert.equal(M.buildTimelineLanes([news(1, 'BRK/B US', '10:00', '2')], [block('a', 'BRK.B US', '10:05')], opts).length, 1)
})

test('session start: the earliest shown mark', () => {
  assert.equal(M.firstMarkMs(FEED, BLOCKS, 'all', 50_000), ms('10:00'))
  assert.equal(M.firstMarkMs(FEED, BLOCKS, 'all', 0), ms('09:00'))
  assert.equal(M.firstMarkMs(FEED, BLOCKS, 'news', 0), ms('10:00'))
  assert.equal(M.firstMarkMs([], [], 'all', 0), Infinity)
})

test('tooltip cluster: the hovered mark first, then those within 2.5 minutes, oldest first', () => {
  const bl = [block('a', 'X US', '10:00'), block('b', 'X US', '10:01'), block('c', 'X US', '10:02:30'), block('d', 'X US', '10:03:31')]
  const [lane] = M.buildTimelineLanes([news(7, 'X US', '09:58:30', '2')], bl, opts)
  const keys = (k: string) => M.clusterOf(lane, k).map(m => m.key)
  assert.deepEqual(keys('bb'), ['bb', 'n7', 'ba', 'bc'])
  assert.deepEqual(keys('bd'), ['bd', 'bc'])
  assert.deepEqual(keys('gone'), [])
})

test('timing against the nearest headline that day', () => {
  const feed = [news(1, 'X US', '10:00', '2'), news(2, 'X US', '12:00', '5'), news(3, 'Y US', '10:20', '1')]
  const t = (hhmm: string, f = feed) => M.timingText(block('a', 'X US', hhmm), f)
  assert.equal(t('09:55'), '5m before High headline')
  assert.equal(t('10:00:59'), 'Same minute as High headline')
  assert.equal(t('10:04'), '+4m after High headline')
  assert.equal(t('13:05'), '+1h 5m after Medium headline')
  assert.equal(t('10:04', [feed[2]]), 'No news on this ticker today')
  const yesterday = { ...feed[0], publishedDate: '2026-12-16T15:00:00Z' }
  assert.equal(t('10:04', [yesterday]), 'No news on this ticker today')
})

test('stream: headlines and blocks in one list, newest first, blocks by Min block', () => {
  assert.deepEqual(M.streamOf('NVDA US', FEED, BLOCKS, 50_000).map(m => m.key), ['n2', 'bb', 'ba', 'n1'])
  assert.deepEqual(M.streamOf('NVDA US', FEED, BLOCKS, 100_000).map(m => m.key), ['n2', 'bb', 'n1'])
})

test('words: side, venue, numbers, accessible label', () => {
  const b = (e: Partial<BlockTrade>) => block('a', 'NVDA US', '10:42', 120_000, { price: 180.4, notional: null, ...e })
  assert.equal(M.sideText(b({})), 'Buy (at or above the ask)')
  assert.equal(M.sideText(b({ side: 'sell', sideMethod: 'tick' })), 'Sell (tick test: downtick)')
  assert.equal(M.sideText(b({ side: 'unknown' })), 'Side unknown (between bid and ask)')
  assert.equal(M.sideText(b({ side: 'unknown', sideMethod: 'unknown' })), 'Side unknown (not classifiable)')
  assert.equal(M.venueText(b({ exchange: 4, isDarkPool: true })), 'FINRA, dark pool')
  assert.equal(M.venueText(b({ exchange: 99 })), 'Exchange 99, lit')
  assert.equal(M.notionalText(b({})), '$21.6M')
  assert.equal(M.advText(b({ pctAdv: 0.06 })), '0.060%')
  assert.equal(M.advText(b({})), 'Not available')
  assert.equal(M.blockLabel(b({ isDarkPool: true }), 'NVDA', '10:42 AM'), 'NVDA, 10:42 AM ET, buy block, 120,000 shares at $180.40, dark pool')
})

// ── Feed ──

function feedRig(load: () => Promise<unknown[]>) {
  const changes: (string[] | null)[] = []
  let h!: BlockHandlers
  let subs = 0, loads = 0
  const asked: string[][] = []
  const timers: { fn: () => void; ms: number }[] = []
  const transport: BlockTransport = { load: (_d, t) => { loads++; asked.push(t); return load() }, subscribe: (x) => { h = x; subs++; return () => { subs-- } } }
  const feed = startBlockFeed({
    transport, sessionDate: D, tickers: ['NVDA US', 'BRK/B US'], onChange: b => changes.push(b && b.map(x => `${x.tradeId}@${x.price}`)),
    setTimer: (fn, ms) => timers.push({ fn, ms }), clearTimer: () => { timers.length = 0 },
  })
  return { feed, changes, timers, asked, h: () => h, get subs() { return subs }, get loads() { return loads } }
}
const tick = () => new Promise<void>(r => setImmediate(r))

test('feed: a load that repeats the same tradeId still shows one mark', async () => {
  const one = block('a', 'NVDA US', '10:00')
  const r = feedRig(async () => [one, one, { ...one, price: 11, correction: 'correct' }, one])
  await tick()
  assert.deepEqual(r.changes, [['a@11']])
  r.feed.stop()
})

test('feed: loads, adds live blocks of the watchlist only, applies corrections by tradeId', async () => {
  const r = feedRig(async () => [block('a', 'NVDA US', '10:00')])
  r.h().onBlocks(D, [block('early', 'NVDA US', '10:01')]) // before the load answered
  await tick()
  assert.deepEqual(r.changes, [['a@10', 'early@10']])
  assert.ok(r.asked[0].includes('BRK.B US'), 'both spellings are asked for')
  r.h().onBlocks(D, [block('a', 'NVDA US', '10:00'), block('z', 'ZZZ US', '10:00'), { junk: 1 }])
  r.h().onBlocks('2026-12-16', [block('old', 'NVDA US', '10:00')])
  assert.equal(r.changes.length, 1, 'a repeat, another ticker, junk and another day change nothing')
  r.h().onBlocks(D, [block('a', 'NVDA US', '10:00', 60_000, { price: 11, correction: 'correct' })])
  r.h().onBlocks(D, [block('early', 'NVDA US', '10:01', 60_000, { correction: 'cancel' })])
  r.h().onBlocks(D, [block('early', 'NVDA US', '10:01')])
  assert.deepEqual(r.changes.slice(1), [['a@11', 'early@10'], ['a@11']])
  r.feed.stop()
  assert.equal(r.subs, 0)
})

test('feed: not available means null, once, and nothing is asked again', async () => {
  const r = feedRig(async () => { throw new BlocksUnavailable('x') })
  await tick()
  assert.deepEqual([r.changes, r.subs, r.timers.length], [[null], 0, 0])
})

test('feed: a passing failure keeps what is shown and retries with growing waits; a reconnect loads again', async () => {
  let fail = true
  const r = feedRig(async () => { if (fail) throw new Error('503'); return [block('a', 'NVDA US', '10:00')] })
  await tick()
  assert.deepEqual([r.changes.length, r.timers[0].ms], [0, 15_000])
  r.timers.shift()!.fn()
  await tick()
  assert.equal(r.timers[0].ms, 30_000)
  fail = false
  r.timers.shift()!.fn()
  await tick()
  assert.deepEqual(r.changes, [['a@10']])
  r.h().onReconnect()
  await tick()
  assert.equal(r.loads, 4)
  r.feed.stop()
})

test('AppSync: missing operations, an undefined field and a refusal are "unavailable"; nothing is logged', async () => {
  const hub = { listen: () => () => {} }
  const auth = () => ({ authMode: 'lambda', authToken: 't' })
  const logs: unknown[] = []
  const saved = { warn: console.warn, error: console.error, log: console.log }
  console.warn = console.error = console.log = (...a: unknown[]) => { logs.push(a) }
  try {
    const t = (q?: unknown) => appsyncBlockTransport({ queries: { getBlockTrades: q }, subscriptions: {} }, auth, hub)
    await assert.rejects(t().load(D, []), BlocksUnavailable)
    await assert.rejects(appsyncBlockTransport({}, auth, hub).load(D, []), BlocksUnavailable)
    t().subscribe({ onBlocks() {}, onReconnect() {}, onClosed() { assert.fail('nothing to retry') } })()
    const answers = (message: string) => async () => ({ data: null, errors: [{ message }] })
    await assert.rejects(t(answers("Validation error of type FieldUndefined: Field 'getBlockTrades' in type 'Query' is undefined")).load(D, []), BlocksUnavailable)
    await assert.rejects(t(async () => { throw { errors: [{ message: 'Unauthorized' }] } }).load(D, []), BlocksUnavailable)
    await assert.rejects(t(answers('Lambda timed out')).load(D, []), (e: Error) => !(e instanceof BlocksUnavailable))
  } finally { Object.assign(console, saved) }
  assert.deepEqual(logs, [])
})

test('AppSync: sends the session, reads the answer, live batches and the end of the stream', async () => {
  let args: unknown[] = []
  let sub: any
  const client = {
    queries: { getBlockTrades: async (...a: unknown[]) => { args = a; return { data: { blocks: [1] } } } },
    subscriptions: { onBlockTrades: (o: unknown) => ({ subscribe: (s: unknown) => { sub = s; args = [o]; return { unsubscribe() {} } } }) },
  }
  const t = appsyncBlockTransport(client, () => ({ authMode: 'lambda' }), { listen: () => () => {} })
  assert.deepEqual(await t.load(D, ['NVDA US']), [1])
  assert.deepEqual(args, [{ sessionDate: D, tickers: ['NVDA US'] }, { authMode: 'lambda' }])
  const got: unknown[] = []
  t.subscribe({ onBlocks: (d, b) => got.push([d, b]), onReconnect() {}, onClosed: () => got.push('closed') })
  assert.deepEqual(args, [{ authMode: 'lambda' }])
  sub.next({ onBlockTrades: { sessionDate: D, blocks: [2] } })
  sub.next({ sessionDate: D, blocks: null })
  sub.error(new Error('x'))
  assert.deepEqual(got, [[D, [2]], [D, []], 'closed'])
})
