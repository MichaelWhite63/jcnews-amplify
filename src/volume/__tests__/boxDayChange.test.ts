// Watchlist Heatmap III: the day's price change: format and direction (the news boxes' colours:
// heatmap3Palette.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayChangeBadgeText, fmtDayChange } from '../../heatmapBadge'
import { dayChangeDir } from '../boxDayChange'

// ── Formatting: the one shared formatter ────────────────────────────────────

test('format: "▲ +2.4%" / "▼ −8.7%" / "0.0%", one decimal, a real minus sign (U+2212)', () => {
  assert.equal(dayChangeBadgeText(2.4), '▲ +2.4%')
  assert.equal(dayChangeBadgeText(-8.7), '▼ −8.7%')
  assert.equal(dayChangeBadgeText(0), '0.0%')
  assert.equal(dayChangeBadgeText(1.25), '▲ +1.3%', 'rounds to one decimal')
  assert.equal(dayChangeBadgeText(-12.34), '▼ −12.3%')
  assert.equal(dayChangeBadgeText(0.04), '0.0%', 'rounds to flat: no arrow')
  assert.equal(dayChangeBadgeText(-0.04), '0.0%', 'no "−0.0%"')
  assert.equal(dayChangeBadgeText(10), '▲ +10.0%')
  assert.ok(!dayChangeBadgeText(-3).includes('-'), 'never an ASCII hyphen')
  assert.deepEqual(fmtDayChange(-3), { arrow: '▼', num: '−3.0%' })
})

test('direction: up / down / flat follow the rounded value, as the arrow does', () => {
  assert.equal(dayChangeDir(2.4), 'up')
  assert.equal(dayChangeDir(-8.7), 'down')
  assert.equal(dayChangeDir(0), 'flat')
  assert.equal(dayChangeDir(0.04), 'flat')
  assert.equal(dayChangeDir(-0.04), 'flat')
  assert.equal(dayChangeDir(0.06), 'up')
  for (const p of [3, -3, 0, 0.04, -0.06]) {
    const a = fmtDayChange(p).arrow
    assert.equal(dayChangeDir(p), a === '▲' ? 'up' : a === '▼' ? 'down' : 'flat', String(p))
  }
})
