/**
 * The volume operations as Amplify renders them, offline (generatedSchema.ts): who may call what, and the exact
 * argument and input type names the publisher and the UI rely on.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, type FieldDefinitionNode, type ObjectTypeDefinitionNode } from 'graphql'
import { appsyncGraphqlSchema, generatedSchema } from './generatedSchema'

function rootField(sdl: string, type: 'Query' | 'Mutation' | 'Subscription', name: string): FieldDefinitionNode {
  const doc = parse(sdl, { noLocation: true })
  for (const d of doc.definitions) {
    if ((d.kind === 'ObjectTypeDefinition' || d.kind === 'ObjectTypeExtension') && d.name.value === type) {
      const f = (d as ObjectTypeDefinitionNode).fields?.find(x => x.name.value === name)
      if (f) return f
    }
  }
  throw new Error(`${type}.${name} not found`)
}
const directives = (f: FieldDefinitionNode) => (f.directives ?? []).map(d => d.name.value).sort()

test('Amplify schema (transform input): publish is guest IAM only, reads are custom (Lambda authorizer) only', () => {
  const { transformSdl } = generatedSchema()
  const rules = (type: 'Query' | 'Mutation' | 'Subscription', name: string) => {
    const line = transformSdl.split('\n').find(l => l.trimStart().startsWith(`${name}(`) || l.trimStart().startsWith(`${name}:`))!
    assert.ok(line, `${type}.${name}`)
    return /@auth\(rules: \[(.*?)\]\)/.exec(line)?.[1]
  }
  assert.equal(rules('Mutation', 'publishVolumeBatch'), '{allow: public, provider: iam}')
  assert.equal(rules('Query', 'getVolumeSnapshot'), '{allow: custom}')
  assert.equal(rules('Subscription', 'onVolumeBatch'), '{allow: custom}')
})

test('generated AppSync schema: auth directives of the three volume operations', () => {
  const { appsyncSdl } = generatedSchema()
  // publishVolumeBatch: IAM only. Never reachable with a browser session (no @aws_lambda).
  assert.deepEqual(directives(rootField(appsyncSdl, 'Mutation', 'publishVolumeBatch')), ['aws_iam'])
  // FINDING (A1/A2): the reads are NOT Lambda-only in the generated schema. Gen 2 adds @aws_iam to every field when
  // IAM mode is on ("generic IAM": IAM principals outside the identity pool). Whether the identity pool's guest role
  // gets through is decided by the generated auth resolver; the handler also rejects identity-pool callers
  // (authorizeReader). Phase B (B1) verifies with real guest credentials. If Amplify ever drops @aws_iam here,
  // this assertion fails and the runbook note can be removed.
  assert.deepEqual(directives(rootField(appsyncSdl, 'Query', 'getVolumeSnapshot')), ['aws_iam', 'aws_lambda'])
  assert.deepEqual(directives(rootField(appsyncSdl, 'Subscription', 'onVolumeBatch')), ['aws_iam', 'aws_lambda', 'aws_subscribe'])
  const sub = rootField(appsyncSdl, 'Subscription', 'onVolumeBatch').directives!.find(d => d.name.value === 'aws_subscribe')!
  assert.match(JSON.stringify(sub.arguments), /publishVolumeBatch/)
})

test('generated AppSync schema: argument shapes and input type names the publisher and UI use', () => {
  const s = appsyncGraphqlSchema()
  const pub = s.getMutationType()!.getFields().publishVolumeBatch
  assert.deepEqual(pub.args.map(a => `${a.name}: ${a.type}`), ['status: VolumeStatusInput!', 'alerts: [VolumeAlertInput]'])
  assert.equal(String(pub.type), 'VolumeBatch')
  const snap = s.getQueryType()!.getFields().getVolumeSnapshot
  assert.deepEqual(snap.args.map(a => `${a.name}: ${a.type}`), ['scope: String', 'tickers: [String]', 'sessionDate: AWSDate'])
  assert.equal(String(snap.type), 'VolumeSnapshot')
  assert.equal(String(s.getSubscriptionType()!.getFields().onVolumeBatch.type), 'VolumeBatch')
  const field = (t: string, f: string) => String((s.getType(t) as any).getFields()[f].type)
  assert.equal(field('VolumeStatus', 'countAtOrAbove'), 'AWSJSON')
  assert.equal(field('VolumeStatusInput', 'countAtOrAbove'), 'AWSJSON')
  assert.equal(field('VolumeAlert', 'cumVol'), 'Float', 'volumes are Float (Int is 32-bit)')
  assert.equal(field('VolumeAlertInput', 'detectedAt'), 'AWSDateTime!')
})
