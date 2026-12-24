
// Ratio by time of day is the primary table: every ticker with any abnormal volume, no top-25 cap.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRow, emptyFeed, hasAbnormalSlice, ratioBuckets, selectHeatmapRows, spikesByTicker, tierOf,
  type CurvePoint, type FeedState, type VolRow, type VolumeAlert,
} from '../volumeModel'

const DATE = '2026-12-11'

/** Curve sampled every 5 minutes from 09:45, whose 15-minute slices have the given ratios. */
function sliceCurve(ratios: number[]): CurvePoint[] {
  const out: CurvePoint[] = []
  let c = 0, b = 0
  const end = 585 + ratios.length * 15
  for (let m = 585; m <= end; m += 5) {
    out.push({ m, cum: c, base: b })
    const k = Math.floor((m - 585) / 15)
    c += (100 * (ratios[k] ?? 1)) / 3
    b += 100 / 3
  }
  return out
}

function alert(ticker: string, cumRatio: number | null): VolumeAlert {
  return {
    alertId: DATE + ':' + ticker, alertKind: 'cumVolume', eventType: 'update', ticker, onWatchlist: true,
    detectedAt: DATE + 'T16:00:00Z', minuteEt: 660, cumVol: 1000, baseCumVol: 1000, cumRatio,
    price: 10, pctChange: 1, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: false, newsHeadline: null, newsAt: null, volMult: null, moveMult: null, ret5ExcessPct: null,
    ret5RawPct: null, vol5: null, baseVol5: null, strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
  } as VolumeAlert
}

test('hasAbnormalSlice: true when any 15-minute slice is 1.2x or more', () => {
  const early = sliceCurve([2.5, 0.6, 0.5, 0.5])
  assert.ok(ratioBuckets(early).some(v => v !== null && tierOf(v) >= 1))
  assert.equal(hasAbnormalSlice(early), true)
  assert.equal(hasAbnormalSlice(sliceCurve([0.5, 0.9, 1.1, 1.19])), false)
  assert.equal(hasAbnormalSlice(sliceCurve([1.2])), true)
  assert.equal(hasAbnormalSlice([]), false)
  assert.equal(hasAbnormalSlice(undefined), false)
})

function setup() {
  const s: FeedState = { ...emptyFeed(), curves: new Map() }
  const watch = new Set<string>()
  const add = (ticker: string, cumRatio: number | null, flagged: boolean, slices: number[]) => {
    if (cumRatio !== null) s.latest.set(ticker, alert(ticker, cumRatio))
    s.flags.set(ticker, { flagged, watch: true })
    s.curves.set(ticker, sliceCurve(slices))
    watch.add(ticker)
  }
  return { s, watch, add }
}
const rowsOf = (s: FeedState, watch: Set<string>, tickers: string[]) => tickers.map(t => buildRow(s, t, watch, spikesByTicker([])))

test('selectHeatmapRows: no 25 cap; keeps every ticker with abnormal volume', () => {
  const { s, watch, add } = setup()
  const flagged: string[] = []
  for (let i = 0; i < 40; i++) { const t = 'F' + i + ' US'; add(t, 1.5 + i / 100, true, [1.6, 1.4]); flagged.push(t) }
  const rows = rowsOf(s, watch, flagged)
  const heat = selectHeatmapRows(rows, [], s.curves)
  assert.equal(heat.length, 40)
  assert.deepEqual(heat.map(r => r.ticker), flagged, 'order kept')
})

test('selectHeatmapRows: includes a quiet ticker that had a 1.2x+ slice earlier; excludes flat quiet and no-data tickers', () => {
  const { s, watch, add } = setup()
  add('HOT US', 2.0, true, [2.0, 2.0])
  add('EARLY US', 0.8, false, [2.5, 0.5, 0.4])   // quiet now, abnormal slice earlier
  add('FLAT US', 0.7, false, [0.6, 0.8, 0.7])    // never abnormal
  add('NONE US', null, false, [])                // no data
  const all = rowsOf(s, watch, ['HOT US', 'EARLY US', 'FLAT US', 'NONE US'])
  const rows = all.filter(r => r.flagged)
  const quiet = all.filter(r => !r.flagged)
  assert.equal(all.find(r => r.ticker === 'EARLY US')!.flagged, false)
  const heat = selectHeatmapRows(rows, quiet, s.curves)
  assert.deepEqual(heat.map(r => r.ticker), ['HOT US', 'EARLY US'])
})

test('selectHeatmapRows: a ticker with a spike today is kept even when not flagged', () => {
  const { s, watch, add } = setup()
  add('SPK US', 0.9, false, [0.9, 0.9])
  const [row] = rowsOf(s, watch, ['SPK US'])
  const withSpike: VolRow = { ...row, spikes: [{ alertId: 'x' } as VolumeAlert] }
  assert.deepEqual(selectHeatmapRows([], [withSpike], s.curves).map(r => r.ticker), ['SPK US'])
  assert.deepEqual(selectHeatmapRows([], [row], s.curves), [])
})
