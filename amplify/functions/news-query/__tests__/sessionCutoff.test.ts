import { test } from 'node:test'
import assert from 'node:assert/strict'
import { priorSessionCutoff, toSqlUtc } from '../sessionCutoff'

const cut = (iso: string) => priorSessionCutoff(new Date(iso)).toISOString()

test('Tuesday goes back to Monday 3:30 PM ET (EST = UTC-5)', () => {
  assert.equal(cut('2026-12-22T15:00:00Z'), '2026-12-21T20:30:00.000Z')
})

test('Monday and Sunday go back to Friday 3:30 PM ET', () => {
  assert.equal(cut('2026-12-21T15:00:00Z'), '2026-12-18T20:30:00.000Z')
  assert.equal(cut('2026-12-20T15:00:00Z'), '2026-12-18T20:30:00.000Z')
})

test('Saturday goes back to Friday 3:30 PM ET', () => {
  assert.equal(cut('2026-12-19T15:00:00Z'), '2026-12-18T20:30:00.000Z')
})

test('uses the New York calendar day, not the UTC one', () => {
  // Mon 8 PM ET is already Tuesday in UTC: still Friday 3:30 PM.
  assert.equal(cut('2026-12-22T01:00:00Z'), '2026-12-18T20:30:00.000Z')
})

test('daylight saving time: 3:30 PM EDT = 19:30 UTC', () => {
  assert.equal(cut('2026-07-15T15:00:00Z'), '2026-07-14T19:30:00.000Z')
  // Monday after the March switch goes back to Friday, which was still EST.
  assert.equal(cut('2026-03-09T15:00:00Z'), '2026-03-06T20:30:00.000Z')
})

test('toSqlUtc formats a MySQL DATETIME in UTC', () => {
  assert.equal(toSqlUtc(new Date('2026-12-21T21:00:00Z')), '2026-12-21 21:00:00')
})

test('wantsSecurity: skipped only when the query leaves security out', async () => {
  const { wantsSecurity } = await import('../handler')
  assert.equal(wantsSecurity({ info: { selectionSetList: ['newsArticles', 'newsArticles/id'] } }), false)
  assert.equal(wantsSecurity({ info: { selectionSetList: ['security', 'security/ticker', 'newsArticles'] } }), true)
  assert.equal(wantsSecurity({ info: { selectionSetList: ['security/ticker'] } }), true)
  assert.equal(wantsSecurity({}), true)
})
