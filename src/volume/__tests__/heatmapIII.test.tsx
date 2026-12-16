// Watchlist Heatmap III render tests (HEATMAP_III_DESIGN.md): markup with the flag on, live and pre-market, NEW
// markers, lists and grouping, the curve's news flags; plus "no sound" over the Heatmap III sources.
;(globalThis as any).__VITE_ENV__ = { DEV: false, VITE_VOLUME_PAGE: 'true', VITE_HEATMAP_III: 'true' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmap, seedSize } from './heatmapHarness'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import { applyBatch, emptyFeed, marketPhase, recomputeFlags, titleCount, watchFlaggedCount, type Phase } from '../volumeModel'
import { LAST_SEEN_KEY } from '../heatmap3/lastSeen'
import { LISTS_KEY } from '../heatmap3/lists'
import { headlineOf, sectionTip } from '../../heatmapHeadlineTip'

const watch = new Set(WATCHING)

function feedFor(date: string, untilMinute: number, phase?: Phase): VolumeFeed {
  const universe = buildUniverse({ size: 600, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date, scenario: 'normal', universe, spikes: generateSpikes(date, universe, 50, 7) })
  const s = emptyFeed()
  s.loaded = true
  for (let m = 585; m <= untilMinute; m++) {
    const at = etToUtcMs(date, m)
    applyBatch(s, sim.poll(at, watch), at)
    recomputeFlags(s, watch)
  }
  const ph = phase ?? marketPhase(s, NOW_MS)
  return {
    enabled: true, version: 1, state: s, watch, phase: ph,
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: titleCount(s, watch, ph),
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

async function load() {
  const base = await loadHeatmap()
  const iii = await import('../heatmap3/WatchlistHeatmapIII')
  return { ...base, WatchlistHeatmapIII: iii.default, SideVolume: iii.SideVolume }
}

function withStorage<T>(items: Record<string, string>, f: () => T): T {
  const store = new Map(Object.entries(items))
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  try { return f() } finally { delete (globalThis as any).localStorage }
}

const boxes = (html: string) => [...html.matchAll(/<button class="viz-box([^"]*)" style="([^"]*)" aria-label="([^"]*)"/g)]
  .map(m => ({ cls: m[1], style: m[2], label: m[3] }))

async function render(volumeFeed: VolumeFeed, size = { w: 900, h: 520 }, storage: Record<string, string> = {}) {
  const { WatchlistHeatmap, WatchlistHeatmapIII, renderToStaticMarkup, createElement } = await load()
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  seedSize(size)
  try {
    return withStorage(storage, () => renderToStaticMarkup(createElement(WatchlistHeatmapIII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap, headlineTip: { headlineOf, sectionTip } })))
  } finally { seedSize(null) }
}

test('Heatmap III live: red / amber tiles, gauge, price, headline age, vol since headline, strip, legend, live region', async () => {
  const html = await render(feedFor('2026-12-11', 640))
  const b = boxes(html)
  assert.equal(b.length, 5, 'same five news boxes as Heatmap I / II')
  assert.match(html, /class="viz-sec hm3-high"/)
  assert.match(html, /class="viz-sec hm3-mid"/)
  assert.ok(!/class="viz-sec (high|mid)"/.test(html), 'no red / amber importance fill')
  assert.ok(!/ new"|viz-box new/.test(html), 'no 2-minute glow class')
  assert.match(html, /class="vstripe /)
  assert.match(html, /class="vbp vbp-live"/)
  assert.match(html, /class="hm3-meta"/)
  assert.match(html, /class="hm3-age fresh">\dm</, 'bold age while under 15 min')
  const nvda = b.find(x => x.label.startsWith('NVDA'))!
  assert.match(nvda.label, /^NVDA: 2 High, 1 Medium\. 3 new since you last opened it\. High headline 1m ago \(10:39 AM\)\. Vol since headline: too soon\./)
  assert.match(nvda.label, /Last 15 min (\d+\.\dx|n\/a)/)
  const aapl = b.find(x => x.label.startsWith('AAPL'))!
  assert.match(aapl.label, /High headline 4m ago/)
  assert.match(html, /<section class="hm3-strip" aria-label="Needs attention">/)
  assert.match(html, /How is this ranked\?/)
  assert.match(html, /score = importance \(High 3, Medium 1\)/)
  assert.match(html, /<p class="hm3-sr" aria-live="polite"><\/p>/)
  assert.match(html, /List:/)
  assert.match(html, /Alerts/)
  assert.match(html, /Mark all seen/)
  assert.ok(!html.includes('hm3-banner'), 'no pre-open banner while live')
  assert.ok(!/caused|because of|driven by/i.test(html), 'volume after a headline is timing only')
})

test('Heatmap III strip ranks by importance x recency x volume and shows the parts', async () => {
  const html = await render(feedFor('2026-12-11', 640))
  const strip = html.match(/<section class="hm3-strip".*?<\/section>/s)![0]
  const chips = [...strip.matchAll(/<button class="hm3-chip" aria-pressed="false" aria-label="([^"]*)"/g)].map(m => m[1])
  assert.ok(chips.length >= 5 && chips.length <= 6, String(chips.length))
  assert.match(chips[0], /^NVDA, 3 new: High 1m · vol n\/a · ×0\.99 recency, score/)
  assert.ok(!strip.includes('TSLA, ') || chips.findIndex(c => c.startsWith('TSLA')) > chips.findIndex(c => c.startsWith('AAPL')), 'Medium after High')
})

test('Heatmap III pre-market: banner, previous-session values labelled, no vol since headline', async () => {
  const pre = feedFor('2026-12-10', 959, 'premarket')
  const html = await render(pre)
  assert.match(html, /<p class="hm3-banner hm3-banner--prior" role="status"><span class="hm3-prior-icon" aria-hidden="true">⚠<\/span>Pre-market\. Volume is scored from 9:45 AM ET; values shown are the Dec 10 close\.<\/p>/)
  assert.match(html, /class="vbp vbp-prevClose"/)
  assert.match(html, /prev close/)
  const b = boxes(html)
  assert.match(b[0].label, /Vol since headline: market not open yet\./)
  assert.match(b[0].label, /Last 15 min n\/a \(before the open\)\./)
  assert.match(b[0].label, /Prev close \(Dec 10 close\): volume \d+\.\dx normal\./)
  assert.ok(!html.includes('class="vonly"'), 'no "Volume, no news" tiles from the previous session')
  assert.match(html, /values shown are the Dec 10 close/)
})

test('NEW markers: none for a name opened after its stories (fake localStorage)', async () => {
  const html = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 }, { [LAST_SEEN_KEY]: JSON.stringify({ 'NVDA US': NOW_MS }) })
  const nvda = boxes(html).find(x => x.label.startsWith('NVDA'))!
  assert.ok(!/new since you last opened/.test(nvda.label))
  const aapl = boxes(html).find(x => x.label.startsWith('AAPL'))!
  assert.match(aapl.label, /2 new since you last opened it/)
  assert.match(html, /class="hm3-new hm3-newbox"[^>]*>2 new</)
})

test('Lists: the selected list narrows the map; Group by list shows sections with "also in" and Other', async () => {
  const lists = { lists: [{ id: 'a', name: 'Chips', tickers: ['NVDA US', 'AMD US'] }, { id: 'b', name: 'Mega', tickers: ['NVDA US', 'AAPL US'] }], selected: 'a' }
  const one = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 }, { [LISTS_KEY]: JSON.stringify(lists) })
  assert.deepEqual(boxes(one).map(x => x.label.split(':')[0]).sort(), ['AMD', 'NVDA'])
  assert.match(one, /<option value="a" selected="">Chips<\/option>/)
  const grouped = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 },
    { [LISTS_KEY]: JSON.stringify({ ...lists, selected: 'all' }), 'heatmap3.group': 'on' })
  const titles = [...grouped.matchAll(/<section class="hm3-group" aria-label="([^"]*)">/g)].map(m => m[1])
  assert.deepEqual(titles, ['Chips', 'Mega', 'Other'])
  const nv = boxes(grouped).filter(x => x.label.startsWith('NVDA'))
  assert.equal(nv.length, 2, 'a name in two lists is in both')
  assert.match(nv[0].label, /Also in Mega\./)
  assert.match(nv[1].label, /Also in Chips\./)
})

test('side panel: curve with news flags, a band from the lead headline, labelled time bases', async () => {
  const { SideVolume, renderToStaticMarkup, createElement } = await load()
  const { tileModel } = await import('../heatmap3/viewModel')
  const { sessionBasis } = await import('../heatmap3/preMarket')
  const vf = feedFor('2026-12-11', 640)
  const basis = sessionBasis(vf, NOW_MS)
  const ctx = { state: vf.state, watch: vf.watch, phase: vf.phase, nowMs: NOW_MS, basis, seen: {} }
  const stories = [
    { level: 'High' as const, ms: NOW_MS - 30 * 60000, headline: 'Big news' },
    { level: 'Medium' as const, ms: NOW_MS - 28 * 60000, headline: 'Follow-up' },
    { level: 'Medium' as const, ms: NOW_MS - 10 * 60000, headline: 'Later' },
  ]
  // The watchlist name with the largest normal volume (the fake universe makes some names thin).
  const t = [...watch].filter(x => vf.state.latest.has(x)).sort((a, b) => (vf.state.latest.get(b)!.baseCumVol ?? 0) - (vf.state.latest.get(a)!.baseCumVol ?? 0))[0]
  const m = tileModel(ctx, t, stories)
  const html = renderToStaticMarkup(createElement(SideVolume, { m, state: vf.state, basis, stories, displayTicker }))
  assert.match(html, /<rect class="vol-spark-band"/)
  const flags = [...html.matchAll(/<g class="vol-spark-flag (High|Medium)"><title>([^<]*)<\/title>/g)].map(x => [x[1], x[2]])
  assert.equal(flags.length, 2, '10:10 and 10:12 share one flag (closer than 5 min)')
  assert.equal(flags[0][0], 'High')
  assert.match(flags[0][1], /^High 10:10 AM: Big news\nMedium 10:12 AM: Follow-up$/)
  assert.match(html, /aria-label="[A-Z]+: cumulative volume today against normal\. \d+ spikes? today\. News: High 10:10 AM, Medium 10:12 AM; Medium 10:30 AM\."/)
  assert.match(html, /Vol \d+\.\dx since 10:10 AM headline/)
  assert.match(html, /Lead headline: High headline 30m ago \(10:10 AM\)/)
  assert.match(html, /Volume <b>\d+\.\dx<\/b> normal · \w+ · flag level 1\.2x · today/)
})

test('no sound anywhere in Heatmap III (decision 1)', () => {
  const dir = new URL('../heatmap3/', import.meta.url)
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), 'utf8')
    assert.ok(!/\bAudio\b|AudioContext|speechSynthesis|new Notification|Notification\.requestPermission|navigator\.vibrate|\.mp3|\.wav/.test(src), f)
  }
})
