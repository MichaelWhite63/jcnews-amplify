// Watchlist names that never crossed: the detector's once-a-minute "tick" events alone must give every watchlist
// name a gauge, including ratios below 1x (docs/volume/DETECTOR_PUBLISHER_INTERFACE.md, ticks). The chain is the
// real one: detector JSONL line -> publisher parseDetectorLine -> applyBatch / applySnapshot -> stripeInfo, flags,
// and the Heatmap II markup.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOW_MS, FEED, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import { parseDetectorLine } from '../../../amplify/scripts/volume/publisher/normalize'
import { readSnapshot, ingestBatch } from '../../../amplify/functions/volume-ingest/service'
import { MemoryVolumeStore } from '../../../amplify/functions/volume-ingest/store'
import type { VolumeFeed } from '../useVolumeFeed'
import {
  applyBatch, applySnapshot, emptyFeed, isFlagged, marketPhase, recomputeFlags, titleCount, watchFlaggedCount,
  type VolumeAlert, type VolumeBatch, type VolumeStatus,
} from '../volumeModel'
import { stripeFill, stripeInfo } from '../stripeModel'

const DATE = '2026-12-11'

/** One detector "tick" line exactly as lv_cumvol.make_payload writes it (bare fields, dayChangePct, threshold). */
function detectorTick(sym: string, ratio: number | null, isoZ: string, extra: Record<string, unknown> = {}): string {
  const et = new Date(Date.parse(isoZ)).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour12: false })
  const base = ratio === null ? null : 1_000_000
  return JSON.stringify({
    alertId: `${DATE}:${sym}:cumVolume:tick:${et}`, alertKind: 'cumVolume', eventType: 'tick', ticker: `${sym} US`,
    detectedAt: isoZ, alertTimeEt: et.slice(0, 5), volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null,
    price: 100, vol5: null, baseVol5: null, strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    newsPrior120m: null, newsHeadline: null, inStudyWindow: null,
    cumVol: Math.round((ratio ?? 0.8) * 1_000_000), baseCumVol: base, cumRatio: ratio, dayChangePct: -0.4,
    threshold: 1.2, onWatchlist: true, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    feed: 'snapshot', source: 'VolumeSpike', ...extra,
  })
}

const alertOf = (line: string): VolumeAlert => {
  const r = parseDetectorLine(line)
  assert.ok(r.ok, 'the publisher accepts a detector tick line')
  return r.alert
}

const status = (asOf: string): VolumeStatus => ({
  sessionDate: DATE, asOf, session: 'open', universeCount: 2800, medianRatio: 1, countAtOrAbove: null,
  baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2,
})

const RATIOS: Record<string, number> = { 'MU US': 0.6, 'ASML US': 0.9, 'NVDA US': 1.0, 'GS US': 1.3 }
const WATCH = new Set([...Object.keys(RATIOS), 'NOEVENT US'])

/** A live feed built only from ticks (no cross, update or clear event anywhere). */
function tickOnlyFeed(at = '2026-12-11T15:39:00Z') {
  const s = emptyFeed()
  s.loaded = true
  const alerts = Object.entries(RATIOS).map(([t, r]) => alertOf(detectorTick(t.replace(' US', ''), r, at)))
  assert.ok(alerts.every(a => a.eventType === 'tick'))
  const b: VolumeBatch = { status: status(at), alerts }
  applyBatch(s, b, Date.parse(at))
  recomputeFlags(s, WATCH)
  return s
}

test('tick-only names: a gauge for every ratio (0.6, 0.9, 1.0, 1.3), state ok; nodata only without an event', () => {
  const s = tickOnlyFeed()
  const now = Date.parse('2026-12-11T15:39:20Z')
  const phase = marketPhase(s, now)
  assert.equal(phase, 'live')
  const feed = { state: s, watch: WATCH, phase }
  for (const [t, r] of Object.entries(RATIOS)) {
    const i = stripeInfo(feed, t, now)
    assert.equal(i.state, 'ok', t)
    assert.equal(i.ratio, r, t)
    assert.ok(i.fill !== null && i.fill > 0, `${t} fill ${i.fill}`)
    assert.equal(i.fill, stripeFill(r), t)
    assert.equal(i.threshold, 1.2, `${t} uses the watchlist flag level`)
  }
  assert.equal(stripeInfo(feed, 'ASML US', now).label, 'Volume 0.9x normal.')
  const none = stripeInfo(feed, 'NOEVENT US', now)
  assert.equal(none.state, 'nodata')
  assert.equal(none.fill, null)
  assert.equal(none.label, 'No volume data yet for NOEVENT.')
})

test('a watchlist tick with no baseline (outside the universe or < 10 sessions): nodata with a sensible label', () => {
  const s = tickOnlyFeed()
  const at = '2026-12-11T15:40:00Z'
  applyBatch(s, { status: status(at), alerts: [alertOf(detectorTick('NEWETF', null, at))] }, Date.parse(at))
  const feed = { state: s, watch: new Set([...WATCH, 'NEWETF US']), phase: marketPhase(s, Date.parse(at)) }
  const i = stripeInfo(feed, 'NEWETF US', Date.parse(at))
  assert.equal(s.latest.get('NEWETF US')?.eventType, 'tick', 'the event is kept')
  assert.equal(i.state, 'nodata')
  assert.equal(i.fill, null)
  assert.equal(i.label, 'No volume data yet for NEWETF.')
})

test('ticks keep the gauge fresh: a name ticking once a minute never goes stale', () => {
  const s = tickOnlyFeed('2026-12-11T15:39:00Z')
  // The feed's newest poll is 15 s after the tick; the name ticks again at the next minute.
  applyBatch(s, { status: status('2026-12-11T15:39:45Z'), alerts: [] }, Date.parse('2026-12-11T15:39:45Z'))
  const now = Date.parse('2026-12-11T15:39:50Z')
  assert.equal(stripeInfo({ state: s, watch: WATCH, phase: marketPhase(s, now) }, 'MU US', now).state, 'ok')
  applyBatch(s, { status: status('2026-12-11T15:40:00Z'), alerts: [alertOf(detectorTick('MU', 0.62, '2026-12-11T15:40:00Z'))] },
    Date.parse('2026-12-11T15:40:00Z'))
  assert.equal(s.latest.get('MU US')?.cumRatio, 0.62, 'the newest tick wins')
})

test('flags come from tick ratios alone: on at >= 1.2, held until < 1.1, no cross event needed', () => {
  const s = tickOnlyFeed()
  assert.equal(isFlagged(s, 'GS US'), true, '1.3x tick flags a watchlist name')
  for (const t of ['MU US', 'ASML US', 'NVDA US']) assert.equal(isFlagged(s, t), false, t)
  assert.equal(watchFlaggedCount(s, WATCH), 1)
  const tick = (sym: string, r: number, iso: string) => {
    applyBatch(s, { status: status(iso), alerts: [alertOf(detectorTick(sym, r, iso))] }, Date.parse(iso))
    return recomputeFlags(s, WATCH)
  }
  assert.deepEqual(tick('ASML', 1.2, '2026-12-11T15:41:00Z'), ['ASML US'], 'reaching 1.2 on a tick is a new flag')
  tick('ASML', 1.15, '2026-12-11T15:42:00Z')
  assert.equal(isFlagged(s, 'ASML US'), true, 'held between 1.1 and 1.2')
  tick('ASML', 1.09, '2026-12-11T15:43:00Z')
  assert.equal(isFlagged(s, 'ASML US'), false, 'cleared below 1.1')
  assert.ok([...s.latest.values()].every(a => a.eventType === 'tick'))
})

test('snapshot (page load) of a tick-only day: requested watchlist names below 1x are all returned', async () => {
  const store = new MemoryVolumeStore()
  const at = '2026-12-11T15:39:00Z'
  const alerts = Object.entries(RATIOS).map(([t, r]) => alertOf(detectorTick(t.replace(' US', ''), r, at)))
  // Plenty of market names above them, so a top-N market cut would push the watchlist names out if it applied to them.
  for (let i = 0; i < 400; i++) alerts.push(alertOf(detectorTick(`M${i}`, 2 + i / 10, at, { onWatchlist: false, eventType: 'cross', threshold: 2 })))
  await ingestBatch(store, { status: status(at), alerts })
  const snap = await readSnapshot(store, { tickers: [...WATCH], scope: null, sessionDate: null })
  const got = new Map(snap.latest.map(a => [a.ticker, a]))
  for (const [t, r] of Object.entries(RATIOS)) {
    assert.equal(got.get(t)?.eventType, 'tick', t)
    assert.equal(got.get(t)?.cumRatio, r, t)
  }
  const s = applySnapshot(emptyFeed(), snap, Date.parse(at))
  const feed = { state: s, watch: WATCH, phase: marketPhase(s, Date.parse(at)) }
  for (const t of Object.keys(RATIOS)) assert.equal(stripeInfo(feed, t, Date.parse(at)).state, 'ok', t)
})

test('Heatmap II draws the gauge for a watchlist name that only has a 0.9x tick', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const watch = new Set(WATCHING)
  const at = new Date(NOW_MS - 20_000).toISOString()
  const s = emptyFeed()
  s.loaded = true
  applyBatch(s, { status: status(at), alerts: [alertOf(detectorTick('AAPL', 0.9, at))] }, Date.parse(at))
  recomputeFlags(s, watch)
  const phase = marketPhase(s, NOW_MS)
  const volumeFeed: VolumeFeed = {
    enabled: true, version: 1, state: s, watch, phase,
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: titleCount(s, watch, phase),
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
  seedSize({ w: 900, h: 520 })
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, {
    feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null, volumeFeed, Heatmap: WatchlistHeatmap,
  }))
  seedSize(null)
  assert.match(html, /<span class="vstripe t0 s-ok[^"]*" style="[^"]+" title="Volume 0\.9x normal\.[^"]*" aria-hidden="true"><span class="vstripe-track"><span class="vstripe-fill" style="height:(\d+\.\d\d)%"/)
  const h = Number(/title="Volume 0\.9x normal\.[^"]*"[^>]*><span class="vstripe-track"><span class="vstripe-fill" style="height:([\d.]+)%"/.exec(html)![1])
  assert.equal(h.toFixed(2), (stripeFill(0.9)! * 100).toFixed(2))
  assert.match(html, /aria-label="AAPL:[^"]*Volume 0\.9x normal\./, 'the box label carries the volume sentence')
})
