// Heatmap III "Volume, no news" row: which watchlist names get a tile (CLAUDE_PROMPT_HEATMAP_II_VOLUME_ONLY.md 3.1, 3.4).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { VolumeAlert } from '../volumeModel'
import { applyBatch, applySnapshot, dayChangeOf, emptyFeed, fmtDayChange, OTHER_OFF, OTHER_ON, type Phase } from '../volumeModel'
import type { StripeFeed } from '../stripeModel'
import {
  selectVolumeOnly, splitTiles, VOLUME_ONLY_KEEP_RATIO, VOLUME_ONLY_MAX_TILES, VOLUME_ONLY_MIN_RATIO,
} from '../volumeOnlyModel'

const T0 = Date.parse('2026-12-11T15:41:00Z') // 10:41 AM ET
function alert(ticker: string, cumRatio: number | null, over: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    alertId: `${ticker}-1`, alertKind: 'cumVolume', eventType: 'tick', ticker, onWatchlist: true,
    detectedAt: new Date(T0).toISOString(), minuteEt: 641,
    cumVol: cumRatio === null ? null : cumRatio * 1_000_000, baseCumVol: 1_000_000, cumRatio, price: 100, pctChange: 1,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: null, newsHeadline: null, newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null, strict10: null,
    optFlag: null, optDtdRatio: null, optContractsDtd: null, ...over,
  }
}
const WATCHING = ['MSFT US', 'AAPL US', 'GS US', 'COTY US']
function feed(alerts: VolumeAlert[], phase: Phase = 'live', watching = WATCHING): StripeFeed {
  const s = emptyFeed()
  s.loaded = true
  for (const a of alerts) s.latest.set(a.ticker, a)
  s.lastUpdateMs = T0
  s.status = { sessionDate: '2026-12-11', asOf: new Date(T0).toISOString(), session: 'open', universeCount: null } as any
  return { state: s, watch: new Set(watching), phase }
}
const NONE = new Set<string>()
const pick = (f: StripeFeed, quiet: string[], showing: ReadonlySet<string> = NONE, watching = WATCHING) =>
  selectVolumeOnly(f, quiet, watching, showing, T0).map(t => t.key)

test('constants: 2.0x to show, 1.8x to stay (the market flag pair), 12 tiles', () => {
  assert.equal(VOLUME_ONLY_MIN_RATIO, 2.0)
  assert.equal(VOLUME_ONLY_KEEP_RATIO, 1.8)
  assert.equal(VOLUME_ONLY_MIN_RATIO, OTHER_ON)
  assert.equal(VOLUME_ONLY_KEEP_RATIO, OTHER_OFF)
  assert.equal(VOLUME_ONLY_MAX_TILES, 12)
})

test('2.0 shows; 1.99 does not show when it was not showing', () => {
  assert.deepEqual(pick(feed([alert('MSFT US', 2.0)]), ['MSFT US']), ['MSFT US'])
  assert.deepEqual(pick(feed([alert('MSFT US', 1.99)]), ['MSFT US']), [])
})

test('hysteresis: 1.9 and 1.8 stay after showing; 1.79 hides', () => {
  const was = new Set(['MSFT US'])
  assert.deepEqual(pick(feed([alert('MSFT US', 1.9)]), ['MSFT US'], was), ['MSFT US'])
  assert.deepEqual(pick(feed([alert('MSFT US', 1.8)]), ['MSFT US'], was), ['MSFT US'])
  assert.deepEqual(pick(feed([alert('MSFT US', 1.79)]), ['MSFT US'], was), [])
  // Memory is per name: another name's tile does not lower this one's bar.
  assert.deepEqual(pick(feed([alert('MSFT US', 1.9)]), ['MSFT US'], new Set(['AAPL US'])), [])
})

test('a clear event hides even at 1.9 (and at 2.0+)', () => {
  const was = new Set(['MSFT US'])
  assert.deepEqual(pick(feed([alert('MSFT US', 1.9, { eventType: 'clear' })]), ['MSFT US'], was), [])
  assert.deepEqual(pick(feed([alert('MSFT US', 2.5, { eventType: 'clear' })]), ['MSFT US']), [])
  assert.deepEqual(pick(feed([alert('MSFT US', 2.5, { eventType: 'update' })]), ['MSFT US']), ['MSFT US'])
})

test('a name with a High/Medium box in the window (so not in the quiet list) is not a tile', () => {
  const f = feed([alert('MSFT US', 3), alert('AAPL US', 2.6)])
  assert.deepEqual(pick(f, ['AAPL US']), ['AAPL US'])
  assert.deepEqual(pick(f, ['AAPL US'], new Set(['MSFT US', 'AAPL US'])), ['AAPL US'])
})

test('a name not on the viewer\'s watchlist is not a tile', () => {
  const f = feed([alert('ORCL US', 5), alert('MSFT US', 3)])
  assert.deepEqual(pick(f, ['ORCL US', 'MSFT US']), ['MSFT US'])
  // Matching is by normTicker.
  assert.deepEqual(pick(f, ['msft  us']), ['MSFT US'])
})

test('no usable ratio, loading, offline, premarket and warm-up give no tiles; stale and closed do', () => {
  assert.deepEqual(pick(feed([alert('MSFT US', null)]), ['MSFT US']), [])
  assert.deepEqual(pick(feed([]), ['MSFT US']), [])
  for (const p of ['loading', 'offline', 'premarket', 'warmup'] as Phase[]) {
    assert.deepEqual(pick(feed([alert('MSFT US', 3)], p), ['MSFT US'], new Set(['MSFT US'])), [], p)
  }
  for (const p of ['live', 'stale', 'closed'] as Phase[]) {
    assert.deepEqual(pick(feed([alert('MSFT US', 3)], p), ['MSFT US']), ['MSFT US'], p)
  }
})

test('stale names are flagged stale but still listed', () => {
  const old = new Date(T0 - 200_000).toISOString()
  const f = feed([alert('MSFT US', 3, { detectedAt: old }), alert('AAPL US', 2.6)])
  const tiles = selectVolumeOnly(f, ['MSFT US', 'AAPL US'], WATCHING, NONE, T0)
  assert.deepEqual(tiles.map(t => [t.key, t.stale]), [['MSFT US', true], ['AAPL US', false]])
  assert.match(tiles[0].info.label, /\(3 min ago\)/)
  const all = selectVolumeOnly(feed([alert('AAPL US', 2.6)], 'stale'), ['AAPL US'], WATCHING, NONE, T0)
  assert.equal(all[0].stale, true)
  const closed = selectVolumeOnly(feed([alert('AAPL US', 2.6)], 'closed'), ['AAPL US'], WATCHING, NONE, T0)
  assert.equal(closed[0].stale, false)
})

test('sorted by ratio descending, ties by ticker A-Z; the quiet spelling is kept as the tile ticker', () => {
  const f = feed([alert('MSFT US', 3.4), alert('AAPL US', 2.6), alert('GS US', 2.6), alert('COTY US', 9)])
  const tiles = selectVolumeOnly(f, ['GS US', 'MSFT US', 'AAPL US', 'COTY US'], WATCHING, NONE, T0)
  assert.deepEqual(tiles.map(t => t.key), ['COTY US', 'MSFT US', 'AAPL US', 'GS US'])
  assert.deepEqual(tiles.map(t => t.ratio), [9, 3.4, 2.6, 2.6])
})

test('cap of 12 and "+N more"', () => {
  const names = Array.from({ length: 15 }, (_, i) => `T${String(i).padStart(2, '0')} US`)
  const f = feed(names.map((t, i) => alert(t, 2 + i / 10)), 'live', names)
  const tiles = selectVolumeOnly(f, names, names, NONE, T0)
  assert.equal(tiles.length, 15)
  const { shown, more } = splitTiles(tiles)
  assert.equal(shown.length, 12)
  assert.deepEqual(more.map(t => t.key), ['T02 US', 'T01 US', 'T00 US'])
  assert.deepEqual(splitTiles(tiles.slice(0, 12)).more, [])
})

// ── Day price change (CLAUDE_PROMPT_HEATMAP_II_TILE_PCT.md) ──

const batch = (alerts: VolumeAlert[], atMs = T0) => ({
  status: { sessionDate: '2026-12-11', asOf: new Date(atMs).toISOString(), session: 'open', universeCount: null } as any,
  alerts,
})
const at = (ms: number) => new Date(ms).toISOString()

test('day change: the newest non-null pctChange wins, from any cumVolume event; null never erases it', () => {
  const s = emptyFeed()
  applyBatch(s, batch([alert('MSFT US', 2.5, { eventType: 'cross', pctChange: 1.2, detectedAt: at(T0 - 120_000) })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), 1.2)
  applyBatch(s, batch([alert('MSFT US', 2.6, { eventType: 'tick', pctChange: 2.3, detectedAt: at(T0 - 60_000) })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), 2.3)
  applyBatch(s, batch([alert('MSFT US', 2.7, { eventType: 'update', pctChange: null, detectedAt: at(T0) })]), T0)
  assert.equal(s.latest.get('MSFT US')!.pctChange, null, 'latest itself is unchanged (Volume page reads it)')
  assert.equal(dayChangeOf(s, 'MSFT US'), 2.3, 'a newer null does not hide the last known change')
  applyBatch(s, batch([alert('MSFT US', 2.7, { pctChange: 9, detectedAt: at(T0 - 300_000) })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), 2.3, 'an older event does not overwrite a newer change')
  applyBatch(s, batch([alert('MSFT US', 1.0, { eventType: 'clear', pctChange: -0.4, detectedAt: at(T0 + 60_000) })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), -0.4, 'clear events count too')
  applyBatch(s, batch([alert('MSFT US', null, { alertKind: 'spike5m', eventType: 'cross', pctChange: 7, detectedAt: at(T0 + 120_000) })]), T0)
  assert.equal(dayChangeOf(s, 'MSFT US'), -0.4, 'spike5m events are ignored')
  assert.equal(dayChangeOf(s, 'AAPL US'), null)
  // Snapshot keeps it too; a new session date resets it.
  const snap = emptyFeed()
  applySnapshot(snap, { sessionDate: '2026-12-11', status: batch([]).status, latest: [alert('AAPL US', 2, { pctChange: -1.4 })], curves: [], spikes: [] } as any, T0)
  assert.equal(dayChangeOf(snap, 'AAPL US'), -1.4)
  applyBatch(snap, { ...batch([]), status: { ...batch([]).status, sessionDate: '2026-12-12' } }, T0)
  assert.equal(dayChangeOf(snap, 'AAPL US'), null)
})

test('day change on the tile model: carried per tile, null when none', () => {
  const f = feed([alert('MSFT US', 3.4), alert('AAPL US', 2.6)])
  f.state.dayChange.set('MSFT US', { pct: -0.8, atMs: T0 })
  const tiles = selectVolumeOnly(f, ['MSFT US', 'AAPL US'], WATCHING, NONE, T0)
  assert.deepEqual(tiles.map(t => [t.key, t.dayChangePct]), [['MSFT US', -0.8], ['AAPL US', null]])
})

test('day change formatting: one decimal, arrow for direction, real minus sign, 0.0% without an arrow', () => {
  assert.deepEqual(fmtDayChange(2.3), { arrow: '▲', num: '+2.3%' })
  assert.deepEqual(fmtDayChange(2.25), { arrow: '▲', num: '+2.3%' })
  assert.deepEqual(fmtDayChange(-1.4), { arrow: '▼', num: '−1.4%' })
  assert.deepEqual(fmtDayChange(0), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(0.04), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(-0.04), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(-0.05), { arrow: '', num: '0.0%' })
  assert.deepEqual(fmtDayChange(-0.06), { arrow: '▼', num: '−0.1%' })
  assert.deepEqual(fmtDayChange(123.45), { arrow: '▲', num: '+123.5%' })
})
