// getTickersOfInterest (valkey-query): the email comes only from the verified session; guests and IAM callers are
// refused; no email or key in any log line. No Valkey: the client is a fake injected through the factory.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handler, setInterestStoreFactoryForTests, type InterestStore } from '../handler'

// Made-up people only.
const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const LEAKS = [ALICE, BOB, 'example.test', 'interestList:']

class FakeStore implements InterestStore {
  keys: string[] = []
  constructor(private lists: Record<string, string[]> = {}, private fail = false) {}
  async smembers(key: string) {
    this.keys.push(key)
    if (this.fail) throw new Error(`CLUSTERDOWN while reading ${key}`)
    return this.lists[key] ?? []
  }
}

let fake: FakeStore
let built = 0
let lines: string[] = []

beforeEach(() => {
  fake = new FakeStore({ [`interestList:${ALICE}`]: ['MU US', 'NVDA US'], [`interestList:${BOB}`]: ['XOM US'] })
  built = 0
  setInterestStoreFactoryForTests(() => { built++; return fake })
})

/** Runs the handler with console captured. */
async function call(event: unknown): Promise<{ value?: string[]; error?: Error }> {
  const keep = { log: console.log, warn: console.warn, error: console.error, info: console.info }
  lines = []
  console.log = console.warn = console.error = console.info = (...a: unknown[]) => { lines.push(a.map(String).join(' ')) }
  try { return { value: await handler(event) } } catch (e) { return { error: e as Error } } finally { Object.assign(console, keep) }
}

const noLeak = () => { for (const l of lines) for (const s of LEAKS) assert.ok(!l.includes(s), `log line contains "${s}": ${l}`) }

// The shapes AppSync passes in event.identity.
const session = (email: unknown, extra: object = {}) => ({
  identity: { resolverContext: { email, allowedSources: '["DowJones"]', department: 'equity', personId: '1001' } },
  arguments: { email: BOB }, fieldName: 'getTickersOfInterest', ...extra,
})
const guest = {
  identity: {
    cognitoIdentityPoolId: 'us-east-2:00000000-1111-2222-3333-444444444444', cognitoIdentityId: 'us-east-2:99999999-8888-7777-6666-555555555555',
    cognitoIdentityAuthType: 'unauthenticated', accountId: '111111111111', sourceIp: ['192.0.2.1'], userArn: 'arn:aws:sts::111111111111:assumed-role/unauth/CognitoIdentityCredentials',
  },
  arguments: { email: ALICE }, fieldName: 'getTickersOfInterest',
}

test('a session caller gets the session email\'s list; a different email argument is ignored', async () => {
  const r = await call(session(ALICE))
  assert.deepEqual(r.value, ['MU US', 'NVDA US'])
  assert.deepEqual(fake.keys, [`interestList:${ALICE}`], 'only the session\'s key is read, never the argument\'s')
  assert.deepEqual(lines, ['[valkey] interestList -> 2 tickers'])
  noLeak()
})

test('a guest (identity pool, no resolverContext) is refused with Unauthorized; Valkey is never called', async () => {
  const r = await call(guest)
  assert.equal(r.error?.message, 'Unauthorized')
  assert.deepEqual(fake.keys, [])
  assert.equal(built, 0, 'no client is even built for a refused caller')
  assert.deepEqual(lines, ['[valkey] getTickersOfInterest refused: no session identity'])
  noLeak()
})

test('an IAM caller and a caller with no identity at all are refused', async () => {
  for (const event of [
    { identity: { accountId: '111111111111', userArn: 'arn:aws:iam::111111111111:user/someone', username: 'AIDAEXAMPLE' }, arguments: { email: ALICE } },
    { identity: null, arguments: { email: ALICE } },
    { arguments: { email: ALICE } },
    {},
    null,
  ]) {
    const r = await call(event)
    assert.equal(r.error?.message, 'Unauthorized', JSON.stringify(event))
    noLeak()
  }
  assert.deepEqual(fake.keys, [])
})

test('a resolverContext without a string email is refused', async () => {
  for (const email of [undefined, null, '', 42, [ALICE], { email: ALICE }]) {
    const r = await call(session(email))
    assert.equal(r.error?.message, 'Unauthorized', String(email))
    noLeak()
  }
  assert.deepEqual(fake.keys, [])
})

test('a Valkey error returns [] for a session caller and logs the error class only', async () => {
  setInterestStoreFactoryForTests(() => new FakeStore({}, true))
  const r = await call(session(ALICE))
  assert.deepEqual(r.value, [])
  assert.deepEqual(lines, ['[valkey] getTickersOfInterest error: Error'])
  noLeak()
  // a client that cannot even be built: also [] (as before the change)
  setInterestStoreFactoryForTests(() => { throw new Error('cannot connect') })
  assert.deepEqual((await call(session(BOB))).value, [])
  noLeak()
})

test('the client is built once and reused across warm invocations', async () => {
  await call(session(ALICE))
  await call(session(BOB))
  assert.equal(built, 1)
  assert.deepEqual(fake.keys, [`interestList:${ALICE}`, `interestList:${BOB}`])
})

test('guard: every getTickersOfInterest call in src/ passes authOpts() (the session) as its auth options', () => {
  const src = fileURLToPath(new URL('../../../../src', import.meta.url))
  const files: string[] = []
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n)
      if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p) } else if (/\.(ts|tsx)$/.test(n)) files.push(p)
    }
  }
  walk(src)
  const calls: string[] = []
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(/getTickersOfInterest\s*\(/g)) {
      const rest = text.slice(m.index! + m[0].length, m.index! + m[0].length + 200)
      assert.match(rest, /^\s*\{[^}]*\}\s*,\s*authOpts\(\)\s*\)/, `${f}: getTickersOfInterest must be called as ({ ... }, authOpts())`)
      calls.push(f)
    }
  }
  assert.ok(calls.length >= 1, 'the UI call was found')
})
