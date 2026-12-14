// The AppSync watchlist source (read-only getTickersOfInterest poll). No network: fetch and credentials are injected,
// except one test that runs a fake AppSync + Cognito on 127.0.0.1 with real files in a temporary folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigError } from '../publisher/credentials'
import { nodeFs } from '../publisher/nodeFs'
import {
  abortableSleep, AppsyncPollError, appsyncSource, BACKOFF_MAX_MS, guestCredentials, targetFromOutputs, TICKERS_QUERY,
  tickersRequestBody, type AppsyncTarget,
} from '../watchlist/appsyncSource'
import { WatchlistConsumer } from '../watchlist/consumer'
import { BLOCK_START, readBlock } from '../watchlist/managedBlock'
import { MemFs } from './publisherFakes'

// Made-up values only.
const EMAIL = 'test.customer@example.test'
const URL_ = 'https://abcdefghijklmnopqrstuvwxyz.appsync-api.us-east-2.amazonaws.com/graphql'
const POOL = 'us-east-2:00000000-1111-2222-3333-444444444444'
const IDENTITY = 'us-east-2:99999999-8888-7777-6666-555555555555'
const AKID = 'ASIATESTACCESSKEY000'
const SECRET = 'testSecretKey/abcdefghijklmnopqrstuvwxyz0123'
const TOKEN = 'testSessionToken+abcdefghijklmnopqrstuvwxyz=='
const OUTPUTS = { auth: { aws_region: 'us-east-2', identity_pool_id: POOL }, data: { url: URL_, aws_region: 'us-east-2' } }
const TARGET: AppsyncTarget = targetFromOutputs(OUTPUTS)
const SECRETS = [EMAIL, 'example.test', 'abcdefghijklmnopqrstuvwxyz.appsync', POOL, IDENTITY, AKID, SECRET, TOKEN]

const noSecrets = (text: string, what: string) => { for (const s of SECRETS) assert.ok(!text.includes(s), `${what} contains a secret value`) }

interface Call { url: string; headers: Record<string, string>; body: string }

/** A fake fetch: Cognito (GetId, GetCredentialsForIdentity) and AppSync answered from scripted functions. */
function fakeAws(answer: (call: Call, n: number) => Response | Promise<Response>, credsExpiry = () => Math.floor(Date.now() / 1000) + 3600) {
  const calls: Call[] = []
  let appsync = 0
  const fetchImpl = (async (input: any, init: any) => {
    const call: Call = { url: String(input), headers: { ...(init?.headers ?? {}) }, body: String(init?.body ?? '') }
    calls.push(call)
    const target = call.headers['x-amz-target']
    if (target === 'AWSCognitoIdentityService.GetId') return Response.json({ IdentityId: IDENTITY })
    if (target === 'AWSCognitoIdentityService.GetCredentialsForIdentity') {
      return Response.json({ IdentityId: IDENTITY, Credentials: { AccessKeyId: AKID, SecretKey: SECRET, SessionToken: TOKEN, Expiration: credsExpiry() } })
    }
    return answer(call, ++appsync)
  }) as typeof fetch
  return { calls, fetchImpl, appsyncCalls: () => calls.filter(c => c.url === URL_) }
}

const ok = (list: unknown) => Response.json({ data: { getTickersOfInterest: list } })

/** Captures console output during fn (the source's own log lines go to `log`). */
async function captureConsole<T>(fn: () => Promise<T>): Promise<{ out: string; value: T }> {
  const lines: string[] = []
  const keep = { log: console.log, error: console.error, warn: console.warn }
  console.log = console.error = console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')) }
  try { return { value: await fn(), out: lines.join('\n') } } finally { Object.assign(console, keep) }
}

const noWait = async () => {}

test('outputs: https AppSync URL required; loopback only with the test option; errors name keys, never values', () => {
  assert.equal(TARGET.url, URL_)
  assert.equal(TARGET.cognitoEndpoint, 'https://cognito-identity.us-east-2.amazonaws.com/')
  const local = { ...OUTPUTS, data: { url: 'http://127.0.0.1:9911/graphql', aws_region: 'us-east-2' } }
  assert.throws(() => targetFromOutputs(local), ConfigError, 'no loopback without the test option')
  assert.equal(targetFromOutputs(local, true).cognitoEndpoint, 'http://127.0.0.1:9911/')
  for (const bad of [
    { ...OUTPUTS, data: { url: 'https://evil.example.test/graphql' } },
    { ...OUTPUTS, data: { url: 'http://abc.appsync-api.us-east-2.amazonaws.com/graphql' } },
    { ...OUTPUTS, auth: { aws_region: 'us-east-2' } },
    { ...OUTPUTS, auth: { aws_region: 'us-east-2', identity_pool_id: 'eu-west-1:x' } },
    {},
  ]) {
    try { targetFromOutputs(bad, false); assert.fail('accepted') } catch (e) {
      assert.ok(e instanceof ConfigError)
      noSecrets(e.message, 'config error')
      assert.ok(!e.message.includes('evil'))
    }
  }
  // The test option never lets a non-loopback http URL through.
  assert.throws(() => targetFromOutputs({ ...OUTPUTS, data: { url: 'http://10.0.0.1/graphql' } }, true), ConfigError)
})

test('read-only: the only document is the getTickersOfInterest query; the request is SigV4-signed for appsync', async () => {
  assert.match(TICKERS_QUERY, /^query GetTickersOfInterest\(\$email: String!\) \{ getTickersOfInterest\(email: \$email\) \}$/)
  assert.doesNotMatch(TICKERS_QUERY, /mutation|subscription/i)
  assert.deepEqual(JSON.parse(tickersRequestBody(EMAIL)), { query: TICKERS_QUERY, variables: { email: EMAIL } })

  const aws = fakeAws(() => ok(['MU US']))
  const now = Date.parse('2026-12-14T14:00:00Z')
  const src = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws.fetchImpl, now: () => now, sleep: noWait, log: () => {} })
  for (let i = 0; i < 3; i++) await src.receive()
  const cognito = aws.calls.filter(c => c.url !== URL_)
  assert.deepEqual(cognito.map(c => [c.url, c.headers['x-amz-target']]), [
    ['https://cognito-identity.us-east-2.amazonaws.com/', 'AWSCognitoIdentityService.GetId'],
    ['https://cognito-identity.us-east-2.amazonaws.com/', 'AWSCognitoIdentityService.GetCredentialsForIdentity'],
  ], 'one identity and one set of credentials for three polls')
  assert.deepEqual(JSON.parse(cognito[0].body), { IdentityPoolId: POOL })
  assert.ok(!('authorization' in cognito[0].headers), 'guest identity calls are unsigned')
  const q = aws.appsyncCalls()
  assert.equal(q.length, 3)
  for (const c of q) {
    const body = JSON.parse(c.body)
    assert.deepEqual(Object.keys(body).sort(), ['query', 'variables'])
    assert.equal(body.query, TICKERS_QUERY, 'nothing but the read-only query is ever sent')
    assert.deepEqual(body.variables, { email: EMAIL })
    assert.equal(c.headers['content-type'], 'application/json')
    assert.equal(c.headers['x-amz-date'], '20261214T140000Z')
    assert.equal(c.headers['x-amz-security-token'], TOKEN)
    assert.match(c.headers.authorization,
      new RegExp(`^AWS4-HMAC-SHA256 Credential=${AKID}/20261214/us-east-2/appsync/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$`))
  }
})

test('the signature matches aws4fetch (the signer guest-auth-check.mjs uses)', async () => {
  const { AwsClient } = await import('aws4fetch')
  const aws = fakeAws(() => ok([]))
  const now = Date.parse('2026-12-14T14:00:00Z')
  const src = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws.fetchImpl, now: () => now, sleep: noWait, log: () => {} })
  await src.receive()
  const mine = aws.appsyncCalls()[0]
  const client = new AwsClient({ accessKeyId: AKID, secretAccessKey: SECRET, sessionToken: TOKEN, service: 'appsync', region: 'us-east-2' })
  const ref = await client.sign(URL_, {
    method: 'POST', body: mine.body,
    headers: { 'content-type': 'application/json', 'x-amz-date': '20261214T140000Z' },
    aws: { datetime: '20261214T140000Z', signQuery: false, allHeaders: false },
  } as any)
  const sig = (h: string) => /Signature=([0-9a-f]{64})/.exec(h)![1]
  const refAuth = ref.headers.get('authorization')!
  assert.match(refAuth, /SignedHeaders=host;x-amz-date;x-amz-security-token,/)
  assert.equal(sig(mine.headers.authorization), sig(refAuth))
})

test('symbols: "MU US" style values kept as bare tickers, others counted as skipped; union across polls', async () => {
  const lists = [['MU US', 'ASML US', 'VOD LN', 'nvda us'], ['MU US', 'GS US', '7203 JP'], [], ['ASML US']]
  const aws = fakeAws((_c, n) => ok(lists[n - 1] ?? []))
  const fs = new MemFs()
  const now = Date.parse('2026-12-14T14:00:00Z')
  const logs: string[] = []
  const src = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws.fetchImpl, now: () => now, sleep: noWait, log: l => logs.push(l) })
  const c = new WatchlistConsumer({ source: src, fs, out: '/w/extra_symbols.txt', stateDir: '/w/state', now: () => now, log: l => logs.push(l) })
  fs.writeAtomic('/w/extra_symbols.txt', '# hand comment\nXOM\n')
  c.start()
  const r1 = await c.round()
  assert.deepEqual([r1.added, r1.skippedSymbols, r1.wrote], [3, 1, true])
  assert.equal(src.stats.returned, 4)
  const r2 = await c.round()
  assert.deepEqual([r2.added, r2.skippedSymbols, r2.wrote], [1, 1, true])
  const r3 = await c.round()
  assert.deepEqual([r3.messages, r3.wrote], [0, false], 'an empty answer changes nothing')
  assert.equal(src.stats.outcome, 'empty')
  const r4 = await c.round()
  assert.deepEqual([r4.added, r4.wrote], [0, false], 'a shrinking answer removes nothing today')
  const file = fs.readText('/w/extra_symbols.txt')!
  assert.ok(file.startsWith('# hand comment\nXOM\n'), 'hand-entered lines kept')
  assert.deepEqual(readBlock(file), ['ASML', 'GS', 'MU', 'NVDA'])
  assert.equal(fs.readText('/w/state/2026-12-14.txt'), 'ASML\nGS\nMU\nNVDA\n')
  for (const [p, b] of fs.files) noSecrets(b.toString('utf8'), p)
  noSecrets(logs.join('\n'), 'logs')
  assert.ok(logs.some(l => /\+3 symbol\(s\) \(3 today\)/.test(l)))
})

test('failures: no message, error type or status only, back-off doubling up to 2 minutes, recovery resets it', async () => {
  const script: (() => Response | Promise<Response>)[] = [
    () => new Response(`{"errors":[{"message":"denied for ${EMAIL}"}]}`, { status: 403 }),
    () => Response.json({ errors: [{ errorType: 'Unauthorized', message: `Not Authorized to access getTickersOfInterest for ${EMAIL} at ${URL_}` }] }),
    () => { throw new TypeError(`fetch failed: ${URL_}`) },
    () => Response.json({ errors: [{ errorType: `weird ${EMAIL}`, message: 'x' }] }),
    () => ok(['MU US']),
    () => ok(['MU US']),
  ]
  const aws = fakeAws((_c, n) => script[n - 1]())
  const waits: number[] = []
  const logs: string[] = []
  const src = appsyncSource({
    target: TARGET, email: EMAIL, intervalMs: 15_000, fetchImpl: aws.fetchImpl, sleep: async ms => { waits.push(ms) }, log: l => logs.push(l),
  })
  const outcomes: string[] = []
  const { out } = await captureConsole(async () => {
    for (let i = 0; i < 6; i++) {
      const m = await src.receive()
      outcomes.push(`${m.length}:${src.stats.outcome}:${src.stats.failure}`)
    }
  })
  assert.deepEqual(outcomes, ['0:error:HTTP 403', '0:error:guest-refused', '0:error:network', '0:error:GraphQLError', '1:ok:null', '1:ok:null'])
  assert.deepEqual(waits, [30_000, 60_000, 120_000, BACKOFF_MAX_MS, 15_000], 'first poll at once; back-off 2x per failure, capped at 2 min; normal after recovery')
  assert.ok(logs.some(l => l.includes('getTickersOfInterest failed (HTTP 403)')))
  assert.ok(logs.some(l => l.includes('recovered after 4 failure(s)')))
  noSecrets(logs.join('\n') + out, 'failure logs')
  assert.ok(!logs.join('\n').includes('denied'), 'no response text is logged')

  // Default 60 s interval: back-off 120 s at once (the cap).
  const aws2 = fakeAws(() => new Response('', { status: 500 }))
  const waits2: number[] = []
  const src2 = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws2.fetchImpl, sleep: async ms => { waits2.push(ms) }, log: () => {} })
  for (let i = 0; i < 3; i++) await src2.receive()
  assert.deepEqual(waits2, [120_000, 120_000])
})

test('guest refused (the valkey-query fix deployed): a clear message, no response text; other Lambda errors unchanged', async () => {
  const script: (() => Response)[] = [
    // what AppSync returns when the Lambda throws Error('Unauthorized')
    () => Response.json({ data: { getTickersOfInterest: null }, errors: [{ path: ['getTickersOfInterest'], data: null, errorType: 'Lambda:Unhandled', errorInfo: null, locations: [{ line: 1, column: 46 }], message: 'Unauthorized' }] }),
    () => Response.json({ data: { getTickersOfInterest: null }, errors: [{ errorType: 'Lambda:Unhandled', message: `boom for ${EMAIL}` }] }),
  ]
  const aws = fakeAws((_c, n) => script[n - 1]())
  const logs: string[] = []
  const src = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws.fetchImpl, sleep: noWait, log: l => logs.push(l) })
  const { out } = await captureConsole(async () => {
    assert.deepEqual(await src.receive(), [])
    assert.equal(src.stats.failure, 'guest-refused')
    assert.deepEqual(await src.receive(), [])
    assert.equal(src.stats.failure, 'Lambda:Unhandled')
  })
  assert.match(logs[0], /appsync poll failed: guest calls to getTickersOfInterest are refused \(use --source sqs\); next try in/)
  assert.match(logs[1], /getTickersOfInterest failed \(Lambda:Unhandled\)/)
  noSecrets(logs.join('\n') + out, 'guest-refused logs')
})

test('credentials: failures are typed without values; refreshed before expiry; identity id kept', async () => {
  let nowMs = Date.parse('2026-12-14T14:00:00Z')
  let expiry = Math.floor(nowMs / 1000) + 3600
  const aws = fakeAws(() => ok([]), () => expiry)
  const get = guestCredentials(TARGET, { fetchImpl: aws.fetchImpl, now: () => nowMs })
  await get(); await get()
  nowMs += 56 * 60_000 // within 5 minutes of the expiry
  expiry = Math.floor(nowMs / 1000) + 3600
  await get()
  assert.deepEqual(aws.calls.map(c => c.headers['x-amz-target']), [
    'AWSCognitoIdentityService.GetId', 'AWSCognitoIdentityService.GetCredentialsForIdentity', 'AWSCognitoIdentityService.GetCredentialsForIdentity',
  ])

  const denied = (async () => new Response(JSON.stringify({ __type: 'NotAuthorizedException', message: `pool ${POOL} denies unauthenticated` }), { status: 400 })) as unknown as typeof fetch
  const err = await guestCredentials(TARGET, { fetchImpl: denied })().catch(e => e)
  assert.ok(err instanceof AppsyncPollError)
  assert.equal(err.message, 'guest credentials failed (HTTP 400)')
  assert.equal(err.kind, 'NotAuthorizedException')
  noSecrets(`${err.message} ${err.stack}`, 'credentials error')
  // Through the source: logged as an outcome only, no message.
  const logs: string[] = []
  const src = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: denied, sleep: noWait, log: l => logs.push(l) })
  assert.deepEqual(await src.receive(), [])
  assert.equal(src.stats.failure, 'HTTP 400')
  noSecrets(logs.join('\n'), 'logs')
})

test('a bad email is refused without echoing it', () => {
  for (const bad of ['', 'no-at-sign', 'two words@x']) {
    try { appsyncSource({ target: TARGET, email: bad, fetchImpl: fetch }); assert.fail('accepted') } catch (e) {
      assert.ok(e instanceof ConfigError)
      if (bad) assert.ok(!(e as Error).message.includes(bad))
    }
  }
})

test('midnight ET: a new day set starts; an answer to a query sent before midnight is stale', async () => {
  let nowMs = Date.parse('2026-12-15T04:58:00Z') // 23:58 ET Dec 14
  let answer: string[] = ['MU US']
  const aws = fakeAws(() => ok(answer))
  const fs = new MemFs()
  const src = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws.fetchImpl, now: () => nowMs, sleep: noWait, log: () => {} })
  const c = new WatchlistConsumer({ source: src, fs, out: '/w/x.txt', stateDir: '/w/s', now: () => nowMs, log: () => {} })
  c.start()
  await c.round()
  assert.equal(c.currentDate, '2026-12-14')
  assert.deepEqual(c.symbols, ['MU'])
  // The query goes out at 23:59:59 ET; the consumer handles the answer after midnight.
  answer = ['MU US', 'GS US']
  const late = appsyncSource({ target: TARGET, email: EMAIL, fetchImpl: aws.fetchImpl, now: () => nowMs, sleep: noWait, log: () => {} })
  nowMs = Date.parse('2026-12-15T04:59:59Z')
  const msgs = await late.receive()
  nowMs = Date.parse('2026-12-15T05:00:01Z')
  const c2 = new WatchlistConsumer({ source: { receive: async () => msgs, delete: async () => 0 }, fs, out: '/w/x.txt', stateDir: '/w/s', now: () => nowMs, log: () => {} })
  const r = await c2.round()
  assert.equal(r.date, '2026-12-15')
  assert.equal(r.stale, 1, 'yesterday\'s answer is not carried into the new day')
  assert.deepEqual(readBlock(fs.readText('/w/x.txt')), [], 'the block is emptied at midnight')
  answer = ['ASML US']
  await c2.round()
  const r2 = await c.round()
  assert.equal(r2.date, '2026-12-15')
  assert.deepEqual(readBlock(fs.readText('/w/x.txt')), ['ASML'])
  assert.equal(fs.readText('/w/s/2026-12-14.txt'), 'MU\n', 'yesterday\'s state file is left as it was')
})

test('abort during the wait: receive returns at once with no query', async () => {
  const aws = fakeAws(() => ok(['MU US']))
  const src = appsyncSource({ target: TARGET, email: EMAIL, intervalMs: 60_000, fetchImpl: aws.fetchImpl, log: () => {} })
  await src.receive() // first poll: no wait
  const before = aws.appsyncCalls().length
  const ac = new AbortController()
  const t0 = Date.now()
  const p = src.receive(ac.signal)
  setTimeout(() => ac.abort(), 20)
  assert.deepEqual(await p, [])
  assert.ok(Date.now() - t0 < 2000, 'did not wait the full minute')
  assert.equal(aws.appsyncCalls().length, before)
  // abortableSleep with an already-aborted signal resolves at once
  const ac2 = new AbortController(); ac2.abort()
  await abortableSleep(60_000, ac2.signal)
})

test('end to end on loopback: fake AppSync + Cognito, real fetch, real files; managed block rules hold', async () => {
  const seen: { path: string; target?: string; body: string; auth?: string }[] = []
  let list: string[] = ['MU US', 'ASML US', 'VOD LN']
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => {
      const target = req.headers['x-amz-target'] as string | undefined
      seen.push({ path: req.url ?? '', target, body, auth: req.headers.authorization as string | undefined })
      res.setHeader('content-type', 'application/json')
      if (target?.endsWith('.GetId')) return res.end(JSON.stringify({ IdentityId: IDENTITY }))
      if (target?.endsWith('.GetCredentialsForIdentity')) {
        return res.end(JSON.stringify({ Credentials: { AccessKeyId: AKID, SecretKey: SECRET, SessionToken: TOKEN, Expiration: Date.now() / 1000 + 3600 } }))
      }
      const q = JSON.parse(body)
      if (req.url !== '/graphql' || q.query !== TICKERS_QUERY) { res.statusCode = 400; return res.end('{}') }
      res.end(JSON.stringify({ data: { getTickersOfInterest: list } }))
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as any).port
  const dir = mkdtempSync(join(tmpdir(), 'appsync-src-'))
  try {
    const out = join(dir, 'extra_symbols.txt')
    const hand = '# one ticker per line (bare symbol, e.g. AAPL); lines starting with # are ignored.\nXOM\n'
    writeFileSync(out, hand)
    const target = targetFromOutputs({ ...OUTPUTS, data: { url: `http://127.0.0.1:${port}/graphql`, aws_region: 'us-east-2' } }, true)
    const logs: string[] = []
    const src = appsyncSource({ target, email: EMAIL, sleep: noWait, log: l => logs.push(l) })
    const c = new WatchlistConsumer({ source: src, fs: nodeFs, out, stateDir: join(dir, 'state'), log: l => logs.push(l) })
    c.start()
    const r1 = await c.round()
    assert.deepEqual([r1.added, r1.skippedSymbols, r1.wrote], [2, 1, true])
    const after1 = readFileSync(out, 'utf8')
    assert.ok(after1.startsWith(hand), 'hand-entered lines and comments kept')
    assert.deepEqual(readBlock(after1), ['ASML', 'MU'])
    const r2 = await c.round()
    assert.equal(r2.wrote, false, 'same answer: the file is not rewritten')
    list = ['MU US', 'GS US']
    const r3 = await c.round()
    assert.equal(r3.wrote, true)
    const after3 = readFileSync(out, 'utf8')
    assert.deepEqual(readBlock(after3), ['ASML', 'GS', 'MU'])
    assert.equal(after3.split('\n').filter(l => l === BLOCK_START).length, 1)
    const queries = seen.filter(s => !s.target)
    assert.equal(queries.length, 3)
    assert.ok(queries.every(s => JSON.parse(s.body).query === TICKERS_QUERY && /\/appsync\/aws4_request/.test(s.auth ?? '')))
    noSecrets(readFileSync(out, 'utf8') + readFileSync(join(dir, 'state', `${c.currentDate}.txt`), 'utf8') + logs.join('\n'), 'files and logs')
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
