/**
 * CDK assertions on in-memory stacks. No AWS call, no `cdk synth` CLI, no `ampx`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App, NestedStack, Stack } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { Code, Function as LambdaFn, Runtime } from 'aws-cdk-lib/aws-lambda'
import { addUsageResources, USAGE_TABLE_ACTIONS } from '../usageResources'

function build() {
  const outdir = mkdtempSync(join(tmpdir(), 'usage-cdk-'))
  const app = new App({ outdir })
  const root = new Stack(app, 'amplify-test-sandbox', { env: { account: '111111111111', region: 'us-east-2' } })
  const fnStack = new NestedStack(root, 'function')
  const usageStack = new NestedStack(root, 'UsageStack')
  const lambda = new LambdaFn(fnStack, 'usageQuery', {
    runtime: Runtime.NODEJS_20_X, handler: 'index.handler', code: Code.fromInline('exports.handler = async () => null'),
  })
  const env: Record<string, string> = {}
  addUsageResources({
    usageStack, lambda,
    setEnv: (k, v) => { env[k] = v; lambda.addEnvironment(k, v) },
  })
  return {
    outdir, env,
    usage: Template.fromStack(usageStack),
    fn: Template.fromStack(fnStack),
    root: Template.fromStack(root),
  }
}

const t = build()
test.after(() => rmSync(t.outdir, { recursive: true, force: true }))

const resourcesOf = (tpl: Template, type: string) => Object.values(tpl.findResources(type)) as any[]

test('usage table: on-demand, pk/sk strings, TTL ttl, no streams, no PITR', () => {
  t.usage.resourceCountIs('AWS::DynamoDB::Table', 1)
  t.usage.hasResource('AWS::DynamoDB::Table', {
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
  const props = resourcesOf(t.usage, 'AWS::DynamoDB::Table')[0].Properties
  assert.equal(props.StreamSpecification, undefined)
  t.fn.resourceCountIs('AWS::DynamoDB::Table', 0)
  t.root.resourceCountIs('AWS::DynamoDB::Table', 0)
})

test('Lambda: table actions on the usage table only; env USAGE_TABLE', () => {
  const policies = resourcesOf(t.fn, 'AWS::IAM::Policy')
  const statements = policies.flatMap(p => p.Properties.PolicyDocument.Statement)
  const dynamo = statements.filter((s: any) => [].concat(s.Action).some((a: string) => a.startsWith('dynamodb:')))
  assert.equal(dynamo.length, 1)
  assert.deepEqual([].concat(dynamo[0].Action).sort(), [...USAGE_TABLE_ACTIONS].sort())
  assert.equal(dynamo[0].Effect, 'Allow')
  assert.equal([].concat(dynamo[0].Resource).length, 1)
  assert.equal(typeof t.env.USAGE_TABLE, 'string')
  assert.ok(t.env.USAGE_TABLE.length > 0)
})
