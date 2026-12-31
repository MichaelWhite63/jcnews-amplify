/** Block-trade poller: mapping, side, cursors, paging, targets, stop, replay. Fake fetch and a fake key only. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, validate, type OperationDefinitionNode } from 'graphql'
import { getVariableValues } from 'graphql/execution/values.js'
import { block } from '../../../functions/volume-ingest/__tests__/blockFixtures'
import { appsyncGraphqlSchema } from '../../../functions/volume-ingest/__tests__/generatedSchema'
import { readBlocks } from '../../../functions/volume-ingest/blockService'
import { validateBlockBatch, type BlockTrade } from '../../../functions/volume-ingest/blockTrades'
import { MemoryVolumeStore } from '../../../functions/volume-ingest/store'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import { appsyncBlockTarget, devBlockTarget, PUBLISH_BLOCKS_MUTATION, type BlockSendResult, type BlockTarget } from '../blocks/blockTargets'
import { isKept, sourceTradeId, toBlock } from '../blocks/mapTrade'
import { averageVolume, massiveClient, MASSIVE_BASE, safeNextUrl } from '../blocks/massiveClient'
import { parseOptions } from '../blocks/options'
import { BlockPoller, UNSUPPORTED_RETRY_MS, type PollerOptions } from '../blocks/poller'
import { replaySource } from '../blocks/replay'
import { classifySide } from '../blocks/side'
import { msToNs, parseExact, type MarketSource, type RawTrade } from '../blocks/source'
import { parseWatchlist } from '../blocks/symbols'
import { crossedFromAlerts, crossedFromSnapshot, unionWatchlistTexts } from '../blocks/watchlist'
import { createVolumeDevServer } from '../devServerApp'
import { ConfigError } from '../publisher/credentials'
import { MemFs } from './publisherFakes'

const D = '2026-12-17'
const KEY = 'FAKE-KEY-DO-NOT-LOG'
const FIXTURE = fileURLToPath(new URL(`../../../../tests/fixtures/block-trades/${D}`, import.meta.url))
const STATE = '/state'
const at = (minEt: number, ns = 0) => String(BigInt(msToNs(etToUtcMs(D, minEt))) + BigInt(ns))
const trade = (seq: number, sip_timestamp: string, size: number, price = 10, extra: Partial<RawTrade> = {}): RawTrade =>
  ({ id: String(seq), sequence_number: seq, exchange: 11, price, size, sip_timestamp, ...extra })

// ── Pure parts ──

test('watchlist: comments, blanks, case, duplicates; bare <-> "XXX US" <-> Massive', () => {
  assert.deepEqual(parseWatchlist('# list\n\naapl\nAAPL\nBRK/B\nBRK.B\nMSFT US\n7203 JP\n# >>> managed\nnvda # note\n'), [
    { ticker: 'AAPL US', massive: 'AAPL' }, { ticker: 'BRK/B US', massive: 'BRK.B' },
    { ticker: 'MSFT US', massive: 'MSFT' }, { ticker: 'NVDA US', massive: 'NVDA' },
  ])
})

test('watchlist union: two files plus crossed names, cap keeps file names first', () => {
  const names = unionWatchlistTexts(['TGB\nNGVT\n', 'FCX\nTGB\n'], parseWatchlist('NX\nIE\n'), 4)
  assert.deepEqual(names.map(n => n.massive), ['TGB', 'NGVT', 'FCX', 'NX'])
  assert.deepEqual(crossedFromSnapshot({
    latest: [{ ticker: 'KWY US', cumRatio: 1.4 }, { ticker: 'LGIH US', cumRatio: 0.8 }],
    spikes: [{ ticker: 'XPOF US' }],
  }).map(n => n.massive).sort(), ['KWY', 'XPOF'])
  assert.deepEqual(crossedFromAlerts('{"ticker":"CCC","eventType":"cross","cumRatio":1.3}\n{"ticker":"TE","eventType":"tick","cumRatio":0.9}\n').map(n => n.massive), ['CCC'])
})

test('size filter is shares only: 24,999 out, 25,000 in, whatever the dollars', () => {
  assert.equal(isKept(trade(1, at(600), 24_999, 9_999)), false)
  assert.equal(isKept(trade(1, at(600), 25_000, 0.01)), true)
})

test('mapping: tradeId, dark pool from trf_id, conditions, notional, % of ADV, session; passes the backend validation', () => {
  const o = { ticker: 'NVDA US', sessionDate: D, adv: 1_000_000, side: 'buy', sideMethod: 'nbbo' } as const
  const lit = toBlock(trade(71, at(600), 25_000, 2, { conditions: [2, 37] }), o)
  assert.deepEqual(lit, {
    tradeId: `${D}:NVDA US:11:71`, ticker: 'NVDA US', timestamp: `${D}T15:00:00Z`, size: 25_000, price: 2, notional: 50_000,
    exchange: 11, isDarkPool: false, conditions: [2, 37], pctAdv: 2.5, source: 'massive-rest', session: 'rth',
    side: 'buy', sideMethod: 'nbbo', correction: null,
    kind: null, windowStart: null, windowEnd: null, printCount: null, commonSize: null, commonPct: null,
  })
  const dark = toBlock(trade(71, at(420), 25_000, 2, { exchange: 4, trf_id: 202 }), { ...o, adv: null })
  assert.deepEqual([dark.tradeId, dark.isDarkPool, dark.pctAdv, dark.session], [`${D}:NVDA US:4:202-71`, true, null, 'pre'])
  assert.notEqual(sourceTradeId({ ...trade(71, at(1), 1), trf_id: 201 }), sourceTradeId({ ...trade(71, at(1), 1), trf_id: 202 }), 'TRFs number separately')
  assert.deepEqual(validateBlockBatch({ sessionDate: D, blocks: [lit, dark] }), { ok: true, sessionDate: D, blocks: [lit, dark], dropped: {}, droppedCount: 0 })
})

test('side: quote test, then tick test, then unknown', () => {
  const q = (bid_price: number, ask_price: number, agoMs = 1000) => ({ bid_price, ask_price, sip_timestamp: msToNs(etToUtcMs(D, 600) - agoMs) })
  const side = (price: number, quote: any, prev: any = null) => Object.values(classifySide(price, at(600), quote, prev)).join(' ')
  assert.equal(side(10.1, q(10, 10.1)), 'buy nbbo')
  assert.equal(side(10.2, q(10, 10.1)), 'buy nbbo')
  assert.equal(side(10, q(10, 10.1)), 'sell nbbo')
  assert.equal(side(10.05, q(10, 10.1), { price: 9, side: 'buy' }), 'unknown nbbo', 'inside the spread stays unknown')
  const below = { price: 10, side: 'sell' }, above = { price: 11, side: 'buy' }
  for (const unusable of [null, q(10.1, 10), q(10.1, 10.1), q(10, 10.2, 6 * 60_000), { sip_timestamp: at(600) }]) {
    assert.equal(side(10.1, unusable, below), 'buy tick')
    assert.equal(side(10.1, unusable, above), 'sell tick')
    assert.equal(side(10, unusable, below), 'sell tick', 'unchanged price: the previous trade\'s side')
    assert.equal(side(10.1, unusable, null), 'unknown unknown')
    assert.equal(side(10, unusable, { price: 10, side: 'unknown' }), 'unknown unknown')
  }
})

test('nanosecond times keep every digit; 20-day average needs 20 days', () => {
  assert.equal(parseExact('{"sip_timestamp": 1797522060123456789, "size": 5}').sip_timestamp, '1797522060123456789')
  assert.equal(averageVolume(Array(25).fill(10)), 10)
  assert.equal(averageVolume(Array(19).fill(10)), null)
})

test('options: required target, replay / stop-at / interval checks', () => {
  const o = parseOptions(['--target', 'dev,appsync', '--stop-at', '16:15', '--once', '--interval', '5'])
  assert.deepEqual([o.targets, o.stopAtMin, o.once, o.from, o.intervalMs], [['dev', 'appsync'], 975, true, 'saved', 5000])
  const many = parseOptions(['--target', 'dev', '--watchlist', 'a.txt', '--watchlist', 'b.txt', '--include-crossed', '--watchlist-cap', '400'])
  assert.deepEqual([many.watchlists, many.includeCrossed, many.watchlistCap], [['a.txt', 'b.txt'], true, 400])
  for (const bad of [[], ['--target', 'prod'], ['--target', 'dev', '--interval', '4'], ['--target', 'dev', '--date', '17-12-2026'],
    ['--target', 'dev', '--from', 'end'], ['--target', 'dev', '--stop-at', '25:00'], ['--target', 'dev', '--nope']]) {
    assert.throws(() => parseOptions(bad), ConfigError, bad.join(' '))
  }
})

// ── Massive client ──

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })

test('client: pages through next_url, key only in the header, apiKey stripped, never another host', async () => {
  const calls: { url: string; auth: string }[] = []
  const pages = [
    reply({ results: [trade(1, '1', 1)], next_url: `${MASSIVE_BASE}/v3/trades/NVDA?cursor=abc&apiKey=${KEY}` }),
    reply({ results: [trade(2, '2', 1)] }),
  ]
  const c = massiveClient({ key: KEY, fetchImpl: (async (url: any, init: any) => { calls.push({ url: String(url), auth: init.headers.authorization }); return pages.shift()! }) as any })
  const got: RawTrade[] = []
  for await (const p of c.trades('NVDA', '5', '9')) got.push(...p)
  assert.deepEqual(got.map(t => t.id), ['1', '2'])
  const q = new URL(calls[0].url).searchParams
  assert.deepEqual([q.get('timestamp.gt'), q.get('order'), q.get('sort'), q.get('limit')], ['5', 'asc', 'timestamp', '50000'])
  assert.equal(calls[1].url, `${MASSIVE_BASE}/v3/trades/NVDA?cursor=abc`)
  for (const x of calls) { assert.equal(x.auth, `Bearer ${KEY}`); assert.ok(!x.url.includes(KEY)) }
  assert.throws(() => safeNextUrl('https://evil.example/v3/trades'), /another host/)
})

test('client: 429, 5xx and network errors are retried a bounded number of times, 403 is not; errors name no URL or key', async () => {
  const run = async (answers: (() => Response)[]) => {
    let n = 0
    const waits: number[] = []
    const c = massiveClient({ key: KEY, random: () => 0.5, sleep: async ms => { waits.push(ms) }, fetchImpl: (async () => answers[Math.min(n++, answers.length - 1)]()) as any })
    const r = await c.quote('NVDA', '5').catch(e => e as Error)
    return { n, waits, r }
  }
  const ok = await run([() => reply('', 429, { 'retry-after': '7' }), () => reply('', 503), () => { throw new TypeError(`x ${KEY}`) }, () => reply({ results: [{ bid_price: 1 }] })])
  assert.deepEqual([ok.n, ok.waits, (ok.r as any).bid_price], [4, [7000, 2000, 4000], 1])
  const down = await run([() => reply('', 500)])
  assert.deepEqual([down.n, (down.r as Error).message], [4, 'HTTP 500'])
  const denied = await run([() => reply(`key ${KEY}`, 403)])
  assert.deepEqual([denied.n, (denied.r as Error).message], [1, 'HTTP 403'])
})

// ── Poller ──

class FakeTarget implements BlockTarget {
  sent: BlockTrade[] = []
  calls = 0
  answer: BlockSendResult = { kind: 'ok' }
  constructor(public kind: 'dev' | 'appsync' = 'dev') {}
  async send(_d: string, blocks: BlockTrade[]) { this.calls++; if (this.answer.kind === 'ok') this.sent.push(...blocks); return this.answer }
  get ids() { return this.sent.map(b => b.tradeId.split(':').pop()) }
}

function rig(trades: Record<string, RawTrade[]>, o: Partial<PollerOptions> = {}) {
  const fs = new MemFs()
  const logs: string[] = []
  const state = { now: etToUtcMs(D, 700), list: Object.keys(trades).join('\n'), after: [] as string[], fail: new Set<string>() }
  const source: MarketSource = {
    async *trades(sym, after, before) {
      state.after.push(`${sym} ${after}`)
      if (state.fail.has(sym)) throw new Error(`boom ${KEY}`)
      yield (trades[sym] ?? []).filter(t => t.sip_timestamp > after && t.sip_timestamp < before)
    },
    async quote() { return null },
    async adv() { return null },
  }
  const make = (targets: BlockTarget[], x: Partial<PollerOptions> = {}) => new BlockPoller({
    source, targets, readWatchlist: () => state.list, fs, stateDir: STATE, date: D, now: () => state.now, sleep: async () => {}, random: () => 0.5,
    log: l => logs.push(l), ...o, ...x,
  })
  const cycle = async (p: BlockPoller) => { const r = await p.cycle(); await p.settle(); return r }
  return { fs, logs, state, make, cycle, cursor: (t = 'dev') => JSON.parse(fs.readText(`${STATE}/${D}.${t}.json`)!) }
}

test('poller: starts at 04:00 ET; prints sharing the cursor timestamp are neither lost nor repeated', async () => {
  const trades = { NVDA: [trade(1, at(600), 30_000), trade(2, at(601, 5), 30_000)] }
  const r = rig(trades)
  const t = new FakeTarget()
  const p = r.make([t])
  await r.cycle(p)
  assert.equal(BigInt(r.state.after[0].split(' ')[1]) + 1n, BigInt(at(240)))
  trades.NVDA.push(trade(3, at(601, 5), 30_000), trade(4, at(602), 30_000)) // 3 shares the cursor's nanosecond
  await r.cycle(p)
  await r.cycle(p)
  assert.deepEqual(t.ids, ['1', '2', '3', '4'])
  assert.deepEqual(r.cursor().tickers.NVDA.ts, at(602))
})

test('poller: resumes from the saved cursor with the tick test intact; --from start begins again', async () => {
  const trades = { NVDA: [trade(1, at(600), 100, 10), trade(2, at(601), 30_000, 11)] }
  const r = rig(trades)
  await r.cycle(r.make([new FakeTarget()]))
  trades.NVDA.push(trade(3, at(602), 30_000, 11))
  const again = new FakeTarget()
  await r.cycle(r.make([again]))
  assert.deepEqual(again.sent.map(b => [b.tradeId.split(':').pop(), b.side, b.sideMethod]), [['3', 'buy', 'tick']], 'unchanged price: the side before the restart')
  const start = new FakeTarget()
  await r.cycle(r.make([start], { from: 'start' }))
  assert.deepEqual(start.ids, ['2', '3'])
})

test('poller: names added during the day start at 04:00 ET; a failing name does not stop the others; logs stay clean', async () => {
  const trades: Record<string, RawTrade[]> = { NVDA: [trade(1, at(600), 30_000)], AMD: [trade(9, at(300), 30_000)] }
  const r = rig(trades)
  r.state.list = 'NVDA'
  const t = new FakeTarget()
  const p = r.make([t])
  await r.cycle(p)
  r.state.list = 'NVDA\nAMD'
  r.state.fail.add('NVDA')
  trades.NVDA.push(trade(2, at(601), 30_000))
  const c = await r.cycle(p)
  assert.deepEqual([t.ids, c.failed], [['1', '9'], 1])
  r.state.fail.clear()
  await r.cycle(p)
  assert.deepEqual(t.ids, ['1', '9', '2'])
  assert.ok(!r.logs.join().includes(KEY))
})

test('poller: uniform 100-share prints become one split cluster; a true block in the same window stays an X', async () => {
  const prints: RawTrade[] = []
  // Quiet history from 09:30 so the relative-activity baseline has at least 5 buckets.
  for (let m = 570; m < 600; m += 2) prints.push(trade(500 + m, at(m), 100, 10))
  for (let i = 0; i < 250; i++) prints.push(trade(1000 + i, at(600, i * 400_000_000), 100, 10))
  prints.push(trade(1, at(603), 50_000, 10))
  const r = rig({ NVDA: prints })
  const t = new FakeTarget()
  await r.cycle(r.make([t]))
  const splits = t.sent.filter(b => b.kind === 'split')
  const blocks = t.sent.filter(b => b.kind !== 'split')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].size, 50_000)
  assert.equal(splits.length, 1)
  assert.equal(splits[0].size, 25_000)
  assert.equal(splits[0].printCount, 250)
  assert.equal(splits[0].commonSize, 100)
  assert.ok(splits[0].tradeId.includes(':split-'))
})

test('poller: a correction and a cancellation reuse the original tradeId', async () => {
  const r = rig({ NVDA: [trade(1, at(600), 30_000), trade(2, at(601), 30_000), trade(3, at(602), 31_000, 10, { id: '1', correction: 12 }), trade(4, at(603), 30_000, 10, { id: '2', correction: 10 })] })
  const t = new FakeTarget()
  await r.cycle(r.make([t]))
  assert.deepEqual(t.sent.map(b => [b.tradeId.split(':').pop(), b.correction]), [['1', null], ['2', null], ['1', 'correct'], ['2', 'cancel']])
})

test('poller: one target down never holds up the other; it catches up, also after a restart', async () => {
  const trades = { NVDA: [trade(1, at(600), 30_000)] }
  const r = rig(trades)
  const dev = new FakeTarget('dev'), aws = new FakeTarget('appsync')
  aws.answer = { kind: 'retry', reason: 'HTTP 503' }
  await r.cycle(r.make([dev, aws]))
  assert.deepEqual([dev.ids, aws.ids, aws.calls], [['1'], [], 4])
  assert.equal(r.fs.readText(`${STATE}/${D}.appsync.json`), null, 'cursor not moved past an undelivered block')
  trades.NVDA.push(trade(2, at(601), 30_000))
  aws.answer = { kind: 'ok' }
  const p = r.make([dev, aws])
  await r.cycle(p)
  assert.deepEqual([dev.ids, aws.ids], [['1', '2'], ['1', '2']], 'dev is not sent block 1 twice')
})

test('poller: backend without publishBlockTrades: one clear line, keeps the blocks, delivers once it is there', async () => {
  const trades = { NVDA: [trade(1, at(600), 30_000)] }
  const r = rig(trades)
  const aws = new FakeTarget('appsync')
  aws.answer = { kind: 'unsupported', reason: 'publishBlockTrades is not in the deployed API yet' }
  const p = r.make([aws])
  for (let i = 0; i < 3; i++) { await r.cycle(p); r.state.now += 15_000 }
  assert.equal(aws.calls, 1, 'not asked every cycle')
  r.state.now += UNSUPPORTED_RETRY_MS
  await r.cycle(p)
  assert.equal(r.logs.filter(l => /not in the deployed API/.test(l)).length, 1)
  aws.answer = { kind: 'ok' }
  r.state.now += UNSUPPORTED_RETRY_MS
  await r.cycle(p)
  assert.deepEqual(aws.ids, ['1'])
})

test('poller: later cycles do not resend the same block or split; the cursor advances and state is saved', async () => {
  const prints: RawTrade[] = []
  for (let m = 570; m < 600; m += 2) prints.push(trade(500 + m, at(m), 100, 10))
  for (let i = 0; i < 250; i++) prints.push(trade(1000 + i, at(600, i * 400_000_000), 100, 10))
  prints.push(trade(1, at(603), 50_000, 10))
  const r = rig({ NVDA: prints })
  const t = new FakeTarget()
  const p = r.make([t])
  const first = await r.cycle(p)
  assert.ok(first.read > 0)
  const sentAfterFirst = t.sent.length
  assert.ok(sentAfterFirst >= 2)
  const cursor1 = r.cursor()
  assert.ok(cursor1.tickers.NVDA.ts > at(240))
  for (let i = 0; i < 3; i++) {
    const c = await r.cycle(p)
    assert.equal(c.read, 0, 'cursor advanced: later cycles see no new prints')
  }
  assert.equal(t.sent.length, sentAfterFirst, 'the same block and split are not sent again')
  assert.equal(new Set(t.sent.map(b => b.tradeId)).size, sentAfterFirst)
  assert.ok(r.fs.readText(`${STATE}/${D}.dev.json`), 'cursor file saved each successful cycle')
  const splits = JSON.parse(r.fs.readText(`${STATE}/${D}.splits.json`)!)
  assert.equal(splits.v, 2)
  const book = splits.tickers.NVDA
  assert.ok(Array.isArray(book.buckets) && Array.isArray(book.prints))
  assert.ok(book.prints.length < prints.length, 'split state keeps recent candidate prints, not the whole day')
})

test('poller: a restart from the saved cursor does not resend; a failed cursor save still does not resend in process', async () => {
  const trades = { NVDA: [trade(1, at(600), 30_000), trade(2, at(601), 40_000)] }
  const r = rig(trades)
  const first = new FakeTarget()
  await r.cycle(r.make([first]))
  assert.deepEqual(first.ids, ['1', '2'])
  const again = new FakeTarget()
  await r.cycle(r.make([again]))
  assert.deepEqual(again.ids, [], 'saved cursor and sent ids: nothing republished')

  const live = { NVDA: [trade(1, at(600), 30_000)] }
  const r3 = rig(live)
  const t3 = new FakeTarget()
  const p3 = r3.make([t3])
  await r3.cycle(p3)
  const orig = r3.fs.writeAtomic.bind(r3.fs)
  r3.fs.writeAtomic = (path, text) => { if (path.endsWith(`${D}.dev.json`)) throw new Error('disk full'); orig(path, text) }
  live.NVDA.push(trade(4, at(603), 36_000))
  await r3.cycle(p3)
  await r3.cycle(p3)
  assert.deepEqual(t3.ids, ['1', '4'], 'in-memory cursor and delivered ids prevent a resend loop')
})

test('poller: nothing is asked before 04:00 ET; a new ET day starts its own cursors', async () => {
  const r = rig({ NVDA: [trade(1, at(600), 30_000)] }, { date: undefined })
  const p = r.make([new FakeTarget()])
  r.state.now = etToUtcMs(D, 200)
  await r.cycle(p)
  assert.equal(r.state.after.length, 0)
  r.state.now = etToUtcMs('2026-12-18', 300)
  await r.cycle(p)
  assert.equal(BigInt(r.state.after[0].split(' ')[1]) + 1n, BigInt(msToNs(etToUtcMs('2026-12-18', 240))))
})

// ── Targets ──

test('mutation validates against the generated AppSync schema, with the blocks as variables', () => {
  const schema = appsyncGraphqlSchema()
  const doc = parse(PUBLISH_BLOCKS_MUTATION)
  assert.deepEqual(validate(schema, doc).map(e => e.message), [])
  const vars = getVariableValues(schema, (doc.definitions[0] as OperationDefinitionNode).variableDefinitions ?? [], { sessionDate: D, blocks: [block(1)] })
  assert.ok(!('errors' in vars) || !vars.errors)
})

test('targets: dev is this machine only; AppSync is signed; answers map to ok / retry / reject / unsupported', async () => {
  assert.throws(() => devBlockTarget('https://example.com'), ConfigError)
  assert.throws(() => appsyncBlockTarget({ url: undefined, region: 'us-east-2', creds: () => ({ accessKeyId: 'a', secretAccessKey: 'b' }) }), ConfigError)
  let sent: any
  const dev = (status: number) => devBlockTarget('http://127.0.0.1:8790', (async (u: any, i: any) => { sent = { u, i }; return reply({ errors: ['x'] }, status) }) as any).send(D, [block(1)])
  assert.equal((await dev(200)).kind, 'ok')
  assert.equal(sent.u, 'http://127.0.0.1:8790/publishBlockTrades')
  assert.deepEqual([(await dev(400)).kind, (await dev(500)).kind, (await dev(404)).kind], ['reject', 'retry', 'unsupported'])
  const aws = (body: unknown, status = 200) => appsyncBlockTarget({
    url: 'https://example.invalid/graphql', region: 'us-east-2', creds: () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fake' }),
    fetchImpl: (async (u: any, i: any) => { sent = { u, i }; return reply(body, status) }) as any,
  }).send(D, [block(1)])
  assert.equal((await aws({ data: { publishBlockTrades: {} } })).kind, 'ok')
  assert.match(sent.i.headers.authorization, /^AWS4-HMAC-SHA256 .*\/appsync\/aws4_request/)
  const err = (message: string) => ({ errors: [{ message }] })
  assert.equal((await aws(err("Validation error of type FieldUndefined: Field 'publishBlockTrades' in type 'Mutation' is undefined @ 'publishBlockTrades'"))).kind, 'unsupported')
  assert.equal((await aws(err('Validation error of type UnknownType: Unknown type BlockTradeInput'), 400)).kind, 'unsupported')
  assert.equal((await aws(err('Invalid block batch: x'))).kind, 'reject')
  assert.equal((await aws(err('Not Authorized'), 403)).kind, 'retry')
})

// ── Fixture replay ──

async function withDevServer(fn: (base: string, store: MemoryVolumeStore) => Promise<void>) {
  const store = new MemoryVolumeStore()
  const srv = createVolumeDevServer({ store, storeKind: 'memory', origin: 'x', log: () => {} })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  try { await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, store) } finally { await new Promise(r => srv.close(r)) }
}

test('replay of the fixture through the dev server: exactly the expected blocks', async () => {
  await withDevServer(async (base, store) => {
    for (const [date, hour] of [[D, 'T15'], ['2026-07-01', 'T14']]) { // as recorded, then moved to a summer date
      const p = new BlockPoller({
        source: replaySource(FIXTURE, date, 3), targets: [devBlockTarget(base)], readWatchlist: () => readFileSync(join(FIXTURE, 'watchlist.txt'), 'utf8'),
        fs: new MemFs(), stateDir: STATE, date, now: () => etToUtcMs(date, 1200), log: () => {},
      })
      const c = await p.cycle()
      await p.settle()
      assert.deepEqual([c.names, c.failed], [3, 0])
      const { blocks } = await readBlocks(store, { sessionDate: date, tickers: ['NVDA US', 'AMD US', 'BRK/B US'] })
      assert.deepEqual(blocks.map(b => [b.ticker, b.size, b.price, b.side, b.sideMethod, b.isDarkPool, b.session, b.correction].join(' ')).sort(), [
        'AMD US 25000 142.6 buy nbbo true post ',
        'AMD US 55000 142.6 sell nbbo false rth ',
        'BRK/B US 50000 501.5 sell tick true rth ',
        'NVDA US 120000 180.4 sell nbbo true rth ',
        'NVDA US 26000 180 buy tick true pre ',
        'NVDA US 30000 180.52 buy nbbo false rth ',
        'NVDA US 300000 180.45 unknown nbbo true rth ',
        'NVDA US 52000 180.9 sell nbbo false rth correct',
        'NVDA US 60000 180.5 buy nbbo false rth ',
        'NVDA US 75000 180.52 buy nbbo true rth ',
      ])
      assert.ok(blocks.find(b => b.size === 60_000)!.timestamp.startsWith(`${date}${hour}:41`), '10:41 ET on either date')
    }
  })
})

// ── The CLI as a process ──

const CLI = fileURLToPath(new URL('../poll-block-trades.ts', import.meta.url))
function run(args: string[], env: Record<string, string> = {}, onOut?: (text: string, kill: () => void) => void) {
  return new Promise<{ code: number | null; out: string }>(done => {
    const { MASSIVE_API_KEY: _k, ...clean } = process.env
    const child = spawn(process.execPath, ['--import', 'tsx', CLI, ...args], { env: { ...clean, ...env }, cwd: fileURLToPath(new URL('../../..', import.meta.url)) })
    let out = ''
    const add = (b: Buffer) => { out += b; onOut?.(out, () => child.kill('SIGTERM')) }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    child.on('exit', code => done({ code, out }))
  })
}

test('CLI: --once replay exits 0 and saves its cursor; SIGTERM and --stop-at exit 0; bad configuration exits 2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'block-poll-'))
  try {
    await withDevServer(async (base, store) => {
      const common = ['--target', 'dev', '--url', base, '--replay', FIXTURE, '--date', D, '--watchlist', join(FIXTURE, 'watchlist.txt')]
      const once = await run([...common, '--state-dir', join(dir, 'a'), '--once'], { MASSIVE_API_KEY: KEY })
      assert.equal(once.code, 0, once.out)
      assert.match(once.out, /dev sent 13, not sent 0/)
      assert.ok(!once.out.includes(KEY))
      assert.ok(existsSync(join(dir, 'a', `${D}.dev.json`)))
      assert.equal((await readBlocks(store, { sessionDate: D, tickers: ['NVDA US'] })).blocks.length, 7)

      let killed = false
      const term = await run([...common, '--state-dir', join(dir, 'b')], {}, (t, kill) => { if (!killed && /sent 13/.test(t)) { killed = true; kill() } })
      assert.equal(term.code, 0, term.out)
      assert.match(term.out, /stopping\n.*stopped/)

      assert.equal((await run([...common, '--state-dir', join(dir, 'c'), '--stop-at', '00:00'])).code, 0)
      const noKey = await run(['--target', 'dev'])
      assert.equal(noKey.code, 2)
      assert.match(noKey.out, /MASSIVE_API_KEY is not set/)
      assert.equal((await run(['--replay', FIXTURE])).code, 2, 'no default target')
    })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
