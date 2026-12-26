// Detail chart overlays: toggle chips, legend, lines, fallbacks, Y axis; Heatmap III chart unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import { Detail, type VolumePageProps } from '../VolumePage'
import { VolumeSparkline } from '../volumeParts'
import { applyBatch, emptyFeed, marketPhase, pruneMarket, recomputeFlags, sparkGeometry, watchFlaggedCount, type CurvePoint } from '../volumeModel'
import { OVERLAY_DEFAULTS, snapshotRequestTickers, type OverlayToggles } from '../volumeOverlay'

const DATE = '2026-12-11'
const peers = ['P1 US', 'P2 US', 'P3 US', 'P4 US', 'P5 US', 'P6 US']
const watch = new Set(['AAPL US', 'NVDA US', ...peers])

function simulatedFeed(): VolumeFeed {
  const include = new Set([...watch, 'SPY US', 'QQQ US'])
  const universe = buildUniverse({ size: 300, seed: 7, scenario: 'normal', include })
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 60, 7) })
  const s = emptyFeed()
  s.loaded = true
  let last = 0
  for (let m = 585; m <= 13 * 60; m++) {
    last = etToUtcMs(DATE, m)
    applyBatch(s, sim.poll(last, include), last)
    recomputeFlags(s, watch)
    pruneMarket(s, watch)
  }
  return {
    enabled: true, version: 1, state: s, watch, phase: marketPhase(s, last + 5000),
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}
const feed = simulatedFeed()
const props: VolumePageProps = {
  feed, nowMs: Date.parse(feed.state.status!.asOf) + 5000, displayTicker: t => t.replace(/ US$/, ''),
  interestFeed: [], renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {},
  focusTicker: null, onFocusHandled: () => {},
}
const sectors = new Map<string, string>([['AAPL US', 'Technology'], ['NVDA US', 'Technology'], ...peers.map(p => [p, 'Technology'] as [string, string]), ['SPY US', '']])
const detail = (ticker: string, toggles: OverlayToggles = OVERLAY_DEFAULTS, metaEnabled = true, withOverlays = true) =>
  renderToStaticMarkup(<Detail {...props} ticker={ticker} onClose={() => {}} spikesOn since={660} tickerSince={{}} onTickerSince={() => {}}
    {...(withOverlays ? { overlays: { sectors, toggles, onToggle: () => {}, metaEnabled } } : {})} />)
const chip = (html: string, label: string) => {
  const m = html.match(new RegExp('<button type="button" class="vol-ovl-chip ovl-\\w+" aria-pressed="(true|false)"[^>]*>(?:<i[^>]*></i>)?' + label + '</button>'))
  return m ? m[1] : null
}

test('benchmark curves survive pruning and the snapshot request carries SPY US / QQQ US', () => {
  assert.ok((feed.state.curves.get('SPY US') ?? []).length > 2, 'SPY curve kept although not on the watchlist')
  assert.ok((feed.state.curves.get('QQQ US') ?? []).length > 2)
  assert.deepEqual(snapshotRequestTickers(watch), [...watch, 'SPY US', 'QQQ US'])
  assert.equal(feed.watch.has('SPY US'), false)
})

test('toggle chips: Sector and SPY on by default, QQQ off; lines and legend for Sector + SPY', () => {
  const html = detail('AAPL US')
  assert.match(html, /class="vol-ovl-chips"/)
  assert.equal(chip(html, 'Sector'), 'true')
  assert.equal(chip(html, 'SPY'), 'true')
  assert.equal(chip(html, 'QQQ'), 'false')
  assert.match(html, /<polyline class="vol-spark-ovl vol-spark-ovl--sector"/)
  assert.match(html, /<polyline class="vol-spark-ovl vol-spark-ovl--spy"/)
  assert.ok(!html.includes('vol-spark-ovl--qqq'))
  // start 11:00 is after the open: the split chart's legend shows the ratio since the start
  assert.match(html, /Sector \d+(\.\d+)?x since 11:00 AM \(\d+\)/)
  assert.match(html, /SPY \d+(\.\d+)?x since 11:00 AM/)
  // start-time marker intact
  assert.match(html, /vol-spark-start/)
  assert.match(html, /11:00 AM/)
})

test('QQQ toggled on draws its line; Sector off removes it', () => {
  const html = detail('AAPL US', { sector: false, spy: true, qqq: true })
  assert.match(html, /vol-spark-ovl--qqq/)
  assert.ok(!html.includes('vol-spark-ovl--sector'))
  assert.equal(chip(html, 'QQQ'), 'true')
})

test('missing SPY / QQQ and missing sector metadata degrade to muted notes, no crash', () => {
  const s2 = { ...feed, state: { ...feed.state, curves: new Map(feed.state.curves) } }
  s2.state.curves.delete('SPY US')
  s2.state.curves.delete('QQQ US')
  const html = renderToStaticMarkup(<Detail {...props} feed={s2} ticker="AAPL US" onClose={() => {}} spikesOn
    overlays={{ sectors: new Map(), toggles: { sector: true, spy: true, qqq: true }, onToggle: () => {}, metaEnabled: true }} />)
  assert.match(html, /SPY: n\/a/)
  assert.match(html, /QQQ: n\/a/)
  assert.match(html, /Sector: n\/a/)
  assert.ok(!html.includes('vol-spark-ovl'))
})

test('fewer than 5 sector peers: Sector: <5 peers', () => {
  const few = new Map<string, string>([['AAPL US', 'Energy'], ['P1 US', 'Energy'], ['P2 US', 'Energy']])
  const html = renderToStaticMarkup(<Detail {...props} ticker="AAPL US" onClose={() => {}} spikesOn
    overlays={{ sectors: few, toggles: OVERLAY_DEFAULTS, onToggle: () => {}, metaEnabled: true }} />)
  assert.match(html, /Sector: &lt;5 peers/)
  assert.ok(!html.includes('vol-spark-ovl--sector'))
})

test('a selected benchmark (SPY) gets no sector overlay', () => {
  const html = detail('SPY US')
  assert.match(html, /Sector: n\/a/)
  assert.ok(!html.includes('vol-spark-ovl--sector'))
})

test('Detail without overlay props (as before) and Heatmap III sparkline have no overlay markup', () => {
  const html = detail('AAPL US', OVERLAY_DEFAULTS, true, false)
  assert.ok(!/vol-ovl|vol-spark-ovl/.test(html))
  const pts = feed.state.curves.get('AAPL US')!
  const hm = renderToStaticMarkup(<VolumeSparkline points={pts} spikes={[]} sessionDate={DATE} ticker="AAPL" />)
  assert.ok(!/vol-ovl|vol-spark-ovl/.test(hm))
  assert.equal(sparkGeometry(pts, [], 320, 120).maxY, sparkGeometry(pts, [], 320, 120, 4, []).maxY)
})

test('Y axis grows to include overlay values so overlay lines are not clipped', () => {
  const pts: CurvePoint[] = [{ m: 589, cum: 100, base: 80 }, { m: 594, cum: 120, base: 90 }]
  const base = sparkGeometry(pts, [], 320, 120)
  const grown = sparkGeometry(pts, [], 320, 120, 4, [300])
  assert.equal(base.maxY, 120)
  assert.equal(grown.maxY, 300)
  assert.ok(grown.yOf(300) >= 4 - 1e-9)
  const html = renderToStaticMarkup(<VolumeSparkline points={pts} spikes={[]} sessionDate={DATE} ticker="X"
    overlays={[{ id: 'spy', title: 't', points: [{ m: 589, v: 300 }, { m: 594, v: 310 }] }]} />)
  const ys = [...html.matchAll(/vol-spark-ovl--spy" points="[\d.]+,([\d.]+)/g)].map(m => Number(m[1]))
  assert.ok(ys.length === 1 && ys[0] >= 3.9, 'overlay top stays inside the chart: ' + ys)
})

test('Detail with a start after the open: split chart, SPY / sector restart at the divider, before-start caption', () => {
  const html = detail('AAPL US')
  assert.match(html, /vol-spark--split/)
  // each active overlay is drawn twice: full-day on the left, since the start on the right
  assert.equal((html.match(/<polyline class="vol-spark-ovl vol-spark-ovl--spy"/g) ?? []).length, 2)
  assert.equal((html.match(/<polyline class="vol-spark-ovl vol-spark-ovl--sector"/g) ?? []).length, 2)
  assert.match(html, /class="viz-sub vol-split-before">Before 11:00 AM: [\d.]+[kKMB]? vs normal [\d.]+[kKMB]?/)
})

test('Detail: Overlay chips (Sector, SPY, QQQ) render below the sparkline graphic and its legend', () => {
  for (const since of [undefined, 660] as (number | undefined)[]) {
    const html = renderToStaticMarkup(<Detail {...props} ticker="AAPL US" onClose={() => {}} spikesOn since={since} tickerSince={{}} onTickerSince={() => {}}
      overlays={{ sectors, toggles: OVERLAY_DEFAULTS, onToggle: () => {}, metaEnabled: true }} />)
    const chips = html.indexOf('class="vol-ovl-chips"')
    const fig = html.indexOf('<figure class="vol-spark')
    const legend = html.indexOf('vol-spark-legend')
    const figEnd = html.indexOf('</figure>', fig)
    assert.ok(fig >= 0 && chips >= 0 && legend > fig, 'chart, legend and chips present (since ' + since + ')')
    assert.ok(chips > figEnd && chips > legend, 'Overlay chips come after the chart and its legend (since ' + since + ')')
    assert.equal(html.indexOf('class="vol-ovl-chips"', chips + 1), -1, 'chips rendered once')
  }
})

test('sparkline: top inset leaves room for a block X on the highest point', () => {
  const pts: CurvePoint[] = [{ m: 589, cum: 10, base: 8 }, { m: 600, cum: 40, base: 20 }, { m: 615, cum: 90, base: 35 }]
  const g = sparkGeometry(pts, [], 320, 120)
  // largest X is 20px plus a contrast halo reaching ~2.3px past its box: needs >= 12.3px above the point
  assert.ok(g.yOf(g.maxY) >= 12.5, 'top of chart has room for the X: ' + g.yOf(g.maxY))
  assert.ok(Math.abs(g.yOf(0) - 116) < 1e-9, 'bottom inset unchanged')
})
