/**
 * publishNewArticle lock (docs/volume/AWS_PHASE_B_RUNBOOK.md, B7): only ARTICLE_PUBLISHER_ARNS may publish, fail
 * closed, guests and sessions refused, subscriptions untouched, the response shape unchanged. No AWS, no DB: the
 * refused paths throw before any secret or DB access, and the shape test calls the pure resolver directly.
 */
import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { checkArticlePublisher, handlePublishNewArticle, handler } from '../handler'
import { articlePublisherArns } from '../articlePublishers'
import { generatedSchema } from '../../volume-ingest/__tests__/generatedSchema'
import { parse, type FieldDefinitionNode, type ObjectTypeDefinitionNode } from 'graphql'

const ALLOWED = 'arn:aws:iam::585768142838:user/programmatic-access-account'
const OTHER = 'arn:aws:iam::585768142838:user/someone-else'
const ROLE = 'arn:aws:sts::585768142838:assumed-role/amplify-guest/CognitoIdentityCredentials'

const publishEvent = (identity: unknown, args: Record<string, unknown> = { ticker: 'AAPL' }) =>
  ({ typeName: 'Mutation', fieldName: 'publishNewArticle', identity, arguments: args })

let saved: string | undefined
let logs: string[] = []
const origWarn = console.warn
beforeEach(() => {
  saved = process.env.ARTICLE_PUBLISHER_ARNS
  process.env.ARTICLE_PUBLISHER_ARNS = ALLOWED
  logs = []
  console.warn = (...a: unknown[]) => { logs.push(a.join(' ')) }
})
afterEach(() => {
  if (saved === undefined) delete process.env.ARTICLE_PUBLISHER_ARNS
  else process.env.ARTICLE_PUBLISHER_ARNS = saved
  console.warn = origWarn
})

const refused = (identity: unknown) => {
  assert.throws(() => checkArticlePublisher(publishEvent(identity)), /^Error: Unauthorized$/)
  assert.ok(logs.length === 1 && logs[0].startsWith('[news] publishNewArticle rejected: '))
  assert.ok(!logs.join('').includes('arn:'), 'never logs an ARN')
}

test('allowed IAM user is accepted', () => {
  assert.doesNotThrow(() => checkArticlePublisher(publishEvent({ userArn: ALLOWED, accountId: '585768142838' })))
  assert.equal(logs.length, 0)
})

test('allow-list with spaces and several entries still matches exactly', () => {
  process.env.ARTICLE_PUBLISHER_ARNS = ` ${OTHER} , ${ALLOWED} `
  assert.doesNotThrow(() => checkArticlePublisher(publishEvent({ userArn: ALLOWED })))
  process.env.ARTICLE_PUBLISHER_ARNS = ALLOWED
  refused({ userArn: `${ALLOWED}-x` })
})

test('another IAM user is refused', () => refused({ userArn: OTHER }))

test('identity-pool guest is refused (even with an allowed-looking ARN)', () => {
  refused({ userArn: ROLE, cognitoIdentityPoolId: 'us-east-2:pool' })
  logs = []
  refused({ userArn: ALLOWED, cognitoIdentityPoolId: 'us-east-2:pool' })
})

test('browser session (Lambda authorizer) is refused', () => refused({ resolverContext: { sub: 'p1', email: 'x' } }))

test('no identity is refused', () => { refused(null); logs = []; refused(undefined) })

test('unset or empty allow-list refuses everything (fail closed)', () => {
  delete process.env.ARTICLE_PUBLISHER_ARNS
  refused({ userArn: ALLOWED })
  for (const v of ['', ' ', ',', ' , ']) {
    process.env.ARTICLE_PUBLISHER_ARNS = v
    logs = []
    refused({ userArn: ALLOWED })
  }
})

test('handler refuses before touching secrets or the DB', async () => {
  process.env.ARTICLE_PUBLISHER_ARNS = ''
  await assert.rejects(handler(publishEvent({ userArn: ALLOWED })), /^Error: Unauthorized$/)
  process.env.ARTICLE_PUBLISHER_ARNS = ALLOWED
  await assert.rejects(handler(publishEvent({ userArn: OTHER })), /^Error: Unauthorized$/)
})

test('subscription events are untouched (early return, no check), even with an empty allow-list', async () => {
  process.env.ARTICLE_PUBLISHER_ARNS = ''
  assert.equal(await handler({ typeName: 'Subscription', fieldName: 'onNewArticle', identity: null, arguments: {} }), null)
  assert.equal(await handler({ typeName: 'Subscription', fieldName: 'onTickerOfInterest', identity: null }), null)
  assert.equal(await handler({ fieldName: 'onNewArticle', identity: { cognitoIdentityPoolId: 'p' } }), null)
  assert.equal(logs.length, 0)
})

test('accepted publish: response shape unchanged (every field incl. dj*)', () => {
  const full = {
    id: 7, ticker: 'AAPL', headline: 'h', summary: 's', article: 'a', publishedDate: '2026-12-11T14:00:00.000Z',
    source: 'DJ', url: 'u', importance: '5', category: 'c', screen: 'sc',
    djAccessionNumber: 'acc', djSeq: 2, djTakeId: 't', djHot: true, djCorrected: false, djTemp: false,
    djDisplayTime: '2026-12-11T14:00:01.000Z', djCodes: 'x',
  }
  const ev = publishEvent({ userArn: ALLOWED }, full)
  checkArticlePublisher(ev)
  assert.deepEqual(handlePublishNewArticle(ev), full)
  const minimal = handlePublishNewArticle(publishEvent({ userArn: ALLOWED }, { ticker: 'MSFT' })) as Record<string, unknown>
  assert.deepEqual(Object.keys(minimal), Object.keys(full))
  assert.equal(minimal.id, 0)
  assert.equal(minimal.headline, '')
  assert.equal(minimal.djSeq, null)
  assert.equal(typeof minimal.publishedDate, 'string')
})

test('backend value: articlePublisherArns builds the expected ARN', () => {
  assert.equal(articlePublisherArns('585768142838'), ALLOWED)
})

function rootField(sdl: string, type: string, name: string): FieldDefinitionNode {
  for (const d of parse(sdl, { noLocation: true }).definitions) {
    if ((d.kind === 'ObjectTypeDefinition' || d.kind === 'ObjectTypeExtension') && d.name.value === type) {
      const f = (d as ObjectTypeDefinitionNode).fields?.find(x => x.name.value === name)
      if (f) return f
    }
  }
  throw new Error(`${type}.${name} not found`)
}
const directives = (f: FieldDefinitionNode) => (f.directives ?? []).map(d => d.name.value).sort()

test('generated AppSync SDL: publishNewArticle is IAM only, onNewArticle unchanged', () => {
  const { appsyncSdl } = generatedSchema()
  // IAM only: never callable with a browser session. Guest vs IAM user is not expressible in the schema (both are
  // @aws_iam); the handler's allow-list is what separates them.
  assert.deepEqual(directives(rootField(appsyncSdl, 'Mutation', 'publishNewArticle')), ['aws_iam'])
  const sub = rootField(appsyncSdl, 'Subscription', 'onNewArticle')
  assert.deepEqual(directives(sub), ['aws_iam', 'aws_lambda', 'aws_subscribe'])
  const subscribe = sub.directives!.find(d => d.name.value === 'aws_subscribe')!
  const muts = subscribe.arguments!.find(a => a.name.value === 'mutations')!.value
  assert.deepEqual(muts.kind === 'ListValue' ? muts.values.map(v => (v as any).value) : [], ['publishNewArticle'])
})
