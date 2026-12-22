// SINCE control and detail pane rendering.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Detail, SinceControl, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, watchFlaggedCount } from '../volumeModel'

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

test('Volume page toolbar has the SINCE control, default Open, with presets and a 5-minute select', () => {
  const html = renderToStaticMarkup(<VolumePage {...props(simulatedFeed(13 * 60))} />)
  assert.match(html, /aria-label="Since"/)
  assert.match(html, /aria-pressed="true"[^>]*>Open</)
  for (const label of ['10:00', '11:00', '12:00', '1:00', 'Last 1h']) assert.ok(html.includes('>' + label + '</button>'), label)
  const opts = html.match(/<option value="\d+"/g) ?? []
  assert.equal(opts.length, 77, '09:35 .. 15:55 every 5 minutes')
  assert.ok(html.includes('<option value="615">10:15 AM</option>'))
  assert.ok(html.includes('<option value="870">2:30 PM</option>'))
  assert.ok(!html.includes('vol-since-note'), 'no since note while Open')
  assert.match(html, /Cumulative volume vs normal|Details/)
})

test('SinceControl: a fixed time selects its preset and shows in the select; Last 1h resets the select', () => {
  const a = renderToStaticMarkup(<SinceControl value={660} onChange={() => {}} />)
  assert.match(a, /aria-pressed="true"[^>]*>11:00</)
  assert.match(a, /<select[^>]*>(<option[^>]*>[^<]*<\/option>)*?<option value="660" selected=""/)
  const b = renderToStaticMarkup(<SinceControl value={615} onChange={() => {}} />)
  assert.ok(!/aria-pressed="true"[^>]*>(Open|10:00|11:00|12:00|1:00|Last 1h)</.test(b), 'no preset pressed for 10:15')
  const c = renderToStaticMarkup(<SinceControl value="last1h" onChange={() => {}} />)
  assert.match(c, /aria-pressed="true"[^>]*>Last 1h</)
  assert.match(c, /<option value="" disabled="" selected="">Last 1h<\/option>/)
})

test('Detail: since 11:00 marks the start in the heading and rebases the summary; Open keeps the original text', () => {
  const feed = simulatedFeed(13 * 60)
  const base = { ...props(feed), ticker: 'AAPL US', onClose: () => {}, spikesOn: true }
  const open = renderToStaticMarkup(<Detail {...base} />)
  assert.match(open, /Cumulative volume vs normal \(today\)/)
  const since = renderToStaticMarkup(<Detail {...base} since={660} />)
  assert.match(since, /Cumulative volume vs normal \(full day · start 11:00 AM\)/)
  assert.match(since, /(Crossed 1\.2x at .* ET\.|Has not crossed 1\.2x since 11:00 AM\.|No volume data since 11:00 AM\.)/)
  if (!since.includes('No volume data since')) assert.match(since, /Volume .* vs normal .* since 11:00 AM/)
  const last = renderToStaticMarkup(<Detail {...base} since="last1h" />)
  assert.match(last, /Cumulative volume vs normal \(full day · start Last 1h · 12:00 PM\)/)
})
