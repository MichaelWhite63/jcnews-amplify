
// Volume page: Ratio by time of day is the top table (open by default); its whole rows are clickable / keyboard
// selectable and show the selected ticker; past noon the slices shrink (no minimum width) with tighter gaps.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { type VolumePageProps } from '../VolumePage'
import { VolumeHeatmap } from '../volumeParts'
import {
  applyBatch, buildRow, emptyFeed, marketPhase, pruneMarket, recomputeFlags, spikesByTicker, watchFlaggedCount,
  type CurvePoint, type FeedState, type VolRow,
} from '../volumeModel'

const DATE = '2026-12-11'
const names = ['UP US', 'DN US', 'FL US']

function curveUntil(last: number): CurvePoint[] {
  const out: CurvePoint[] = []
  for (let m = 585; m <= last; m += 5) out.push({ m, cum: (m - 580) * 1000, base: (m - 580) * 500 })
  return out
}
function rowsAndCurves(last: number) {
  const s: FeedState = { ...emptyFeed(), curves: new Map(names.map(n => [n, curveUntil(last)])) }
  for (const n of names) {
    s.latest.set(n, { alertId: n, alertKind: 'cumVolume', eventType: 'update', ticker: n, onWatchlist: true, detectedAt: DATE + 'T15:55:00Z',
      minuteEt: last, cumVol: 1000, baseCumVol: 500, cumRatio: 2, price: 10, pctChange: 1 } as any)
    s.flags.set(n, { flagged: true, watch: true })
  }
  const rows: VolRow[] = names.map(n => buildRow(s, n, new Set(names), spikesByTicker([])))
  return { rows, curves: s.curves }
}

type El = ReactElement<Record<string, any>>
function findAll(node: ReactNode, pred: (e: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out }
  if (!isValidElement(node)) return out
  const el = node as El
  if (pred(el)) out.push(el)
  findAll(el.props.children, pred, out)
  return out
}
const heatRowsOf = (tree: ReactNode) => findAll(tree, e => typeof e.props.className === 'string' && e.props.className.startsWith('vol-heat-row vol-heat-pick'))

test('every heatmap row is a keyboard-focusable button; clicking anywhere on it or pressing Enter/Space selects its ticker', () => {
  const { rows, curves } = rowsAndCurves(655)
  const picked: string[] = []
  const tree = VolumeHeatmap({ rows, curves, displayTicker: t => t, onSelect: t => picked.push(t), selected: 'DN US' })
  const hrs = heatRowsOf(tree)
  assert.equal(hrs.length, 3)
  for (const h of hrs) {
    assert.equal(h.props.role, 'button')
    assert.equal(h.props.tabIndex, 0)
    assert.equal(typeof h.props.onClick, 'function')
  }
  // No nested interactive element inside the row button.
  assert.equal(findAll(hrs[0].props.children, e => e.type === 'button' || e.props.role === 'button').length, 0)
  hrs[0].props.onClick()
  let prevented = 0
  hrs[1].props.onKeyDown({ key: 'Enter', preventDefault: () => { prevented++ } })
  hrs[2].props.onKeyDown({ key: ' ', preventDefault: () => { prevented++ } })
  hrs[2].props.onKeyDown({ key: 'a', preventDefault: () => { prevented++ } })
  assert.deepEqual(picked, ['UP US', 'DN US', 'FL US'])
  assert.equal(prevented, 2)
  assert.ok(hrs[1].props.className.split(' ').includes('sel'), 'selected row highlighted')
  assert.ok(!hrs[0].props.className.split(' ').includes('sel'))
  assert.equal(hrs[1].props['aria-pressed'], true)
  assert.equal(hrs[0].props['aria-pressed'], false)
})

test('past noon (more than 13 slices) the heatmap is compact; in the morning it is not', () => {
  const morning = rowsAndCurves(655)
  const late = rowsAndCurves(930)
  const m = renderToStaticMarkup(<VolumeHeatmap {...morning} displayTicker={t => t} onSelect={() => {}} />)
  const l = renderToStaticMarkup(<VolumeHeatmap {...late} displayTicker={t => t} onSelect={() => {}} />)
  assert.match(m, /class="vol-heat" /)
  assert.match(m, /--heat-cols:7/)
  assert.match(l, /class="vol-heat vol-heat-compact"/)
  assert.match(l, /--heat-cols:25/)
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  assert.match(css, /repeat\(var\(--heat-cols, 25\), minmax\(0, 1fr\)\)/)
  assert.match(css, /\.vol-heat-compact \.vol-heat-row \{ column-gap: 1px; \}/)
  assert.match(css, /\.vol-heat-pick \{ cursor: pointer;/)
  assert.match(css, /\.vol-heat-pick:hover \{ background: rgba\(148, 163, 184, 0\.26\); box-shadow: inset 3px 0 0 #e2e8f0/)
  assert.match(css, /\.vol-heat-pick\.sel \{ background: rgba\(99, 102, 241, 0\.32\); box-shadow: inset 3px 0 0 #818cf8/)
})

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
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  } as unknown as VolumeFeed
}

test('Volume page: Ratio by time of day is the primary table at the top with no open/close box; the bullet-bar table is collapsed below it', () => {
  const feed = simulatedFeed(13 * 60)
  const props: VolumePageProps = {
    feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
    interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
    focusTicker: null, onFocusHandled: () => {},
  }
  const html = renderToStaticMarkup(<VolumePage {...props} />)
  const main = html.indexOf('<div class="vol-main">')
  const section = html.indexOf('<section class="vol-heat-primary" aria-label="Ratio by time of day">')
  const heat = html.indexOf('Ratio by time of day')
  const bars = html.indexOf('<details class="vol-panel vol-bars-panel">')
  const list = html.indexOf('class="vol-list"')
  const side = html.indexOf('<aside class="viz-side vol-side">')
  const spike = html.indexOf('Spike feed (')
  assert.ok(main > 0 && section > main, 'heatmap section is inside .vol-main')
  assert.ok(heat > section && heat < bars, 'heatmap comes before the Volume bars panel')
  assert.ok(section < side, 'heatmap is in the left column, before the detail aside')
  assert.ok(!html.includes('vol-heat-panel'), 'no details wrapper around the heatmap')
  assert.equal((html.match(/<summary>Ratio by time of day/g) ?? []).length, 0, 'no Ratio by time of day summary')
  assert.ok(!html.includes('top 25'), 'no top-25 label')
  // The section is not inside any <details>: no <details> opens before it inside .vol-main.
  assert.ok(!html.slice(main, section).includes('<details'), 'heatmap is not inside a details element')
  assert.ok(bars > section && list > bars, 'bullet-bar list is inside the Volume bars details')
  assert.match(html, /<details class="vol-panel vol-bars-panel"><summary>Volume bars \(\d+\)<\/summary>/)
  assert.ok(!/<details class="vol-panel vol-bars-panel" open/.test(html), 'Volume bars collapsed by default')
  const quiet = html.indexOf('Quiet (')
  if (quiet > 0) assert.ok(quiet > list, 'Quiet follows the Volume bars panel')
  assert.ok(spike > list, 'Spike feed stays below the rows')
  assert.match(html, /<div class="vol-heat-row vol-heat-pick" role="button" tabindex="0"/)
})
