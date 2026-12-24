// Render smoke test: the Volume page and its detail pane render real simulated data without throwing.
// Run with the CSS stub: node --import tsx --import ./src/volume/__tests__/cssStub.mjs --test ...
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Detail, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, titleCount, watchFlaggedCount } from '../volumeModel'

const DATE = '2026-12-11'
const watch = new Set(['AAPL US', 'NVDA US', 'TSLA US', 'QUIET US'])

function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 2800, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 400, 7) })
  const s = emptyFeed()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= untilMinute; m++) {
    last = etToUtcMs(DATE, m)
    applyBatch(s, sim.poll(last, new Set([...watch].filter(t => t !== 'QUIET US'))), last)
    recomputeFlags(s, watch)
    pruneMarket(s, watch)
  }
  const phase = marketPhase(s, last + 5000)
  return {
    enabled: true, version: 1, state: s, watch, phase,
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: titleCount(s, watch, phase),
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

const props = (feed: VolumeFeed): VolumePageProps => ({
  feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
})

test('Volume page renders a simulated morning: rows, quiet group, spike feed, heatmap', () => {
  const feed = simulatedFeed(11 * 60)
  assert.equal(feed.phase, 'live')
  const html = renderToStaticMarkup(<VolumePage {...props(feed)} />)
  assert.match(html, /^<div class="viz vol"><div class="viz-controls">/, 'the page starts with its controls')
  assert.ok(!/As of|Market tilt|Flag: normal|Apply sort/.test(html), 'no status line; Apply sort only while out of order')
  assert.match(html, /class="vol-row /)
  assert.match(html, /Quiet \(\d+\)/)
  assert.match(html, /QUIET<\/span>.*?no volume data/s, 'a watchlist name without ticks is listed, greyed')
  assert.match(html, /Spike feed \(\d+ today\)/)
  assert.match(html, /Ratio by time of day/)
  assert.ok(!/#f87171|#fbbf24|importance-high/.test(html), 'no news-importance colors')
  assert.ok(!/Local access bypass/.test(html), 'no source warning outside vite dev')
})

test('Market scope renders the top 100 and the 2.0x count', () => {
  const store = new Map([['volume.scope', 'market']])
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  try {
    const feed = simulatedFeed(10 * 60 + 30)
    const html = renderToStaticMarkup(<VolumePage {...props(feed)} />)
    assert.match(html, /Top 100 by ratio; [\d,]+ names at or above 2\.0x/)
    assert.equal((html.match(/class="vol-row /g) ?? []).length, 100)
    assert.match(html, /Show more/)
  } finally {
    delete (globalThis as any).localStorage
  }
})

test('Detail pane: sparkline, crossing times, news link', () => {
  const feed = simulatedFeed(11 * 60)
  const ticker = [...feed.state.latest.values()].sort((a, b) => (b.cumRatio ?? 0) - (a.cumRatio ?? 0))[0].ticker
  const html = renderToStaticMarkup(<Detail {...props(feed)} ticker={ticker} onClose={() => {}} spikesOn />)
  assert.match(html, /<polyline class="vol-spark-today" points="[\d.,\s]+"/)
  assert.match(html, /<polyline class="vol-spark-base"/)
  assert.match(html, /Crossed 1\.2x at/)
  assert.match(html, new RegExp(`Open news for ${ticker}`))
})

test('States: warm-up, stale and closed banners', () => {
  const warm = simulatedFeed(584) // nothing scored yet; status from the last poll is 09:44
  warm.state.status = { ...warm.state.status!, asOf: new Date(etToUtcMs(DATE, 580)).toISOString().replace('.000', ''), session: 'open', sessionDate: DATE }
  warm.state.lastUpdateMs = etToUtcMs(DATE, 580)
  warm.phase = marketPhase(warm.state, etToUtcMs(DATE, 580) + 1000)
  assert.equal(warm.phase, 'warmup')
  assert.match(renderToStaticMarkup(<VolumePage {...props(warm)} />), /Warming up: the first 15 minutes are not scored/)

  const stale = simulatedFeed(10 * 60)
  stale.phase = marketPhase(stale.state, stale.state.lastUpdateMs! + 120_000)
  assert.equal(stale.phase, 'stale')
  assert.match(renderToStaticMarkup(<VolumePage {...props(stale)} nowMs={stale.state.lastUpdateMs! + 120_000} />), /Volume feed delayed, last update 10:00:00 ET/)

  const closed = simulatedFeed(10 * 60)
  closed.state.status = { ...closed.state.status!, session: 'closed' }
  closed.phase = marketPhase(closed.state, closed.state.lastUpdateMs! + 1000)
  assert.equal(titleCount(closed.state, watch, closed.phase), 0, 'title prefix removed at the close')
  assert.match(renderToStaticMarkup(<VolumePage {...props(closed)} />), /Closed\. Final ratios as of/)
})

test('no "Unexplained vol" label: the detector never sets the cumulative news flag (Dec 15 decision)', () => {
  const feed = simulatedFeed(11 * 60)
  const p = props(feed)
  const store = new Map([['volume.scope', 'market']])
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  let html = ''
  try { html = renderToStaticMarkup(<VolumePage {...p} />) } finally { delete (globalThis as any).localStorage }
  assert.match(html, /class="vol-row flagged/, 'there are flagged rows that used to carry the label')
  assert.ok(!html.includes('Unexplained vol'))
  const flagged = [...feed.state.flags.entries()].find(([, f]) => f.flagged)![0]
  const detail = renderToStaticMarkup(<Detail {...p} ticker={flagged} onClose={() => {}} spikesOn />)
  assert.ok(!detail.includes('Unexplained vol'))
  // The spike feed's "Unexplained spike" stays: spikes do carry the detector's news flag.
  assert.match(html, /Unexplained spike|>News</)
})

test('"News + Vol" from the page\'s own stories: a flagged name with a High/Medium story in the last 120 min', async () => {
  const { recentStories } = await import('../heatmap3/newsVolume')
  const feed = simulatedFeed(11 * 60)
  const p = props(feed)
  // No watchlist name is flagged in this simulated morning: use the top market name (Market scope).
  const flagged = [...feed.state.latest.values()].filter(a => feed.state.flags.get(a.ticker)?.flagged && (a.baseCumVol ?? 0) >= 20_000)
    .sort((a, b) => (b.cumRatio ?? 0) - (a.cumRatio ?? 0))[0].ticker
  const store = new Map([['volume.scope', 'market']])
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  const story = (id: number, minAgo: number, importance: string) => ({
    id, ticker: flagged, headline: `Story ${id}`, summary: '', article: '', source: 'Dow Jones', url: '', importance, category: '',
    publishedDate: new Date(p.nowMs - minAgo * 60000).toISOString(), djAccessionNumber: null, djSeq: null, djTakeId: null,
    djHot: null, djCorrected: null, djDisplayTime: null,
  })
  const withNews = renderToStaticMarkup(<VolumePage {...p} interestFeed={[story(1, 45, '2')]} />)
  // Today's High / Medium story now shows as a High / Med badge (kept all session) instead of the "News" pill.
  assert.match(withNews, /<span class="vol-lvl vol-lvl-high" title="High news at \d+:\d\d (AM|PM) ET: Story 1\. (Vol (\d+(\.\d)?x since \d+:\d\d (AM|PM) headline|since headline: no baseline)|[^"]*)\.">High<\/span>/)
  assert.match(withNews, new RegExp(`aria-label="${flagged.replace(/ US$/, '')}, [^"]*High story at`))
  // (The fake detector sets its own news flag on some other rows: look at this name's row only.)
  const rowOf = (html: string) => html.match(new RegExp(`aria-label="${flagged.replace(/ US$/, '')},.*?</button>`, 's'))![0]
  assert.match(rowOf(withNews), /<span class="vol-lvl vol-lvl-high"[^>]*>High<\/span>/)
  const old = renderToStaticMarkup(<VolumePage {...p} interestFeed={[story(2, 121, '2')]} />)
  assert.match(rowOf(old), /vol-lvl-high/, 'a story earlier today still counts (whole session)')
  const low = renderToStaticMarkup(<VolumePage {...p} interestFeed={[story(3, 10, '8')]} />)
  assert.ok(!rowOf(low).includes('vol-signal solid'), 'Low stories do not count')
  const detail = renderToStaticMarkup(<Detail {...p} interestFeed={[story(1, 45, '2')]} ticker={flagged} onClose={() => {}} spikesOn
    recentNews={recentStories([{ ticker: flagged, level: 'High', ms: p.nowMs - 45 * 60000 }], p.nowMs)} />)
  assert.match(detail, /<span class="vol-signal solid"[^>]*>News<\/span>/)
  assert.ok(!/caused|because of|driven by/i.test(withNews + detail))
  delete (globalThis as any).localStorage
  assert.deepEqual([...recentStories([
    { ticker: 'A', level: 'Medium', ms: p.nowMs - 10 * 60000 }, { ticker: 'A', level: 'High', ms: p.nowMs - 5 * 60000 },
    { ticker: 'B', level: 'Low', ms: p.nowMs }, { ticker: 'C', level: 'High', ms: p.nowMs + 5 * 60000 },
  ], p.nowMs)], [['A', { ms: p.nowMs - 5 * 60000, level: 'High' }]])
})

test('Toolbar has no Show or Spikes controls; all rows and the Spike feed are always shown, even with old saved settings', () => {
  const feed = simulatedFeed(11 * 60)
  const store = new Map([['volume.show', 'flagged'], ['volume.spikes', 'off']])
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  try {
    const html = renderToStaticMarkup(<VolumePage {...props(feed)} />)
    assert.doesNotMatch(html, /aria-label="Show"/)
    assert.doesNotMatch(html, /aria-label="Spikes"/)
    assert.doesNotMatch(html, /viz-ctl-label">Show</)
    assert.doesNotMatch(html, /viz-ctl-label">Spikes</)
    assert.match(html, /aria-label="Scope"/)
    assert.match(html, /Quiet \(\d+\)/, 'all rows shown, including the quiet group')
    assert.match(html, /<summary>Spike feed \(\d+ today\)<\/summary>/, 'Spike feed always rendered')
  } finally { delete (globalThis as any).localStorage }
})
