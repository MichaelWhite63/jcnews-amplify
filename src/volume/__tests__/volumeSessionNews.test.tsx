
// Volume page NEWS column: High / Med badges for High or Medium stories from today's ET session, kept all trading day.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { type VolumePageProps } from '../VolumePage'
import { sessionStories } from '../heatmap3/newsVolume'
import { selectRows, type RowQuery } from '../volumeModel'
import type { NewsArticle } from '../../djStory'
import { applyBatch as applyBatchLocal, emptyFeed as emptyFeedLocal, marketPhase as marketPhaseLocal, pruneMarket as pruneMarketLocal, recomputeFlags as recomputeFlagsLocal } from '../volumeModel'

const DATE = '2026-12-11'
const at = (date: string, h: number, m: number) => etToUtcMs(date, h * 60 + m)
type Lvl = 'High' | 'Medium' | 'Low'
const st = (ticker: string, level: Lvl, ms: number, headline = ticker + ' headline') => ({ ticker, level, ms, headline })

test('sessionStories: keeps today\'s ET High / Medium stories all day, including pre-market', () => {
  const rows = [
    st('A US', 'High', at(DATE, 9, 3)),
    st('B US', 'Medium', at(DATE, 7, 15)),
    st('C US', 'High', at('2026-12-10', 16, 30)),
    st('D US', 'Low', at(DATE, 10, 0)),
  ]
  for (const now of [at(DATE, 11, 56), at(DATE, 15, 55)]) {
    const m = sessionStories(rows, now)
    assert.equal(m.get('A US')?.level, 'High', 'a 9:03 AM High story is still active')
    assert.equal(m.get('A US')?.headline, 'A US headline')
  }
  assert.equal(sessionStories(rows, at(DATE, 14, 0)).get('B US')?.level, 'Medium', 'a 7:15 AM pre-market Medium story is still active at 2 PM')
  const m = sessionStories(rows, at(DATE, 15, 55))
  assert.equal(m.has('C US'), false, "yesterday's ET story excluded")
  assert.equal(m.has('D US'), false, 'Low stories excluded')
})

test('sessionStories: prefers High over Medium, then the newest of that level', () => {
  const m = sessionStories([
    st('A US', 'Medium', at(DATE, 11, 30), 'newer medium'),
    st('A US', 'High', at(DATE, 8, 0), 'older high'),
    st('A US', 'High', at(DATE, 9, 3), 'newer high'),
    st('B US', 'Medium', at(DATE, 9, 0), 'b1'),
    st('B US', 'Medium', at(DATE, 10, 0), 'b2'),
  ], at(DATE, 12, 0))
  assert.equal(m.get('A US')?.headline, 'newer high')
  assert.equal(m.get('B US')?.headline, 'b2')
  // Just after midnight ET a previous-evening story no longer counts.
  assert.equal(sessionStories([st('A US', 'High', at(DATE, 23, 0))], at('2026-12-12', 0, 30)).size, 0)
})

const watchNames = ['U', 'QDEL', 'IMMR', 'EPRT', 'MUSA', 'YUM', 'AAPL', 'NVDA', 'TSLA', 'AMD', 'KO', 'BA']
const watch = new Set(watchNames.map(n => n + ' US'))
function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 300, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 60, 7) })
  const s = emptyFeedLocal()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= untilMinute; m++) {
    last = etToUtcMs(DATE, m)
    applyBatchLocal(s, sim.poll(last, watch), last)
    recomputeFlagsLocal(s, watch)
    pruneMarketLocal(s, watch)
  }
  return {
    enabled: true, version: 1, state: s, watch, phase: marketPhaseLocal(s, last + 5000),
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  } as unknown as VolumeFeed
}

let nextId = 1
const story = (ticker: string, h: number, m: number, importance: string, date = DATE): NewsArticle => ({
  id: nextId++, ticker, headline: ticker.replace(' US', '') + ' wins contract', summary: '', article: '', source: 'Dow Jones', url: '',
  importance, category: '', publishedDate: new Date(at(date, h, m)).toISOString(),
  djAccessionNumber: null, djSeq: null, djTakeId: null, djHot: null, djCorrected: null, djDisplayTime: null,
} as NewsArticle)

function render(feed: VolumeFeed, nowMs: number, interestFeed: NewsArticle[], scope = 'watchlist') {
  const store = new Map([['volume.scope', scope]])
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  const props: VolumePageProps = {
    feed, nowMs, displayTicker: t => t.replace(/ US$/, ''), interestFeed,
    renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {}, focusTicker: null, onFocusHandled: () => {},
  }
  try { return renderToStaticMarkup(<VolumePage {...props} />) } finally { delete (globalThis as any).localStorage }
}
const heatRow = (html: string, t: string) => {
  const parts = html.split(/<div class="vol-heat-row vol-heat-pick[^"]*"[^>]*>/).slice(1)
  return parts.find(p => p.startsWith('<span class="vol-heat-tk">' + t + '</span>')) ?? ''
}
const barRow = (html: string, t: string) => {
  const parts = html.split(/<button[^>]*class="vol-row[^"]*"[^>]*>/).slice(1)
  return parts.find(p => p.includes('<span class="vol-tk">' + t) ) ?? ''
}

test('High and Med badges at 11:56 AM for 9:03 AM stories, in Ratio by time of day and Volume bars (flagged and slice-abnormal rows)', () => {
  const feed = simulatedFeed(11 * 60 + 56)
  const now = at(DATE, 11, 56)
  const q: RowQuery = { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 }
  const sel = selectRows(feed.state, feed.watch, q)
  const flagged = sel.rows.filter(r => r.flagged && !r.noData).map(r => r.ticker)
  const quiet = sel.quiet.filter(r => !r.noData).map(r => r.ticker)
  assert.ok(flagged.length >= 1 && quiet.length >= 1, 'need flagged and quiet watchlist rows: ' + flagged.length + '/' + quiet.length)
  const hi = flagged[0]
  const med = quiet[0]
  const html = render(feed, now, [story(hi, 9, 3, '2'), story(med, 9, 3, '5'), story(flagged[1] ?? hi, 9, 30, '5')])
  const h = heatRow(html, hi.replace(' US', ''))
  assert.ok(h, 'flagged row in heatmap')
  assert.match(h, /<span class="vol-lvl vol-lvl-high" title="High news at 9:03 AM ET: [^"]+">High<\/span>/)
  const both = heatRow(html, (flagged[1] ?? hi).replace(' US', ''))
  if (flagged[1]) assert.match(both, /vol-lvl-med"[^>]*>Med<\/span>/)
  const m = heatRow(html, med.replace(' US', ''))
  if (m) assert.match(m, /<span class="vol-lvl vol-lvl-med" title="Medium news at 9:03 AM ET: [^"]+">Med<\/span>/, 'quiet slice-abnormal heatmap row shows Med')
  else console.log('NOTE: quiet ticker not in heatmap (no abnormal slice):', med)
  assert.match(barRow(html, hi.replace(' US', '')), /vol-lvl-high"[^>]*>High<\/span>/, 'Volume bars flagged row')
  const bq = barRow(html, med.replace(' US', ''))
  assert.match(bq, /vol-lvl-med"[^>]*>Med<\/span>/, 'Volume bars quiet row shows Med even though not flagged')
})

test('NEWS filter With news / No news counts today\'s session stories', () => {
  const feed = simulatedFeed(11 * 60 + 56)
  const sel = selectRows(feed.state, feed.watch, { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'ratio', search: '', marketLimit: 100 })
  const t = [...sel.rows, ...sel.quiet].find(r => !r.news && !r.noData)!.ticker
  const sessionNews = new Set([t])
  const withN = selectRows(feed.state, feed.watch, { scope: 'watchlist', show: 'all', spikes: 'on', news: 'with', sort: 'ratio', search: '', marketLimit: 100, sessionNews })
  assert.ok([...withN.rows, ...withN.quiet].some(r => r.ticker === t), 'session story counts as with news')
  const without = selectRows(feed.state, feed.watch, { scope: 'watchlist', show: 'all', spikes: 'on', news: 'without', sort: 'ratio', search: '', marketLimit: 100, sessionNews })
  assert.ok(![...without.rows, ...without.quiet].some(r => r.ticker === t), 'session story excluded from No news')
  const withNone = selectRows(feed.state, feed.watch, { scope: 'watchlist', show: 'all', spikes: 'on', news: 'with', sort: 'ratio', search: '', marketLimit: 100 })
  assert.ok(![...withNone.rows, ...withNone.quiet].some(r => r.ticker === t))
})
