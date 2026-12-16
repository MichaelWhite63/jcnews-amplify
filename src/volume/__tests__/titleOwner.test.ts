import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTitleOwner } from '../titleOwner'

test('no prefix: every write is exactly the old title (flag off is unchanged)', () => {
  const writes: string[] = []
  const o = createTitleOwner(t => writes.push(t), 'Vite')
  o.setBaseTitle('JC News - AAPL')
  o.show('● MSFT US – new')
  o.show('JC News - MSFT')          // handoff "normal" frame while App has not caught up yet
  o.setBaseTitle('JC News - MSFT')
  o.show('JC News - MSFT')
  assert.deepEqual(writes, ['JC News - AAPL', '● MSFT US – new', 'JC News - MSFT', 'JC News - MSFT', 'JC News - MSFT'])
})

test('prefix: "(3) JC News - TICKER", removed at 0', () => {
  const writes: string[] = []
  const o = createTitleOwner(t => writes.push(t))
  o.setBaseTitle('JC News - NVDA')
  o.setPrefix('(3)')
  o.setPrefix('(3)')                // unchanged: no write
  o.setPrefix('')
  assert.deepEqual(writes, ['JC News - NVDA', '(3) JC News - NVDA', 'JC News - NVDA'])
})

test('handoff flash restores the prefixed title, and a count change during the flash is not lost', () => {
  const writes: string[] = []
  const o = createTitleOwner(t => writes.push(t))
  o.setBaseTitle('JC News - AAPL')
  o.setPrefix('(2)')
  // Another tab hands over MSFT: App switches ticker, then the flash alternates alert / normal.
  o.setBaseTitle('JC News - MSFT')
  o.show('● MSFT US – new')
  o.setPrefix('(3)')                // a new cross arrives mid-flash: does not overwrite the alert frame
  assert.equal(writes[writes.length - 1], '● MSFT US – new')
  o.show('JC News - MSFT')          // flash ends on the plain title...
  assert.equal(writes[writes.length - 1], '(3) JC News - MSFT', '...which restores the prefixed one')
  assert.equal(o.current(), '(3) JC News - MSFT')
})

test('flag off (VITE_HEATMAP_III unset): setAlertPrefix changes nothing', () => {
  const writes: string[] = []
  const o = createTitleOwner(t => writes.push(t))
  o.setBaseTitle('JC News - NVDA')
  o.setPrefix('(3)')
  o.setAlertPrefix('⚑2')
  assert.equal(o.current(), '(3) JC News - NVDA')
  assert.deepEqual(writes, ['JC News - NVDA', '(3) JC News - NVDA'])
})
