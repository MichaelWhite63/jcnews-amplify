// Watchlist Heatmap (I and II) section tooltips: the most recent High / Medium headline
// (CLAUDE_PROMPT_HEATMAP_II_HEADLINE_TOOLTIP.md; Heatmap I got the same on 2026-12-12).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import type { NewsArticle } from '../../djStory'
import { heatmapCounts, storiesOfLevel } from '../../watchlistViz'
import { sectionTip } from '../../heatmapHeadlineTip'
import type { VolumeFeed } from '../useVolumeFeed'
import { emptyFeed, type VolumeAlert } from '../volumeModel'
import { stripeInfo } from '../stripeModel'

const at = (minAgo: number) => new Date(NOW_MS - minAgo * 60000).toISOString()
const row = (id: number, ticker: string, importance: string, minAgo: number, headline: string, over: Partial<NewsArticle> = {}): NewsArticle => ({
  id, ticker, headline, summary: '', article: '', publishedDate: at(minAgo), source: 'Reuters', url: '',
  importance, category: 'MKTS',
  djAccessionNumber: null, djSeq: null, djTakeId: null, djHot: null, djCorrected: null, djTemp: null,
  djDisplayTime: null, djCodes: null, ...over,
})
const WIN30 = NOW_MS - 30 * 60000
const tips = (rows: NewsArticle[], ticker: string, since = WIN30) => {
  const c = heatmapCounts(rows, since).find(x => x.ticker === ticker)!
  return { High: sectionTip('High', storiesOfLevel(c, 'High')), Medium: sectionTip('Medium', storiesOfLevel(c, 'Medium')), c }
}

test('latest High and latest Medium per ticker, with time, source and "+N more"', () => {
  const t = tips(FEED, 'NVDA US')
  assert.equal(t.High, 'Nvidia wins new data-centre order\n10:39 AM ET · Dow Jones\n+1 more High')
  assert.equal(t.Medium, 'Analyst lifts Nvidia target\n10:28 AM ET · Dow Jones')
  const a = tips(FEED, 'AAPL US')
  assert.equal(a.High, 'Apple faces EU fine\n10:36 AM ET · Dow Jones')
  assert.equal(a.Medium, 'Apple supplier update\n10:20 AM ET · Dow Jones')
})

test('the first story of a section is the one the side panel lists first', () => {
  for (const c of heatmapCounts(FEED, WIN30)) {
    for (const level of ['High', 'Medium'] as const) {
      const panel = c.stories.filter(g => (level === 'High' ? Number(g.importance) <= 3 : Number(g.importance) >= 4))
      assert.deepEqual(storiesOfLevel(c, level).map(g => g.key), panel.map(g => g.key), `${c.ticker} ${level}`)
    }
  }
})

test('ties on time: the newer row id wins (the heatmap\'s own order)', () => {
  const rows = [row(20, 'MSFT US', '2', 5, 'First tie'), row(21, 'MSFT US', '1', 5, 'Second tie')]
  assert.equal(tips(rows, 'MSFT US').High, 'Second tie\n10:35 AM ET · Reuters\n+1 more High')
})

test('merged stories: an updated story counts once and shows its newest take', () => {
  // Same headline twice: one story, no "+1 more".
  let t = tips([row(1, 'MSFT US', '2', 10, 'Microsoft beats'), row(2, 'MSFT US', '2', 2, 'Microsoft  beats')], 'MSFT US')
  assert.equal(t.c.high, 1)
  assert.equal(t.High, 'Microsoft  beats'.replace(/\s+/g, ' ') + '\n10:38 AM ET · Reuters')
  // Same accession, new headline on the later take: the newest take's headline.
  t = tips([
    row(3, 'MSFT US', '2', 10, 'Microsoft to buy X', { djAccessionNumber: 'A1' }),
    row(4, 'MSFT US', '2', 1, 'UPDATE: Microsoft to buy X for $5B', { djAccessionNumber: 'A1' }),
  ], 'MSFT US')
  assert.equal(t.c.high, 1)
  assert.equal(t.High, 'UPDATE: Microsoft to buy X for $5B\n10:39 AM ET · Reuters')
})

test('window boundaries: only updates shown inside the window count; the shown time is djDisplayTime when present', () => {
  const rows = [
    row(1, 'MSFT US', '2', 31, 'Outside the window'),
    row(2, 'MSFT US', '2', 30, 'Exactly at the window start'),
    row(3, 'MSFT US', '5', 8, 'Medium inside', { publishedDate: at(40), djDisplayTime: at(8) }),
  ]
  const t = tips(rows, 'MSFT US')
  assert.equal(t.High, 'Exactly at the window start\n10:10 AM ET · Reuters')
  assert.equal(t.Medium, 'Medium inside\n10:32 AM ET · Reuters')
  assert.equal(tips(rows, 'MSFT US', -Infinity).High, 'Exactly at the window start\n10:10 AM ET · Reuters\n+1 more High')
  // A High take outside the window and a Medium take of the same story inside: it is Medium in this window.
  const s = tips([row(5, 'MSFT US', '2', 45, 'Same story'), row(6, 'MSFT US', '5', 5, 'Same story')], 'MSFT US')
  assert.deepEqual([s.c.high, s.c.medium], [0, 1])
  assert.equal(s.High, '')
  assert.equal(s.Medium, 'Same story\n10:35 AM ET · Reuters')
})

test('a box with one level has no tooltip for the other; missing source or headline', () => {
  const t = tips(FEED, 'TSLA US')
  assert.equal(t.High, '')
  assert.equal(t.Medium, 'Tesla deliveries preview\n10:31 AM ET · Dow Jones')
  assert.equal(tips([row(1, 'X US', '2', 1, 'No source', { source: '' })], 'X US').High, 'No source\n10:39 AM ET')
  assert.equal(tips([row(1, 'X US', '2', 1, '  Spaced\n headline  ')], 'X US').High, 'Spaced headline\n10:39 AM ET · Reuters')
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
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
const boxOf = (html: string, tk: string) => html.match(new RegExp(`<button class="viz-box[^"]*" style="[^"]*" aria-label="${tk}:[^"]*".*?</button>`, 's'))![0]

test('Heatmap II render: section titles are the headlines, the gauge title is the volume sentence, the button keeps its aria-label', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const volumeFeed = handFeed({ 'NVDA US': 1.5, 'AAPL US': 0.6, 'TSLA US': 3 })
  volumeFeed.state.dayChange.set('NVDA US', { pct: 2.3, atMs: NOW_MS })
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  seedSize({ w: 900, h: 520 })
  const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, viz))
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap }))
  seedSize(null)

  const nvda = boxOf(html, 'NVDA')
  const info = stripeInfo(volumeFeed, 'NVDA US', NOW_MS)
  assert.ok(nvda.includes(`aria-label="NVDA: 2 High, 1 Medium. ${info.label} Price $100.00. Day change +2.3%."`), 'aria-label keeps the full sentence (+ price, day change)')
  assert.ok(!/^<button[^>]* title=/.test(nvda), 'no visible tooltip on the button itself')
  const secTitle = (box: string, cls: string) => unescape(box.match(new RegExp(`<div class="viz-sec ${cls}" style="[^"]*" title="([^"]*)"`))![1])
  assert.equal(secTitle(nvda, 'high'), 'Nvidia wins new data-centre order\n10:39 AM ET · Dow Jones\n+1 more High')
  assert.equal(secTitle(nvda, 'mid'), 'Analyst lifts Nvidia target\n10:28 AM ET · Dow Jones')
  const gauge = unescape(nvda.match(/<span class="vstripe [^"]*" style="[^"]*" title="([^"]*)"/)![1])
  assert.equal(gauge, `${info.label} Day change +2.3%.`)
  assert.match(gauge, /^Volume 1\.5x normal, Elevated \(watchlist flag 1\.2x\), as of 10:40 AM ET\./)

  const tsla = boxOf(html, 'TSLA')
  assert.ok(!tsla.includes('viz-sec high'))
  assert.equal(secTitle(tsla, 'mid'), 'Tesla deliveries preview\n10:31 AM ET · Dow Jones')
  assert.equal(unescape(tsla.match(/<span class="vstripe [^"]*" style="[^"]*" title="([^"]*)"/)![1]), stripeInfo(volumeFeed, 'TSLA US', NOW_MS).label, 'no day change: the plain volume sentence')

  // Heatmap I: the same headline tooltips; its button has the count sentence as aria-label and no title.
  const plainNvda = boxOf(plain, 'NVDA')
  assert.match(plainNvda, /aria-label="NVDA: 2 High, 1 Medium" aria-pressed="false">/)
  assert.equal(secTitle(plainNvda, 'high'), secTitle(nvda, 'high'))
  assert.equal(secTitle(plainNvda, 'mid'), secTitle(nvda, 'mid'))
  // Same boxes otherwise.
  const labels = (h: string) => [...h.matchAll(/aria-label="(\w+): (\d+) High, (\d+) Medium/g)].map(m => m.slice(1).join(' '))
  assert.deepEqual(labels(html), labels(plain))
})

test('Headlines are text only: markup in a headline is escaped, never rendered', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const feed = [row(1, 'NVDA US', '2', 1, 'Nvidia <b>bold</b> & "quoted" <img src=x onerror=alert(1)>')]
  seedSize({ w: 900, h: 520 })
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII,
    { feed, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null, volumeFeed: handFeed({}), Heatmap: WatchlistHeatmap }))
  seedSize(null)
  assert.ok(!html.includes('<b>bold') && !html.includes('<img'))
  assert.match(html, /title="Nvidia &lt;b&gt;bold&lt;\/b&gt; &amp; &quot;quoted&quot; &lt;img src=x onerror=alert\(1\)&gt;\n10:39 AM ET · Reuters"/)
})

test('Volume-only tiles keep their volume tooltip (no headline)', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const volumeFeed = handFeed({ 'MSFT US': 3.4 })
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII,
    { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null, volumeFeed, Heatmap: WatchlistHeatmap }))
  const tile = html.match(/<button class="vonly-tile[^"]*" aria-label="([^"]*)" title="([^"]*)"/)!
  assert.equal(tile[1], tile[2])
  assert.match(tile[2], /^MSFT: no High or Medium news in the last 30 min\. Volume 3\.4x normal/)
})
