import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { DynamoApi } from '../dynamoHttp'
import { DynamoVolumeStore } from '../dynamoStore'
import { _setStoreForTests, handler } from '../handler'
import { MAX_SIGNAL_DOC_BYTES, SIGNAL_TTL_DAYS, validateSignalPublish } from '../signalTrial'
import { MemoryVolumeStore } from '../store'
import { appsyncGraphqlSchema, generatedSchema } from './generatedSchema'

const DATE = '2026-12-23'
const ARN = 'arn:aws:iam::111111111111:user/pub'
const doc = (over = {}) => ({ v: 1, sessionDate: DATE, alerts: [], groups: [], market: [], days: [], ...over })
const session = (email: string) => ({ resolverContext: { email, allowedSources: '[]', personId: '1' } })
const publish = (identity: unknown, args: unknown = { sessionDate: DATE, doc: JSON.stringify(doc()) }) =>
  handler({ typeName: 'Mutation', fieldName: 'publishSignalTrial', identity, arguments: args }) as Promise<any>
const read = (identity: unknown, args = {}) =>
  handler({ typeName: 'Query', fieldName: 'getSignalTrial', identity, arguments: args }) as Promise<any>
const HIDDEN = { allowed: false, sessionDate: null, doc: null }

afterEach(() => { _setStoreForTests(undefined); delete process.env.SIGNAL_TRIAL_VIEWERS; delete process.env.VOLUME_PUBLISHER_ARNS })

test('a listed viewer reads what the publisher stored; the newest session is the default', async () => {
  _setStoreForTests(new MemoryVolumeStore())
  process.env.VOLUME_PUBLISHER_ARNS = ARN
  process.env.SIGNAL_TRIAL_VIEWERS = ' Viewer@Example.com , other@example.com'
  assert.deepEqual(await publish({ userArn: ARN }), { sessionDate: DATE, stored: true })
  await publish({ userArn: ARN }, { sessionDate: '2026-12-22', doc: doc({ sessionDate: '2026-12-22' }) })
  const r = await read(session('viewer@example.com'))
  assert.equal(r.allowed, true)
  assert.equal(r.sessionDate, DATE)
  assert.deepEqual(JSON.parse(r.doc), doc())
  assert.equal(JSON.parse((await read(session('viewer@example.com'), { sessionDate: '2026-12-22' })).doc).sessionDate, '2026-12-22')
  assert.equal((await read(session('viewer@example.com'), { sessionDate: '2026-12-01' })).doc, null)
})

test('nobody else sees the trial: other users, no viewer list, guests, IAM callers, an email argument', async () => {
  const s = new MemoryVolumeStore()
  await s.putSignalDoc(DATE, JSON.stringify(doc()))
  _setStoreForTests(s)
  assert.deepEqual(await read(session('viewer@example.com')), HIDDEN, 'no list: fail closed')
  process.env.SIGNAL_TRIAL_VIEWERS = 'viewer@example.com'
  assert.deepEqual(await read(session('trader@example.com')), HIDDEN)
  assert.deepEqual(await read(session('trader@example.com'), { email: 'viewer@example.com' } as any), HIDDEN)
  assert.deepEqual(await read({ ...session('viewer@example.com'), cognitoIdentityPoolId: 'pool' }), HIDDEN)
  assert.deepEqual(await read({ userArn: ARN }), HIDDEN)
  assert.deepEqual(await read(null), HIDDEN)
})

test('only the allowed publisher may publish', async () => {
  _setStoreForTests(new MemoryVolumeStore())
  await assert.rejects(publish({ userArn: ARN }), /Unauthorized/, 'no list: fail closed')
  process.env.VOLUME_PUBLISHER_ARNS = ARN
  await assert.rejects(publish({ userArn: `${ARN}2` }), /Unauthorized/)
  await assert.rejects(publish({ userArn: ARN, cognitoIdentityPoolId: 'pool' }), /Unauthorized/)
  await assert.rejects(publish(session('viewer@example.com')), /Unauthorized/)
})

test('bad documents are refused', () => {
  const bad = (d: unknown, date: unknown = DATE) => { const r = validateSignalPublish({ sessionDate: date, doc: d }); return r.ok ? 'ok' : r.error }
  assert.equal(bad(doc()), 'ok')
  assert.equal(bad(JSON.stringify(doc())), 'ok')
  assert.match(bad(doc(), 'today'), /sessionDate/)
  assert.match(bad('{'), /not JSON/)
  assert.match(bad([]), /object/)
  assert.match(bad(doc({ v: 2 })), /version/)
  assert.match(bad(doc({ sessionDate: '2026-12-22' })), /another session/)
  assert.match(bad(doc({ alerts: null })), /alerts/)
  assert.match(bad(doc({ alerts: ['x'.repeat(MAX_SIGNAL_DOC_BYTES)] })), /too large/)
})

test('DynamoDB: one item per session, kept 60 days, and a pointer to the newest', async () => {
  const calls: [string, any][] = []
  const api: DynamoApi = { async call(op: string, input: any) { calls.push([op, input]); return op === 'GetItem' ? { Item: { data: { S: 'D' }, d: { S: DATE } } } : {} } } as any
  const s = new DynamoVolumeStore(api, 'T', () => 1_000_000)
  await s.putSignalDoc(DATE, '{}')
  assert.deepEqual(calls[0][1].Item, { pk: { S: `SIG#${DATE}` }, sk: { S: 'DOC' }, data: { S: '{}' }, ttl: { N: String(1000 + SIGNAL_TTL_DAYS * 86400) } })
  assert.equal(calls[1][1].Item.pk.S, 'SIG#META')
  assert.equal(await s.getSignalDoc(DATE), 'D')
  assert.equal(await s.latestSignalDate(), DATE)
})

test('schema: publish is IAM only, read is the session authorizer', () => {
  const { transformSdl } = generatedSchema()
  const rule = (n: string) => /@auth\(rules: \[(.*?)\]\)/.exec(transformSdl.split('\n').find(l => l.trimStart().startsWith(`${n}(`))!)?.[1]
  assert.equal(rule('publishSignalTrial'), '{allow: public, provider: iam}')
  assert.equal(rule('getSignalTrial'), '{allow: custom}')
  const f = appsyncGraphqlSchema().getMutationType()!.getFields().publishSignalTrial
  assert.deepEqual(f.args.map(a => `${a.name}: ${a.type}`), ['sessionDate: AWSDate!', 'doc: AWSJSON!'])
})
