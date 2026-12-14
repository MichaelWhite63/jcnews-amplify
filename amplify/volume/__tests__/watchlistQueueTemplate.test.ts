/** Static checks of infra/volume-watchlist-queue.yaml (JSON-compatible YAML: comment lines, then one JSON object). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(new URL('../../../infra/volume-watchlist-queue.yaml', import.meta.url))
const text = readFileSync(file, 'utf8')
const tpl = JSON.parse(text.split('\n').filter(l => !l.startsWith('#')).join('\n'))
const R = tpl.Resources
const byType = (t: string) => Object.entries(R).filter(([, r]: any) => r.Type === t) as [string, any][]

test('template parses; parameters TopicArn and EnvName', () => {
  assert.deepEqual(Object.keys(tpl.Parameters).sort(), ['EnvName', 'TopicArn'])
  assert.match('arn:aws:sns:us-east-2:111111111111:sendTickerFromApolloServerToAmplify', new RegExp(tpl.Parameters.TopicArn.AllowedPattern))
  assert.doesNotMatch('arn:aws:sns:us-east-2:111111111111:otherTopic', new RegExp(tpl.Parameters.TopicArn.AllowedPattern))
  assert.ok(!/!Ref|!GetAtt|!Sub/.test(text.split('\n').filter(l => !l.startsWith('#')).join('\n')), 'no short-form tags')
})

test('queue: 1-day retention (DLQ 2 days: messages hold emails), 20 s long polling, 60 s visibility, SSE-SQS, DLQ after 5 receives', () => {
  const q = R.WatchlistQueue.Properties
  assert.equal(R.WatchlistQueue.Type, 'AWS::SQS::Queue')
  assert.equal(q.MessageRetentionPeriod, 86400)
  assert.equal(R.WatchlistDeadLetterQueue.Properties.MessageRetentionPeriod, 172800)
  assert.equal(q.VisibilityTimeout, 60)
  assert.deepEqual(Object.keys(q).sort(), ['MessageRetentionPeriod', 'QueueName', 'ReceiveMessageWaitTimeSeconds', 'RedrivePolicy', 'SqsManagedSseEnabled', 'VisibilityTimeout'])
  assert.deepEqual(Object.keys(R.WatchlistDeadLetterQueue.Properties).sort(), ['MessageRetentionPeriod', 'QueueName', 'SqsManagedSseEnabled'])
  assert.deepEqual(Object.keys(R).sort(), ['WatchlistDeadLetterQueue', 'WatchlistQueue', 'WatchlistQueuePolicy', 'WatchlistReaderUser', 'WatchlistSubscription'])
  assert.equal(q.ReceiveMessageWaitTimeSeconds, 20)
  assert.equal(q.SqsManagedSseEnabled, true)
  assert.deepEqual(q.RedrivePolicy, { deadLetterTargetArn: { 'Fn::GetAtt': ['WatchlistDeadLetterQueue', 'Arn'] }, maxReceiveCount: 5 })
  assert.equal(R.WatchlistDeadLetterQueue.Properties.SqsManagedSseEnabled, true)
  assert.equal(byType('AWS::SQS::Queue').length, 2)
})

test('queue policy: only the topic (aws:SourceArn) may sqs:SendMessage', () => {
  const [[, pol]] = byType('AWS::SQS::QueuePolicy')
  assert.deepEqual(pol.Properties.Queues, [{ Ref: 'WatchlistQueue' }])
  const st = pol.Properties.PolicyDocument.Statement
  assert.equal(st.length, 1)
  assert.equal(st[0].Effect, 'Allow')
  assert.deepEqual(st[0].Principal, { Service: 'sns.amazonaws.com' })
  assert.equal(st[0].Action, 'sqs:SendMessage')
  assert.deepEqual(st[0].Resource, { 'Fn::GetAtt': ['WatchlistQueue', 'Arn'] })
  assert.deepEqual(st[0].Condition, { ArnEquals: { 'aws:SourceArn': { Ref: 'TopicArn' } } })
})

test('subscription: sqs protocol, raw delivery off, no filter policy', () => {
  const [[, sub]] = byType('AWS::SNS::Subscription')
  assert.equal(sub.Properties.Protocol, 'sqs')
  assert.equal(sub.Properties.RawMessageDelivery, false)
  assert.deepEqual(sub.Properties.TopicArn, { Ref: 'TopicArn' })
  assert.deepEqual(sub.Properties.Endpoint, { 'Fn::GetAtt': ['WatchlistQueue', 'Arn'] })
  assert.equal(sub.Properties.FilterPolicy, undefined)
  assert.equal(byType('AWS::SNS::Topic').length, 0, 'the existing topic is not managed here')
})

test('reader user: no name, no access key, only Receive/Delete/GetQueueAttributes on this queue', () => {
  const users = byType('AWS::IAM::User')
  assert.equal(users.length, 1)
  const u = users[0][1].Properties
  assert.equal(u.UserName, undefined)
  assert.equal(u.ManagedPolicyArns, undefined)
  assert.equal(u.Policies.length, 1)
  const st = u.Policies[0].PolicyDocument.Statement
  assert.equal(st.length, 1)
  assert.deepEqual([...st[0].Action].sort(), ['sqs:DeleteMessage', 'sqs:GetQueueAttributes', 'sqs:ReceiveMessage'])
  assert.deepEqual(st[0].Resource, { 'Fn::GetAtt': ['WatchlistQueue', 'Arn'] })
  assert.equal(byType('AWS::IAM::AccessKey').length, 0)
})

test('no "*" in any action or resource; outputs queue URL, queue ARN, user name', () => {
  const walk = (v: any, f: (s: any) => void) => {
    if (Array.isArray(v)) v.forEach(x => walk(x, f))
    else if (v && typeof v === 'object') { if ('Action' in v || 'Resource' in v) f(v); Object.values(v).forEach(x => walk(x, f)) }
  }
  let n = 0
  walk(R, (s) => {
    n++
    for (const a of [].concat(s.Action ?? [])) assert.ok(!String(a).includes('*'), String(a))
    assert.ok(!JSON.stringify(s.Resource ?? '').includes('*'))
  })
  assert.ok(n >= 2)
  assert.deepEqual(Object.keys(tpl.Outputs).sort(), ['DeadLetterQueueArn', 'QueueArn', 'QueueUrl', 'ReaderUserName'])
  assert.ok(!/585768142838|amazonaws\.com\/\d/.test(text), 'no real account id or queue URL in the template')
})
