// Heatmap III's visual-alert count in the tab title, through titleOwner, next to the volume prefix
// (HEATMAP_III_DESIGN.md, item 7). This file runs with VITE_HEATMAP_III on (Vite env shim, cssStub.mjs).
;(globalThis as any).__VITE_ENV__ = { DEV: false, VITE_VOLUME_PAGE: 'true', VITE_HEATMAP_III: 'true' }
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('alert count before the volume prefix; each part comes and goes on its own; a flash still wins', async () => {
  const { createTitleOwner } = await import('../titleOwner')
  const writes: string[] = []
  const o = createTitleOwner(t => writes.push(t))
  o.setBaseTitle('JC News - NVDA')
  o.setPrefix('(3)')
  o.setAlertPrefix('⚑2')
  assert.equal(o.current(), '⚑2 (3) JC News - NVDA')
  o.setPrefix('')
  assert.equal(o.current(), '⚑2 JC News - NVDA')
  o.setPrefix('(4)')
  o.show('● MSFT US – new')
  o.setAlertPrefix('⚑3')
  assert.equal(o.current(), '● MSFT US – new', 'the handoff flash is not overwritten')
  o.show('JC News - NVDA')
  assert.equal(o.current(), '⚑3 (4) JC News - NVDA')
  o.setAlertPrefix('')
  assert.equal(o.current(), '(4) JC News - NVDA', 'the volume prefix is untouched')
  assert.deepEqual(writes, ['JC News - NVDA', '(3) JC News - NVDA', '⚑2 (3) JC News - NVDA', '⚑2 JC News - NVDA',
    '⚑2 (4) JC News - NVDA', '● MSFT US – new', '⚑3 (4) JC News - NVDA', '(4) JC News - NVDA'])
})
