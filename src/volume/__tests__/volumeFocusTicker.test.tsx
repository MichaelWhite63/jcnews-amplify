// Volume page: an incoming focused ticker (e.g. ?ticker=AMZN+US&view=volume) selects that ticker so its detail shows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags } from '../volumeModel'

const DATE = '2026-12-11'
const watch = new Set(['U', 'QDEL', 'IMMR', 'EPRT', 'MUSA', 'YUM', 'AAPL', 'NVDA', 'TSLA', 'AMD', 'KO', 'BA'].map(n => n + ' US'))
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
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  } as unknown as VolumeFeed
}
const props = (feed: VolumeFeed, focusTicker: string | null): VolumePageProps => ({
  feed, nowMs: etToUtcMs(DATE, 11 * 60 + 56), displayTicker: t => t.replace(/ US$/, ''), interestFeed: [],
  renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {}, focusTicker, onFocusHandled: () => {},
})

test('VolumePage: a focused ticker is selected on the first render and its detail panel shows it', () => {
  const feed = simulatedFeed(11 * 60 + 56)
  const none = renderToStaticMarkup(<VolumePage {...props(feed, null)} />)
  assert.match(none, /Select a row for its volume curve/, 'nothing selected without a focus ticker')
  for (const t of ['KO US', 'BA US']) {
    const html = renderToStaticMarkup(<VolumePage {...props(feed, t)} />)
    assert.ok(!html.includes('Select a row for its volume curve'), t + ': detail panel open')
    const base = t.replace(' US', '')
    assert.match(html, new RegExp('aria-pressed="true"[^>]*aria-label="' + base + ',|aria-label="' + base + ',[^"]*" aria-pressed="true"'), t + ': its row is pressed')
  }
})

test('VolumePage: a focused ticker outside the watchlist still opens its detail', () => {
  const feed = simulatedFeed(11 * 60 + 56)
  const html = renderToStaticMarkup(<VolumePage {...props(feed, 'ZZZZ US')} />)
  assert.ok(!html.includes('Select a row for its volume curve'))
  assert.match(html, /ZZZZ/)
})
