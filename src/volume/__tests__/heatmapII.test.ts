// Watchlist Heatmap II render smoke (HEATMAP_II_DESIGN.md section 5, items 6 and 8): simulated volume from the fake
// detector, the same news fixture as the regression test, and the flag-off wiring in App.tsx.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import { applyBatch, dayChangeOf, emptyFeed, fmtDayChange, marketPhase, recomputeFlags, titleCount, watchFlaggedCount } from '../volumeModel'
import { gaugeGeom, stripeInfo } from '../stripeModel'
import { fmtPrice } from '../boxPrice'

const DATE = '2026-12-11'
const watch = new Set(WATCHING)
const NO_TICKS = 'AMD US'

function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 600, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 50, 7) })
  const s = emptyFeed()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= untilMinute; m++) {
    last = etToUtcMs(DATE, m)
    applyBatch(s, sim.poll(last, new Set([...watch].filter(t => t !== NO_TICKS))), last)
    recomputeFlags(s, watch)
  }
  s.latest.delete(NO_TICKS) // it can still show up as a market name in the simulated universe
  s.curves.delete(NO_TICKS)
  const phase = marketPhase(s, NOW_MS)
  return {
    enabled: true, version: 1, state: s, watch, phase,
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: titleCount(s, watch, phase),
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

/** The markup without the "Volume, no news" row (tested in volumeOnlyRow.test.ts): the map's gauges and the legend only. */
const withoutRow = (html: string) => html.replace(/<section class="vonly".*?<\/section>/s, '')

const boxes = (html: string) => [...html.matchAll(/<button class="viz-box([^"]*)" style="([^"]*)" aria-label="([^"]*)"/g)]
  .map(m => ({ cls: m[1], style: m[2], label: m[3] }))

test('Heatmap II: same boxes as the heatmap, a gauge inside each box, extended labels, hatched for no data', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const volumeFeed = simulatedFeed(640) // 10:40 ET, the news fixture's "now"
  assert.equal(volumeFeed.phase, 'live')
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  seedSize({ w: 900, h: 520 })
  const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, viz))
  const html = withoutRow(renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap })))
  seedSize(null)

  const a = boxes(plain), b = boxes(html)
  assert.equal(b.length, 5)
  assert.deepEqual(b.map(x => x.label.split('.')[0]), a.map(x => x.label), 'same tickers, order and news counts')
  const dims = (style: string) => ['width', 'height'].map(k => Number(style.match(new RegExp(`(?:^|;)${k}:([\\d.]+)px`))![1]))
  let labels = 0
  for (const [i, x] of b.entries()) {
    const [w, h] = dims(x.style)
    const tall = h > w
    assert.equal(x.cls.replace(a[i].cls, '').trim(), tall ? 'has-stripe stripe-col' : 'has-stripe', 'only the stripe classes are added')
    assert.match(x.style, new RegExp(`--stripe-w:${gaugeGeom(w, h).reserve}px`), 'reserve = gauge + inset + 1x line + gap (+ labels)')
    assert.ok(x.style.startsWith(a[i].style.replace(/;$/, '')), 'same position and size')
    if (!x.label.startsWith('AMD:')) labels += gaugeGeom(w, h).labels.length
  }
  // The news area is not narrowed any more (the box colour shows on all four sides of the gauge): the coloured
  // sections render exactly as in Watchlist Heatmap I; only the headline's width differs (the text keeps clear of
  // Heatmap II's gauge; headlineLabel.test.ts), and Heatmap II draws the price where Heatmap I draws the counts
  // (boxPrice.test.ts).
  const secs = (h: string) => [...h.matchAll(/<div class="viz-secs"[^>]*>.*?<\/div><\/div>/gs)].map(m => m[0]
    .replace(/(<span class="viz-hl" style=")[^"]*(")/g, '$1$2')
    .replace(/<span class="viz-n" style="[^"]*">\d+<\/span>|<span class="vbp [^"]*" style="[^"]*">[^<]*(?:<span class="vbp-lbl">[^<]*<\/span>)?<\/span>/g, ''))
  assert.deepEqual(secs(html), secs(plain))
  assert.ok(secs(html).length > 0)
  assert.equal((html.match(/<span class="vstripe /g) ?? []).length, 5 + 1, 'one gauge per box plus the legend sample')
  assert.ok(html.indexOf('class="vstripe-legend') > html.indexOf('</aside>'), 'the gauge legend sits under the map, not above it')
  // Ruler: every drawn gauge (4 boxes + legend sample) has the bold 1x line; labels follow the box-size rules.
  assert.equal((html.match(/class="vstripe-one"/g) ?? []).length, 4 + 1)
  assert.ok(labels > 0, 'the 900 x 520 fixture has boxes tall enough for labels')
  assert.equal((html.match(/class="vstripe-lbl"/g) ?? []).length, labels)
  assert.match(html, /class="vstripe-lbl" style="bottom:50\.00%">1x</)
  assert.match(html, /Volume gauge \(inside each box\) = today(?:'|&#x27;)s volume vs normal for this time of day\. The bold line is 1x \(normal\)\. Half full = 1x, three quarters = 2x, full = 4x or more\./)
  assert.match(html, /Volume: live, updated 10:40 AM ET/)
  assert.ok(!/#dc2626|#f59e0b/.test(html.replace(plain.match(/<div class="viz-legend">.*?<\/div>/s)![0], '')), 'stripe adds no news colours')

  // Ticked watchlist names carry the volume sentence and a drawn fill.
  const nvda = b.find(x => x.label.startsWith('NVDA:'))!
  const info = stripeInfo(volumeFeed, 'NVDA US', NOW_MS)
  assert.equal(info.state, 'ok')
  // The box's aria-label and the gauge's own tooltip: the volume sentence, plus the day change the simulated
  // detector sends.
  const pct = dayChangeOf(volumeFeed.state, 'NVDA US')
  assert.ok(pct !== null, 'the simulated detector sends a day change')
  const gaugeTitle = `${info.label} Day change ${fmtDayChange(pct).num}.`
  const price = volumeFeed.state.latest.get('NVDA US')!.price!
  assert.ok(nvda.label.endsWith(`. ${info.label} Price ${fmtPrice(price)}. Day change ${fmtDayChange(pct).num}.`), nvda.label)
  assert.equal((html.match(/<span class="viz-n"/g) ?? []).length, 0, 'no story counts in Heatmap II')
  assert.equal((html.match(/<span class="vbp /g) ?? []).length, 5, 'one price (or dash) per box')
  assert.match(html, new RegExp(`<span class="vstripe t${info.tier} s-ok[^"]*" style="right:\\d+px;top:\\d+px;bottom:\\d+px;width:\\d+px" title="${gaugeTitle.replace(/[.()+]/g, '\\$&')}"`))

  // A watchlist name the detector never ticked: hatched, no fill, wording says so.
  const amd = b.find(x => x.label.startsWith('AMD:'))!
  assert.match(amd.label, /\. No volume data yet for AMD\.$/)
  assert.match(html, /<span class="vstripe t0 s-nodata hatch" style="[^"]+" title="No volume data yet for AMD\." aria-hidden="true"><span class="vstripe-track"><\/span><\/span>/)
})

test('Heatmap II: gauge fill heights follow the log2 scale', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const volumeFeed = simulatedFeed(640)
  const set = (t: string, r: number) => { volumeFeed.state.latest.set(t, { ...volumeFeed.state.latest.get(t)!, cumRatio: r }) }
  set('NVDA US', 1); set('AAPL US', 2); set('TSLA US', 0.5); set('MEI US', 12)
  seedSize({ w: 900, h: 520 })
  const html = withoutRow(renderToStaticMarkup(createElement(WatchlistHeatmapII, { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null, volumeFeed, Heatmap: WatchlistHeatmap })))
  seedSize(null)
  const fills = [...html.matchAll(/title="Volume ([\d.]+)x normal[^"]*" aria-hidden="true"><span class="vstripe-track"><span class="vstripe-fill" style="height:([\d.]+)%"/g)]
    .map(m => [m[1], m[2]] as const)
  assert.deepEqual(new Map(fills), new Map([['1.0', '50.00'], ['2.0', '75.00'], ['0.5', '25.00'], ['12.0', '100.00']]))
  assert.match(html, /class="vstripe t3 s-ok capped"/)
  assert.match(html, /vstripe-cap-mark">▲/)
})

test('Side panel block: ratio, tier, flag level, first-crossed times and the sparkline', async () => {
  const { renderToStaticMarkup, createElement } = await loadHeatmapII()
  const { StripeSide } = await import('../WatchlistHeatmapII')
  const volumeFeed = simulatedFeed(640)
  const ticker = [...watch].find(x => stripeInfo(volumeFeed, x, NOW_MS).firstCrossed.at12 !== null)
  assert.ok(ticker, 'a simulated watchlist name crossed 1.2x')
  const html = renderToStaticMarkup(createElement(StripeSide, { info: stripeInfo(volumeFeed, ticker, NOW_MS), state: volumeFeed.state, ticker }))
  assert.match(html, /Volume <b>[\d.]+x<\/b> normal · (Normal|Elevated|High|Extreme) · flag level 1\.2x/)
  assert.match(html, /first ≥ 1\.2x at \d+:\d\d [AP]M ET/)
  assert.match(html, /<polyline class="vol-spark-today"/)
  const none = renderToStaticMarkup(createElement(StripeSide, { info: stripeInfo(volumeFeed, NO_TICKS, NOW_MS), state: volumeFeed.state, ticker: NO_TICKS }))
  assert.match(none, /No volume data yet for AMD\./)
})

test('Flag off: Heatmap II is lazy-loaded and its nav button exists only behind VITE_VOLUME_PAGE', () => {
  const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')
  assert.match(app, /const WatchlistHeatmapII = VOLUME_PAGE_ON \? lazy\(\(\) => import\('\.\/volume\/WatchlistHeatmapII'\)\) : null/)
  assert.match(app, /\.\.\.\(VOLUME_PAGE_ON \? \[\['watchlist_heatmap2', 'watchlist_heatmap2', 'WATCHLIST HEATMAP II'\]\] : \[\]\)/)
  assert.match(app, /activeView === 'watchlist_heatmap2' && WatchlistHeatmapII \?/)
  assert.ok(!/import .*WatchlistHeatmapII/.test(app.replace(/lazy\(\(\) => import\('\.\/volume\/WatchlistHeatmapII'\)\)/, '')), 'no static import')
  assert.ok(!/useVolumeFeed\([^)]*\)[\s\S]*useVolumeFeed\(/.test(app), 'no second volume subscription')
  assert.match(app, /Heatmap=\{WatchlistHeatmap\}/)
  // A static import of the heatmap from the lazy chunk moves watchlistViz.css out of the main CSS (flag-off change).
  const ii = readFileSync(new URL('../WatchlistHeatmapII.tsx', import.meta.url), 'utf8')
  assert.ok(!/^import (?!type )[^\n]*from '\.\.\/(WatchlistHeatmap|WatchlistTimeline|watchlistViz)'/m.test(ii), 'type-only imports of the shared watchlist modules')
  const css = readFileSync(new URL('../../watchlistViz.css', import.meta.url), 'utf8')
  assert.ok(!css.includes('stripe'), 'main CSS untouched')
})
