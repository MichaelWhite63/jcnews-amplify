// Watchlist Heatmap III: the newest headline in each section, and the day's price change in the badge.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEED, NOW_MS, WATCHING, renderHeatmap } from './heatmapHarness'
import type { VolumeFeed } from '../useVolumeFeed'
import { emptyFeed, type VolumeAlert } from '../volumeModel'
import { fitHeadline, HL_MAX_LINES, HL_MAX_TEXT_W, HL_MIN_SECTION_W, HL_MIN_TEXT_W, type HeatmapSectionGeom } from '../../heatmapHeadlineFit'

// ── fitHeadline ──

const geom = (over: Partial<HeatmapSectionGeom> = {}): HeatmapSectionGeom => ({
  x: 2, y: 2, w: 200, h: 200, gaugeLeft: 10_000, shift: 0, badge: null, nSize: 30, ...over,
})

test('fitHeadline: size cut-offs (width, text column, lines)', () => {
  assert.equal(HL_MIN_SECTION_W, 80)
  assert.equal(HL_MIN_TEXT_W, 60)
  assert.deepEqual(fitHeadline(geom()), { lines: 6, fontSize: 13, maxWidth: 184 })
  assert.equal(fitHeadline(geom({ w: 79.9 })), null, 'under 80 px wide: count only')
  assert.deepEqual(fitHeadline(geom({ w: 80, h: 100 })), { lines: 3, fontSize: 12, maxWidth: 64 })
  // Fewer than 2 lines fit: count only. Room = h - 2*6 - count - gap; a 12 px line is 14.4 px.
  const h2 = 12 + 30 + 2 + 2 * 14.4
  assert.equal(fitHeadline(geom({ w: 100, h: h2 }))!.lines, 2)
  assert.equal(fitHeadline(geom({ w: 100, h: h2 - 0.5 })), null)
  assert.equal(fitHeadline(geom({ w: 1000, h: 2000 }))!.lines, HL_MAX_LINES)
  assert.equal(fitHeadline(geom({ w: 1000, h: 2000 }))!.maxWidth, HL_MAX_TEXT_W)
})

test('fitHeadline: clears the gauge (and its labels) and the ticker badge', () => {
  // Gauge room starts 40 px before the section's right edge, and stripe.css shifts the text left by half of it.
  const g = geom({ x: 2, w: 200, gaugeLeft: 162, shift: 20 })
  const fit = fitHeadline(g)!
  const centre = g.x + g.w / 2 - g.shift
  assert.ok(centre + fit.maxWidth / 2 <= g.gaugeLeft, 'right edge left of the gauge room')
  assert.ok(centre - fit.maxWidth / 2 >= g.x + 8, 'left padding')
  assert.equal(fitHeadline(geom({ w: 100, gaugeLeft: 60, shift: 20 })), null, 'gauge leaves under 60 px: count only')
  // Badge over the column: the text block stays below it, so fewer lines fit.
  const free = fitHeadline(geom({ h: 160 }))!
  const under = fitHeadline(geom({ h: 160, badge: { right: 90, bottom: 47 } }))!
  assert.ok(under.lines < free.lines, `${under.lines} < ${free.lines}`)
  // A badge in another column (left of the text) does not count.
  assert.equal(fitHeadline(geom({ x: 150, h: 160, badge: { right: 90, bottom: 47 } }))!.lines, free.lines)
})

// ── Render ──

function alert(ticker: string, cumRatio: number): VolumeAlert {
  return {
    alertId: `${ticker}-1`, alertKind: 'cumVolume', eventType: 'tick', ticker, onWatchlist: true,
    detectedAt: new Date(NOW_MS).toISOString(), minuteEt: 640,
    cumVol: cumRatio * 1_000_000, baseCumVol: 1_000_000, cumRatio, price: 100, pctChange: null,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: null, newsHeadline: null, newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null, strict10: null,
    optFlag: null, optDtdRatio: null, optContractsDtd: null,
  }
}
function handFeed(ratios: Record<string, number>): VolumeFeed {
  const s = emptyFeed()
  s.loaded = true
  s.sessionDate = '2026-12-11'
  s.lastUpdateMs = NOW_MS
  s.status = { sessionDate: '2026-12-11', asOf: new Date(NOW_MS).toISOString(), session: 'open', universeCount: null } as any
  for (const [t, r] of Object.entries(ratios)) s.latest.set(t, alert(t, r))
  return {
    enabled: true, version: 1, state: s, watch: new Set(WATCHING), phase: 'live',
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}
const volumeFeed = handFeed({ 'NVDA US': 1.5, 'AAPL US': 0.6, 'TSLA US': 3 })
const boxOf = (html: string, tk: string) => html.match(new RegExp(`<button class="viz-box[^"]*" style="[^"]*" aria-label="${tk}:[^"]*".*?</button>`, 's'))![0]
const secOf = (box: string, cls: 'high' | 'mid') => box.match(new RegExp(`<div class="viz-sec hm3-${cls}" style="[^"]*" title="([^"]*)">(.*?)</div>`, 's'))!

test('large sections show the newest headline of their level, and no "High" / "Medium" word', async () => {
  const html = await renderHeatmap(volumeFeed, { size: { w: 900, h: 520 } })
  const nvda = boxOf(html, 'NVDA')
  assert.match(secOf(nvda, 'high')[2], /<span class="viz-hl" style="font-size:\d+px;max-width:\d+px;-webkit-line-clamp:\d">Nvidia wins new data-centre order<\/span>$/)
  assert.match(secOf(nvda, 'mid')[2], /^<span class="viz-hl" [^>]*>Analyst lifts Nvidia target<\/span>$/, 'no price: it is drawn once per box')
  const visible = (box: string) => box.replace(/ (aria-label|title)="[^"]*"/g, '')
  for (const tk of ['NVDA', 'AAPL', 'AMD', 'MEI', 'TSLA']) assert.ok(!/>High<|>Medium</.test(visible(boxOf(html, tk))), tk)
})

test('small sections drop the headline; boxes under 70 px show no text; the tooltip keeps the full headline', async () => {
  const html = await renderHeatmap(volumeFeed, { size: { w: 420, h: 360 } })
  for (const [tk, cls, headline] of [['MEI', 'high', 'Methode announces restructuring'], ['TSLA', 'mid', 'Tesla deliveries preview']] as const) {
    const s = secOf(boxOf(html, tk), cls)
    assert.ok(!s[2].includes('viz-hl'), `${tk}: no headline`)
    assert.ok(s[1].startsWith(`${headline}\n`), s[1])
  }
  const many = Array.from({ length: 12 }, (_, i) => ({ ...FEED[0], id: 100 + i, headline: `Nvidia story ${i}` }))
  const tiny = { ...FEED[3], id: 200, ticker: 'MSFT US', headline: 'Microsoft tiny box' }
  const msft = secOf(boxOf(await renderHeatmap(volumeFeed, { size: { w: 420, h: 360 }, feed: [...many, tiny] }), 'MSFT'), 'high')
  assert.equal(msft[2], '')
  assert.ok(msft[1].startsWith('Microsoft tiny box\n'))
})

// ── Day price change in the box badge ──

test('Box badge: the day change after the ticker (coloured, arrow kept); none when unknown or no ratio; in the meta pill when the badge has no room', async () => {
  const vf = handFeed({ 'NVDA US': 1.5, 'AAPL US': 0.6, 'TSLA US': 3, 'MEI US': 2.2 })
  vf.state.dayChange.set('NVDA US', { pct: 2.4, atMs: NOW_MS })
  vf.state.dayChange.set('AAPL US', { pct: -1.37, atMs: NOW_MS })
  vf.state.dayChange.set('MEI US', { pct: 0, atMs: NOW_MS })
  vf.state.dayChange.set('AMD US', { pct: 5, atMs: NOW_MS }) // AMD has no volume reading: not shown
  const html = await renderHeatmap(vf, { size: { w: 900, h: 520 } })
  const pct = (h: string, tk: string) => boxOf(h, tk).match(/<span class="viz-badge-pct (hm3-\w+)" style="[^"]*">([^<]*)<\/span>/)?.slice(1) ?? null
  assert.deepEqual(pct(html, 'NVDA'), ['hm3-up', '▲ +2.4%'])
  assert.deepEqual(pct(html, 'AAPL'), ['hm3-down', '▼ −1.4%'])
  assert.deepEqual(pct(html, 'MEI'), ['hm3-flat', '0.0%'])
  assert.equal(pct(html, 'TSLA'), null, 'no day change known: the ticker alone')
  assert.equal(pct(html, 'AMD'), null, 'no volume reading: no day change')
  assert.ok(!/5\.0%/.test(boxOf(html, 'AMD')))
  // NVDA at 420 x 360 is 233 x 216: the badge has no room left of the gauge, so the meta pill has the change.
  const small = await renderHeatmap(vf, { size: { w: 420, h: 360 } })
  assert.equal(pct(small, 'NVDA'), null)
  assert.match(boxOf(small, 'NVDA'), /<span class="hm3-meta"[^>]*>.*<span class="hm3-up">▲ \+2\.4%<\/span>/)
})
