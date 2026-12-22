// Detail chart: always the full day (09:30 on), with a vertical start line when the effective start is after the open.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import { Detail, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, rebaseCurve, recomputeFlags, watchFlaggedCount } from '../volumeModel'

const DATE = '2026-12-11'
const watch = new Set(['AAPL US', 'NVDA US'])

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
const feed = simulatedFeed(13 * 60)
const props: VolumePageProps = {
  feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
}
const detail = (extra: Record<string, unknown>) =>
  renderToStaticMarkup(<Detail {...props} ticker="AAPL US" onClose={() => {}} spikesOn onTickerSince={() => {}} {...extra} />)

const firstX = (html: string, cls: string) => {
  const m = html.match(new RegExp('<polyline class="' + cls + '" points="([\\d.]+),'))
  assert.ok(m, cls)
  return Number(m![1])
}
const startLineX = (html: string) => {
  const m = html.match(/<g class="vol-spark-start">.*?<line x1="([\d.]+)"/)
  return m ? Number(m[1]) : null
}
// x of a minute on the 320-wide sparkline (pad 4): 09:30 -> 4, 16:00 -> 316.
const xOfMin = (m: number) => 4 + ((m - 570) / 390) * 312

const openHtml = detail({})
const openFirst = firstX(openHtml, 'vol-spark-today')

test('Detail chart: Open has no start line and the curve starts at the open', () => {
  assert.ok(!openHtml.includes('vol-spark-start'))
  assert.match(openHtml, /Cumulative volume vs normal \(today\)/)
  assert.ok(openFirst < xOfMin(600), 'curve starts near 09:30, got x=' + openFirst)
})

test('Detail chart: global SINCE 11:00 still draws the full day, with a vertical line at 11:00', () => {
  const html = detail({ since: 660 })
  assert.equal(firstX(html, 'vol-spark-today'), openFirst, 'today curve starts where the Open curve starts')
  assert.equal(firstX(html, 'vol-spark-base'), firstX(openHtml, 'vol-spark-base'))
  // The old rebased curve began at the start time.
  const rebased = rebaseCurve(feed.state.curves.get('AAPL US') ?? [], 660)
  assert.ok(rebased.points[0].m === 660)
  const x = startLineX(html)
  assert.ok(x !== null && Math.abs(x - xOfMin(660)) < 0.1, 'start line at 11:00, got ' + x)
  assert.match(html, /<text [^>]*>11:00 AM<\/text>/)
  assert.match(html, /Cumulative volume vs normal \(full day · start 11:00 AM\)/)
  assert.match(html, /Start time 11:00 AM ET marked/)
  // Numbers stay measured from the start time.
  if (!html.includes('No volume data since')) assert.match(html, /Volume .* vs normal .* since 11:00 AM/)
})

test('Detail chart: per-ticker override 11:00 marks 11:00; an Open override under global 11:00 has no line', () => {
  const over = detail({ since: 'open', tickerSince: { 'AAPL US': 660 } })
  assert.equal(firstX(over, 'vol-spark-today'), openFirst)
  assert.ok(Math.abs(startLineX(over)! - xOfMin(660)) < 0.1)
  const openOver = detail({ since: 660, tickerSince: { 'AAPL US': 'open' } })
  assert.ok(!openOver.includes('vol-spark-start'))
  assert.match(openOver, /Cumulative volume vs normal \(today\)/)
  const other = detail({ since: 'open', tickerSince: { 'NVDA US': 660 } })
  assert.ok(!other.includes('vol-spark-start'), 'another ticker override does not mark this one')
})

test('Detail chart: Last 1h marks the resolved start', () => {
  const html = detail({ since: 'last1h' })
  const x = startLineX(html)
  assert.ok(x !== null && Math.abs(x - xOfMin(720)) < 0.1, 'start line at 12:00, got ' + x)
  assert.equal(firstX(html, 'vol-spark-today'), openFirst)
  assert.match(html, /Cumulative volume vs normal \(full day · start Last 1h · 12:00 PM\)/)
})
