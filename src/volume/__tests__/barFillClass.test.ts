import test from 'node:test'
import assert from 'node:assert/strict'
import { barFillClass } from '../volumeModel.ts'

test('barFillClass colors flagged bars green/red/flat by price direction and keeps unflagged grey', () => {
  assert.equal(barFillClass(false, 4.2), 'vol-bg0')
  assert.equal(barFillClass(false, -3.5), 'vol-bg0')
  assert.equal(barFillClass(true, 1.8), 'vol-bar-up')
  assert.equal(barFillClass(true, -0.4), 'vol-bar-down')
  assert.equal(barFillClass(true, 0.02), 'vol-bar-flat')
  assert.equal(barFillClass(true, -0.02), 'vol-bar-flat')
  assert.equal(barFillClass(true, null), 'vol-bar-flat')
})
