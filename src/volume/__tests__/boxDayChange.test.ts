// Watchlist Heatmap II: the day's price change on every news box (CLAUDE_PROMPT_HEATMAP_BOX_PRICE_CHANGE.md): the
// shared formatter, the colour classes and their contrast, the badge-or-pill rule with real section geometry from the
// component, and the rendered markup.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NOW_MS, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import type { NewsArticle } from '../../djStory'
import type { HeatmapSectionGeom, HeatmapStripe } from '../../WatchlistHeatmap'
import { badgeBottom, badgePct, dayChangeBadgeText, fmtDayChange } from '../../heatmapBadge'
import { fitHeadline, HL_GAP, HL_LINE } from '../../heatmapHeadlineFit'
import type { VolumeFeed } from '../useVolumeFeed'
import { contrastRatio, emptyFeed, type VolumeAlert } from '../volumeModel'
import { gaugeGeom } from '../stripeModel'
import {
  boxDayChange, DAY_CHANGE_COLORS, dayChangeClass, dayChangeDir, fitAroundPill, PILL_GAP, PILL_INSET, SMALL_BOX,
  type Rect, type Sections,
} from '../boxDayChange'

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

const hex = (c: number[]) => '#' + c.map(v => Math.round(Math.min(255, v)).toString(16).padStart(2, '0')).join('')
const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const over = (fg: string, a: number, bg: string) => hex(rgb(fg).map((v, i) => a * v + (1 - a) * rgb(bg)[i]))
const NEWS = { high: '#dc2626', mid: '#f59e0b' }

test('dayChange.css uses DAY_CHANGE_COLORS (pill background, box colours, tile colours in both themes)', () => {
  const css = readFileSync(new URL('../dayChange.css', import.meta.url), 'utf8').toLowerCase()
  const c = DAY_CHANGE_COLORS
  const [r, g, b] = rgb(c.pillBg)
  assert.ok(css.includes(`background: rgba(${r}, ${g}, ${b}, ${c.pillAlpha})`), 'pill background')
  const watchCss = readFileSync(new URL('../../watchlistViz.css', import.meta.url), 'utf8')
  assert.ok(watchCss.includes(`background: rgba(${r}, ${g}, ${b}, ${c.pillAlpha})`), 'same as the ticker badge')
  for (const d of ['up', 'down', 'flat'] as const) {
    assert.ok(css.includes(`.vdc-pill.vdc-${d}, .viz-badge-pct.vdc-${d} { color: ${c.box[d]}; }`), `box ${d}`)
    assert.ok(css.includes(`--vdc-tile-${d}: ${c.tileDark[d]}`), `tile dark ${d}`)
    assert.equal(css.split(`--vdc-tile-${d}: ${c.tileLight[d]}`).length - 1, 2, `tile light ${d} (.light and prefers light)`)
  }
  assert.match(css, /\.viz-badge-pct\.vdc-up, \.viz-badge-pct\.vdc-down, \.viz-badge-pct\.vdc-flat \{ opacity: 1; \}/)
  assert.match(css, /\.vdc-pill \{[^}]*pointer-events: none;/s)
})

test('contrast: box text >= 4.5:1 on the pill over red and amber (also brightened by hover / glow); tiles in both themes', () => {
  const c = DAY_CHANGE_COLORS
  for (const [name, fill] of Object.entries(NEWS)) {
    for (const k of [1, 1.12, 1.25]) { // .viz-box:hover / .new glow brighten the fill under the pill
      const bg = over(c.pillBg, c.pillAlpha, hex(rgb(fill).map(v => v * k)))
      for (const d of ['up', 'down', 'flat'] as const) {
        assert.ok(contrastRatio(c.box[d], bg) >= 4.5, `${d} on ${name} x${k}: ${contrastRatio(c.box[d], bg).toFixed(2)}`)
      }
    }
  }
  for (const t of [c.tileDark, c.tileLight]) {
    for (const d of ['up', 'down', 'flat'] as const) {
      for (const bg of [t.bg, t.hover]) assert.ok(contrastRatio(t[d], bg) >= 4.5, `tile ${d} on ${bg}: ${contrastRatio(t[d], bg).toFixed(2)}`)
    }
  }
})

// ── Placement: real geometry from the component ──────────────────────────────

const row = (id: number, ticker: string, importance: string): NewsArticle => ({
  id, ticker, headline: `Headline ${id} for ${ticker} with enough words to wrap over a few lines`, summary: '', article: '',
  publishedDate: new Date(NOW_MS - id * 60000).toISOString(), source: 'Dow Jones', url: '', importance, category: 'MKTS',
  djAccessionNumber: null, djSeq: null, djTakeId: null, djHot: null, djCorrected: null, djTemp: null, djDisplayTime: null, djCodes: null,
})
/** One ticker: a single box filling the whole map, so the map size is the box size. */
const oneBox = (ticker: string, high: number, medium: number) => [
  ...Array.from({ length: high }, (_, i) => row(i + 1, ticker, '2')),
  ...Array.from({ length: medium }, (_, i) => row(high + i + 1, ticker, '5')),
]
const SPLITS = [[2, 1], [1, 0], [0, 1], [1, 5], [5, 1]] as const
const BOXES = [
  [300, 220], [260, 190], [220, 160], [200, 150], [160, 120], [140, 100], [120, 90], [100, 80], [90, 60], [80, 70],
  [60, 40], [50, 30], [44, 40], [120, 300], [150, 284], [213, 300], [100, 240], [93, 180], [400, 120], [600, 90], [500, 72],
] as const
const TICKERS = ['MU US', 'ASM US', 'NVDA US', 'GOOGL US']
const PCTS = [1.2, -8.7, -12.34, 0, null]

/** Renders one box through WatchlistHeatmap with a recording stripe; returns the sections it passes to box(). */
async function sectionsOf(ticker: string, w: number, h: number, high: number, medium: number, pct: number | null) {
  const { WatchlistHeatmap, renderToStaticMarkup, createElement } = await loadHeatmapII()
  let got: Sections | null = null
  const stripe: HeatmapStripe = {
    width: (bw, bh) => gaugeGeom(bw, bh).reserve, node: () => null, label: () => '',
    box: (_t, _w, _h, secs) => { got = secs; return { node: null, fit: secs, pctClass: '' } },
  }
  seedSize({ w, h })
  renderToStaticMarkup(createElement(WatchlistHeatmap, {
    feed: oneBox(ticker, high, medium), nowMs: NOW_MS, watching: [ticker], displayTicker, renderStory: () => null,
    stripe, dayChange: () => pct,
  }))
  seedSize(null)
  assert.ok(got, `box() called for ${w}x${h}`)
  return got as Sections
}

const clearOf = (r: Rect, x0: number, x1: number, y0: number, y1: number) =>
  x1 <= r.x || x0 >= r.x + r.w || y1 + PILL_GAP <= r.y || y0 >= r.y + r.h + PILL_GAP

test('placement table: badge when it fits, else a pill that clears the badge, gauge room, counts and headlines', async () => {
  const seen = new Set<string>()
  for (const [w, h] of BOXES) for (const [hi, md] of SPLITS) for (const tk of TICKERS) for (const pct of PCTS) {
    const secs = await sectionsOf(tk, w, h, hi, md, pct)
    const len = displayTicker(tk).length
    const reserve = gaugeGeom(w, h).reserve
    const right = reserve > 0 ? w - reserve : w - 8
    const d = boxDayChange({ boxW: w, boxH: h, tickerLen: len, pct, reserve, secs })
    const at = `${w}x${h} ${hi}H/${md}M ${tk} ${pct}`
    if (pct === null) { assert.deepEqual(d, { where: 'none', why: 'nodata' }, at); continue }
    if (!(w > 44 && h > 28)) { assert.deepEqual(d, { where: 'none', why: 'nobadge' }, at); continue }
    if (badgePct(w, h, len, pct, right) !== null) { assert.equal(d.where, 'badge', at); seen.add('badge'); continue }
    if (d.where === 'badge') assert.fail(`${at}: the badge has no room`)
    if (d.where === 'none') { seen.add('dropped'); continue }
    const r = d.rect
    seen.add(`pill-${d.spot}`).add(`pill-${h > w ? 'tall' : 'wide'}`).add(`pill-${hi && md ? 'both' : hi ? 'high' : 'medium'}`)
    if (Math.min(w, h) < SMALL_BOX) seen.add('pill-small')
    assert.equal(d.text, dayChangeBadgeText(pct), at)
    assert.ok(r.x >= PILL_INSET && r.y + r.h <= h - PILL_INSET, `${at}: inside the box`)
    assert.ok(r.y >= badgeBottom(w, h) + PILL_GAP, `${at}: below the badge`)
    assert.ok(r.x + r.w + PILL_GAP <= right, `${at}: left of the gauge room`)
    if (Math.min(w, h) < SMALL_BOX) continue // no count or headline drawn
    const fit = fitAroundPill(secs, r)
    for (const lvl of ['High', 'Medium'] as const) {
      const g = secs[lvl] as HeatmapSectionGeom | undefined
      if (!g) continue
      const mid = g.y + g.h / 2, cx = g.x + g.w / 2 - g.shift
      // The count alone (no headline): centred on the section, nSize tall (horizontally: the section, conservatively).
      assert.ok(clearOf(r, g.x, g.x + g.w, mid - g.nSize / 2, mid + g.nSize / 2), `${at}: ${lvl} count`)
      const f = fitHeadline(fit[lvl]!)
      if (!f) continue
      const bh = g.nSize + HL_GAP + f.lines * f.fontSize * HL_LINE
      assert.ok(clearOf(r, cx - f.maxWidth / 2, cx + f.maxWidth / 2, mid - bh / 2, mid + bh / 2), `${at}: ${lvl} headline`)
      assert.ok(Math.abs(fit[lvl]!.y + fit[lvl]!.h / 2 - mid) < 1e-9, `${at}: the fitted section keeps its centre`)
    }
  }
  for (const k of ['badge', 'dropped', 'pill-corner', 'pill-under', 'pill-tall', 'pill-wide', 'pill-both', 'pill-high', 'pill-medium', 'pill-small']) {
    assert.ok(seen.has(k), `the table covers ${k}`)
  }
})

test('fitAroundPill: only sections the pill reaches are shrunk, symmetrically', () => {
  const g = (x: number, y: number, w: number, h: number): HeatmapSectionGeom =>
    ({ x, y, w, h, gaugeLeft: 400, shift: 0, badge: null, nSize: 20 })
  const pill: Rect = { x: 8, y: 180, w: 60, h: 20 }
  const secs = { High: g(2, 2, 100, 196), Medium: g(102, 2, 100, 196) }
  const out = fitAroundPill(secs, pill)
  assert.deepEqual(out.Medium, secs.Medium, 'not under the pill horizontally')
  const over = 198 - (180 - PILL_GAP)
  assert.deepEqual(out.High, { ...secs.High, y: 2 + over, h: 196 - 2 * over })
  const top: Rect = { x: 8, y: 50, w: 60, h: 20 }
  const o2 = fitAroundPill({ High: g(2, 2, 100, 300) }, top).High!
  assert.equal(o2.y, 50 + 20 + PILL_GAP)
  assert.equal(o2.y + o2.h / 2, 2 + 150)
})

// ── Markup ──────────────────────────────────────────────────────────────────

function alert(ticker: string, cumRatio: number): VolumeAlert {
  return {
    alertId: `${ticker}-1`, alertKind: 'cumVolume', eventType: 'tick', ticker, onWatchlist: true,
    detectedAt: new Date(NOW_MS).toISOString(), minuteEt: 640,
    cumVol: cumRatio * 1_000_000, baseCumVol: 1_000_000, cumRatio, price: 100, pctChange: 1,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: null, newsHeadline: null, newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null, strict10: null,
    optFlag: null, optDtdRatio: null, optContractsDtd: null,
  }
}
function feedWith(pcts: Record<string, number | null>, ratio = 1.4): VolumeFeed {
  const s = emptyFeed()
  s.loaded = true
  s.sessionDate = '2026-12-11'
  s.lastUpdateMs = NOW_MS
  s.status = { sessionDate: '2026-12-11', asOf: new Date(NOW_MS).toISOString(), session: 'open', universeCount: null } as any
  for (const [t, p] of Object.entries(pcts)) {
    s.latest.set(t, alert(t, ratio))
    if (p !== null) s.dayChange.set(t, { pct: p, atMs: NOW_MS })
  }
  return {
    enabled: true, version: 1, state: s, watch: new Set(WATCHING), phase: 'live',
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}
async function drawOne(ticker: string, w: number, h: number, pct: number | null, hi = 2, md = 1) {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const viz = { feed: oneBox(ticker, hi, md), nowMs: NOW_MS, watching: [ticker], displayTicker, renderStory: () => null }
  seedSize({ w, h })
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed: feedWith({ [ticker]: pct }), Heatmap: WatchlistHeatmap }))
  const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, { ...viz, dayChange: () => pct }))
  seedSize(null)
  const box = (s: string) => s.match(/<button class="viz-box.*?<\/button>/s)![0]
  return { box: box(html), plain: box(plain) }
}
const count = (s: string, sub: string) => s.split(sub).length - 1

test('markup: a 160 x 120 box (badge too narrow) shows the change once, in an aria-hidden pill', async () => {
  const { box, plain } = await drawOne('NVDA US', 160, 120, -8.7)
  assert.ok(!box.includes('viz-badge-pct'), 'the badge has no room')
  assert.equal(count(box, '▼ −8.7%'), 1)
  assert.match(box, /<span class="vdc-pill vdc-down" style="font-size:13px" aria-hidden="true">▼ −8\.7%<\/span>/)
  assert.match(box, /aria-label="NVDA: 2 High, 1 Medium\.[^"]*Day change −8\.7%\."/, 'screen readers get it from the label')
  assert.ok(!/vdc-/.test(plain) && !plain.includes('▼ −8.7%'), 'Heatmap I: no pill, no colour')
})

test('markup: a 300 x 220 box shows the change once, in the badge (coloured, full opacity class), no pill', async () => {
  const { box, plain } = await drawOne('NVDA US', 300, 220, 2.4)
  assert.equal(count(box, '▲ +2.4%'), 1)
  assert.match(box, /<span class="viz-badge-pct vdc-up" style="font-size:\d+px">▲ \+2\.4%<\/span>/)
  assert.ok(!box.includes('vdc-pill'))
  assert.match(plain, /<span class="viz-badge-pct" style="font-size:\d+px">▲ \+2\.4%<\/span>/, 'Heatmap I badge unchanged')
})

test('markup: no change known, or a box too small: nothing (no dash, no "0.0%", no pill)', async () => {
  const none = await drawOne('NVDA US', 160, 120, null)
  assert.ok(!/vdc-|viz-badge-pct|0\.0%|—/.test(none.box))
  const tiny = await drawOne('NVDA US', 44, 40, 2.4)
  assert.ok(!/vdc-pill|viz-box-tk/.test(tiny.box), 'no badge, no pill')
  const flat = await drawOne('NVDA US', 160, 120, 0.04)
  assert.match(flat.box, /<span class="vdc-pill vdc-flat"[^>]*>0\.0%<\/span>/, 'a known flat change is shown')
})
