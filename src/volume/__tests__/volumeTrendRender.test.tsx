// Volume page: the trend arrow (recent 30-min pace vs normal) in each row's ratio cell and in the detail box.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Detail, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, watchFlaggedCount } from '../volumeModel'
import { TREND_ARROW, TREND_NAME, trendMinute, volumeTrend } from '../volumeTrend'
import { isPrevSession } from '../heatmap3/preMarket'

const DATE = '2026-12-11'
const names = ['U', 'QDEL', 'IMMR', 'EPRT', 'MUSA', 'YUM', 'AAPL', 'NVDA', 'TSLA', 'AMD', 'KO', 'BA']
const watch = new Set(names.map(n => n + ' US'))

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
const nowMs = Date.parse(feed.state.status!.asOf) + 5000
const props: VolumePageProps = {
  feed, nowMs, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
}
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;')

test('rows and the detail box show the trend arrow with its explanation', () => {
  const html = renderToStaticMarkup(<VolumePage {...props} />)
  let checked = 0
  for (const n of names) {
    const t = n + ' US'
    const ratio = feed.state.latest.get(t)?.cumRatio ?? null
    if (ratio === null) continue
    const detail = renderToStaticMarkup(<Detail {...props} ticker={t} onClose={() => {}} spikesOn />)
    const m = detail.match(/<span class="vol-trend trend-(\w+)" title="([^"]*)"/)
    assert.ok(m, n + ': detail header has a trend arrow')
    const expected = volumeTrend(feed.state.curves.get(t) ?? [], trendMinute(feed.state.sessionDate, nowMs), isPrevSession(feed, nowMs), null)
    assert.ok(expected.trend, n + ': trend is available at 13:00')
    const trend = m![1] as keyof typeof TREND_ARROW
    assert.ok(detail.includes(`${TREND_ARROW[trend]}</span> ${TREND_NAME[trend]}</span>`), n + ': header names the trend')
    assert.match(detail, /<p class="viz-sub vol-trend-line">/, n + ': explanation line under the chart')
    assert.ok(detail.includes(esc(m![2])), n)
    assert.match(html, new RegExp('class="vol-tk">' + n + '[\\s\\S]*?<span class="vol-trend trend-\\w+"'), n + ': row has an arrow')
    checked++
  }
  assert.ok(checked >= 5, 'checked enough tickers')
})
