// Pre-market price ticks in the UI (CLAUDE_PROMPT_PREMARKET_TICKS.md, commit 3): the prior session's volume is kept
// when today starts with pre ticks (open tab and reload), one pre-market price rule for every view, the 09:35 / 09:45 handover,
// weekends, and the views' text. Run with the CSS stub (npm run test:volume).
;(globalThis as any).__VITE_ENV__ = { DEV: false, VITE_VOLUME_PAGE: 'true', VITE_HEATMAP_III: 'true' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeAlert, VolumeBatch, VolumeSnapshot, VolumeStatus } from '../../../amplify/functions/volume-ingest/types'
import { cum, preTick, spike, status } from '../../../amplify/functions/volume-ingest/__tests__/fixtures'
import type { VolumeFeed } from '../useVolumeFeed'
import {
  applyBatch, applySnapshot, dayChangeFor, emptyFeed, isPreOpen, isPreTick, loadPriorSession, marketPhase, needsPriorSession,
  priorWeekdays, recomputeFlags, selectRows, titleCount, watchFlaggedCount, type FeedState, type Phase, type RowQuery,
} from '../volumeModel'
import { dayChangeNow, preMarketPriceFor, preMarketRunning } from '../preMarketPrice'
import { boxPriceFor, layoutPrice, priceSentence, PREV_LABEL } from '../boxPrice'
import { sessionBasis } from '../heatmap3/preMarket'
import { feedStatusLine } from '../stripeModel'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmap, seedSize } from './heatmapHarness'
import { headlineOf, sectionTip } from '../../heatmapHeadlineTip'

// Tue 2026-12-15 close, Wed 2026-12-16 pre-market.
const D0 = '2026-12-15'
const D1 = '2026-12-16'
const et = (date: string, h: number, m: number, s = 0) => etToUtcMs(date, h * 60 + m) + s * 1000
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
const watch = new Set(['NVDA US', 'AAPL US', 'TSLA US'])

const st = (date: string, atMs: number, extra: Partial<VolumeStatus> = {}) =>
  status(iso(atMs), { sessionDate: date, session: 'open', ...extra })

function priorState(): FeedState {
  const s = emptyFeed()
  s.loaded = true
  const at = et(D0, 16, 29, 40)
  applyBatch(s, {
    status: st(D0, et(D0, 16, 29, 50), { session: 'closed' }),
    alerts: [
      cum('NVDA US', iso(at), { alertId: 'n0', cumRatio: 2.4, price: 119.13, pctChange: -3.6, minuteEt: 989, eventType: 'tick' }),
      cum('AAPL US', iso(at), { alertId: 'a0', cumRatio: 0.8, price: 250, pctChange: 0.4, minuteEt: 989, eventType: 'tick' }),
      cum('TSLA US', iso(at), { alertId: 't0', cumRatio: 1.5, price: 400, pctChange: 2.1, minuteEt: 989, eventType: 'tick' }),
    ],
  }, at)
  recomputeFlags(s, watch)
  return s
}

/** NVDA traded at 07:34 today; AAPL's last trade is from yesterday evening; TSLA has no pre tick at all. */
function preBatch(h = 7, m = 34, extra: Partial<VolumeAlert> = {}): VolumeBatch {
  const at = et(D1, h, m, 5)
  return {
    status: st(D1, at + 5000, { session: h * 60 + m < 570 ? 'pre' : 'open', countAtOrAbove: { '1.2': 0, '1.5': 0, '2.0': 0 } }),
    alerts: [
      preTick('NVDA US', iso(at), { alertId: `nv${h}${m}`, minuteEt: h * 60 + m, priceAt: iso(at - 4000), session: h * 60 + m < 570 ? 'pre' : 'rth', ...extra }),
      preTick('AAPL US', iso(at), { alertId: `aa${h}${m}`, minuteEt: h * 60 + m, price: 251, prevClose: 250.5, preMarketChangePct: 0.2, pctChange: 0.2, priceAt: iso(et(D0, 19, 59)) }),
    ],
  }
}

const feedOf = (s: FeedState, nowMs: number, phase?: Phase) => ({ state: s, phase: phase ?? marketPhase(s, nowMs) })

test('pre ticks: recognised by session or time, never by feed; a pre-open batch is status before 09:45 + pre ticks only', () => {
  const b = preBatch()
  assert.ok(b.alerts.every(isPreTick))
  assert.ok(isPreTick({ ...b.alerts[0], session: 'rth', minuteEt: 571 }), '09:31 "rth" tick with null ratios')
  assert.ok(isPreTick({ ...b.alerts[0], session: 'rth', minuteEt: 575 }), '09:35 "rth" tick with null ratios stays pre-open')
  assert.ok(isPreTick({ ...b.alerts[0], session: 'rth', minuteEt: 584 }), '09:44 "rth" tick with null ratios stays pre-open')
  assert.ok(!isPreTick(cum('X US', iso(et(D1, 9, 35)), { minuteEt: 575, cumRatio: 1.4 })), 'a 09:35 tick with a ratio')
  assert.ok(!isPreTick(cum('X US', iso(et(D1, 9, 50)))), 'a regular tick with a ratio')
  assert.ok(isPreOpen(b.status, b.alerts))
  assert.ok(isPreOpen(st(D1, et(D1, 9, 0)), []), 'a 09:00 heartbeat')
  assert.ok(isPreOpen(st(D1, et(D1, 9, 40)), b.alerts), '09:40 with only null-ratio ticks stays pre-open')
  assert.ok(!isPreOpen(st(D1, et(D1, 9, 35, 10)), [cum('NVDA US', iso(et(D1, 9, 35, 5)), { minuteEt: 575, cumRatio: 1.3 })]), 'a 09:35 ratio starts the day')
  assert.ok(!isPreOpen(st(D1, et(D1, 9, 45, 10)), b.alerts), 'from 09:45 the status starts the day')
  assert.ok(!isPreOpen(b.status, [...b.alerts, spike('MEI US', iso(et(D1, 9, 40)))]), 'a spike starts the day')
})

test('open tab: the first pre batch keeps the prior session\'s volume, flags and change; pre ticks kept apart', () => {
  const s = priorState()
  const flagsBefore = watchFlaggedCount(s, watch)
  applyBatch(s, preBatch(), et(D1, 7, 34, 10))
  const crossed = recomputeFlags(s, watch)
  const now = et(D1, 7, 35)
  assert.equal(s.sessionDate, D0, 'still the prior session')
  assert.equal(s.latest.get('NVDA US')!.cumRatio, 2.4, 'closing ratio kept')
  assert.equal(s.status!.sessionDate, D0)
  assert.equal(s.preDate, D1)
  assert.equal(s.pre.get('NVDA US')!.price, 121.2399)
  assert.equal(s.pre.size, 2)
  assert.deepEqual(crossed, [], 'a pre tick never crosses')
  assert.equal(watchFlaggedCount(s, watch), flagsBefore, 'nav count unchanged by pre ticks')
  assert.equal(marketPhase(s, now), 'premarket')
  assert.equal(titleCount(s, watch, marketPhase(s, now)), 0)
  assert.equal(preMarketRunning(s, now), true)
  // 09:30-09:44 with today's pre ticks: still premarket (no "offline" gap before scoring starts).
  applyBatch(s, preBatch(9, 34), et(D1, 9, 34, 10))
  assert.equal(marketPhase(s, et(D1, 9, 40)), 'premarket')
  assert.equal(s.latest.get('NVDA US')!.cumRatio, 2.4)
  applyBatch(s, preBatch(9, 40), et(D1, 9, 40, 10))
  assert.equal(marketPhase(s, et(D1, 9, 40, 20)), 'premarket', '09:40 null-ratio ticks keep the prior session')
  assert.equal(s.sessionDate, D0)
})

test('reload with today\'s pre session: the pre snapshot is kept apart and the prior session is loaded by date', async () => {
  const s = emptyFeed()
  const b = preBatch()
  const preSnap: VolumeSnapshot = { sessionDate: D1, status: b.status, latest: b.alerts, curves: [], spikes: [] }
  applySnapshot(s, preSnap, et(D1, 7, 35))
  assert.equal(s.sessionDate, null)
  assert.equal(s.pre.size, 2)
  assert.ok(needsPriorSession(s))
  const asked: string[] = []
  const prior = await loadPriorSession(async d => {
    asked.push(d)
    if (d !== D0) return { sessionDate: d, status: null, latest: [], curves: [], spikes: [] }
    const p = priorState()
    return { sessionDate: D0, status: p.status, latest: [...p.latest.values()], curves: [], spikes: [] }
  }, D1)
  assert.deepEqual(asked, [D0])
  applySnapshot(s, prior!, et(D1, 7, 35))
  assert.equal(s.sessionDate, D0)
  assert.equal(s.latest.get('NVDA US')!.cumRatio, 2.4)
  assert.equal(s.pre.size, 2, 'loading the earlier session keeps today\'s pre ticks')
  assert.ok(!needsPriorSession(s))
})

test('prior session walk-back: Monday asks Friday first; a holiday with no status is skipped; at most 5 weekdays', async () => {
  assert.deepEqual(priorWeekdays('2026-12-14', 3), ['2026-12-11', '2026-12-10', '2026-12-09'])
  const asked: string[] = []
  const r = await loadPriorSession(async d => {
    asked.push(d)
    if (d === '2026-12-11') throw new Error('holiday: no data')
    return { sessionDate: d, status: d === '2026-12-10' ? st(d, et(d, 16, 0)) : null, latest: [], curves: [], spikes: [] }
  }, '2026-12-14')
  assert.equal(r!.sessionDate, '2026-12-10')
  assert.deepEqual(asked, ['2026-12-11', '2026-12-10'])
  const none: string[] = []
  assert.equal(await loadPriorSession(async d => { none.push(d); return { sessionDate: d, status: null, latest: [], curves: [], spikes: [] } }, D1), null)
  assert.equal(none.length, 5)
})

test('price rule before 09:30: a trade today gives the price, the change vs prev close and "pre-mkt 7:34"', () => {
  const s = priorState()
  applyBatch(s, preBatch(), et(D1, 7, 34, 10))
  const now = et(D1, 7, 35)
  const q = preMarketPriceFor(feedOf(s, now), 'NVDA US', now)!
  assert.equal(q.kind, 'pre')
  assert.equal(q.price, 121.2399)
  assert.equal(q.pct, 1.694)
  assert.equal(q.short, 'pre-mkt 7:34')
  assert.equal(q.long, 'pre-mkt 7:34 AM ET')
  assert.equal(dayChangeNow(feedOf(s, now), 'NVDA US', now), 1.694, 'not yesterday\'s -3.6')
  assert.equal(dayChangeFor(feedOf(s, now), 'NVDA US'), null)
  const p = boxPriceFor(feedOf(s, now), 'NVDA US', now)
  assert.deepEqual([p.kind, p.text, p.label], ['preMarket', '$121.24', 'pre-mkt 7:34'])
  assert.equal(priceSentence(p), 'Pre-market price $121.24 at 7:34 AM ET.')
  // The change falls back to price / prevClose when preMarketChangePct is missing.
  const s2 = priorState()
  applyBatch(s2, preBatch(7, 34, { preMarketChangePct: null }), et(D1, 7, 34, 10))
  assert.ok(Math.abs(preMarketPriceFor(feedOf(s2, now), 'NVDA US', now)!.pct! - (121.2399 / 119.22 - 1) * 100) < 1e-9)
})

test('price rule 09:30-09:44: "live 9:34" (session rth); 09:45 handover gives the regular rule back', () => {
  const s = priorState()
  applyBatch(s, preBatch(9, 34), et(D1, 9, 34, 10))
  const now = et(D1, 9, 35)
  const q = preMarketPriceFor(feedOf(s, now), 'NVDA US', now)!
  assert.equal(q.short, 'live 9:34')
  assert.equal(priceSentence(boxPriceFor(feedOf(s, now), 'NVDA US', now)), 'Live price $121.24 at 9:34 AM ET.')
  // 09:45: the detector's first regular ticks start today; the pre ticks are dropped.
  const at = et(D1, 9, 45, 5)
  applyBatch(s, { status: st(D1, at + 5000), alerts: [cum('NVDA US', iso(at), { alertId: 'r1', eventType: 'tick', cumRatio: 1.3, price: 121.5, pctChange: 1.9, minuteEt: 585, session: 'rth', prevClose: 119.22 })] }, at + 5000)
  const after = at + 10000
  assert.equal(s.sessionDate, D1)
  assert.equal(s.pre.size, 0)
  assert.equal(preMarketPriceFor(feedOf(s, after), 'NVDA US', after), null)
  assert.equal(dayChangeNow(feedOf(s, after), 'NVDA US', after), 1.9)
  assert.equal(boxPriceFor(feedOf(s, after), 'NVDA US', after).kind, 'live')
  // A late pre tick after the handover never enters the volume state.
  applyBatch(s, { status: st(D1, at + 20000), alerts: [preTick('TSLA US', iso(et(D1, 9, 44, 50)), { alertId: 'late', minuteEt: 584, session: 'rth' })] }, at + 20000)
  assert.equal(s.latest.get('TSLA US'), undefined)
})

test('09:35 handover: the first real ratio starts today and ends the prior-session phase', () => {
  const s = priorState()
  applyBatch(s, preBatch(9, 34), et(D1, 9, 34, 10))
  const at = et(D1, 9, 35, 5)
  applyBatch(s, { status: st(D1, at + 5000), alerts: [cum('NVDA US', iso(at), { alertId: 'r35', eventType: 'tick', cumRatio: 1.4, cumVol: 80_000, baseCumVol: 50_000, price: 121.5, pctChange: 1.9, minuteEt: 575, session: 'rth', prevClose: 119.22 })] }, at + 5000)
  const after = at + 10000
  assert.equal(s.sessionDate, D1)
  assert.equal(s.latest.get('NVDA US')!.cumRatio, 1.4)
  assert.equal(s.curves.get('NVDA US')![0].m, 575)
  assert.equal(marketPhase(s, after), 'live')
  assert.equal(preMarketPriceFor(feedOf(s, after), 'NVDA US', after), null)
})

test('09:40 first ratio starts today; 09:45-only fallback still starts at 09:45', () => {
  const s40 = priorState()
  applyBatch(s40, preBatch(9, 34), et(D1, 9, 34, 10))
  applyBatch(s40, preBatch(9, 39), et(D1, 9, 39, 10))
  assert.equal(s40.sessionDate, D0)
  const at40 = et(D1, 9, 40, 5)
  applyBatch(s40, { status: st(D1, at40 + 5000), alerts: [cum('NVDA US', iso(at40), { alertId: 'r40', eventType: 'tick', cumRatio: 1.6, cumVol: 120_000, baseCumVol: 70_000, minuteEt: 580, session: 'rth' })] }, at40 + 5000)
  assert.equal(s40.sessionDate, D1)
  assert.equal(marketPhase(s40, at40 + 10000), 'live')

  const s45 = priorState()
  applyBatch(s45, preBatch(9, 40), et(D1, 9, 40, 10))
  assert.equal(s45.sessionDate, D0, '09:45-only detector: prior session stays through 09:40')
  const at45 = et(D1, 9, 45, 5)
  applyBatch(s45, { status: st(D1, at45 + 5000), alerts: [cum('NVDA US', iso(at45), { alertId: 'r45', eventType: 'tick', cumRatio: 1.3, minuteEt: 585, session: 'rth' })] }, at45 + 5000)
  assert.equal(s45.sessionDate, D1)
  assert.equal(marketPhase(s45, at45 + 10000), 'live')
})

test('price rule fallbacks: no trade today (priceAt earlier day), no pre tick, before the first pre tick, weekend', () => {
  const s = priorState()
  applyBatch(s, preBatch(), et(D1, 7, 34, 10))
  const now = et(D1, 7, 35)
  const aapl = preMarketPriceFor(feedOf(s, now), 'AAPL US', now)!
  assert.deepEqual([aapl.kind, aapl.price, aapl.pct, aapl.short, aapl.long], ['prevClose', 250.5, null, 'prev close', 'prev close · no pre-market trade yet'])
  assert.equal(priceSentence(boxPriceFor(feedOf(s, now), 'AAPL US', now)), 'Previous close $250.50, no pre-market trade yet.')
  const tsla = preMarketPriceFor(feedOf(s, now), 'TSLA US', now)!
  assert.deepEqual([tsla.kind, tsla.price, tsla.pct, tsla.noTradeYet], ['prevClose', 400, null, true], 'the prior session\'s price')
  assert.equal(dayChangeNow(feedOf(s, now), 'TSLA US', now), null, 'never yesterday\'s +2.1%')

  // 06:30, before the first pre tick: the previous close, no change, plain "prev close".
  const early = priorState()
  const t0 = et(D1, 6, 30)
  const e = preMarketPriceFor(feedOf(early, t0), 'NVDA US', t0)!
  assert.deepEqual([e.kind, e.price, e.pct, e.long], ['prevClose', 119.13, null, 'prev close'])
  assert.equal(priceSentence(boxPriceFor(feedOf(early, t0), 'NVDA US', t0)), 'Previous close $119.13.')

  // Saturday: Friday's change is not shown as today's (phase closed, previous session).
  const sat = et('2026-12-19', 11, 0)
  const fri = priorState() // stored session Tue; any earlier day behaves the same
  assert.equal(marketPhase(fri, sat), 'closed')
  assert.equal(dayChangeNow(feedOf(fri, sat), 'NVDA US', sat), null)
  assert.equal(preMarketPriceFor(feedOf(fri, sat), 'NVDA US', sat)!.long, 'prev close')
})

test('"% Chg" sort uses the pre-market change', () => {
  const s = priorState()
  applyBatch(s, preBatch(), et(D1, 7, 34, 10))
  const now = et(D1, 7, 35)
  const f = feedOf(s, now)
  const q: RowQuery = { scope: 'watchlist', show: 'all', spikes: 'on', news: 'any', sort: 'pct', search: '', marketLimit: 100, pctOf: t => dayChangeNow(f, t, now) }
  const rows = selectRows(s, watch, q)
  assert.equal([...rows.rows, ...rows.quiet][0].ticker, 'NVDA US', 'NVDA +1.7% first; AAPL / TSLA have no change')
})

test('banners and status lines: prices live pre-market, volume the prior session', () => {
  const s = priorState()
  const now = et(D1, 7, 35)
  const before = sessionBasis(feedOf(s, now), now).banner
  assert.equal(before, 'Pre-market. Volume is scored from 9:35 AM ET; values shown are the Dec 15 close.')
  applyBatch(s, preBatch(), et(D1, 7, 34, 10))
  assert.equal(sessionBasis(feedOf(s, now), now).banner, 'Pre-market. Prices are live pre-market; volume values are the Dec 15 close (scored from 9:35 AM ET).')
  const feed = { ...feedOf(s, now), watch, error: null }
  assert.equal(feedStatusLine(feed, now), 'Volume: warming up (scored from 9:35 AM ET) · prices are live pre-market')
})

// ── Rendered views (the fixed news fixture's clock, 2026-12-11 10:40 ET, phase forced to premarket) ─────────────

const TODAY = '2026-12-11'
function renderFeed(withPre: boolean): VolumeFeed {
  const s = emptyFeed()
  s.loaded = true
  const at = etToUtcMs('2026-12-10', 959)
  const w = new Set(WATCHING)
  applyBatch(s, {
    status: status(iso(at), { sessionDate: '2026-12-10', session: 'closed' }),
    alerts: WATCHING.filter(t => t !== 'QUIET US').map((t, i) =>
      cum(t, iso(at), { alertId: `p${i}`, eventType: 'tick', cumRatio: 1.4, price: 100 + i, pctChange: -3.6, minuteEt: 959 })),
  }, at)
  if (withPre) {
    const t = etToUtcMs(TODAY, 454)
    applyBatch(s, {
      status: status(iso(t + 10000), { sessionDate: TODAY, session: 'pre' }),
      alerts: [preTick('NVDA US', iso(t + 5000), { alertId: 'nvpre', priceAt: iso(t + 1000), minuteEt: 454 })],
    }, t + 10000)
  }
  recomputeFlags(s, w)
  return {
    enabled: true, version: 1, state: s, watch: w, phase: 'premarket',
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

const labels = (html: string) => [...html.matchAll(/<button class="viz-box[^"]*" style="[^"]*" aria-label="([^"]*)"/g)].map(m => m[1])

test('Heatmap III before the open with pre ticks: pre-market price, change and banner; no yesterday\'s change', async () => {
  const base = await loadHeatmap()
  const { WatchlistHeatmapIII } = base
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  const store = new Map<string, string>()
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  seedSize({ w: 1280, h: 720 })
  try {
    const html = base.renderToStaticMarkup(base.createElement(WatchlistHeatmapIII, { ...viz, volumeFeed: renderFeed(true), headlineTip: { headlineOf, sectionTip } }))
    assert.match(html, /Pre-market\. Prices are live pre-market; volume values are the Dec 10 close \(scored from 9:35 AM ET\)\./)
    const nv = labels(html).find(l => l.startsWith('NVDA'))!
    assert.match(nv, /Pre-market price \$121\.24 at 7:34 AM ET\./)
    assert.match(html, /<span class="vbp-lbl">pre-mkt 7:34<\/span>/)
    assert.match(nv, /Pre-market change \+1\.7%/)
    assert.match(html, /▲ \+1\.7%/)
    const aapl = labels(html).find(l => l.startsWith('AAPL'))!
    assert.match(aapl, /Previous close \$101\.00, no pre-market trade yet\./)
    assert.ok(!/−3\.6%|-3\.6%/.test(html), 'yesterday\'s change is not shown')
    // Without pre ticks (before 07:00 / feature not live): previous close only, still no yesterday's change.
    const plain = base.renderToStaticMarkup(base.createElement(WatchlistHeatmapIII, { ...viz, volumeFeed: renderFeed(false), headlineTip: { headlineOf, sectionTip } }))
    assert.match(plain, /Pre-market\. Volume is scored from 9:35 AM ET; values shown are the Dec 10 close\./)
    assert.ok(!/−3\.6%|-3\.6%/.test(plain))
    assert.ok(!plain.includes('no pre-market trade yet'))
  } finally { seedSize(null); delete (globalThis as any).localStorage }
})

test('Volume page before the open with pre ticks: banner line 2 and the detail panel\'s pre-market price', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { Banner, Detail } = await import('../VolumePage')
  const f = renderFeed(true)
  const html = renderToStaticMarkup(createElement(Banner, { phase: 'premarket', feed: f, nowMs: NOW_MS }))
  assert.match(html, /PRIOR SESSION — Thu Dec 10 closing volume/)
  assert.match(html, /Prices are live pre-market, with the change vs Thu Dec 10 close\. Today&#x27;s volume starts after 09:35 ET\. Today&#x27;s block trades from 9:00 AM ET are shown\./)
  const plain = renderToStaticMarkup(createElement(Banner, { phase: 'premarket', feed: renderFeed(false), nowMs: NOW_MS }))
  assert.match(plain, /Market not open\. Today&#x27;s volume starts after 09:35 ET\. Today&#x27;s block trades from 9:00 AM ET are shown\./, 'NOW_MS is 10:40 ET, so the 09:00 block note is on')
  const props = {
    feed: f, nowMs: NOW_MS, displayTicker, interestFeed: [], renderStory: () => null, loadTickerNews: async () => [],
    onOpenNews: () => {}, focusTicker: null, onFocusHandled: () => {}, ticker: 'NVDA US', onClose: () => {}, spikesOn: true,
  }
  const d = renderToStaticMarkup(createElement(Detail, props))
  assert.match(d, /\$121\.24 <small>pre-mkt 7:34<\/small>/)
  assert.match(d, /\+1\.7%/)
  assert.ok(!d.includes('-3.6%'))
  const a = renderToStaticMarkup(createElement(Detail, { ...props, ticker: 'AAPL US' }))
  assert.match(a, /\$101\.00 <small>prev close · no pre-market trade yet<\/small>/)
})

test('small boxes: the "pre-mkt 7:34" label is dropped (tooltip and aria keep it) when it does not fit', () => {
  const s = priorState()
  applyBatch(s, preBatch(), et(D1, 7, 34, 10))
  const now = et(D1, 7, 35)
  const p = boxPriceFor(feedOf(s, now), 'NVDA US', now)
  const g = (w: number, h: number) => ({ x: 0, y: 0, w, h, nSize: Math.max(14, Math.min(40, Math.min(w, h) / 4)), shift: 0, gaugeLeft: w, badge: null } as any)
  assert.equal(layoutPrice(g(300, 200), false, p).label, true)
  assert.equal(layoutPrice(g(70, 40), false, p).label, false)
  assert.notEqual(p.label, PREV_LABEL)
})
