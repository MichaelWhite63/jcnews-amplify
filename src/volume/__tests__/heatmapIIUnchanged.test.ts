// Watchlist Heatmap II must not change while Watchlist Heatmap III is built (HEATMAP_III_DESIGN.md): its markup at four
// map sizes, live and pre-market, is compared with a fixture captured on 2026-12-15 BEFORE any Heatmap III code was
// written (HEAD 19e318c). Do not re-capture it to make this test pass: a difference means Heatmap II changed.
//
// Capture (only ever done once, before the change): HEATMAP_II_CAPTURE=1 npm run test:volume
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import { applyBatch, emptyFeed, marketPhase, recomputeFlags, titleCount, watchFlaggedCount, type Phase } from '../volumeModel'

const FIXTURE = new URL('./fixtures/heatmapII.unchanged.json', import.meta.url)
const SIZES = [{ w: 1280, h: 720 }, { w: 900, h: 520 }, { w: 640, h: 420 }, { w: 420, h: 360 }]
const watch = new Set(WATCHING)

/** Fake detector for `date` up to `untilMinute` ET (same seed as heatmapII.test.ts); `phase` forced when given. */
function feedFor(date: string, untilMinute: number, phase?: Phase): VolumeFeed {
  const universe = buildUniverse({ size: 600, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date, scenario: 'normal', universe, spikes: generateSpikes(date, universe, 50, 7) })
  const s = emptyFeed()
  s.loaded = true
  for (let m = 585; m <= untilMinute; m++) {
    const at = etToUtcMs(date, m)
    applyBatch(s, sim.poll(at, new Set([...watch].filter(t => t !== 'AMD US'))), at)
    recomputeFlags(s, watch)
  }
  s.latest.delete('AMD US')
  s.curves.delete('AMD US')
  const ph = phase ?? marketPhase(s, NOW_MS)
  return {
    enabled: true, version: 1, state: s, watch, phase: ph,
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: titleCount(s, watch, ph),
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

async function renderAll(): Promise<Record<string, string>> {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  // Live: 2026-12-11 10:40 ET. Pre-market: the stored session is the day before (closing ratios), phase premarket.
  const feeds = { live: feedFor('2026-12-11', 640), premarket: feedFor('2026-12-10', 959, 'premarket') }
  const out: Record<string, string> = {}
  for (const [name, volumeFeed] of Object.entries(feeds)) {
    for (const s of SIZES) {
      seedSize(s)
      out[`${name} ${s.w}x${s.h}`] = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz, volumeFeed, Heatmap: WatchlistHeatmap }))
    }
  }
  seedSize(null)
  return out
}

test('Heatmap II markup is byte-identical to the fixture captured before Heatmap III', async () => {
  const now = await renderAll()
  if (process.env.HEATMAP_II_CAPTURE === '1' && !existsSync(FIXTURE)) writeFileSync(FIXTURE, JSON.stringify(now, null, 1) + '\n')
  const fixture: Record<string, string> = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  assert.deepEqual(Object.keys(now), Object.keys(fixture))
  for (const k of Object.keys(fixture)) assert.equal(now[k], fixture[k], k)
})

test('the Heatmap II fixture has boxes, gauges and prices in both states', () => {
  const fixture: Record<string, string> = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  assert.equal(Object.keys(fixture).length, 8)
  for (const [k, html] of Object.entries(fixture)) {
    assert.ok((html.match(/class="viz-box[ "]/g) ?? []).length >= 4, k)
    assert.match(html, /class="vstripe /, k)
  }
  assert.match(fixture['premarket 1280x720'], /prev close/)
  assert.ok(!fixture['live 1280x720'].includes('prev close'))
})
