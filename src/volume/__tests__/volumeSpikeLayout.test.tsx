// Volume page: the detail panel floats (sticky) beside the Spike feed, and Spike feed rows use fixed grid columns
// so 1-5 character tickers, multiples, moves vs SPY, prices and badges line up vertically.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { type VolumePageProps } from '../VolumePage'
import { SpikeFeed } from '../volumeParts'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, watchFlaggedCount } from '../volumeModel'
import type { VolumeAlert } from '../volumeModel'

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
const props: VolumePageProps = {
  feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
}
const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')

test('Spike feed renders inside the two-column layout, in the left column under the rows (Ratio by time of day is now the top table)', () => {
  const html = renderToStaticMarkup(<VolumePage {...props} />)
  const layoutStart = html.indexOf('<div class="vol-layout">')
  assert.ok(layoutStart > 0)
  const spike = html.indexOf('Spike feed (')
  const heat = html.indexOf('Ratio by time of day')
  const side = html.indexOf('<aside class="viz-side vol-side">')
  const below = html.indexOf('<div class="vol-below">')
  assert.ok(spike > layoutStart && heat > layoutStart, 'panels are inside .vol-layout')
  assert.ok(below > side, '.vol-below follows the detail aside')
  assert.ok(spike > below, 'Spike feed is inside .vol-below')
  const main = html.indexOf('<div class="vol-main">')
  assert.ok(heat > main && heat < html.indexOf('class="vol-list"'), 'Ratio by time of day is the top table in .vol-main')
  // Nothing after the layout closes: the layout is the last element of the page.
  const tail = html.slice(heat)
  assert.ok(!tail.includes('vol-layout'), 'no second layout')
})

test('detail panel is sticky with a viewport-bounded height on wide screens, and not sticky when stacked', () => {
  const rule = css.match(/\.vol-layout > \.viz-side\.vol-side \{[^}]*\}/)?.[0] ?? ''
  assert.match(rule, /position: sticky/)
  assert.match(rule, /top: 0\.75rem/)
  assert.match(rule, /max-height: calc\(100vh - 0\.75rem - 4\.5rem\)/)
  assert.match(rule, /overflow-y: auto/)
  assert.match(rule, /grid-row: 1 \/ span 2/)
  const stacked = css.match(/@media \(max-width: 1024px\) \{\s*\.vol-layout \{[^}]*\}[\s\S]*?\n\}/)?.[0] ?? ''
  assert.match(stacked, /position: static/)
  assert.match(stacked, /max-height: none/)
})

function spike(p: Partial<VolumeAlert> & { ticker: string; alertId: string }): VolumeAlert {
  const base = feed.state.spikes[0]
  return { ...base, detectedAt: new Date(props.nowMs - 60_000).toISOString(), volMult: 6.1, ret5ExcessPct: 2.5, price: 10,
    strict10: false, optFlag: false, newsPrior120m: false, ...p } as VolumeAlert
}

test('Spike feed rows have one cell per column: time, diamond, ticker+star, multiple, move vs SPY, price, badges', () => {
  const spikes = [
    spike({ alertId: 'a', ticker: 'F US', price: 12.3 }),
    spike({ alertId: 'b', ticker: 'NHC US', strict10: true, volMult: 11.8, ret5ExcessPct: -1.2 }),
    spike({ alertId: 'c', ticker: 'RETO US', newsPrior120m: true, price: 0.48 }),
    spike({ alertId: 'd', ticker: 'GOOGL US', optFlag: true, price: 184.26 }),
  ]
  const html = renderToStaticMarkup(<SpikeFeed spikes={spikes} watch={new Set(['GOOGL US'])} nowMs={props.nowMs}
    displayTicker={t => t.replace(/ US$/, '')} onSelect={() => {}} />)
  const lines = html.split('<button class="vol-spike-line').slice(1)
  assert.equal(lines.length, 4)
  for (const line of lines) {
    for (const cls of ['vol-spike-time', 'vol-diamond', 'vol-spike-ticker', 'vol-spike-mult', 'vol-spike-move', 'vol-spike-price', 'vol-spike-tags']) {
      assert.equal((line.match(new RegExp(`class="${cls}[" ]`, 'g')) ?? []).length, 1, `${cls} once per row`)
    }
    const order = ['vol-spike-time', 'vol-diamond', 'vol-spike-ticker', 'vol-spike-mult', 'vol-spike-move', 'vol-spike-price', 'vol-spike-tags'].map(c => line.indexOf(c))
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'cells in column order')
    // News / Unexplained spike is the first badge, so it starts at the same x on every row.
    const tags = line.slice(line.indexOf('vol-spike-tags'))
    assert.match(tags, /^vol-spike-tags"><span class="vol-(news|nonews)"/)
  }
  assert.match(lines[3], /<span class="vol-spike-ticker"><b>GOOGL<\/b><span class="vol-star"[^>]*>★<\/span><\/span>/)
  assert.match(lines[0], /<span class="vol-spike-ticker"><b>F<\/b><\/span>/)
  assert.match(lines[1], /▼ 1\.2% vs SPY/)
  assert.match(lines[1], /class="vol-tag">10x/)
})

test('Spike feed CSS uses fixed grid tracks and tabular numbers', () => {
  const rule = css.match(/\n\.vol-spike-line \{[^}]*grid-template-columns[^}]*\}/)?.[0] ?? ''
  assert.match(rule, /display: grid/)
  assert.match(rule, /grid-template-columns: 4rem 1rem 5rem 4\.25rem 6\.25rem 4\.25rem minmax\(0, 1fr\)/)
  assert.match(rule, /font-variant-numeric: tabular-nums/)
})
