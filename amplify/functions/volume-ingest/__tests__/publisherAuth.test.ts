import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryVolumeStore } from '../store'
import { _setStoreForTests, authorizePublisher, authorizeReader, handler, parseAllowedArns } from '../handler'
import { batch, cum, DATE } from './fixtures'

// Made-up ARNs (account 111111111111 is not a real account).
const PUB = 'arn:aws:iam::111111111111:user/VolumeStack-VolumePublisher-ABC123'
const ROLE = 'arn:aws:sts::111111111111:assumed-role/volume-publisher/mac'
const OTHER = 'arn:aws:iam::111111111111:user/programmatic-access-account'
const iamUser = (userArn: string) => ({ accountId: '111111111111', userArn, username: 'AIDAEXAMPLE', sourceIp: ['203.0.113.1'] })
const guest = {
  accountId: '111111111111', cognitoIdentityPoolId: 'us-east-2:00000000-0000-0000-0000-000000000000',
  cognitoIdentityId: 'us-east-2:11111111-1111-1111-1111-111111111111', cognitoIdentityAuthType: 'unauthenticated',
  userArn: 'arn:aws:sts::111111111111:assumed-role/amplify-unauthRole/CognitoIdentityCredentials',
}
const session = { resolverContext: { email: 'test.user@example.invalid', allowedSources: '[]', personId: '1' } }

test('parseAllowedArns: comma separated, trimmed, empty entries dropped', () => {
  assert.deepEqual(parseAllowedArns(undefined), [])
  assert.deepEqual(parseAllowedArns(''), [])
  assert.deepEqual(parseAllowedArns(` ${PUB} ,, ${ROLE} `), [PUB, ROLE])
})

test('authorizePublisher: only an exactly matching IAM user or assumed role', () => {
  assert.deepEqual(authorizePublisher(iamUser(PUB), [PUB]), { ok: true })
  assert.deepEqual(authorizePublisher(iamUser(ROLE), [PUB, ROLE]), { ok: true })
  assert.equal(authorizePublisher(iamUser(OTHER), [PUB]).ok, false, 'other IAM user')
  assert.equal(authorizePublisher(iamUser(`${PUB}x`), [PUB]).ok, false, 'prefix is not a match')
  assert.equal(authorizePublisher(guest, [PUB, guest.userArn]).ok, false, 'Cognito identity even if its ARN were listed')
  assert.equal(authorizePublisher(undefined, [PUB]).ok, false, 'missing identity')
  assert.equal(authorizePublisher(session, [PUB]).ok, false, 'browser session')
  assert.equal(authorizePublisher({ accountId: '1' }, [PUB]).ok, false, 'no userArn')
  assert.equal(authorizePublisher(iamUser(PUB), []).ok, false, 'empty allow-list fails closed')
})

test('authorizePublisher: local/test switch allows any caller except Cognito identities', () => {
  assert.equal(authorizePublisher(undefined, [], true).ok, true)
  assert.equal(authorizePublisher(iamUser(OTHER), [], true).ok, true)
  assert.equal(authorizePublisher(guest, [], true).ok, false)
})

test('authorizePublisher: the reason never contains the ARN or identity ids', () => {
  for (const id of [iamUser(OTHER), guest, undefined, { accountId: '111111111111' }]) {
    const r = authorizePublisher(id, [PUB])
    assert.equal(r.ok, false)
    if (!r.ok) for (const secret of [OTHER, PUB, guest.cognitoIdentityId, guest.cognitoIdentityPoolId, '111111111111']) {
      assert.ok(!r.reason.includes(secret))
    }
  }
})

test('authorizeReader: sessions and non-pool IAM read; identity-pool callers do not', () => {
  assert.equal(authorizeReader(session).ok, true)
  assert.equal(authorizeReader(undefined).ok, true)
  assert.equal(authorizeReader(iamUser(OTHER)).ok, true)
  assert.equal(authorizeReader(guest).ok, false)
})

async function withEnv(env: Record<string, string | undefined>, fn: () => Promise<void>) {
  const keys = ['VOLUME_PUBLISHER_ARNS', 'VOLUME_ALLOW_ANY_PUBLISHER']
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]))
  for (const k of keys) delete process.env[k]
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v
  const logs: string[] = []
  const warn = console.warn
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(' ')) }
  try { await fn() } finally {
    console.warn = warn
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    for (const l of logs) for (const secret of [PUB, OTHER, guest.cognitoIdentityId]) assert.ok(!l.includes(secret), 'no ARN or id in logs')
  }
}

const T = (hhmmss: string) => `${DATE}T${hhmmss}Z`
const args = batch(T('15:42:15'), [cum('NVDA US', T('15:42:03'), { cumRatio: 3.4 })])

test('handler: publish needs an allowed publisher; nothing is stored otherwise', async () => {
  const store = new MemoryVolumeStore()
  _setStoreForTests(store)
  try {
    await withEnv({}, async () => {
      await assert.rejects(handler({ fieldName: 'publishVolumeBatch', arguments: args, identity: iamUser(PUB) }), /Unauthorized/, 'unset env')
    })
    await withEnv({ VOLUME_PUBLISHER_ARNS: '' }, async () => {
      await assert.rejects(handler({ fieldName: 'publishVolumeBatch', arguments: args, identity: iamUser(PUB) }), /Unauthorized/, 'empty env')
    })
    await withEnv({ VOLUME_PUBLISHER_ARNS: PUB }, async () => {
      await assert.rejects(handler({ fieldName: 'publishVolumeBatch', arguments: args, identity: iamUser(OTHER) }), /Unauthorized/)
      await assert.rejects(handler({ fieldName: 'publishVolumeBatch', arguments: args, identity: guest }), /Unauthorized/)
      await assert.rejects(handler({ fieldName: 'publishVolumeBatch', arguments: args }), /Unauthorized/, 'missing identity')
      assert.equal(await store.latestSessionDate(), null, 'rejected publishes stored nothing')
      const out: any = await handler({ fieldName: 'publishVolumeBatch', arguments: args, identity: iamUser(PUB) })
      assert.equal(out.alerts[0].ticker, 'NVDA US')
      assert.equal(await store.latestSessionDate(), DATE)
    })
  } finally {
    _setStoreForTests(undefined)
  }
})

test('handler: guest (identity pool) cannot read the snapshot or subscribe; a session can', async () => {
  _setStoreForTests(new MemoryVolumeStore())
  try {
    await withEnv({}, async () => {
      await assert.rejects(handler({ fieldName: 'getVolumeSnapshot', arguments: {}, identity: guest }), /Unauthorized/)
      await assert.rejects(handler({ typeName: 'Subscription', fieldName: 'onVolumeBatch', identity: guest }), /Unauthorized/)
      assert.equal(await handler({ typeName: 'Subscription', fieldName: 'onVolumeBatch', identity: session }), null)
      const snap: any = await handler({ fieldName: 'getVolumeSnapshot', arguments: {}, identity: session })
      assert.deepEqual(snap.latest, [])
    })
  } finally {
    _setStoreForTests(undefined)
  }
})
