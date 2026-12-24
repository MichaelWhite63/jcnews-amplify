// Volume rows: day price change (Chg) in its own column right after Ratio, formatted and colored like the detail header.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Detail, RowPriceChange, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, watchFlaggedCount } from '../volumeModel'
import { dayChangeNow } from '../preMarketPrice'

const DATE = '2026-12-11'
const names = ['U', 'QDEL', 'IMMR', 'EPRT', 'MUSA', 'YUM', 'AAPL', 'NVDA', 'TSLA', 'AMD', 'KO', 'BA', 'QUIET']
const watch = new Set(names.map(n => n + ' US'))

function simulatedFeed(untilMinute: number): VolumeFeed {
  const universe = buildUniverse({ size: 300, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 60, 7) })
  const s = emptyFeed()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= untilMinute; m++) {
    last = etToUtcMs(DATE, m)
    applyBatch(s, sim.poll(last, new Set([...watch].filter(t => t !== 'QUIET US'))), last)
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

test('RowPriceChange: positive, negative, flat and missing', () => {
  assert.equal(renderToStaticMarkup(<RowPriceChange pct={2.84} />),
    '<span class="vol-chg vol-up" aria-label="Price change +2.8%">+2.8%</span>')
  assert.equal(renderToStaticMarkup(<RowPriceChange pct={-1.44} />),
    '<span class="vol-chg vol-down" aria-label="Price change -1.4%">-1.4%</span>')
  assert.equal(renderToStaticMarkup(<RowPriceChange pct={0} />),
    '<span class="vol-chg vol-up" aria-label="Price change +0.0%">+0.0%</span>')
  for (const missing of [null, NaN]) {
    assert.equal(renderToStaticMarkup(<RowPriceChange pct={missing} />),
      '<span class="vol-chg vol-chg--none" aria-label="Price change not available">\u2014</span>')
  }
})

const rowOf = (html: string, ticker: string) => {
  const rows = html.match(/<button class="vol-row [\s\S]*?<\/button>/g) ?? []
  const row = rows.find(r => new RegExp('class="vol-tk">' + ticker + '(<|\\s)').test(r))
  assert.ok(row, 'row ' + ticker)
  return row!
}

test('Volume rows: Chg header after Ratio, and each row shows its price change right after the ratio', () => {
  const html = renderToStaticMarkup(<VolumePage {...props} />)
  assert.match(html, /<div class="vol-list-head" aria-hidden="true"><span>Ticker<\/span><span>Ratio<\/span><span class="vol-chg">Chg<\/span><span>0x/)
  let seenUp = 0, seenDown = 0, seenNone = 0
  for (const n of names) {
    const row = rowOf(html, n)
    const pct = dayChangeNow(feed, n + ' US', props.nowMs)
    const m = row.match(/<\/span><span class="vol-chg([^"]*)"[^>]*>([^<]*)<\/span><span class="vol-bar"/)
    assert.ok(m, n + ': Chg sits between the ratio cell and the bar')
    if (pct === null) {
      seenNone++
      assert.equal(m![1], ' vol-chg--none', n)
      assert.equal(m![2], '\u2014', n)
    } else {
      if (pct >= 0) seenUp++; else seenDown++
      assert.equal(m![1], pct >= 0 ? ' vol-up' : ' vol-down', n)
      assert.equal(m![2], `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`, n)
      assert.match(row, new RegExp('aria-label="[^"]*price ' + (pct >= 0 ? '\\+' : '-') ), n + ': aria-label names the change')
      // Same text and color as the detail header for that ticker.
      const detail = renderToStaticMarkup(<Detail {...props} ticker={n + ' US'} onClose={() => {}} spikesOn />)
      const head = detail.match(/<div class="viz-detail-meta">([\s\S]*?)<\/div>/)![1]
      assert.ok(head.includes(`<span class="${pct >= 0 ? 'vol-up' : 'vol-down'}">${m![2]}</span>`), n + ': detail header shows ' + m![2])
    }
  }
  assert.ok(seenUp > 0 && seenDown > 0, `up ${seenUp}, down ${seenDown}, none ${seenNone}`)
  // The quiet group shares the row grid, so its rows carry the Chg cell too.
  const quiet = html.match(/<details class="vol-quiet">[\s\S]*?<\/details>/)
  if (quiet) assert.match(quiet[0], /class="vol-chg/)
})

test('Volume rows: missing price change renders an em dash in the row', () => {
  const f = simulatedFeed(13 * 60)
  f.state.dayChange.delete('AMD US')
  const html = renderToStaticMarkup(<VolumePage {...props} feed={f} />)
  const row = rowOf(html, 'AMD')
  assert.match(row, /<span class="vol-chg vol-chg--none" aria-label="Price change not available">\u2014<\/span><span class="vol-bar"/)
})

test('Volume grid: Chg column between Ratio and the bar, same template for header and rows', () => {
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  assert.match(css, /\.vol-list-head, \.vol-row \{ display: grid; grid-template-columns: 82px 104px 52px minmax\(120px, 1fr\) 92px 96px;/)
  assert.match(css, /\.vol-chg \{ text-align: right; font-variant-numeric: tabular-nums;/)
})

test('Chg colors: negative price changes are red (dark #f87171, light #dc2626), positive green, missing muted', () => {
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  assert.match(css, /\.vol-down \{ color: #f87171; \}/)
  assert.match(css, /:root\.light \.vol-down \{ color: #dc2626; \}/)
  assert.match(css, /:root:not\(\.dark\) \.vol-down \{ color: #dc2626; \}/)
  assert.ok(!/\.vol-down \{ color: var\(--text-secondary\)/.test(css), 'negative change is not gray')
  assert.match(css, /\.vol-up \{ color: var\(--green\); \}/)
  assert.match(css, /\.vol-chg--none \{ color: var\(--text-muted\);/)
})
