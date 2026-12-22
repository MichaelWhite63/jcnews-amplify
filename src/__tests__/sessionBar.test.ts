import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withSessionBar } from '../sessionBar.ts'

const kinds = (times: number[], cutoff: number) =>
  withSessionBar(times, cutoff, t => t).map(i => (i.kind === 'bar' ? 'bar' : i.article))

test('bar sits above the first story older than the cutoff', () => {
  assert.deepEqual(kinds([30, 20, 9, 5], 10), [30, 20, 'bar', 9, 5])
})

test('bar goes at the end when every story is newer than the cutoff', () => {
  assert.deepEqual(kinds([30, 20], 10), [30, 20, 'bar'])
})

test('bar comes first when every story is older', () => {
  assert.deepEqual(kinds([9, 5], 10), ['bar', 9, 5])
})

test('bar alone when nothing shows', () => {
  assert.deepEqual(kinds([], 10), ['bar'])
})

test('a story exactly at the cutoff stays above the bar', () => {
  assert.deepEqual(kinds([10, 9], 10), [10, 'bar', 9])
})
