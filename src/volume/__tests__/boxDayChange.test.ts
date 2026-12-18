// Watchlist Heatmap III: the day's price change: format, direction class, and the "Volume, no news" tile colours (the
// news boxes' colours: heatmap3Palette.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dayChangeBadgeText, fmtDayChange } from '../../heatmapBadge'
import { contrastRatio } from '../volumeModel'
import { DAY_CHANGE_COLORS, dayChangeClass, dayChangeDir } from '../boxDayChange'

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

test('colour class: up / down / flat follow the rounded value, as the arrow does', () => {
  assert.equal(dayChangeDir(2.4), 'up')
  assert.equal(dayChangeDir(-8.7), 'down')
  assert.equal(dayChangeDir(0), 'flat')
  assert.equal(dayChangeDir(0.04), 'flat')
  assert.equal(dayChangeDir(-0.04), 'flat')
  assert.equal(dayChangeDir(0.06), 'up')
  assert.equal(dayChangeClass(-1), 'vdc-down')
  for (const p of [3, -3, 0, 0.04, -0.06]) {
    const a = fmtDayChange(p).arrow
    assert.equal(dayChangeDir(p), a === '▲' ? 'up' : a === '▼' ? 'down' : 'flat', String(p))
  }
})

// ── Colours: CSS agrees with DAY_CHANGE_COLORS; WCAG contrast >= 4.5:1 ───────

test('dayChange.css uses DAY_CHANGE_COLORS in both themes', () => {
  const css = readFileSync(new URL('../dayChange.css', import.meta.url), 'utf8').toLowerCase()
  const c = DAY_CHANGE_COLORS
  for (const d of ['up', 'down', 'flat'] as const) {
    assert.ok(css.includes(`--vdc-tile-${d}: ${c.tileDark[d]}`), `tile dark ${d}`)
    assert.equal(css.split(`--vdc-tile-${d}: ${c.tileLight[d]}`).length - 1, 2, `tile light ${d} (.light and prefers light)`)
  }
})

test('contrast: tile text >= 4.5:1 in both themes, also hovered', () => {
  for (const t of [DAY_CHANGE_COLORS.tileDark, DAY_CHANGE_COLORS.tileLight]) {
    for (const d of ['up', 'down', 'flat'] as const) {
      for (const bg of [t.bg, t.hover]) assert.ok(contrastRatio(t[d], bg) >= 4.5, `tile ${d} on ${bg}: ${contrastRatio(t[d], bg).toFixed(2)}`)
    }
  }
})
