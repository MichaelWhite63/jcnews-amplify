// Per-ticker start time overrides: detail control, row pill, custom-count note.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Detail, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, TICKER_SINCE_KEY, watchFlaggedCount } from '../volumeModel'

const DATE = '2026-12-11'
const watch = new Set(['AAPL US', 'NVDA US', 'TSLA US'])

function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 300, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 60, 7) })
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
const props = (feed: VolumeFeed): VolumePageProps => ({
  feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
})

/** Minimal in-memory localStorage for the page's saved per-ticker start times. */
function useStorage(raw: string | null) {
  const data: Record<string, string> = raw === null ? {} : { [TICKER_SINCE_KEY]: raw }
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => { data[k] = v },
    removeItem: (k: string) => { delete data[k] },
  }
  return data
}

const feed = simulatedFeed(13 * 60)
const detailBase = { ...props(feed), onClose: () => {}, spikesOn: true, onTickerSince: () => {} }

test('Detail: Start time control with Default pressed while the ticker follows the global SINCE', () => {
  const html = renderToStaticMarkup(<Detail {...detailBase} ticker="AAPL US" tickerSince={{}} />)
  assert.match(html, /aria-label="Start time for AAPL"/)
  assert.match(html, /aria-pressed="true"[^>]*>Default</)
  for (const label of ['Open', '10:00', '11:00', '12:00', '1:00', 'Last 1h']) assert.ok(html.includes('>' + label + '</button>'), label)
  assert.ok(!html.includes('Custom start:'))
  assert.match(html, /Cumulative volume vs normal \(today\)/)
  // Without a setter (other callers) no control is rendered.
  const plain = renderToStaticMarkup(<Detail {...props(feed)} ticker="AAPL US" onClose={() => {}} spikesOn />)
  assert.ok(!plain.includes('Start time for'))
})

test('Detail: an override rebases this ticker while the global SINCE is Open', () => {
  const html = renderToStaticMarkup(<Detail {...detailBase} ticker="AAPL US" since="open" tickerSince={{ 'AAPL US': 660 }} />)
  assert.match(html, /aria-pressed="true"[^>]*>11:00</)
  assert.ok(!/aria-pressed="true"[^>]*>Default</.test(html))
  assert.match(html, /Custom start: 11:00 AM ET \(global is Open\)\./)
  assert.match(html, /Cumulative volume vs normal \(full day · start 11:00 AM\)/)
  assert.match(html, /(Crossed 1\.2x at .* ET\.|Has not crossed 1\.2x since 11:00 AM\.|No volume data since 11:00 AM\.)/)
  // Another ticker's override does not affect this one.
  const other = renderToStaticMarkup(<Detail {...detailBase} ticker="NVDA US" since="open" tickerSince={{ 'AAPL US': 660 }} />)
  assert.match(other, /Cumulative volume vs normal \(today\)/)
  assert.match(other, /aria-pressed="true"[^>]*>Default</)
})

test("Detail: 'open' override while the global SINCE is 11:00 shows the whole day for this ticker", () => {
  const global = renderToStaticMarkup(<Detail {...detailBase} ticker="AAPL US" since={660} tickerSince={{}} />)
  assert.match(global, /Cumulative volume vs normal \(full day · start 11:00 AM\)/)
  const html = renderToStaticMarkup(<Detail {...detailBase} ticker="AAPL US" since={660} tickerSince={{ 'AAPL US': 'open' }} />)
  assert.match(html, /aria-pressed="true"[^>]*>Open</)
  assert.match(html, /Custom start: Open \(global is 11:00 AM\)\./)
  assert.match(html, /Cumulative volume vs normal \(today\)/)
  const last = renderToStaticMarkup(<Detail {...detailBase} ticker="AAPL US" since={660} tickerSince={{ 'AAPL US': 'last1h' }} />)
  assert.match(last, /Custom start: Last 1h \(global is 11:00 AM\)\./)
})

test('Volume page: overridden rows get a pill, and the note with Reset all counts the overrides', () => {
  useStorage(JSON.stringify({ date: DATE, overrides: { 'AAPL US': 660, 'TSLA US': 'last1h' } }))
  const html = renderToStaticMarkup(<VolumePage {...props(feed)} />)
  const pills = html.match(/class="vol-since-pill"[^>]*>[^<]*</g) ?? []
  assert.equal(pills.length, 2)
  assert.ok(pills.some(p => p.endsWith('>11:00<')), pills.join(' | '))
  assert.ok(pills.some(p => p.endsWith('>Last 1h<')), pills.join(' | '))
  assert.match(html, /title="Custom start time for AAPL: 11:00 AM \(toolbar SINCE is Open\)"/)
  assert.match(html, /2 custom start times/)
  assert.match(html, />Reset all<\/button>/)
  // The pill sits in the ticker cell, and the overridden row's accessible label mentions the custom start.
  assert.match(html, /<span class="vol-tk">AAPL(<span class="vol-star"[^>]*>★<\/span>)?\s*<span class="vol-since-pill"/)
  assert.match(html, /aria-label="AAPL,[^"]*custom start 11:00 AM/)
  assert.ok(!/aria-label="NVDA,[^"]*custom start/.test(html))
})

test('Volume page: one override reads "1 custom start time"; none means no note and no pill', () => {
  useStorage(JSON.stringify({ date: DATE, overrides: { 'NVDA US': 'open' } }))
  const one = renderToStaticMarkup(<VolumePage {...props(feed)} />)
  assert.match(one, /1 custom start time \(set/)
  assert.equal((one.match(/class="vol-since-pill"/g) ?? []).length, 1)
  assert.match(one, /class="vol-since-pill"[^>]*>Open</)

  useStorage(null)
  const none = renderToStaticMarkup(<VolumePage {...props(feed)} />)
  assert.ok(!none.includes('custom start time'))
  assert.ok(!none.includes('vol-since-pill'))
  assert.ok(!none.includes('Reset all'))
})

test("Volume page: saved overrides from another trading day are ignored", () => {
  useStorage(JSON.stringify({ date: '2026-12-10', overrides: { 'AAPL US': 660 } }))
  const html = renderToStaticMarkup(<VolumePage {...props(feed)} />)
  assert.ok(!html.includes('custom start time'))
  assert.ok(!html.includes('vol-since-pill'))
  useStorage('{broken')
  const broken = renderToStaticMarkup(<VolumePage {...props(feed)} />)
  assert.ok(!broken.includes('vol-since-pill'))
})
