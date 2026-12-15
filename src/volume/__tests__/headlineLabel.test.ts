// Watchlist Heatmap (I and II): the newest headline under each section's count, in place of "High" / "Medium", and the
// day's price change in the badge
// (CLAUDE_PROMPT_HEATMAP_II_HEADLINE_LABEL.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import type { NewsArticle } from '../../djStory'
import type { HeatmapSectionGeom } from '../../WatchlistHeatmap'
import type { VolumeFeed } from '../useVolumeFeed'
import { dayChangeFor, emptyFeed, type VolumeAlert } from '../volumeModel'
import { gaugeGeom, stripeInfo } from '../stripeModel'
import { badgePctWidth, badgeWidth } from '../../heatmapBadge'
import { fitHeadline, HL_MAX_LINES, HL_MAX_TEXT_W, HL_MIN_SECTION_W, HL_MIN_TEXT_W } from '../../heatmapHeadlineFit'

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
async function render(size: { w: number; h: number }, feed: NewsArticle[] = FEED) {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const viz = { feed, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  seedSize(size)
  const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, viz))
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap }))
  seedSize(null)
  return { plain, html }
}
const boxOf = (html: string, tk: string) => html.match(new RegExp(`<button class="viz-box[^"]*" style="[^"]*" aria-label="${tk}:[^"]*".*?</button>`, 's'))![0]
// A section: its count (Heatmap I; null in Heatmap II, which draws the price instead: boxPrice.test.ts), its price
// text (Heatmap II's larger section, else null), and the label (headline) after them.
const sec = (box: string, cls: 'high' | 'mid') => {
  const m = box.match(new RegExp(`<div class="viz-sec ${cls}" style="[^"]*" title="([^"]*)">(?:<span class="viz-n" style="[^"]*">(\\d+)</span>)?(?:<span class="vbp [^"]*" style="[^"]*">([^<]*)(?:<span class="vbp-lbl">[^<]*</span>)?</span>)?(.*?)</div>`, 's'))!
  return { title: m[1].replace(/&#x27;/g, "'"), n: m[2] === undefined ? null : Number(m[2]), price: m[3] ?? null, label: m[4] }
}

test('large sections: the price (Heatmap II) or count (Heatmap I) and the newest headline, no "High" / "Medium" word; tooltip and aria-label', async () => {
  const { plain, html } = await render({ w: 900, h: 520 })
  const nvda = boxOf(html, 'NVDA')
  const hi = sec(nvda, 'high'), mid = sec(nvda, 'mid')
  assert.deepEqual([sec(boxOf(plain, 'NVDA'), 'high').n, sec(boxOf(plain, 'NVDA'), 'mid').n], [2, 1], 'Heatmap I counts')
  assert.equal(hi.n, null)
  assert.equal(hi.price, '$100.00', 'Heatmap II: the price in the larger (High) section')
  assert.match(hi.label, /^<span class="viz-hl" style="font-size:13px;max-width:\d+px;-webkit-line-clamp:\d">Nvidia wins new data-centre order<\/span>$/)
  assert.equal(mid.n, null)
  assert.equal(mid.price, null, 'once per box')
  assert.match(mid.label, /^<span class="viz-hl" [^>]*>Analyst lifts Nvidia target<\/span>$/)
  assert.equal(hi.title, 'Nvidia wins new data-centre order\n10:39 AM ET · Dow Jones\n+1 more High')
  assert.equal(mid.title, 'Analyst lifts Nvidia target\n10:28 AM ET · Dow Jones')
  assert.ok(nvda.includes(`aria-label="NVDA: 2 High, 1 Medium. ${stripeInfo(volumeFeed, 'NVDA US', NOW_MS).label} Price $100.00."`))
  // No level word anywhere in a box's visible text (aria-label and titles aside), in either heatmap.
  const visible = (box: string) => box.replace(/ (aria-label|title)="[^"]*"/g, '')
  for (const tk of ['NVDA', 'AAPL', 'AMD', 'MEI', 'TSLA']) {
    assert.ok(!/viz-lbl|>High<|>Medium</.test(visible(boxOf(html, tk))), tk)
    assert.ok(!/viz-lbl|>High<|>Medium</.test(visible(boxOf(plain, tk))), `Heatmap I ${tk}`)
  }
  // Heatmap I shows the same headline (it has no gauge, so its text column can be wider).
  assert.match(boxOf(plain, 'NVDA'), /<span class="viz-hl"[^>]*>Nvidia wins new data-centre order<\/span>.*<span class="viz-hl"[^>]*>Analyst lifts Nvidia target<\/span>/s)
  // Sizes, order and colours unchanged.
  const shape = (h: string) => [...h.matchAll(/<button class="viz-box([^"]*)" style="(left[^"]*?height:[\d.]+px)[^"]*"[^>]*>(?:.*?)<div class="viz-secs" style="([^"]*)">/gs)]
    .map(m => [m[1].replace(/ has-stripe| stripe-col/g, ''), m[2], m[3]].join('|'))
  assert.deepEqual(shape(html), shape(plain))
  assert.equal(shape(html).length, 5)
  const flexes = (h: string) => [...h.matchAll(/<div class="viz-sec (\w+)" style="([^"]*)"/g)].map(m => `${m[1]} ${m[2]}`)
  assert.deepEqual(flexes(html), flexes(plain))
  assert.equal(flexes(html).length, 8)
})

test('small sections show the price (Heatmap II) or count (Heatmap I) only; tiny boxes still show nothing; the tooltip keeps the full headline', async () => {
  const { html, plain } = await render({ w: 420, h: 360 })
  // MEI and TSLA are ~93 px wide boxes: under the 80 px text cut once the gauge's room is taken.
  for (const [tk, cls, headline] of [['MEI', 'high', 'Methode announces restructuring'], ['TSLA', 'mid', 'Tesla deliveries preview']] as const) {
    const s = sec(boxOf(html, tk), cls)
    assert.equal(s.label, '', `${tk}: no headline`)
    assert.equal(s.n, null)
    assert.equal(sec(boxOf(plain, tk), cls).n, 1, `Heatmap I ${tk}: count only`)
    assert.ok(s.title.startsWith(`${headline}\n`), s.title)
  }
  // AAPL at 233 x 144: each half is too short for 2 lines under the badge / count.
  assert.equal(sec(boxOf(html, 'AAPL'), 'high').label, '')
  // NVDA's big High section still gets its headline.
  assert.match(sec(boxOf(html, 'NVDA'), 'high').label, /^<span class="viz-hl"[^>]*>Nvidia wins new data-centre order<\/span>$/)

  // A box under 70 px shows no count and no label (as today), but keeps its tooltip.
  const many = Array.from({ length: 12 }, (_, i) => ({ ...FEED[0], id: 100 + i, headline: `Nvidia story ${i}` }))
  const tiny = { ...FEED[3], id: 200, ticker: 'MSFT US', headline: 'Microsoft tiny box' }
  const { html: h2 } = await render({ w: 420, h: 360 }, [...many, tiny])
  const msft = boxOf(h2, 'MSFT')
  assert.ok(!msft.includes('viz-n') && !msft.includes('vhl'))
  assert.match(msft, /title="Microsoft tiny box\n/)
})

test('headline text is plain text', async () => {
  const feed = [{ ...FEED[0], headline: 'Nvidia <b>bold</b> & <img src=x onerror=alert(1)>' }]
  const { html } = await render({ w: 900, h: 520 }, feed)
  assert.ok(!html.includes('<b>bold') && !html.includes('<img'))
  assert.match(html, /<span class="viz-hl"[^>]*>Nvidia &lt;b&gt;bold&lt;\/b&gt; &amp; &lt;img src=x onerror=alert\(1\)&gt;<\/span>/)
})

// ── Day price change in the box badge ──

test('Box badge: the day change after the ticker (coloured in Heatmap II, arrow kept); none when unknown or no ratio; a pill when the badge has no room', async () => {
  const vf = handFeed({ 'NVDA US': 1.5, 'AAPL US': 0.6, 'TSLA US': 3, 'MEI US': 2.2 })
  vf.state.dayChange.set('NVDA US', { pct: 2.4, atMs: NOW_MS })
  vf.state.dayChange.set('AAPL US', { pct: -1.37, atMs: NOW_MS })
  vf.state.dayChange.set('MEI US', { pct: 0, atMs: NOW_MS })
  vf.state.dayChange.set('AMD US', { pct: 5, atMs: NOW_MS }) // AMD has no volume reading: not shown
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  const draw = (size: { w: number; h: number }) => {
    seedSize(size)
    const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, viz))
    const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed: vf, Heatmap: WatchlistHeatmap }))
    seedSize(null)
    return { plain, html }
  }
  const badge = (html: string, tk: string) => boxOf(html, tk).match(/<span class="viz-box-tk" style="[^"]*">(.*?)<\/span>(?=<span class="vstripe|<span class="vdc-pill|<\/button>)/s)?.[1]
  const { plain, html } = draw({ w: 900, h: 520 })
  assert.equal(badge(html, 'NVDA'), 'NVDA<span class="viz-badge-pct vdc-up" style="font-size:15px">▲ +2.4%</span>')
  assert.equal(badge(html, 'AAPL'), 'AAPL<span class="viz-badge-pct vdc-down" style="font-size:15px">▼ −1.4%</span>')
  assert.equal(badge(html, 'MEI'), 'MEI<span class="viz-badge-pct vdc-flat" style="font-size:15px">0.0%</span>')
  assert.equal(badge(html, 'TSLA'), 'TSLA', 'no day change known: the ticker alone')
  assert.equal(badge(html, 'AMD'), 'AMD', 'no volume reading: no day change')
  assert.ok(!/viz-badge-pct/.test(plain), 'Heatmap I without dayChange (flag off): no price change')
  // Heatmap I with the day change (flag on): the same badge.
  seedSize({ w: 900, h: 520 })
  const withPct = renderToStaticMarkup(createElement(WatchlistHeatmap, { ...viz, dayChange: (t: string) => dayChangeFor(vf, t) }))
  seedSize(null)
  assert.equal(badge(withPct, 'NVDA'), 'NVDA<span class="viz-badge-pct" style="font-size:15px">▲ +2.4%</span>')
  assert.equal(badge(withPct, 'AMD'), 'AMD')
  assert.match(boxOf(withPct, 'NVDA'), /aria-label="NVDA: 2 High, 1 Medium\. Day change \+2\.4%\."/)
  // Screen readers and the side panel get it too.
  assert.match(boxOf(html, 'NVDA'), /aria-label="NVDA: 2 High, 1 Medium\. Volume 1\.5x normal[^"]* Day change \+2\.4%\."/)
  assert.ok(!/Day change/.test(boxOf(html, 'AMD').match(/aria-label="[^"]*"/)![0]))
  assert.ok(!/vdc-/.test(withPct), 'Heatmap I: no colour classes and no pill')
  // Narrow boxes (MEI is ~93 px wide at 420 x 360): the badge keeps the ticker only; the short "0.0%" fits as a pill.
  const small = draw({ w: 420, h: 360 }).html
  assert.equal(badge(small, 'MEI'), 'MEI')
  assert.match(boxOf(small, 'MEI'), /<span class="vdc-pill vdc-flat" style="font-size:12px" aria-hidden="true">0\.0%<\/span>/)
  // NVDA there is 233 x 216 with a 28 px badge: badge + "▲ +2.4%" needs ~181 px, 179 px are left of the gauge, so the
  // change moves to the pill (boxDayChange.ts).
  assert.equal(badge(small, 'NVDA'), 'NVDA')
  assert.ok(badgeWidth(233.33, 216, 4) + badgePctWidth(233.33, 216, '▲ +2.4%') + 4 > 233.33 - gaugeGeom(233.33, 216).reserve)
  assert.match(boxOf(small, 'NVDA'), /<span class="vdc-pill vdc-up" style="font-size:13px" aria-hidden="true">▲ \+2\.4%<\/span>/)
})
