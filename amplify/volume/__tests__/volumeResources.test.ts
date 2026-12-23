/**
 * CDK assertions on in-memory stacks shaped like the Amplify backend (root + data / function / VolumeStack nested
 * stacks). No AWS call, no `cdk synth` CLI, no `ampx`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App, NestedStack, Stack } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { CfnGraphQLApi } from 'aws-cdk-lib/aws-appsync'
import { Code, Function as LambdaFn, Runtime } from 'aws-cdk-lib/aws-lambda'
import { addVolumeResources, VOLUME_TABLE_ACTIONS } from '../volumeResources'

function build(policyInVolumeStack = false) {
  const outdir = mkdtempSync(join(tmpdir(), 'volume-cdk-'))
  const app = new App({ outdir })
  const root = new Stack(app, 'amplify-test-sandbox', { env: { account: '111111111111', region: 'us-east-2' } })
  const data = new NestedStack(root, 'data')
  const fnStack = new NestedStack(root, 'function')
  const volumeStack = new NestedStack(root, 'VolumeStack')
  const api = new CfnGraphQLApi(data, 'GraphQLAPI', { name: 'test', authenticationType: 'AWS_IAM' })
  const lambda = new LambdaFn(fnStack, 'volumeIngest', {
    runtime: Runtime.NODEJS_20_X, handler: 'index.handler', code: Code.fromInline('exports.handler = async () => null'),
  })
  // Like the existing wiring: the API's resolvers make the data stack depend on the function stack.
  data.addDependency(fnStack)
  const env: Record<string, string> = {}
  addVolumeResources({
    volumeStack, policyScope: policyInVolumeStack ? volumeStack : data, apiId: api.attrApiId, lambda,
    setEnv: (k, v) => { env[k] = v; lambda.addEnvironment(k, v) },
  })
  if (policyInVolumeStack) {
    try { return { cycle: (() => { Template.fromStack(root); return null })() } } catch (e) {
      return { cycle: e instanceof Error ? e.message : String(e) }
    } finally { rmSync(outdir, { recursive: true, force: true }) }
  }
  return {
    outdir, env,
    volume: Template.fromStack(volumeStack), data: Template.fromStack(data), fn: Template.fromStack(fnStack),
    root: Template.fromStack(root),
  }
}

const t = build() as any
test.after(() => rmSync(t.outdir, { recursive: true, force: true }))

const all = () => [t.volume, t.data, t.fn, t.root]
const resourcesOf = (tpl: Template, type: string) => Object.values(tpl.findResources(type)) as any[]

test('table: on-demand, pk/sk strings, TTL ttl, no streams, no PITR, deleted with the stack', () => {
  t.volume.resourceCountIs('AWS::DynamoDB::Table', 1)
  t.volume.hasResource('AWS::DynamoDB::Table', {
    Properties: {
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: false },
    },
    DeletionPolicy: 'Delete',
    UpdateReplacePolicy: 'Delete',
  })
  const props = resourcesOf(t.volume, 'AWS::DynamoDB::Table')[0].Properties
  assert.equal(props.StreamSpecification, undefined)
  assert.equal(props.TableName, undefined, 'CloudFormation names the table')
  for (const tpl of [t.data, t.fn, t.root]) tpl.resourceCountIs('AWS::DynamoDB::Table', 0)
})

test('Lambda: exactly the five table actions on the table ARN only; env VOLUME_TABLE and VOLUME_PUBLISHER_ARNS', () => {
  const policies = resourcesOf(t.fn, 'AWS::IAM::Policy')
  const statements = policies.flatMap(p => p.Properties.PolicyDocument.Statement)
  const dynamo = statements.filter((s: any) => [].concat(s.Action).some((a: string) => a.startsWith('dynamodb:')))
  assert.equal(dynamo.length, 1)
  assert.deepEqual([].concat(dynamo[0].Action).sort(), [...VOLUME_TABLE_ACTIONS].sort())
  assert.equal(dynamo[0].Effect, 'Allow')
  const res = [].concat(dynamo[0].Resource)
  assert.equal(res.length, 1)
  assert.match(JSON.stringify(res[0]), /VolumeTable.*Arn|Ref/, 'the table ARN (cross-stack reference), not a pattern')
  assert.ok(!JSON.stringify(res[0]).includes('/index'), 'no index ARNs')
  const fn = resourcesOf(t.fn, 'AWS::Lambda::Function')[0]
  const vars = fn.Properties.Environment.Variables
  assert.deepEqual(Object.keys(vars).sort(), ['VOLUME_PUBLISHER_ARNS', 'VOLUME_TABLE'])
  assert.ok(!('VOLUME_ALLOW_ANY_PUBLISHER' in vars), 'the local/test switch is never set by the backend')
  assert.deepEqual(Object.keys(t.env).sort(), ['VOLUME_PUBLISHER_ARNS', 'VOLUME_TABLE'])
})

test('publisher: one IAM user, no access key, no inline policy; one policy with one appsync:GraphQL statement on the three publish field ARNs', () => {
  t.volume.resourceCountIs('AWS::IAM::User', 1)
  const user = resourcesOf(t.volume, 'AWS::IAM::User')[0]
  assert.equal(user.Properties?.UserName, undefined, 'CloudFormation names the user')
  assert.equal(user.Properties?.Policies, undefined)
  assert.equal(user.Properties?.ManagedPolicyArns, undefined)
  for (const tpl of all()) tpl.resourceCountIs('AWS::IAM::AccessKey', 0)
  const pubPolicies = resourcesOf(t.data, 'AWS::IAM::Policy')
  assert.equal(pubPolicies.length, 1)
  const doc = pubPolicies[0].Properties.PolicyDocument
  assert.equal(doc.Statement.length, 1)
  const s = doc.Statement[0]
  assert.equal(s.Effect, 'Allow')
  assert.equal(s.Action, 'appsync:GraphQL')
  assert.equal(s.Resource.length, 3)
  for (const [i, field] of ['publishVolumeBatch', 'publishBlockTrades', 'publishSignalTrial'].entries()) {
    const arn = JSON.stringify(s.Resource[i])
    assert.match(arn, /arn:/)
    assert.match(arn, /:appsync:/)
    assert.match(arn, /:apis\//)
    assert.match(arn, new RegExp(`/types/Mutation/fields/${field}"`))
    assert.match(arn, /GraphQLAPI.*ApiId/, 'built from the API id')
  }
  assert.equal(pubPolicies[0].Properties.Users.length, 1, 'attached to the publisher user only')
  t.volume.hasOutput('VolumePublisherUserName', {})
})

test('no "*" in any action or resource of any new policy', () => {
  for (const tpl of all()) {
    for (const p of resourcesOf(tpl, 'AWS::IAM::Policy')) {
      for (const s of p.Properties.PolicyDocument.Statement) {
        for (const a of [].concat(s.Action)) assert.ok(!String(a).includes('*'), `action ${a}`)
        for (const r of ([] as unknown[]).concat(s.Resource)) assert.ok(typeof r !== 'string' || !r.includes('*'), `resource ${r}`)
        assert.ok(!JSON.stringify(s.Resource).includes('"*"'))
      }
    }
  }
})

test('stack references point only into VolumeStack (no dependency cycle)', () => {
  // Template.fromStack above already synthesised every stack; a cycle would have thrown there.
  const volumeJson = JSON.stringify(t.volume.toJSON())
  assert.ok(!/GraphQLAPI|volumeIngest/.test(volumeJson), 'VolumeStack references neither the API nor the Lambda')
})

test('control: the policy on the user inside VolumeStack would make a dependency cycle (this layout avoids it)', () => {
  const r = build(true) as { cycle: string | null }
  assert.match(String(r.cycle), /dependency cycle/)
})
