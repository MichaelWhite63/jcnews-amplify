import { test } from 'node:test'
import assert from 'node:assert/strict'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import { WatchlistConsumer } from '../watchlist/consumer'
import { BLOCK_END, BLOCK_START, readBlock, renderWithBlock } from '../watchlist/managedBlock'
import { bareUsTicker, parseMessageBody } from '../watchlist/messages'
import { filesSource, queueRegion, sqsSource, SqsError, type MessageSource, type QueueMessage } from '../watchlist/sqs'
import { MemFs } from './publisherFakes'

// Made-up people and data only.
const EMAIL = 'test.user@example.invalid'
const EMAIL2 = 'other.person@example.invalid'
const raw = (o: object) => JSON.stringify(o)
const envelope = (inner: object, ts = '2026-12-11T15:00:00.000Z') => raw({
  Type: 'Notification', MessageId: '00000000-0000-0000-0000-000000000001',
  TopicArn: 'arn:aws:sns:us-east-1:111111111111:sendTickerFromApolloServerToAmplify',
  Message: JSON.stringify(inner), Timestamp: ts, SignatureVersion: '1',
})

test('bareUsTicker: "AAPL US" -> "AAPL"; other exchanges and odd symbols are skipped', () => {
  assert.equal(bareUsTicker('AAPL US'), 'AAPL')
  assert.equal(bareUsTicker(' brk.b  us '), 'BRK.B')
  assert.equal(bareUsTicker('BF-B US'), 'BF-B')
  for (const bad of ['VOD LN', 'AAPL', 'AA PL US', 'A,B US', 'BF/B US', '$X US', 'ABCDEFGHIJKL US', '', null, 7]) assert.equal(bareUsTicker(bad), null, String(bad))
})

test('parseMessageBody: envelope and raw, both events; unknown events ignored; malformed counted', () => {
  assert.deepEqual(parseMessageBody(envelope({ event: 'initialRelevances', email: EMAIL, symbols: ['AAPL US', 'TSLA US', 'VOD LN'] })),
    { kind: 'symbols', tickers: ['AAPL', 'TSLA'], skipped: 1, sentAtMs: Date.parse('2026-12-11T15:00:00Z') })
  assert.deepEqual(parseMessageBody(raw({ event: 'initialRelevance', email: EMAIL, symbol: 'nvda us' }), 123),
    { kind: 'symbols', tickers: ['NVDA'], skipped: 0, sentAtMs: 123 })
  assert.deepEqual(parseMessageBody(raw({ event: 'somethingElse', email: EMAIL })), { kind: 'ignored' })
  assert.deepEqual(parseMessageBody(raw({ Type: 'SubscriptionConfirmation', SubscribeURL: 'https://example.invalid' })), { kind: 'ignored' })
  for (const bad of ['', 'not json', '[1]', raw({ Type: 'Notification', Message: '{bad' }), raw({ Type: 'Notification', Message: 5 }),
    raw({ event: 'initialRelevances', symbols: 'AAPL US' }), raw({ event: 'initialRelevance', symbol: ['AAPL US'] })]) {
    assert.deepEqual(parseMessageBody(bad), { kind: 'malformed' }, bad)
  }
  const parsed = JSON.stringify(parseMessageBody(envelope({ event: 'initialRelevance', email: EMAIL, symbol: 'AAPL US' })))
  assert.ok(!parsed.includes(EMAIL), 'the email never leaves the parser')
})

test('managed block: hand-entered lines and comments around it are kept; re-render is stable', () => {
  const hand = '# one ticker per line (bare symbol)\nAMD\n# my notes\nXOM\n'
  const first = renderWithBlock(hand, ['TSLA', 'AAPL'], '2026-12-11')
  assert.ok(first.startsWith(hand), 'existing lines untouched')
  assert.deepEqual(readBlock(first), ['AAPL', 'TSLA'])
  const withTail = first + 'MSFT\n'
  const second = renderWithBlock(withTail, ['AAPL', 'TSLA', 'NVDA'], '2026-12-11')
  assert.ok(second.startsWith(hand) && second.endsWith(`${BLOCK_END}\nMSFT\n`))
  assert.deepEqual(readBlock(second), ['AAPL', 'NVDA', 'TSLA'])
  assert.equal(renderWithBlock(second, ['NVDA', 'TSLA', 'AAPL'], '2026-12-11'), second)
  assert.equal(second.split('\n').filter(l => l === BLOCK_START).length, 1)
  assert.equal(renderWithBlock(null, [], '2026-12-11'), `${BLOCK_START}\n# 2026-12-11: union of today's watchlists (symbols only)\n${BLOCK_END}\n`)
})

class FakeSource implements MessageSource {
  rounds: QueueMessage[][] = []
  deleted: string[] = []
  async receive() { return this.rounds.shift() ?? [] }
  async delete(ms: QueueMessage[]) { this.deleted.push(...ms.map(m => m.id)); return 0 }
}
const msg = (id: string, body: string, sentTimestampMs: number | null = null): QueueMessage => ({ id, receiptHandle: `rh-${id}`, body, sentTimestampMs })

function consumerSetup(startMs = etToUtcMs('2026-12-11', 600)) {
  const fs = new MemFs()
  const source = new FakeSource()
  const logs: string[] = []
  let now = startMs
  const c = new WatchlistConsumer({ source, fs, out: '/repo/local-dev/volume/watchlist/extra_symbols.txt', stateDir: '/repo/state', now: () => now, log: l => logs.push(l) })
  return { fs, source, logs, c, setNow: (ms: number) => { now = ms } }
}

test('consumer: union of the day, deduped; state file and managed block written; messages deleted after the write', async () => {
  const { fs, source, logs, c } = consumerSetup()
  fs.writeAtomic('/repo/local-dev/volume/watchlist/extra_symbols.txt', '# hand\nAMD\n')
  c.start()
  source.rounds.push([
    msg('1', envelope({ event: 'initialRelevances', email: EMAIL, symbols: ['AAPL US', 'TSLA US'] })),
    msg('2', raw({ event: 'initialRelevance', email: EMAIL2, symbol: 'AAPL US' })),
    msg('3', raw({ event: 'initialRelevance', email: EMAIL2, symbol: 'VOD LN' })),
    msg('4', 'garbage'),
    msg('5', raw({ event: 'logout', email: EMAIL })),
  ])
  const r = await c.round()
  assert.deepEqual({ added: r.added, skipped: r.skippedSymbols, malformed: r.malformed, ignored: r.ignored, deleted: r.deleted },
    { added: 2, skipped: 1, malformed: 1, ignored: 1, deleted: 5 })
  assert.deepEqual(c.symbols, ['AAPL', 'TSLA'])
  assert.deepEqual(source.deleted, ['1', '2', '3', '4', '5'])
  const out = fs.readText('/repo/local-dev/volume/watchlist/extra_symbols.txt')!
  assert.ok(out.startsWith('# hand\nAMD\n'))
  assert.deepEqual(readBlock(out), ['AAPL', 'TSLA'])
  assert.equal(fs.readText('/repo/state/2026-12-11.txt'), 'AAPL\nTSLA\n')
  // a repeat changes nothing on disk
  const writes = fs.writes.length
  source.rounds.push([msg('6', raw({ event: 'initialRelevance', email: EMAIL, symbol: 'TSLA US' }))])
  assert.equal((await c.round()).wrote, false)
  assert.equal(fs.writes.length, writes)
  // no email (or message body) in any log line or file
  for (const text of [...logs, ...[...fs.files.values()].map(b => b.toString())]) {
    assert.ok(!text.includes(EMAIL) && !text.includes(EMAIL2) && !text.includes('initialRelevance'), text)
  }
})

test('consumer: nothing is deleted when the file write fails (the queue redelivers)', async () => {
  const { fs, source, c } = consumerSetup()
  c.start()
  fs.writeAtomic = () => { throw new Error('disk full') }
  source.rounds.push([msg('1', raw({ event: 'initialRelevance', email: EMAIL, symbol: 'AAPL US' }))])
  await assert.rejects(c.round(), /disk full/)
  assert.deepEqual(source.deleted, [])
})

test('consumer: restart rebuilds the day set from the state file; midnight ET starts a new set; old messages are stale', async () => {
  const a = consumerSetup()
  a.c.start()
  a.source.rounds.push([msg('1', raw({ event: 'initialRelevance', email: EMAIL, symbol: 'AAPL US' }))])
  await a.c.round()
  // restart: same files, new process
  const b = new WatchlistConsumer({ source: a.source, fs: a.fs, out: '/repo/local-dev/volume/watchlist/extra_symbols.txt', stateDir: '/repo/state', now: () => etToUtcMs('2026-12-11', 700), log: () => {} })
  b.start()
  assert.deepEqual(b.symbols, ['AAPL'])
  a.source.rounds.push([msg('2', raw({ event: 'initialRelevance', email: EMAIL, symbol: 'TSLA US' }))])
  await b.round()
  assert.deepEqual(b.symbols, ['AAPL', 'TSLA'])
  // midnight ET
  let now = etToUtcMs('2026-12-12', 0) + 30_000
  const c = new WatchlistConsumer({ source: a.source, fs: a.fs, out: '/repo/local-dev/volume/watchlist/extra_symbols.txt', stateDir: '/repo/state', now: () => now, log: () => {} })
  c.start()
  assert.equal(c.currentDate, '2026-12-12')
  assert.deepEqual(c.symbols, [])
  assert.deepEqual(readBlock(a.fs.readText('/repo/local-dev/volume/watchlist/extra_symbols.txt')), [], 'the block empties for the new day')
  a.source.rounds.push([
    msg('3', envelope({ event: 'initialRelevance', email: EMAIL, symbol: 'OLD US' }, '2026-12-12T04:59:00.000Z')), // 23:59 ET on the 11th
    msg('4', raw({ event: 'initialRelevance', email: EMAIL, symbol: 'NEW US' }), now),
  ])
  const r = await c.round()
  assert.equal(r.stale, 1)
  assert.deepEqual(c.symbols, ['NEW'])
  assert.deepEqual(a.source.deleted.slice(-2), ['3', '4'], 'stale messages are deleted too')
  // the running consumer rolls over by itself
  now = etToUtcMs('2026-12-13', 1)
  a.source.rounds.push([])
  await c.round()
  assert.equal(c.currentDate, '2026-12-13')
  assert.deepEqual(c.symbols, [])
  assert.equal(a.fs.readText('/repo/state/2026-12-12.txt'), 'NEW\n', 'yesterday stays on disk')
})

test('files source: every file is one message, read once', async () => {
  const s = filesSource(() => [{ name: 'a.json', body: '{}' }, { name: 'b.json', body: '[]' }])
  assert.equal((await s.receive()).length, 2)
  assert.equal((await s.receive()).length, 0)
})

test('SQS client: JSON protocol, SigV4 for sqs in the queue region, long poll; delete batch; errors by type only', async () => {
  assert.throws(() => queueRegion('http://sqs.us-east-1.amazonaws.com/111111111111/q'), /https/)
  assert.throws(() => queueRegion('https://example.invalid/q'), /sqs\.<region>/)
  const url = 'https://sqs.us-east-1.amazonaws.com/111111111111/jcnews-volume-watchlist-sandbox'
  const calls: { url: string; init: RequestInit }[] = []
  let reply: { status: number; body: unknown } = { status: 200, body: { Messages: [{ MessageId: 'm1', ReceiptHandle: 'rh1', Body: 'x', Attributes: { SentTimestamp: '1765465200000' } }] } }
  const fake = (async (u: string, init: RequestInit) => { calls.push({ url: u, init }); return new Response(JSON.stringify(reply.body), { status: reply.status }) }) as unknown as typeof fetch
  const sqs = sqsSource({ queueUrl: url, creds: () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fake' }), fetchImpl: fake, now: () => new Date('2026-12-11T15:00:00Z') })
  const got = await sqs.receive()
  assert.deepEqual(got, [{ id: 'm1', receiptHandle: 'rh1', body: 'x', sentTimestampMs: 1765465200000 }])
  const h = calls[0].init.headers as Record<string, string>
  assert.equal(calls[0].url, 'https://sqs.us-east-1.amazonaws.com/')
  assert.equal(h['x-amz-target'], 'AmazonSQS.ReceiveMessage')
  assert.equal(h['content-type'], 'application/x-amz-json-1.0')
  assert.match(h.authorization, /Credential=AKIDEXAMPLE\/20261211\/us-east-1\/sqs\/aws4_request, SignedHeaders=host;x-amz-date;x-amz-target,/)
  const body = JSON.parse(String(calls[0].init.body))
  assert.deepEqual(body, { QueueUrl: url, MaxNumberOfMessages: 10, WaitTimeSeconds: 20, MessageSystemAttributeNames: ['SentTimestamp'] })
  reply = { status: 200, body: { Successful: [{ Id: 'm0' }], Failed: [] } }
  assert.equal(await sqs.delete(got), 0)
  assert.deepEqual(JSON.parse(String(calls[1].init.body)).Entries, [{ Id: 'm0', ReceiptHandle: 'rh1' }])
  reply = { status: 400, body: { __type: 'com.amazonaws.sqs#QueueDoesNotExist', message: `The queue ${url} does not exist` } }
  const err = await sqs.receive().catch(e => e)
  assert.ok(err instanceof SqsError && err.type === 'QueueDoesNotExist' && !err.retryable)
  assert.ok(!err.message.includes('111111111111') && !err.message.includes('jcnews-volume'), 'no queue URL in the error')
  reply = { status: 503, body: {} }
  assert.equal((await sqs.receive().catch(e => e)).retryable, true)
})
