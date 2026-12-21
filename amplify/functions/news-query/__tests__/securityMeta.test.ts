import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandMetaTickers, MAX_SECURITY_META_TICKERS } from '../handler'
import { generatedSchema } from '../../volume-ingest/__tests__/generatedSchema'
import { parse, type ObjectTypeDefinitionNode } from 'graphql'

test('expandMetaTickers trims, uppercases, deduplicates, and expands bare / US forms', () => {
  const res = expandMetaTickers([' aapl ', 'AAPL', 'msft us', 'NVDA US', '', null, 'VOD LN'])
  assert.deepEqual(res.requested, ['AAPL', 'MSFT US', 'NVDA US', 'VOD LN'])
  assert.deepEqual(res.lookupKeys, ['AAPL', 'AAPL US', 'MSFT US', 'MSFT', 'NVDA US', 'NVDA', 'VOD LN'])
})

test('expandMetaTickers handles empty input and caps at max', () => {
  assert.deepEqual(expandMetaTickers([]), { requested: [], lookupKeys: [] })
  assert.deepEqual(expandMetaTickers(null), { requested: [], lookupKeys: [] })
  const many = Array.from({ length: MAX_SECURITY_META_TICKERS + 40 }, (_, i) => 'T' + i)
  const capped = expandMetaTickers(many)
  assert.equal(capped.requested.length, MAX_SECURITY_META_TICKERS)
})

test('GraphQL schema exposes getSecurityMeta with SecurityMeta return type', () => {
  const doc = parse(generatedSchema().transformSdl)
  const query = doc.definitions.find(
    (d): d is ObjectTypeDefinitionNode => d.kind === 'ObjectTypeDefinition' && d.name.value === 'Query'
  )
  assert.ok(query)
  const field = query.fields?.find(f => f.name.value === 'getSecurityMeta')
  assert.ok(field, 'Query.getSecurityMeta should exist')
  const metaType = doc.definitions.find(
    (d): d is ObjectTypeDefinitionNode => d.kind === 'ObjectTypeDefinition' && d.name.value === 'SecurityMeta'
  )
  assert.ok(metaType, 'SecurityMeta type should exist')
  const names = (metaType.fields ?? []).map(f => f.name.value)
  assert.deepEqual(names, ['ticker', 'companyName', 'sector', 'marketCap'])
})
