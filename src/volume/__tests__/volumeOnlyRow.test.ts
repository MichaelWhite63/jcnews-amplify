// Heatmap II "Volume, no news" row, rendered (CLAUDE_PROMPT_HEATMAP_II_VOLUME_ONLY.md 3.2-3.5): the row under the map,
// the quiet line without the tiled names, the empty-feed case, and Heatmap I unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FEED, NOW_MS, SIZES, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import type { VolumeFeed } from '../useVolumeFeed'
import { emptyFeed, type Phase, type VolumeAlert } from '../volumeModel'
import { stripeFill, stripeInfo } from '../stripeModel'

const fixture: Record<string, string> = JSON.parse(
  readFileSync(new URL('./fixtures/watchlistHeatmap.main.json', import.meta.url), 'utf8'))

function alert(ticker: string, cumRatio: number, over: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    alertId: `${ticker}-1`, alertKind: 'cumVolume', eventType: 'tick', ticker, onWatchlist: true,
    detectedAt: new Date(NOW_MS).toISOString(), minuteEt: 640,
    cumVol: cumRatio * 1_000_000, baseCumVol: 1_000_000, cumRatio, price: 100, pctChange: 1,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: null, newsHeadline: null, newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null, strict10: null,
    optFlag: null, optDtdRatio: null, optContractsDtd: null, ...over,
  }
}

/** Hand-made volume: ratios per ticker, feed time = the news fixture's "now" (10:40 ET). */
function handFeed(ratios: Record<string, number>, phase: Phase = 'live', watching = WATCHING): VolumeFeed {
  const s = emptyFeed()
  s.loaded = true
  s.sessionDate = '2026-12-11'
  s.lastUpdateMs = NOW_MS
  s.status = { sessionDate: '2026-12-11', asOf: new Date(NOW_MS).toISOString(), session: 'open', universeCount: null } as any
  for (const [t, r] of Object.entries(ratios)) s.latest.set(t, alert(t, r))
  return {
    enabled: true, version: 1, state: s, watch: new Set(watching), phase,
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
const tiles = (html: string) => [...html.matchAll(/<button class="vonly-tile([^"]*)" aria-label="([^"]*)" title="[^"]*" aria-pressed="(\w+)"><span class="vonly-tk">([^<]*)<\/span><span class="vonly-ratio">([^<]*)<\/span>/g)]
  .map(m => ({ cls: m[1].trim(), label: m[2], pressed: m[3], tk: m[4], ratio: m[5] }))
const quietLine = (html: string) => html.match(/<p class="viz-quiet">No High or Medium news [^:]*: <b>([^<]*)<\/b><\/p>/)?.[1] ?? null

test('Heatmap II: the row under the map lists watchlist names at 2.0x+ with no High/Medium news; the quiet line drops them', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  // In the 30 min window the fixture's boxes are NVDA, AAPL, TSLA, AMD, MEI; quiet: MSFT, COTY, QUIET.
  const volumeFeed = handFeed({ 'MSFT US': 3.4, 'COTY US': 2.6, 'QUIET US': 1.5, 'AAPL US': 5, 'ORCL US': 9 })
  seedSize({ w: 900, h: 520 })
  const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, viz))
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap }))
  seedSize(null)

  assert.equal(quietLine(plain), 'MSFT, COTY, QUIET')
  assert.equal(quietLine(html), 'QUIET', 'tiled names leave the quiet line, the rest keep their order')

  const t = tiles(html)
  assert.deepEqual(t.map(x => [x.tk, x.ratio]), [['MSFT', '3.4x'], ['COTY', '2.6x']], 'ratio descending; AAPL has a box, ORCL is not watched')
  assert.deepEqual(t.map(x => x.pressed), ['false', 'false'])
  const msft = stripeInfo(volumeFeed, 'MSFT US', NOW_MS)
  assert.equal(t[0].label, `MSFT: no High or Medium news in the last 30 min. ${msft.label}`)
  assert.match(t[0].label, /^MSFT: no High or Medium news in the last 30 min\. Volume 3\.4x normal, High \(watchlist flag 1\.2x\), as of 10:40 AM ET\.$/)
  // No heading: the gauge legend and volume status sit in its place, just under the map and above the tiles.
  assert.match(html, /<\/aside><\/div><\/div><div><div class="vstripe-legend vstripe-legend-below">.*?Volume gauge \(inside each box\).*?<span class="vstripe-status">Volume: live, updated 10:40 AM ET<\/span><\/div><section class="vonly" aria-label="Volume, no news"><div class="vonly-tiles">/s)
  assert.ok(!/vonly-head|<strong>Volume, no news/.test(html))
  assert.equal((html.match(/class="vstripe-legend/g) ?? []).length, 1, 'the legend is no longer above the map')
  assert.equal((html.match(/<span class="vonly-cap">No news<\/span>/g) ?? []).length, 2)

  // One gauge per tile, same log2 scale, with the bold 1x line, the 0.5x / 2x lines and the flag notch.
  const gauges = [...html.matchAll(/<button class="vonly-tile[^>]*>.*?<\/button>/gs)].map(m => m[0])
  assert.equal(gauges.length, 2)
  for (const [i, r] of [3.4, 2.6].entries()) {
    const g = gauges[i]
    assert.match(g, /<span class="vstripe t2 s-ok" style="right:12px;top:10px;bottom:10px;width:12px"/)
    assert.ok(g.includes(`<span class="vstripe-fill" style="height:${(stripeFill(r)! * 100).toFixed(2)}%"`), g)
    assert.equal((g.match(/class="vstripe-tick[ "]/g) ?? []).length, 2)
    assert.ok(g.includes('class="vstripe-flag"'))
    assert.ok(g.includes('class="vstripe-one"'))
  }

  // Order: map layout, then the legend and the row, then the quiet line. Boxes and side panel are unchanged.
  const layoutEnd = html.indexOf('</aside></div>')
  assert.ok(layoutEnd > 0 && layoutEnd < html.indexOf('<section class="vonly"') && html.indexOf('<section class="vonly"') < html.indexOf('<p class="viz-quiet">'))
  const boxLabels = (h: string) => [...h.matchAll(/<button class="viz-box[^"]*" style="[^"]*" aria-label="([^":]*):/g)].map(m => m[1])
  assert.deepEqual(boxLabels(html), boxLabels(plain))
  assert.ok(!/vonly/.test(plain))
  // Neutral grey: the row adds no news colours.
  const row = html.slice(html.indexOf('<section class="vonly"'), html.indexOf('</section>'))
  assert.ok(!/#dc2626|#f59e0b|importance-|viz-sec|new"/.test(row))
})

test('Heatmap II: empty news feed with a 2.6x watchlist name shows the empty map and the row', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const volumeFeed = handFeed({ 'AAPL US': 2.6, 'MSFT US': 3.4, 'GS US': 1.5 }, 'live', [...WATCHING, 'GS US'])
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII,
    { ...viz, feed: [], watching: [...WATCHING, 'GS US'], volumeFeed, Heatmap: WatchlistHeatmap }))
  assert.ok(!html.includes('No activity yet this session.'))
  assert.match(html, /<p class="viz-empty">No High or Medium stories in the last 30 min\.<\/p>/)
  assert.deepEqual(tiles(html).map(x => [x.tk, x.ratio]), [['MSFT', '3.4x'], ['AAPL', '2.6x']])
  assert.equal(quietLine(html), 'NVDA, TSLA, AMD, MEI, COTY, QUIET, GS')
})

test('Heatmap II: no qualifying names renders no row, and the empty feed keeps today\'s message', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  for (const volumeFeed of [handFeed({ 'MSFT US': 1.99, 'COTY US': 1.5, 'ORCL US': 9 }), handFeed({ 'MSFT US': 5 }, 'warmup'), handFeed({ 'MSFT US': 5 }, 'offline')]) {
    seedSize({ w: 900, h: 520 })
    const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap }))
    seedSize(null)
    assert.ok(!html.includes('vonly'), volumeFeed.phase)
    assert.equal(quietLine(html), 'MSFT, COTY, QUIET')
    const empty = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, feed: [], volumeFeed, Heatmap: WatchlistHeatmap }))
    assert.equal(empty, fixture.empty)
  }
})

test('Heatmap II: closed still gives tiles; a stale name is faded with its "(N min ago)" wording', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const closed = handFeed({ 'MSFT US': 3.4 }, 'closed')
  let html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed: closed, Heatmap: WatchlistHeatmap }))
  assert.deepEqual(tiles(html).map(x => [x.tk, x.cls]), [['MSFT', '']])
  assert.match(tiles(html)[0].label, /final as of 10:40 AM ET\.$/)

  const live = handFeed({ 'MSFT US': 3.4, 'COTY US': 2.6 })
  live.state.latest.set('MSFT US', alert('MSFT US', 3.4, { detectedAt: new Date(NOW_MS - 200_000).toISOString(), firstCrossedAt2: '2026-12-11T15:12:00Z' }))
  html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed: live, Heatmap: WatchlistHeatmap }))
  const t = tiles(html)
  assert.deepEqual(t.map(x => [x.tk, x.cls]), [['MSFT', 'stale'], ['COTY', '']])
  assert.match(t[0].label, /\(3 min ago\)\. First at or above 2\.0x at 10:12 AM ET\.$/)
})

test('Tiles: selected outline, cap of 12 with "+N more" listing the hidden names and ratios', async () => {
  const { renderToStaticMarkup, createElement } = await loadHeatmapII()
  const { VolumeOnlyTiles } = await import('../VolumeOnlyRow')
  const { selectVolumeOnly } = await import('../volumeOnlyModel')
  const names = Array.from({ length: 14 }, (_, i) => `T${String(i).padStart(2, '0')} US`)
  const vf = handFeed(Object.fromEntries(names.map((t, i) => [t, 2 + i / 10])), 'live', names)
  const list = selectVolumeOnly(vf, names, names, new Set(), NOW_MS)
  const html = renderToStaticMarkup(createElement(VolumeOnlyTiles,
    { tiles: list, span: 'this session', selected: 'T13 US', onSelect: () => {}, displayTicker }))
  const t = tiles(html)
  assert.equal(t.length, 12)
  assert.deepEqual([t[0].tk, t[0].cls, t[0].pressed], ['T13', 'sel', 'true'])
  assert.equal(t[1].pressed, 'false')
  assert.match(html, /<span class="vonly-more" role="note" tabindex="0" title="T01 2\.1x, T00 2\.0x" aria-label="2 more: T01 2\.1x, T00 2\.0x">\+2 more<\/span>/)
})

test('WatchlistHeatmap without volumeOnly, or with a row that returns null, matches the fixture', async () => {
  const { WatchlistHeatmap, renderToStaticMarkup, createElement } = await loadHeatmapII()
  for (const extra of [{}, { volumeOnly: { render: () => null } }]) {
    for (const s of SIZES) {
      seedSize(s.w ? s : null)
      assert.equal(renderToStaticMarkup(createElement(WatchlistHeatmap, { ...viz, ...extra })), fixture[`${s.w}x${s.h}`], `${s.w}x${s.h}`)
    }
    seedSize(null)
    assert.equal(renderToStaticMarkup(createElement(WatchlistHeatmap, { ...viz, ...extra, feed: [] })), fixture.empty)
  }
})

test('Tiles: day price change under the ratio (green up / red down class, arrow kept), in the tooltip, and nothing when null', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const volumeFeed = handFeed({ 'MSFT US': 3.4, 'COTY US': 2.6, 'QUIET US': 2.2 })
  volumeFeed.state.dayChange.set('MSFT US', { pct: 2.3, atMs: NOW_MS })
  volumeFeed.state.dayChange.set('COTY US', { pct: -1.4, atMs: NOW_MS })
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap }))
  const btn = (tk: string) => html.match(new RegExp(`<button class="vonly-tile[^"]*" aria-label="${tk}:[^"]*"[^>]*>.*?</button>`, 's'))![0]
  assert.match(btn('MSFT'), /<span class="vonly-ratio">3\.4x<\/span><span class="vonly-pct vdc-up"><span class="vonly-arrow" aria-hidden="true">▲<\/span>\+2\.3%<\/span><span class="vonly-cap">No news<\/span>/)
  assert.match(btn('COTY'), /<span class="vonly-ratio">2\.6x<\/span><span class="vonly-pct vdc-down"><span class="vonly-arrow" aria-hidden="true">▼<\/span>−1\.4%<\/span>/)
  assert.ok(!btn('QUIET').includes('vonly-pct'), 'null: nothing drawn, no placeholder')
  assert.ok(!/—|vol-up|vol-down/.test(html.slice(html.indexOf('<section class="vonly"'))), 'no dash placeholder and none of the old vol-up / vol-down classes')
  const t = tiles(html)
  assert.match(t[0].label, /as of 10:40 AM ET\. Day change \+2\.3%\.$/)
  assert.match(t[1].label, /Day change −1\.4%\.$/)
  assert.ok(!t[2].label.includes('Day change'))
})

test('Tiles: 0.0% has no arrow; a long change drops the arrow before anything is cut', async () => {
  const { renderToStaticMarkup, createElement } = await loadHeatmapII()
  const { VolumeOnlyTiles } = await import('../VolumeOnlyRow')
  const { selectVolumeOnly } = await import('../volumeOnlyModel')
  const vf = handFeed({ 'MSFT US': 3, 'COTY US': 2.5, 'AAPL US': 2.2 })
  vf.state.dayChange.set('MSFT US', { pct: 0.02, atMs: NOW_MS })
  vf.state.dayChange.set('COTY US', { pct: 12.3, atMs: NOW_MS })
  vf.state.dayChange.set('AAPL US', { pct: -123.4, atMs: NOW_MS })
  const list = selectVolumeOnly(vf, ['MSFT US', 'COTY US', 'AAPL US'], WATCHING, new Set(), NOW_MS)
  const html = renderToStaticMarkup(createElement(VolumeOnlyTiles, { tiles: list, span: 'this session', selected: null, onSelect: () => {}, displayTicker }))
  const pcts = [...html.matchAll(/<span class="vonly-pct vdc-\w+">(.*?)<\/span><span class="vonly-cap">/g)].map(m => m[1])
  assert.deepEqual(pcts, ['0.0%', '<span class="vonly-arrow" aria-hidden="true">▲</span>+12.3%', '−123.4%'])
})

test('Side panel: the tile volume block adds "Day change"; without the prop it is unchanged', async () => {
  const { renderToStaticMarkup, createElement } = await loadHeatmapII()
  const { StripeSide } = await import('../WatchlistHeatmapII')
  const vf = handFeed({ 'MSFT US': 3.4 })
  const info = stripeInfo(vf, 'MSFT US', NOW_MS)
  const plain = renderToStaticMarkup(createElement(StripeSide, { info, state: vf.state, ticker: 'MSFT US' }))
  assert.ok(!plain.includes('Day change'))
  assert.equal(renderToStaticMarkup(createElement(StripeSide, { info, state: vf.state, ticker: 'MSFT US', dayChangePct: null })), plain)
  const withPct = renderToStaticMarkup(createElement(StripeSide, { info, state: vf.state, ticker: 'MSFT US', dayChangePct: -0.8 }))
  assert.match(withPct, /Volume <b>3\.4x<\/b> normal · High · flag level 1\.2x · Day change −0\.8%<\/span>/)
})
