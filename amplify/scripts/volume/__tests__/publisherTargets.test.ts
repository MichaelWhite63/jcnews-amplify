/**
 * Several targets at once (--target dev,appsync): list parsing, one cursor per target, the Phase A cursor
 * migration, and failure isolation (a hanging or failing target never holds up the other; it catches up later).
 * Fake files, fake clock, fake fetch; nothing leaves the process.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DATE } from '../../../functions/volume-ingest/__tests__/fixtures'
import type { VolumeBatch } from '../../../functions/volume-ingest/types'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import { ConfigError } from '../publisher/credentials'
import { backoffMs, DetectorPublisher } from '../publisher/publisher'
import { parseTargetList } from '../publisher/targetList'
import { appsyncTarget, devTarget, type SendResult, type Target } from '../publisher/targets'
import { FakeTarget, MemFs } from './publisherFakes'

const DIR = '/detector/alerts_cum'
const STATE = '/repo/local-dev/volume/publisher-state'
const CUM = `${DIR}/${DATE}.jsonl`
const line = (a: object) => JSON.stringify(a) + '\n'
const detLine = (ticker: string, hhmmss: string) => line({
  alertId: `${DATE}:${ticker}:cumVolume:tick:${hhmmss}`, alertKind: 'cumVolume', eventType: 'tick',
  ticker: `${ticker} US`, detectedAt: `${DATE}T${hhmmss}Z`, cumVol: 1000, baseCumVol: 500, cumRatio: 2, dayChangePct: 0.5,
  onWatchlist: true, threshold: 1.2, feed: 'test',
})
const tickers = (t: FakeTarget) => t.alerts.map(a => a.ticker.replace(' US', ''))
const cursorOf = (fs: MemFs, name: string) => JSON.parse(fs.readText(`${STATE}/${DATE}.${name}.json`)!)

/** A target that can hang (its promise never settles) until released. */
class HangTarget extends FakeTarget {
  hang = false
  override async send(chunk: VolumeBatch): Promise<SendResult> {
    if (this.hang) { this.calls++; return new Promise<SendResult>(() => {}) }
    return super.send(chunk)
  }
}

function setup() {
  const fs = new MemFs()
  const logs: string[] = []
  let now = etToUtcMs(DATE, 600) // Fri 10:00 ET (heartbeat window)
  const timers: (() => void)[] = []
  const pub = (targets: Target[], o: Partial<ConstructorParameters<typeof DetectorPublisher>[0]> = {}) => new DetectorPublisher({
    dir: DIR, from: 'saved', stateDir: STATE, targets, fs, now: () => now, sleep: async () => {}, random: () => 0.5,
    timer: () => new Promise<void>(r => { timers.push(r) }), log: (l) => logs.push(l), ...o,
  })
  return { fs, logs, pub, timers, advance: (ms: number) => { now += ms }, fireTimers: () => timers.splice(0).forEach(f => f()) }
}

const flush = () => new Promise<void>(r => setImmediate(r))

test('--target list: one or both names; unknown, empty or repeated names are configuration errors', () => {
  assert.deepEqual(parseTargetList('dev'), ['dev'])
  assert.deepEqual(parseTargetList('appsync'), ['appsync'])
  assert.deepEqual(parseTargetList('dev,appsync'), ['dev', 'appsync'])
  assert.deepEqual(parseTargetList(' appsync , dev '), ['appsync', 'dev'])
  for (const bad of [undefined, '', ' ', 'dev,dev', 'dev,appsync,dev', 'prod', 'dev,', ',dev', 'dev,,appsync', 'DEV']) {
    assert.throws(() => parseTargetList(bad), ConfigError, String(bad))
  }
  assert.throws(() => new DetectorPublisher({ dir: DIR, from: 'start', stateDir: null, fs: new MemFs(), targets: [new FakeTarget('dev'), new FakeTarget('dev')] }), /only once/)
  assert.throws(() => new DetectorPublisher({ dir: DIR, from: 'start', stateDir: null, fs: new MemFs(), targets: [] }), /at least one/)
})

test('two targets: each gets every alert once, its own cursor file and its own log line', async () => {
  const { fs, logs, pub } = setup()
  const dev = new FakeTarget('dev'), aws = new FakeTarget('appsync')
  fs.append(CUM, detLine('AAA', '15:00:00') + detLine('BBB', '15:00:00'))
  const p = pub([dev, aws], { from: 'start' })
  const r = await p.cycle()
  assert.equal(r.read, 2, 'the file is read once')
  assert.equal(r.targets.dev.sentAlerts, 2)
  assert.equal(r.targets.appsync.sentAlerts, 2)
  fs.append(CUM, detLine('CCC', '15:01:00'))
  await p.cycle()
  assert.deepEqual(tickers(dev), ['AAA', 'BBB', 'CCC'])
  assert.deepEqual(tickers(aws), ['AAA', 'BBB', 'CCC'])
  assert.equal(cursorOf(fs, 'dev').offsets.cum, fs.size(CUM))
  assert.equal(cursorOf(fs, 'appsync').offsets.cum, fs.size(CUM))
  assert.equal(cursorOf(fs, 'appsync').target, 'appsync')
  assert.equal(fs.readText(`${STATE}/${DATE}.json`), null, 'no shared cursor is written')
  assert.ok(logs.some(l => l.startsWith('[volume-pub] dev: ')) && logs.some(l => l.startsWith('[volume-pub] appsync: ')))
})

test('per-target cursors survive a restart: a target that was behind catches up, the other resends nothing', async () => {
  const { fs, pub } = setup()
  const dev = new FakeTarget('dev'), aws = new FakeTarget('appsync')
  fs.append(CUM, detLine('AAA', '15:00:00'))
  await pub([dev, aws], { from: 'start' }).cycle()
  const afterA = fs.size(CUM)!
  fs.append(CUM, detLine('BBB', '15:00:10'))
  aws.script = Array(4).fill({ kind: 'retry', reason: 'HTTP 503' })
  const r = await pub([dev, aws], { from: 'saved' }).cycle()
  assert.equal(r.targets.appsync.queued, 1)
  assert.equal(cursorOf(fs, 'dev').offsets.cum, fs.size(CUM))
  assert.equal(cursorOf(fs, 'appsync').offsets.cum, afterA, 'appsync cursor stays before the unsent line')
  // restart (both from their own cursors): appsync gets BBB plus the new CCC; dev only CCC
  fs.append(CUM, detLine('CCC', '15:00:20'))
  const r2 = await pub([dev, aws], { from: 'saved' }).cycle()
  assert.equal(r2.read, 2, 'one shared read from the earliest cursor')
  assert.deepEqual(tickers(dev), ['AAA', 'BBB', 'CCC'])
  assert.deepEqual(tickers(aws), ['AAA', 'BBB', 'CCC'])
  assert.equal(cursorOf(fs, 'appsync').offsets.cum, fs.size(CUM))
})

test('migration: the Phase A cursor <date>.json is used by targets without their own, then replaced by theirs', async () => {
  const { fs, logs, pub } = setup()
  fs.append(CUM, detLine('AAA', '15:00:00') + detLine('BBB', '15:00:00'))
  const legacy = JSON.stringify({ date: DATE, names: { cum: '{date}.jsonl', spike: '{date}_spike5m.jsonl' }, offsets: { cum: fs.size(CUM), spike: 0 } })
  fs.writeAtomic(`${STATE}/${DATE}.json`, legacy)
  fs.append(CUM, detLine('CCC', '15:01:00'))
  const dev = new FakeTarget('dev'), aws = new FakeTarget('appsync')
  const r = await pub([dev, aws]).cycle()
  assert.deepEqual(tickers(dev), ['CCC'], 'no resend of the day')
  assert.deepEqual(tickers(aws), ['CCC'])
  assert.deepEqual(r.targets.dev.date, DATE)
  assert.ok(logs.some(l => /dev: starting from the single-target cursor/.test(l)))
  assert.equal(fs.readText(`${STATE}/${DATE}.json`), legacy, 'the old file is left as it was')
  assert.equal(cursorOf(fs, 'dev').offsets.cum, fs.size(CUM))
  // own cursor wins from now on, even if the old file says otherwise
  fs.writeAtomic(`${STATE}/${DATE}.json`, legacy.replace(/"cum":\d+/, '"cum":0'))
  const dev2 = new FakeTarget('dev')
  await pub([dev2]).cycle()
  assert.deepEqual(dev2.alerts, [])
  // single target (Phase A form) also migrates
  const s = setup()
  s.fs.append(CUM, detLine('AAA', '15:00:00'))
  s.fs.writeAtomic(`${STATE}/${DATE}.json`, JSON.stringify({ date: DATE, names: { cum: '{date}.jsonl', spike: '{date}_spike5m.jsonl' }, offsets: { cum: s.fs.size(CUM), spike: 0 } }))
  const solo = new FakeTarget('dev')
  assert.equal((await s.pub([], { target: solo, targets: undefined }).cycle()).sentAlerts, 0)
})

test('isolation: a hanging dev server never delays appsync; dev catches up once after it recovers', async () => {
  const { fs, pub, fireTimers } = setup()
  const dev = new HangTarget('dev'), aws = new FakeTarget('appsync')
  const p = pub([dev, aws], { from: 'start' })
  dev.hang = true
  const names = ['AAA', 'BBB', 'CCC', 'DDD']
  for (const [i, n] of names.entries()) {
    fs.append(CUM, detLine(n, `15:0${i}:00`))
    const t = await p.tick()                          // returns without waiting for any send
    const [devRep, awsRep] = [t.lanes[0], t.lanes[1]]
    const a = await awsRep                            // appsync finishes although dev hangs
    assert.equal(a.sentAlerts, 1, `appsync sends ${n} at once`)
    if (i > 0) assert.equal((await devRep).skipped, 'busy')
  }
  assert.deepEqual(tickers(aws), names)
  assert.equal(dev.calls, 1, 'one hung attempt, no pile-up of sends')
  assert.equal(p.queuedFor('dev'), 3, 'dev queues its own copy')
  assert.equal(cursorOf(fs, 'appsync').offsets.cum, fs.size(CUM))
  assert.equal(cursorOf(fs, 'dev').offsets.cum, 0, 'dev cursor stays at its start (before the undelivered lines)')
  // dev comes back: the per-send timeout ends the hung attempt, the retry delivers AAA
  dev.hang = false
  fireTimers()
  await p.settle()
  assert.deepEqual(tickers(dev), ['AAA'])
  const r = await p.cycle()                           // the next cycle sends the backlog
  assert.equal(r.targets.dev.sentAlerts, 3)
  assert.equal(r.targets.appsync.heartbeat, true)
  assert.deepEqual(tickers(dev), names, 'each alert exactly once, in order')
  assert.deepEqual(tickers(aws), names)
  assert.equal(cursorOf(fs, 'dev').offsets.cum, fs.size(CUM))
  const devHeartbeats = dev.sent.filter(b => b.alerts.length === 0).length
  assert.equal(devHeartbeats, 0, 'no heartbeats replayed for the time it was down')
})

test('isolation: dev server down (fake fetch refuses), appsync (fake fetch) keeps sending; backoff; catch-up', async () => {
  const { fs, pub, advance } = setup()
  let devUp = false
  const devCalls: string[] = []
  const devFetch = (async (_u: any, init: any) => {
    devCalls.push(init.body)
    if (!devUp) throw new TypeError('fetch failed')
    return new Response('{}', { status: 200 })
  }) as typeof fetch
  const awsBodies: any[] = []
  const awsFetch = (async (_u: any, init: any) => {
    awsBodies.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ data: { publishVolumeBatch: { status: {}, alerts: [] } } }), { status: 200 })
  }) as typeof fetch
  const dev = devTarget('http://127.0.0.1:8790', devFetch)
  const aws = appsyncTarget({
    url: 'https://example.invalid/graphql', region: 'us-east-2', fetchImpl: awsFetch,
    creds: () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fake', sessionToken: undefined }),
  })
  const p = pub([dev, aws], { from: 'start' })
  const sentToAws = () => awsBodies.flatMap(b => (b.variables.alerts ?? []).map((a: any) => a.ticker))
  const skips: (string | null)[] = []
  for (let i = 0; i < 6; i++) {
    fs.append(CUM, detLine(`T${i}`, `15:0${i}:00`))
    const r = await p.cycle()
    assert.equal(r.targets.appsync.sentAlerts, 1, `appsync unaffected (cycle ${i})`)
    skips.push(r.targets.dev.skipped)
    advance(15_000)
  }
  assert.equal(sentToAws().length, 6)
  // first failure: retried next cycle; then backoff (30 s, 60 s ...) so a down server is not hammered
  assert.deepEqual(skips, [null, null, 'backoff', null, 'backoff', 'backoff'])
  assert.equal(devCalls.length, 3 * 4, 'three sends of 1 + 3 retries')
  assert.equal(p.queuedFor('dev'), 6)
  devUp = true
  advance(120_000)
  const r = await p.cycle()
  assert.equal(r.targets.dev.sentAlerts, 6, 'dev catches up from its own queue')
  assert.equal(r.targets.dev.failed, null)
  assert.equal(p.queuedFor('dev'), 0)
  assert.equal(cursorOf(fs, 'dev').offsets.cum, fs.size(CUM))
  assert.deepEqual(sentToAws(), ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'].map(t => `${t} US`), 'appsync never resent')
  assert.equal(backoffMs(1), 0)
  assert.equal(backoffMs(2), 30_000)
  assert.equal(backoffMs(9), 120_000)
})

test('isolation: appsync failing never holds up dev (the reverse direction)', async () => {
  const { fs, pub } = setup()
  const dev = new FakeTarget('dev'), aws = new HangTarget('appsync')
  aws.hang = true
  const p = pub([dev, aws], { from: 'start' })
  for (let i = 0; i < 3; i++) {
    fs.append(CUM, detLine(`T${i}`, `15:0${i}:00`))
    const t = await p.tick()
    assert.equal((await t.lanes[0]).sentAlerts, 1)
  }
  assert.equal(dev.alerts.length, 3)
  assert.equal(aws.calls, 1)
})

test('a target that is down from the start keeps its start cursor and catches up the whole backlog after a restart', async () => {
  const { fs, pub } = setup()
  const dev = new FakeTarget('dev'), aws = new FakeTarget('appsync')
  fs.append(CUM, detLine('AAA', '15:00:00') + detLine('BBB', '15:00:10'))
  aws.script = Array(4).fill({ kind: 'retry', reason: 'network: TypeError' })  // one send: 1 + 3 retries
  await pub([dev, aws], { from: 'start' }).cycle()
  assert.equal(cursorOf(fs, 'appsync').offsets.cum, 0, 'start position recorded although nothing was delivered')
  // restart with --from saved (the LaunchAgent default): appsync resends from 0, dev from its own (end) cursor
  fs.append(CUM, detLine('CCC', '15:00:20'))
  const r = await pub([dev, aws], { from: 'saved' }).cycle()
  assert.equal(r.targets.appsync.sentAlerts, 3)
  assert.equal(r.targets.dev.sentAlerts, 1)
  assert.deepEqual(tickers(aws), ['AAA', 'BBB', 'CCC'])
  assert.deepEqual(tickers(dev), ['AAA', 'BBB', 'CCC'])
})
