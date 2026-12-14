// The all-user watchlist feed: SQS queue on the ticker SNS topic -> the managed block. Tested against the message
// the subscriptionServer really publishes (src/resolvers.ts initialRelevance(s) -> src/AWSServices/SNSWriter.ts:
// PublishCommand({ Message: JSON.stringify({ event, email, symbols | symbol }), TopicArn }), no Subject, no message
// attributes), wrapped in the SNS envelope because the subscription has raw message delivery off.
// No network, no AWS: fetch, clock, sleep and files are fakes (one test spawns the CLI for configuration errors only).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import { DEFAULT_MAX_SYMBOLS, WatchlistConsumer } from '../watchlist/consumer'
import { BLOCK_END, BLOCK_START, readBlock } from '../watchlist/managedBlock'
import { parseMessageBody } from '../watchlist/messages'
import { backoffMs, runLoop } from '../watchlist/runLoop'
import { queueRegion, sqsSource, SqsError, type MessageSource, type QueueMessage } from '../watchlist/sqs'
import { MemFs } from './publisherFakes'

// Made-up people, account and keys only.
const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const CAROL = 'carol@example.test'
const ACCOUNT = '111111111111'
const TOPIC = `arn:aws:sns:us-east-2:${ACCOUNT}:sendTickerFromApolloServerToAmplify`
const QUEUE_URL = `https://sqs.us-east-2.amazonaws.com/${ACCOUNT}/jcnews-volume-watchlist-prod`
const AKID = 'AKIATESTREADER000000'
const SECRET = 'testReaderSecret/abcdefghijklmnopqrstuvwxyz01'
const LEAKS = [ALICE, BOB, CAROL, 'example.test', QUEUE_URL, ACCOUNT, 'jcnews-volume-watchlist-prod', AKID, SECRET, 'initialRelevance', '"email"']
const OUT = '/scratch/out/extra_symbols.txt'
const STATE = '/scratch/state'

let seq = 0
/** The SNS envelope exactly as SQS delivers it (raw delivery off): Notification, no Subject, no MessageAttributes. */
function sns(inner: object, timestamp: string, messageId = `0b9d6f7e-0000-4000-8000-${String(++seq).padStart(12, '0')}`): string {
  return JSON.stringify({
    Type: 'Notification',
    MessageId: messageId,
    TopicArn: TOPIC,
    Message: JSON.stringify(inner),
    Timestamp: timestamp,
    SignatureVersion: '1',
    Signature: 'c2lnbmF0dXJlLW5vdC1jaGVja2VkLWJ5LXRoZS1jb25zdW1lcg==',
    SigningCertURL: 'https://sns.us-east-2.amazonaws.com/SimpleNotificationService-0000000000000000000000.pem',
    UnsubscribeURL: `https://sns.us-east-2.amazonaws.com/?Action=Unsubscribe&SubscriptionArn=${TOPIC}:00000000-1111-2222-3333-444444444444`,
  })
}
// Key order as the resolvers build them: { event, email, symbols } and { event, email, symbol }.
const plural = (email: string, symbols: string[]) => ({ event: 'initialRelevances', email, symbols })
const singular = (email: string, symbol: string) => ({ event: 'initialRelevance', email, symbol })
/** ISO time of minute `m` of ET date `d`. */
const at = (d: string, m: number) => new Date(etToUtcMs(d, m)).toISOString()

const msg = (id: string, body: string, sentTimestampMs: number | null = null): QueueMessage => ({ id, receiptHandle: `rh-${id}`, body, sentTimestampMs })

class FakeSource implements MessageSource {
  rounds: QueueMessage[][] = []
  deleted: string[] = []
  failDelete = 0
  async receive() { return this.rounds.shift() ?? [] }
  async delete(ms: QueueMessage[]) {
    const fail = Math.min(this.failDelete, ms.length)
    this.failDelete -= fail
    this.deleted.push(...ms.slice(fail).map(m => m.id))
    return fail
  }
}

function setup(startMs = etToUtcMs('2026-12-14', 9 * 60 + 10), maxSymbols?: number, fs = new MemFs()) {
  const source = new FakeSource()
  const logs: string[] = []
  let now = startMs
  const c = new WatchlistConsumer({ source, fs, out: OUT, stateDir: STATE, now: () => now, log: l => logs.push(l), maxSymbols })
  return { fs, source, logs, c, setNow: (ms: number) => { now = ms } }
}

const noLeak = (text: string, what: string) => { for (const s of LEAKS) assert.ok(!text.includes(s), `${what} contains "${s}": ${text}`) }

// ---------------------------------------------------------------------------------------------------------------
// D1: the real message format

test('real SNS envelope: initialRelevances with "XXX US" symbols, as published (original casing kept by the server)', () => {
  const body = sns(plural(ALICE, ['MU US', 'NVDA US', 'aapl us', ' AMD  US ', 'BRK.B US']), '2026-12-14T15:01:02.345Z')
  const p = parseMessageBody(body, 1)
  assert.deepEqual(p, { kind: 'symbols', tickers: ['MU', 'NVDA', 'AAPL', 'AMD', 'BRK.B'], skipped: 0, sentAtMs: Date.parse('2026-12-14T15:01:02.345Z') })
  noLeak(JSON.stringify(p), 'parse result')
})

test('real SNS envelope: the singular initialRelevance; a non-US and a junk symbol are skipped, not fatal', () => {
  assert.deepEqual(parseMessageBody(sns(singular(BOB, 'TSLA US'), '2026-12-14T15:00:00.000Z')),
    { kind: 'symbols', tickers: ['TSLA'], skipped: 0, sentAtMs: Date.parse('2026-12-14T15:00:00.000Z') })
  assert.deepEqual(parseMessageBody(sns(singular(BOB, 'VOD LN'), '2026-12-14T15:00:00.000Z')),
    { kind: 'symbols', tickers: [], skipped: 1, sentAtMs: Date.parse('2026-12-14T15:00:00.000Z') })
  const mixed = parseMessageBody(sns(plural(CAROL, ['XOM US', 'VOD LN', "'; DROP TABLE x; -- US", '../../etc US', 'ZZZZZZZZZZZZZZZ US']), '2026-12-14T15:00:00.000Z'))
  assert.deepEqual(mixed, { kind: 'symbols', tickers: ['XOM'], skipped: 4, sentAtMs: Date.parse('2026-12-14T15:00:00.000Z') })
})

test('duplicate delivery of the same SNS message (at-least-once): counted twice, added once, both deleted', async () => {
  const { c, source, fs } = setup()
  c.start()
  const body = sns(plural(ALICE, ['MU US', 'NVDA US']), at('2026-12-14', 9 * 60 + 20), 'dup-0000')
  source.rounds.push([msg('a', body)], [msg('b', body)])
  const r1 = await c.round()
  const writes = fs.writes.length
  const r2 = await c.round()
  assert.deepEqual([r1.added, r2.added, r2.messages, r2.wrote], [2, 0, 1, false])
  assert.equal(fs.writes.length, writes, 'a duplicate writes nothing')
  assert.deepEqual(source.deleted, ['a', 'b'])
  assert.deepEqual(readBlock(fs.readText(OUT)), ['MU', 'NVDA'])
})

// ---------------------------------------------------------------------------------------------------------------
// The union of every user's list

test('three users, several rounds, out of order: the block holds the sorted union once each and only grows', async () => {
  const { c, source, fs } = setup()
  fs.writeAtomic(OUT, '# hand-entered by the detector owner\nAMD\n')
  c.start()
  const d = '2026-12-14'
  source.rounds.push(
    [msg('1', sns(plural(ALICE, ['MU US', 'NVDA US']), at(d, 9 * 60 + 30))), msg('2', sns(singular(BOB, 'NVDA US'), at(d, 9 * 60 + 5)))],
    [msg('3', sns(plural(CAROL, ['XOM US', 'MU US', 'CVX US']), at(d, 9 * 60 + 2)))], // sent earlier than round 1's, delivered later
    [msg('4', sns(singular(ALICE, 'AAPL US'), at(d, 10 * 60))), msg('5', sns(plural(BOB, ['TSLA US', 'XOM US']), at(d, 9 * 60 + 45)))],
    [],
  )
  let previous: string[] = []
  for (let i = 0; i < 4; i++) {
    await c.round()
    const now = readBlock(fs.readText(OUT))
    assert.ok(previous.every(t => now.includes(t)), 'a symbol, once in, stays for the day')
    assert.deepEqual(now, [...now].sort(), 'sorted')
    assert.equal(new Set(now).size, now.length, 'once each')
    previous = now
  }
  assert.deepEqual(previous, ['AAPL', 'CVX', 'MU', 'NVDA', 'TSLA', 'XOM'])
  assert.ok(fs.readText(OUT)!.startsWith('# hand-entered by the detector owner\nAMD\n'), 'lines outside the block are kept')
  assert.equal(fs.readText(`${STATE}/2026-12-14.txt`), 'AAPL\nCVX\nMU\nNVDA\nTSLA\nXOM\n')
})

test("a user's first message after midnight ET starts the new day's list; yesterday's names do not carry over", async () => {
  const { c, source, fs, setNow } = setup(etToUtcMs('2026-12-14', 15 * 60))
  c.start()
  source.rounds.push([msg('1', sns(plural(ALICE, ['MU US']), at('2026-12-14', 15 * 60))), msg('2', sns(singular(BOB, 'XOM US'), at('2026-12-14', 15 * 60)))])
  await c.round()
  setNow(etToUtcMs('2026-12-15', 0) + 45_000)
  source.rounds.push([msg('3', sns(singular(CAROL, 'CVX US'), at('2026-12-15', 0)))])
  const r = await c.round()
  assert.equal(r.date, '2026-12-15')
  assert.deepEqual(readBlock(fs.readText(OUT)), ['CVX'])
  assert.match(fs.readText(OUT)!, /# 2026-12-15: union/)
})

// ---------------------------------------------------------------------------------------------------------------
// Seeding (the cutover-day gap)

test('seeding: lines put by hand in the day\'s state file are merged at start-up; junk lines are skipped and counted', async () => {
  const { c, source, fs, logs } = setup()
  fs.writeAtomic(`${STATE}/2026-12-14.txt`, '# seeded by Michael on the cutover day\nAAPL\nmsft us\nbad line here\n$$$\nAAPL\n')
  fs.writeAtomic(OUT, 'AMD\n')
  c.start()
  assert.deepEqual(c.symbols, ['AAPL', 'MSFT'])
  assert.deepEqual(readBlock(fs.readText(OUT)), ['AAPL', 'MSFT'])
  assert.ok(logs.some(l => /state file had 2 unreadable line\(s\)/.test(l)), logs.join('\n'))
  source.rounds.push([msg('1', sns(singular(ALICE, 'MU US'), at('2026-12-14', 9 * 60 + 30)))])
  await c.round()
  assert.deepEqual(readBlock(fs.readText(OUT)), ['AAPL', 'MSFT', 'MU'])
  assert.ok(fs.readText(OUT)!.startsWith('AMD\n'), 'a hand-entered line outside the block also stays (for good, not just the day)')
  assert.equal(fs.readText(`${STATE}/2026-12-14.txt`), 'AAPL\nMSFT\nMU\n', 'the state file is rewritten in canonical form')
})

// ---------------------------------------------------------------------------------------------------------------
// Midnight ET, DST days included

for (const [before, after] of [['2026-12-13', '2026-12-14'], ['2026-03-07', '2026-03-08'], ['2026-10-31', '2026-11-01']]) {
  test(`midnight ET ${before} -> ${after}: block and state empty, restart does not resurrect, 23:59 -> 00:01 is stale but deleted`, async () => {
    const fs = new MemFs()
    const day1 = setup(etToUtcMs(before, 23 * 60 + 50), undefined, fs)
    day1.c.start()
    day1.source.rounds.push([msg('1', sns(singular(ALICE, 'MU US'), at(before, 23 * 60 + 50)))])
    await day1.c.round()
    assert.deepEqual(readBlock(fs.readText(OUT)), ['MU'])
    // the running consumer crosses midnight: a message sent at 23:59 ET arrives at 00:01 ET
    day1.setNow(etToUtcMs(after, 1))
    day1.source.rounds.push([msg('2', sns(singular(BOB, 'XOM US'), at(before, 23 * 60 + 59)), etToUtcMs(before, 23 * 60 + 59))])
    const r = await day1.c.round()
    assert.deepEqual([r.date, r.stale, r.added], [after, 1, 0])
    assert.deepEqual(day1.source.deleted, ['1', '2'], 'the stale message is deleted too')
    assert.deepEqual(readBlock(fs.readText(OUT)), [])
    assert.equal(fs.readText(`${STATE}/${after}.txt`), '')
    // a restart after midnight (yesterday's state file still on disk) starts empty
    const restarted = setup(etToUtcMs(after, 5), undefined, fs)
    restarted.c.start()
    assert.deepEqual(restarted.c.symbols, [])
    assert.deepEqual(readBlock(fs.readText(OUT)), [])
    assert.equal(fs.readText(`${STATE}/${before}.txt`), 'MU\n', "yesterday's file stays on disk, unused")
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Malformed and odd messages: counted, never thrown, always deleted (the DLQ is for failed processing, not junk)

test('malformed and odd messages are counted, never throw, and every one is deleted so the queue drains', async () => {
  const { c, source, fs } = setup()
  c.start()
  const t = at('2026-12-14', 9 * 60 + 30)
  const env = (message: unknown) => JSON.stringify({ Type: 'Notification', MessageId: 'x', TopicArn: TOPIC, Message: message, Timestamp: t })
  const cases: [string, string, 'malformed' | 'ignored' | 'empty' | 'skipped'][] = [
    ['not-json', 'this is not json', 'malformed'],
    ['empty-body', '', 'malformed'],
    ['json-array', '[1,2,3]', 'malformed'],
    ['json-string', '"initialRelevances"', 'malformed'],
    ['json-null', 'null', 'malformed'],
    ['message-not-json', env('{not json'), 'malformed'],
    ['message-not-string', env({ event: 'initialRelevances' }), 'malformed'],
    ['message-array', env('[]'), 'malformed'],
    ['subscription-confirmation', JSON.stringify({ Type: 'SubscriptionConfirmation', MessageId: 'y', Token: 'tok', TopicArn: TOPIC, SubscribeURL: 'https://sns.example.test/confirm' }), 'ignored'],
    ['unsubscribe-confirmation', JSON.stringify({ Type: 'UnsubscribeConfirmation', MessageId: 'z' }), 'ignored'],
    ['unknown-event', sns({ event: 'logout', email: ALICE }, t), 'ignored'],
    ['symbols-not-array', sns({ event: 'initialRelevances', email: ALICE, symbols: 'MU US' }, t), 'malformed'],
    ['symbol-not-string', sns({ event: 'initialRelevance', email: ALICE, symbol: ['MU US'] }, t), 'malformed'],
    ['empty-list', sns(plural(ALICE, []), t), 'empty'],
    ['non-string-items', sns({ event: 'initialRelevances', email: ALICE, symbols: [7, null, { s: 'MU US' }, true] }, t), 'skipped'],
  ]
  source.rounds.push(cases.map(([id, body]) => msg(id, body)))
  const r = await c.round()
  const count = (k: string) => cases.filter(x => x[2] === k).length
  assert.deepEqual({ malformed: r.malformed, ignored: r.ignored, skipped: r.skippedSymbols, added: r.added },
    { malformed: count('malformed'), ignored: count('ignored'), skipped: 4, added: 0 })
  assert.deepEqual(source.deleted, cases.map(x => x[0]))
  assert.deepEqual(readBlock(fs.readText(OUT)), [])
})

// ---------------------------------------------------------------------------------------------------------------
// Delete only after both writes

test('a failed state-file write: nothing deleted, the output file is not touched (the queue redelivers)', async () => {
  const { c, source, fs } = setup()
  c.start()
  const outBefore = fs.readText(OUT)
  const write = fs.writeAtomic.bind(fs)
  fs.writeAtomic = (p: string, text: string) => { if (p.startsWith(STATE)) throw new Error('EACCES'); write(p, text) }
  source.rounds.push([msg('1', sns(singular(ALICE, 'MU US'), at('2026-12-14', 9 * 60 + 30)))])
  await assert.rejects(c.round(), /EACCES/)
  assert.deepEqual(source.deleted, [])
  assert.equal(fs.readText(OUT), outBefore)
  // redelivered after the fault is gone: applied once, then deleted
  fs.writeAtomic = write
  source.rounds.push([msg('1', sns(singular(ALICE, 'MU US'), at('2026-12-14', 9 * 60 + 30)))])
  const r = await c.round()
  assert.deepEqual([r.wrote, r.deleted], [true, 1])
  assert.deepEqual(readBlock(fs.readText(OUT)), ['MU'])
})

test('a partial DeleteMessageBatch failure is counted and logged; the redelivered message changes nothing', async () => {
  const { c, source, fs, logs } = setup()
  c.start()
  source.failDelete = 1
  const ten = Array.from({ length: 10 }, (_, i) => msg(`m${i}`, sns(singular(i % 2 ? ALICE : BOB, `T${i} US`), at('2026-12-14', 9 * 60 + 30))))
  source.rounds.push(ten, [])
  const r = await c.round()
  assert.deepEqual([r.messages, r.added, r.deleted, r.deleteFailed], [10, 10, 9, 1])
  assert.ok(logs.at(-1)!.includes('delete failed 1'))
  // the next long poll comes back empty: no write, no log line
  const writes = fs.writes.length
  const logged = logs.length
  const empty = await c.round()
  assert.deepEqual([empty.messages, empty.wrote], [0, false])
  assert.equal(fs.writes.length, writes)
  assert.equal(logs.length, logged)
  source.rounds.push([ten[0]])
  assert.equal((await c.round()).added, 0)
})

// ---------------------------------------------------------------------------------------------------------------
// D4: the daily cap

test(`cap: default ${DEFAULT_MAX_SYMBOLS}; names beyond it are dropped for the day, counted "capped", never written`, async () => {
  const { c, source, fs, logs } = setup()
  c.start()
  const syms = Array.from({ length: DEFAULT_MAX_SYMBOLS + 100 }, (_, i) => `Q${String(i).padStart(4, '0')} US`)
  source.rounds.push([msg('flood', sns(plural(ALICE, syms), at('2026-12-14', 9 * 60 + 30)))])
  const r = await c.round()
  assert.deepEqual([r.added, r.capped], [DEFAULT_MAX_SYMBOLS, 100])
  assert.equal(readBlock(fs.readText(OUT)).length, DEFAULT_MAX_SYMBOLS)
  assert.ok(!fs.readText(OUT)!.includes('Q1500'))
  assert.match(logs.at(-1)!, /capped 100/)
  assert.deepEqual(source.deleted, ['flood'])
})

test('cap: a restart rebuilds the same capped set; a known name still counts; --max-symbols 0 means no cap', async () => {
  const a = setup(undefined, 3)
  a.c.start()
  a.source.rounds.push([msg('1', sns(plural(ALICE, ['MU US', 'NVDA US', 'AAPL US', 'TSLA US', 'XOM US']), at('2026-12-14', 9 * 60 + 30)))])
  const r = await a.c.round()
  assert.deepEqual([r.added, r.capped], [3, 2])
  const kept = a.c.symbols
  assert.deepEqual(kept, ['AAPL', 'MU', 'NVDA'], 'first come, first kept')
  const b = setup(undefined, 3, a.fs)
  b.c.start()
  assert.deepEqual(b.c.symbols, kept)
  b.source.rounds.push([msg('2', sns(plural(BOB, ['MU US', 'CVX US']), at('2026-12-14', 9 * 60 + 40)))])
  const r2 = await b.c.round()
  assert.deepEqual([r2.added, r2.capped, r2.wrote], [0, 1, false])
  // a lower cap after a restart: the saved set is trimmed (in sorted order) and the excess counted
  const lower = setup(undefined, 2, a.fs)
  lower.c.start()
  assert.deepEqual(lower.c.symbols, ['AAPL', 'MU'])
  assert.equal(lower.c.totals.capped, 1)
  // no cap
  const free = setup(etToUtcMs('2026-12-15', 600), 0)
  free.c.start()
  free.source.rounds.push([msg('3', sns(plural(CAROL, Array.from({ length: 2000 }, (_, i) => `F${i} US`)), at('2026-12-15', 600)))])
  assert.deepEqual([(await free.c.round()).added, free.c.totals.capped], [2000, 0])
  for (const bad of [-1, 1.5, NaN]) assert.throws(() => setup(undefined, bad), RangeError)
})

// ---------------------------------------------------------------------------------------------------------------
// D5: the loop

const sqs = (type: string, status: number) => new SqsError(type, status)

test('loop: back-off grows (1 s * 2^n, jitter 0.5-1.5, cap 60 s), resets after a success', async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(backoffMs), [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000])
  const ac = new AbortController()
  const script: (Error | 'ok')[] = [sqs('ServiceUnavailable', 503), sqs('InternalError', 500), new TypeError('x'), 'ok', sqs('Throttling', 400), 'ok']
  const waits: number[] = []
  const errors: string[] = []
  const res = await runLoop({
    consumer: { async round() { const s = script.shift(); if (!s) { ac.abort(); return { wrote: false } } if (s === 'ok') return { wrote: true }; throw s } },
    signal: ac.signal, sleep: async (ms) => { waits.push(ms) }, random: () => 0.5, logError: l => errors.push(l),
  })
  assert.deepEqual(waits, [2000, 4000, 8000, 2000])
  assert.deepEqual(res, { exitCode: 0, wroteAny: true, rounds: 7, failures: 4 })
  assert.match(errors[0], /round failed \(SQS ServiceUnavailable \(HTTP 503\)\); retry in 2 s/)
  assert.match(errors[2], /round failed \(TypeError\)/, 'a non-SQS error is named by its class only')
  // jitter bounds
  const jitter: number[] = []
  for (const r of [0, 0.999]) {
    const ac2 = new AbortController()
    let n = 0
    await runLoop({ consumer: { async round() { if (n++) { ac2.abort(); return { wrote: false } } throw sqs('InternalError', 500) } }, signal: ac2.signal, sleep: async ms => { jitter.push(ms) }, random: () => r, logError: () => {} })
  }
  assert.ok(jitter[0] === 1000 && jitter[1] > 2990 && jitter[1] < 3000)
})

test('loop: a non-retryable SqsError (AccessDenied) stops with exit code 2; --once stops after one successful round', async () => {
  const errors: string[] = []
  let calls = 0
  const res = await runLoop({
    consumer: { async round() { calls++; throw sqs('AccessDenied', 403) } },
    signal: new AbortController().signal, sleep: async () => assert.fail('no wait before stopping'), logError: l => errors.push(l),
  })
  assert.deepEqual([res.exitCode, calls], [2, 1])
  assert.deepEqual(errors, ['[volume-watch] SQS AccessDenied (HTTP 403): stopping'])
  for (const t of ['QueueDoesNotExist', 'InvalidClientTokenId', 'SignatureDoesNotMatch']) assert.equal(sqs(t, 400).retryable, false, t)
  for (const [t, s] of [['NetworkError', 0], ['Timeout', 0], ['BadResponse', 200], ['RequestThrottled', 400], ['X', 429]] as const) assert.equal(sqs(t, s).retryable, true, t)
  // once: a failure is retried, the first success ends the loop
  let n = 0
  const once = await runLoop({
    consumer: { async round() { if (n++ === 0) throw sqs('InternalError', 500); return { wrote: true } } },
    signal: new AbortController().signal, once: true, sleep: async () => {}, random: () => 0.5, logError: () => {},
  })
  assert.deepEqual(once, { exitCode: 0, wroteAny: true, rounds: 2, failures: 1 })
})

test('loop: an abort during the back-off wait ends the loop at once with exit code 0', async () => {
  const ac = new AbortController()
  let calls = 0
  setTimeout(() => ac.abort(), 20)
  const t0 = Date.now()
  const res = await runLoop({
    consumer: { async round() { calls++; throw sqs('InternalError', 500) } },
    signal: ac.signal, random: () => 1.4, logError: () => {}, // default (abortable) sleep: would wait ~2.8 s
  })
  assert.ok(Date.now() - t0 < 1000, 'did not sit out the wait')
  assert.deepEqual([res.exitCode, calls], [0, 1])
  // an abort while a round is in flight: the error it causes is not counted as a failure
  const ac2 = new AbortController()
  const res2 = await runLoop({ consumer: { async round() { ac2.abort(); throw new Error('aborted') } }, signal: ac2.signal, logError: () => assert.fail('logged') })
  assert.deepEqual([res2.exitCode, res2.failures], [0, 0])
})

// ---------------------------------------------------------------------------------------------------------------
// Emails, the queue URL and keys never leak: a full day through the real SQS client, consumer and loop

test('a full day end to end (fake fetch, fake files, captured console): no email, queue URL or key anywhere', async () => {
  const fs = new MemFs()
  fs.writeAtomic(OUT, '# hand\nAMD\n')
  const d = '2026-12-14'
  let clock = etToUtcMs(d, 9 * 60 + 10)
  const scripted: (() => Response | Promise<Response>)[] = []
  const receive = (bodies: string[]) => () => Response.json({
    Messages: bodies.map((Body, i) => ({ MessageId: `mid-${clock}-${i}`, ReceiptHandle: `rh-${clock}-${i}-${ALICE}`, Body, Attributes: { SentTimestamp: String(clock) } })),
  })
  const awsError = (type: string, status: number) => () => new Response(JSON.stringify({ __type: `com.amazonaws.sqs#${type}`, message: `${type} for ${QUEUE_URL} as ${AKID} (${ALICE})` }), { status })
  const okDelete = () => Response.json({ Successful: [{ Id: 'm0' }], Failed: [] })
  scripted.push(
    receive([sns(plural(ALICE, ['MU US', 'NVDA US']), at(d, 9 * 60 + 11)), sns(singular(BOB, 'XOM US'), at(d, 9 * 60 + 12)), 'garbage', sns({ event: 'logout', email: CAROL }, at(d, 9 * 60 + 12))]),
    okDelete,
    awsError('InternalError', 500),
    () => { throw new TypeError(`fetch failed: ${QUEUE_URL} ${ALICE}`) },
    receive([sns(plural(CAROL, ['NVDA US', 'VOD LN', 'CVX US']), at(d, 10 * 60))]),
    () => Response.json({ Successful: [], Failed: [{ Id: 'm0', SenderFault: false, Code: 'InternalError', Message: `receipt for ${BOB}` }] }),
    () => new Response(`<html>${QUEUE_URL}</html>`, { status: 200 }), // a bad (non-JSON) answer
    receive([sns(singular(CAROL, 'CVX US'), at(d, 10 * 60 + 1))]),
    okDelete,
    awsError('AccessDenied', 403),
  )
  const fetchImpl = (async () => { clock += 60_000; const next = scripted.shift(); if (!next) throw new Error('script ran out'); return next() }) as unknown as typeof fetch
  const source = sqsSource({ queueUrl: QUEUE_URL, creds: () => ({ accessKeyId: AKID, secretAccessKey: SECRET }), fetchImpl, now: () => new Date(clock) })

  const lines: string[] = []
  const keep = { log: console.log, error: console.error, warn: console.warn }
  console.log = console.error = console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')) }
  let res
  let consumer: WatchlistConsumer
  try {
    consumer = new WatchlistConsumer({ source, fs, out: OUT, stateDir: STATE, now: () => clock }) // default log: console
    consumer.start()
    res = await runLoop({ consumer, signal: new AbortController().signal, sleep: async () => {}, random: () => 0.5 }) // default logError: console
  } finally { Object.assign(console, keep) }
  assert.equal(res.exitCode, 2, 'AccessDenied stops')
  assert.equal(scripted.length, 0, 'the whole script ran')
  assert.deepEqual(consumer!.symbols, ['CVX', 'MU', 'NVDA', 'XOM'])
  assert.ok(lines.some(l => /SQS AccessDenied \(HTTP 403\): stopping/.test(l)))
  assert.ok(lines.some(l => /round failed \(SQS NetworkError\)/.test(l)))
  assert.ok(lines.some(l => /round failed \(SQS BadResponse \(HTTP 200\)\)/.test(l)))
  assert.ok(lines.some(l => /delete failed 1/.test(l)))
  for (const l of lines) noLeak(l, 'log line')
  for (const [path, buf] of fs.files) { noLeak(path, 'file name'); noLeak(buf.toString(), `file ${path}`) }
  // the errors the client throws, one by one
  for (const reply of [awsError('QueueDoesNotExist', 400), awsError('InternalError', 500), () => { throw new TypeError(`${QUEUE_URL} ${ALICE}`) }]) {
    const one = sqsSource({ queueUrl: QUEUE_URL, creds: () => ({ accessKeyId: AKID, secretAccessKey: SECRET }), fetchImpl: (async () => reply()) as unknown as typeof fetch })
    const err = await one.receive().catch(e => e)
    assert.ok(err instanceof SqsError)
    noLeak(`${err.message} ${err.stack} ${JSON.stringify(err)}`, 'thrown error')
  }
})

// ---------------------------------------------------------------------------------------------------------------
// CLI configuration (no network: every case fails before a request)

test('queue URL: only https://sqs.<region>.amazonaws.com/<account>/<name>; errors never echo it', () => {
  assert.equal(queueRegion(QUEUE_URL), 'us-east-2')
  for (const bad of [
    'http://sqs.us-east-2.amazonaws.com/111111111111/q', 'https://sqs.us-east-2.amazonaws.com.evil.example.test/111111111111/q',
    'https://sqs.us-east-2.amazonaws.com/', 'https://sqs.us-east-2.amazonaws.com/111111111111/q/extra', 'https://sqs.us-east-2.amazonaws.com/abc/q',
    'https://sqs.us-east-2.amazonaws.com/111111111111/q?x=1', 'https://user@sqs.us-east-2.amazonaws.com/111111111111/q',
    'https://sqs.us-east-2.amazonaws.com:8443/111111111111/q', 'not a url',
  ]) {
    try { queueRegion(bad); assert.fail(`accepted ${bad}`) } catch (e) { assert.ok(!(e as Error).message.includes('111111111111') && !(e as Error).message.includes('evil'), (e as Error).message) }
  }
})

test('CLI: --source sqs needs VOLUME_WATCHLIST_QUEUE_URL; a bad URL or --max-symbols exits 2 without echoing values', () => {
  const cli = fileURLToPath(new URL('../watchlist-consumer.ts', import.meta.url))
  const tmp = mkdtempSync(join(tmpdir(), 'volume-watch-cli-'))
  try {
    const base: Record<string, string> = {
      PATH: process.env.PATH ?? '', HOME: tmp, AWS_SHARED_CREDENTIALS_FILE: join(tmp, 'none'),
    }
    const run = (args: string[], env: Record<string, string>) => spawnSync(process.execPath, ['--import', 'tsx', cli, ...args, '--out', join(tmp, 'out.txt'), '--state-dir', join(tmp, 'state')],
      { env: { ...base, ...env }, encoding: 'utf8', timeout: 30_000 })
    const noUrl = run(['--source', 'sqs'], {})
    assert.equal(noUrl.status, 2)
    assert.match(noUrl.stderr, /VOLUME_WATCHLIST_QUEUE_URL is not set/)
    const keys = { AWS_ACCESS_KEY_ID: AKID, AWS_SECRET_ACCESS_KEY: SECRET }
    const badUrl = run(['--source', 'sqs'], { ...keys, VOLUME_WATCHLIST_QUEUE_URL: `https://sqs.us-east-2.amazonaws.com/${ACCOUNT}/q/${ALICE}` })
    assert.equal(badUrl.status, 2)
    assert.match(badUrl.stderr, /must be https:\/\/sqs\.<region>\.amazonaws\.com\/<account>\/<queue name>/)
    const noCreds = run(['--source', 'sqs'], { VOLUME_WATCHLIST_QUEUE_URL: QUEUE_URL })
    assert.equal(noCreds.status, 2)
    assert.match(noCreds.stderr, /profile "jcnews-volume-watchlist" not found|credentials file is not readable/)
    const badCap = run(['--source', 'sqs', '--max-symbols', '1.5'], { ...keys, VOLUME_WATCHLIST_QUEUE_URL: QUEUE_URL })
    assert.equal(badCap.status, 2)
    assert.match(badCap.stderr, /--max-symbols must be a whole number/)
    for (const r of [noUrl, badUrl, noCreds, badCap]) noLeak(r.stdout + r.stderr, 'CLI output')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

test('the managed block markers are unchanged (the detector owner was told about them)', () => {
  assert.equal(BLOCK_START, '# >>> jcnews-volume watchlist (managed by amplify/scripts/volume/watchlist; do not edit between the markers)')
  assert.equal(BLOCK_END, '# <<< jcnews-volume watchlist')
})
