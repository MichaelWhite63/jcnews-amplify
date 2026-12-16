// Watchlist Heatmap III palette (HEATMAP_III_DESIGN.md, item 5): every text / background pair meets WCAG 4.5:1, every
// graphic 3:1, in both themes and in the hover / selected / alert states; heatmap3.css agrees with palette.ts.
// HM3_CONTRAST_TABLE=1 prints the table (for the design doc).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { contrast, HM3, over } from '../heatmap3/palette'

const css = readFileSync(new URL('../heatmap3/heatmap3.css', import.meta.url), 'utf8').toLowerCase()
const { high, mid, badge, newMark, ring, dark, light } = HM3
const onBadge = (fill: string) => over(badge.bg, badge.alpha, fill)

/** [what, text, background] */
const TEXT: [string, string, string][] = [
  ['High tile text / price / prev close label / headline', high.text, high.fill],
  ['Medium tile text / price / prev close label / headline', mid.text, mid.fill],
  ...[high.fill, mid.fill].flatMap((f): [string, string, string][] => [
    [`badge + meta pill text on ${f}`, badge.text, onBadge(f)],
    [`day change up on badge over ${f}`, badge.up, onBadge(f)],
    [`day change down on badge over ${f}`, badge.down, onBadge(f)],
    [`day change flat on badge over ${f}`, badge.flat, onBadge(f)],
  ]),
  ['NEW marker', newMark.text, newMark.bg],
  ['High tag (strip, side panel)', high.text, high.fill],
  ['Medium tag (strip, side panel)', mid.text, mid.fill],
  ['Alert tag', newMark.text, newMark.bg],
  ...([dark.card, dark.page, dark.panel] as string[]).flatMap((bg): [string, string, string][] => [
    [`dark text on ${bg}`, dark.text, bg], [`dark up on ${bg}`, dark.up, bg], [`dark down on ${bg}`, dark.down, bg],
  ]),
  ...([light.card, light.page] as string[]).flatMap((bg): [string, string, string][] => [
    [`light text on ${bg}`, light.text, bg], [`light up on ${bg}`, light.up, bg], [`light down on ${bg}`, light.down, bg],
  ]),
  ['New tiles strip / Apply button text', '#f0f2f8', '#0d0f14'],
  ['New tiles button text', '#ffffff', high.fill],
]

/** [what, graphic colours (best of them counts), background] */
const GRAPHIC: [string, string[], string][] = [
  ...[high.fill, mid.fill].flatMap((f): [string, string[], string][] => [
    [`hover / selected ring on ${f}`, [ring.dark, ring.light], f],
    [`alert ring on ${f}`, [ring.alert, ring.dark], f],
    [`gauge (track or outline) on ${f}`, ['#151923', '#e2e8f0'], f],
  ]),
  ...([dark.card, dark.panel] as string[]).flatMap((bg): [string, string[], string][] => [
    [`dark curve High flag on ${bg}`, [dark.flagHigh], bg], [`dark curve Medium flag on ${bg}`, [dark.flagMid], bg],
  ]),
  ...([light.card, light.page] as string[]).flatMap((bg): [string, string[], string][] => [
    [`light curve High flag on ${bg}`, [light.flagHigh], bg], [`light curve Medium flag on ${bg}`, [light.flagMid], bg],
  ]),
]

test('every Heatmap III text pair meets 4.5:1', () => {
  const rows: string[] = []
  for (const [what, fg, bg] of TEXT) {
    const c = contrast(fg, bg)
    rows.push(`| ${what} | ${fg} on ${bg} | ${c.toFixed(2)}:1 |`)
    assert.ok(c >= 4.5, `${what}: ${fg} on ${bg} = ${c.toFixed(2)}`)
  }
  for (const [what, fgs, bg] of GRAPHIC) {
    const c = Math.max(...fgs.map(f => contrast(f, bg)))
    rows.push(`| ${what} (graphic) | ${fgs.join(' + ')} on ${bg} | ${c.toFixed(2)}:1 |`)
    assert.ok(c >= 3, `${what}: ${c.toFixed(2)}`)
  }
  if (process.env.HM3_CONTRAST_TABLE === '1') console.log(rows.join('\n'))
})

test('the proposed #e11d48 is below 4.5:1 on the dark panel (why lighter shades are used there)', () => {
  assert.ok(contrast('#e11d48', dark.panel) < 4.5)
  assert.ok(contrast('#fb7185', onBadge(mid.fill)) < 4.5, 'and why the badge uses #fda4af')
})

test('heatmap3.css holds the palette.ts colours', () => {
  for (const c of [high.fill, high.text, mid.fill, mid.text, badge.up, badge.down, badge.flat, newMark.bg, newMark.text,
    ring.dark, ring.light, ring.alert, dark.up, dark.down, light.up, light.down, dark.flagHigh, dark.flagMid, light.flagHigh, light.flagMid]) {
    assert.ok(css.includes(c.toLowerCase()), c)
  }
  assert.ok(css.includes('rgba(13, 15, 20, 0.78)'), 'meta pill = badge background')
})

test('hover and selected never change the fill (no brightness filter); reduced motion stops the pulse', () => {
  assert.match(css, /\.hm3 \.viz-box:hover \.viz-secs \{ filter: none;/)
  assert.ok(!/:hover[^{]*\{[^}]*background/.test(css.replace(/\.hm3-newtiles button[^}]*\}/, '')), 'no hover background change on tiles')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^]*animation: none !important/)
  assert.ok(!/#dc2626|#f59e0b/.test(css), 'no red / amber importance colours')
})

test('legend, quiet line and hints use the primary text colour (secondary is 4.44:1 on the light page)', () => {
  assert.ok(contrast('#6b7280', light.page) < 4.5)
  assert.match(css, /\.hm3 \.viz-legend, \.hm3 \.viz-quiet, \.hm3 \.viz-sub, \.hm3 \.viz-empty, \.hm3 \.vstripe-legend, \.hm3 \.viz-story small \{ color: var\(--text-primary\); \}/)
})

test('every Heatmap III rule is scoped (Heatmap I / II never match it)', () => {
  const selectors = css.replace(/\/\*[^]*?\*\//g, '').replace(/@keyframes[^{]*\{([^{}]*\{[^}]*\})*[^}]*\}/g, '')
    .match(/[^{}]+(?=\{)/g)!.map(s => s.trim()).filter(s => s && !s.startsWith('@'))
  for (const group of selectors) {
    for (const sel of group.split(',').map(s => s.trim())) {
      assert.ok(/\.hm3|\.vol-spark-band|:root/.test(sel), sel)
    }
  }
})
