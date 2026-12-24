// Volume page: the Spike feed has no Show control of its own; it follows the top SCOPE, NEWS and FIND controls.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { type VolumePageProps } from '../VolumePage'
import { SpikeFeed } from '../volumeParts'
import { applyBatch, emptyFeed, filterSpikes, marketPhase, pruneMarket, recomputeFlags, watchFlaggedCount } from '../volumeModel'
import type { VolumeAlert } from '../volumeModel'

const DATE = '2026-12-11'
const watch = new Set(['AAPL US', 'NVDA US', 'TSLA US', 'KO US', 'BA US', 'YUM US'])

function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 600, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 300, 7) })
  const s = emptyFeed()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= untilMinute; m++) {
    last = etToUtcMs(DATE, m)
    applyBatch(s, sim.poll(last, watch), last)
    recomputeFlags(s, watch)
    pruneMarket(s, watch)
  }
  return {
    enabled: true, version: 1, state: s, watch, phase: marketPhase(s, last + 5000),
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}
const feed = simulatedFeed(15 * 60)
const props: VolumePageProps = {
  feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
}

function render(settings: Record<string, string>): string {
  const store = new Map(Object.entries(settings))
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  try { return renderToStaticMarkup(<VolumePage {...props} />) } finally { delete (globalThis as any).localStorage }
}
const panelOf = (html: string) => {
  const i = html.indexOf('Spike feed (')
  assert.ok(i >= 0, 'spike feed panel present')
  return html.slice(i, html.indexOf('Ratio by time of day', i))
}
const countOf = (html: string) => Number(html.match(/Spike feed \((\d+) today\)/)![1])
const rowsOf = (html: string) => (panelOf(html).match(/class="vol-spike-line/g) ?? []).length
const tickersOf = (html: string) => [...panelOf(html).matchAll(/<span class="vol-spike-ticker"><b>([^<]+)<\/b>/g)].map(m => m[1])

test('filterSpikes: watchlist scope keeps only watchlist spikes; market scope keeps every spike, watchlist included', () => {
  const sp = (ticker: string, newsPrior120m = false) => ({ alertId: ticker, ticker, newsPrior120m }) as unknown as VolumeAlert
  const all = [sp('AAPL US', true), sp('RETO US'), sp('SPY US'), sp('QQQ US', true)]
  const q = { news: 'any' as const, search: '' }
  assert.deepEqual(filterSpikes(all, watch, { ...q, scope: 'watchlist' }).map(s => s.ticker), ['AAPL US'])
  assert.deepEqual(filterSpikes(all, watch, { ...q, scope: 'market' }).map(s => s.ticker), ['AAPL US', 'RETO US'])
  assert.deepEqual(filterSpikes(all, new Set([...watch, 'SPY US']), { ...q, scope: 'market' }).map(s => s.ticker), ['AAPL US', 'RETO US', 'SPY US'])
  assert.deepEqual(filterSpikes(all, watch, { scope: 'market', news: 'with', search: '' }).map(s => s.ticker), ['AAPL US'])
  assert.deepEqual(filterSpikes(all, watch, { scope: 'market', news: 'without', search: '' }).map(s => s.ticker), ['RETO US'])
  assert.deepEqual(filterSpikes(all, watch, { scope: 'market', news: 'any', search: ' re ' }).map(s => s.ticker), ['RETO US'])
})

test('Spike feed renders no Show / All / Watchlist / Market control of its own', () => {
  const html = renderToStaticMarkup(<SpikeFeed spikes={feed.state.spikes.slice(0, 5)} watch={watch} nowMs={props.nowMs}
    displayTicker={t => t.replace(/ US$/, '')} onSelect={() => {}} />)
  assert.ok(feed.state.spikes.length > 0)
  assert.doesNotMatch(html, /segmented|Show|Watchlist|Market/)
  const page = panelOf(render({}))
  assert.doesNotMatch(page, /segmented|aria-label="Show"/)
})

test('top SCOPE switches the Spike feed between watchlist spikes and every market spike, and the summary count follows', () => {
  const spikes = feed.state.spikes
  const wl = spikes.filter(s => watch.has(s.ticker))
  const mk = spikes.filter(s => watch.has(s.ticker) || (s.ticker !== 'SPY US' && s.ticker !== 'QQQ US'))
  assert.ok(wl.length > 0 && mk.length > wl.length, 'fixture has watchlist and market-only spikes')
  const w = render({ 'volume.scope': 'watchlist' })
  const m = render({ 'volume.scope': 'market' })
  assert.equal(countOf(w), wl.length)
  assert.equal(countOf(m), mk.length)
  assert.ok(tickersOf(w).every(t => watch.has(t + ' US')), 'watchlist scope: only watchlist tickers')
  assert.ok(tickersOf(m).some(t => !watch.has(t + ' US')), 'market scope: non-watchlist tickers appear')
  assert.equal(rowsOf(m), Math.min(mk.length, 200))
})

test('top NEWS filters the Spike feed by each spike\'s news flag', () => {
  const mk = feed.state.spikes.filter(s => watch.has(s.ticker) || (s.ticker !== 'SPY US' && s.ticker !== 'QQQ US'))
  const withNews = mk.filter(s => s.newsPrior120m === true)
  const noNews = mk.filter(s => s.newsPrior120m !== true)
  const a = render({ 'volume.scope': 'market', 'volume.news': 'with' })
  const b = render({ 'volume.scope': 'market', 'volume.news': 'without' })
  assert.equal(countOf(a), withNews.length)
  assert.equal(countOf(b), noNews.length)
  assert.ok(!/Unexplained spike/.test(panelOf(a)) || withNews.length === 0)
  assert.ok(!/class="vol-news"/.test(panelOf(b)) || noNews.length === 0)
})

test('an empty Spike feed says whether the top filters hid the spikes or there were none today', () => {
  const base = { watch, nowMs: props.nowMs, displayTicker: (t: string) => t, onSelect: () => {} }
  assert.match(renderToStaticMarkup(<SpikeFeed spikes={[]} totalToday={4} {...base} />), /No 5-minute spikes match the current filters\./)
  assert.match(renderToStaticMarkup(<SpikeFeed spikes={[]} totalToday={0} {...base} />), /No 5-minute spikes yet today\./)
})
