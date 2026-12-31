// Volume page: today's block trades from 09:00 ET while the prior session's volume is still on screen, then
// pre-market prints drop when today's first real ratio arrives (09:35, or the 09:45 fallback).
// Same block list the Timeline uses (App: useBlockTrades → getBlockTrades / onBlockTrades).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { cum, preTick, status } from '../../../amplify/functions/volume-ingest/__tests__/fixtures'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Banner, Detail, type VolumePageProps } from '../VolumePage'
import { applyBatch, emptyFeed, marketPhase, recomputeFlags, type FeedState } from '../volumeModel'
import { volumePageBlocks } from '../volumeBlocks'

const D0 = '2026-12-15'
const D1 = '2026-12-16'
const et = (date: string, h: number, m: number, s = 0) => etToUtcMs(date, h * 60 + m) + s * 1000
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
const watch = new Set(['NVDA US', 'AAPL US', 'IBM US'])

const block = (id: string, ticker: string, isoTs: string, size: number, o: Partial<BlockTrade> = {}): BlockTrade => ({
  tradeId: id, ticker, timestamp: isoTs, size, price: 180.4, notional: size * 180.4, exchange: 12, isDarkPool: false, conditions: null,
  pctAdv: 1.2, source: 'test', session: 'pre', side: 'buy', sideMethod: 'nbbo', correction: null, ...o,
} as BlockTrade)

function priorState(): FeedState {
  const s = emptyFeed()
  s.loaded = true
  const at = et(D0, 16, 29, 40)
  applyBatch(s, {
    status: status(iso(et(D0, 16, 29, 50)), { sessionDate: D0, session: 'closed' }),
    alerts: [
      cum('NVDA US', iso(at), { alertId: 'n0', cumRatio: 2.4, price: 119.13, pctChange: -3.6, minuteEt: 989, eventType: 'tick' }),
      cum('AAPL US', iso(at), { alertId: 'a0', cumRatio: 0.8, price: 250, pctChange: 0.4, minuteEt: 989, eventType: 'tick' }),
    ],
  }, at)
  s.curves.set('NVDA US', [{ m: 570, cum: 10_000, base: 10_000 }, { m: 989, cum: 2_400_000, base: 1_000_000 }])
  s.curves.set('AAPL US', [{ m: 570, cum: 10_000, base: 10_000 }, { m: 989, cum: 800_000, base: 1_000_000 }])
  recomputeFlags(s, watch)
  return s
}

function preOpen(s: FeedState, h: number, m: number) {
  const at = et(D1, h, m, 5)
  applyBatch(s, {
    status: status(iso(at + 5000), { sessionDate: D1, session: h * 60 + m < 570 ? 'pre' : 'open', countAtOrAbove: { '1.2': 0, '1.5': 0, '2.0': 0 } }),
    alerts: [preTick('NVDA US', iso(at), { alertId: `nv${h}${m}`, minuteEt: h * 60 + m, priceAt: iso(at - 4000), session: h * 60 + m < 570 ? 'pre' : 'rth' })],
  }, at + 5000)
}

function feedOf(s: FeedState, nowMs: number): VolumeFeed {
  return {
    enabled: true, version: 1, state: s, watch, phase: marketPhase(s, nowMs),
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  } as unknown as VolumeFeed
}

function render(el: React.ReactElement, store = new Map<string, string>()) {
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: () => {} }
  try { return renderToStaticMarkup(el) } finally { delete (globalThis as any).localStorage }
}
import type React from 'react'

const props = (feed: VolumeFeed, nowMs: number, blocks: BlockTrade[] | null, focusTicker: string | null = null): VolumePageProps => ({
  feed, nowMs, displayTicker: t => t.replace(/ US$/, ''), interestFeed: [],
  renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {}, focusTicker, onFocusHandled: () => {}, blocks,
})

const heatRow = (html: string, t: string) => html.split(/<div class="vol-heat-row vol-heat-pick[^"]*"[^>]*>/).slice(1)
  .find(p => p.startsWith('<span class="vol-heat-tk">' + t + '</span>')) ?? ''

const PRE = block('pre', 'NVDA US', iso(et(D1, 9, 5)), 80_000)
const OPEN = block('open', 'NVDA US', iso(et(D1, 9, 31)), 90_000, { session: 'rth' })
const IBM = block('ibm', 'IBM US', iso(et(D1, 9, 8)), 70_000)
const EARLY = block('early', 'NVDA US', iso(et(D1, 8, 40)), 60_000)
const SMALL = block('small', 'NVDA US', iso(et(D1, 9, 6)), 30_000)
const YDAY = block('yday', 'NVDA US', iso(et(D0, 10, 12)), 200_000, { session: 'rth' })

test('volumePageBlocks: 08:59 hides today; 09:05 keeps prints from 09:00; after the open drops pre-market', () => {
  const list = [EARLY, PRE, OPEN, YDAY]
  assert.deepEqual(volumePageBlocks(list, { nowMs: et(D1, 8, 59), priorSession: true }), [])
  assert.deepEqual(volumePageBlocks(list, { nowMs: et(D1, 9, 5), priorSession: true })!.map(b => b.tradeId), ['pre', 'open'])
  assert.deepEqual(volumePageBlocks(list, { nowMs: et(D1, 9, 36), priorSession: false })!.map(b => b.tradeId), ['open'])
  assert.equal(volumePageBlocks(null, { nowMs: et(D1, 9, 5), priorSession: true }), null)
})

test('08:59: prior-session volume, no today block marks', () => {
  const s = priorState()
  preOpen(s, 8, 40)
  const now = et(D1, 8, 59)
  const html = render(<VolumePage {...props(feedOf(s, now), now, [EARLY, PRE, IBM])} />)
  assert.match(html, /PRIOR SESSION — Tue Dec 15 closing volume/)
  assert.ok(!html.includes("Today's block trades from 9:00 AM ET are shown") && !html.includes('Today&#x27;s block trades from 9:00 AM ET are shown'))
  assert.ok(!html.includes('vol-heat-x'), 'no today blocks before 09:00')
  assert.ok(!heatRow(html, 'IBM'), 'block-only ticker stays off the heatmap before 09:00')
})

test('09:05: today block in the 9:30 cell, prior-session ratio kept, extra row for a quiet name', () => {
  const s = priorState()
  preOpen(s, 9, 4)
  const now = et(D1, 9, 5)
  assert.equal(marketPhase(s, now), 'premarket')
  assert.equal(s.sessionDate, D0)
  const html = render(<VolumePage {...props(feedOf(s, now), now, [EARLY, PRE, OPEN, IBM, SMALL, YDAY])} />)
  assert.match(html, /PRIOR SESSION — Tue Dec 15 closing volume/)
  assert.match(html, /Today&#x27;s block trades from 9:00 AM ET are shown/)
  const nv = heatRow(html, 'NVDA')
  assert.ok(nv, 'NVDA prior-session row')
  assert.match(nv, /2\.4x/, 'prior-session closing ratio stays')
  const cells = nv.split('<span class="vol-heat-cell').slice(1)
  const cell930 = cells[0] ?? ''
  assert.ok(cell930.includes('tlb-x'), '09:05 and 09:31 prints land in the 9:30 cell')
  assert.ok(cell930.includes('9:05 AM') && cell930.includes('9:31 AM'), 'today prints from 09:00')
  assert.ok(cell930.indexOf('9:05 AM') < cell930.indexOf('9:31 AM'), 'chronological order in the 9:30 cell')
  assert.ok(!html.includes('8:40 AM'), 'print before 09:00 hidden')
  assert.ok(!html.includes('10:12 AM'), 'prior-session block not mixed in')
  assert.ok(!nv.includes('30,000 shares'), '30k hidden at the default 50k threshold')
  const ibm = heatRow(html, 'IBM')
  assert.ok(ibm, 'ticker with a today block but no prior-session row still appears')
  assert.match(ibm, /vol-heat-ratio[^>]*>—/, 'no prior-session ratio: em dash')
  assert.ok(ibm.includes('9:08 AM'))
  const low = render(<VolumePage {...props(feedOf(s, now), now, [SMALL])} />, new Map([['watchlistTimelineMinBlock', '25000']]))
  assert.ok(heatRow(low, 'NVDA').includes('tlb-x'), '30k shown at 25k')
})

test('09:05 Detail: selected row lists today pre-market blocks', () => {
  const s = priorState()
  preOpen(s, 9, 4)
  const now = et(D1, 9, 5)
  const html = render(<Detail {...props(feedOf(s, now), now, [PRE, OPEN, EARLY])} ticker="NVDA US" onClose={() => {}} spikesOn />)
  assert.match(html, /Blocks today \(2\)/)
  assert.ok(html.includes('9:05 AM ET') && html.includes('9:31 AM ET'))
  assert.ok(!html.includes('8:40 AM ET'))
})

test('09:36 first ratio: pre-market blocks gone, 09:31 block kept', () => {
  const s = priorState()
  preOpen(s, 9, 34)
  const at = et(D1, 9, 35, 5)
  applyBatch(s, {
    status: status(iso(at + 5000), { sessionDate: D1, session: 'open' }),
    alerts: [cum('NVDA US', iso(at), { alertId: 'r35', eventType: 'tick', cumRatio: 1.4, cumVol: 80_000, baseCumVol: 50_000, price: 121.5, pctChange: 1.9, minuteEt: 575, session: 'rth' })],
  }, at + 5000)
  recomputeFlags(s, watch)
  const now = et(D1, 9, 36)
  assert.equal(s.sessionDate, D1)
  assert.equal(marketPhase(s, now), 'live')
  const html = render(<VolumePage {...props(feedOf(s, now), now, [PRE, OPEN, IBM])} />)
  assert.ok(!html.includes('PRIOR SESSION'), 'prior-session banner gone')
  const nv = heatRow(html, 'NVDA')
  assert.ok(nv.includes('9:31 AM'), 'open-market print kept')
  assert.ok(!html.includes('9:05 AM'), 'pre-market print removed from the grid')
  assert.ok(!heatRow(html, 'IBM'), 'block-only extra row goes away with the pre-market print')
  const detail = render(<Detail {...props(feedOf(s, now), now, [PRE, OPEN])} ticker="NVDA US" onClose={() => {}} spikesOn />)
  assert.match(detail, /Blocks today \(1\)/)
  assert.ok(detail.includes('9:31 AM ET') && !detail.includes('9:05 AM ET'))
})

test('09:45 fallback: prior session through 09:40 still shows pre-market blocks; 09:45 handover drops them', () => {
  const s = priorState()
  preOpen(s, 9, 40)
  const at40 = et(D1, 9, 40, 20)
  assert.equal(s.sessionDate, D0, '09:45-only detector: prior session stays through 09:40')
  assert.equal(marketPhase(s, at40), 'premarket')
  const still = render(<VolumePage {...props(feedOf(s, at40), at40, [PRE, OPEN])} />)
  assert.match(still, /PRIOR SESSION/)
  assert.ok(heatRow(still, 'NVDA').includes('9:05 AM') && heatRow(still, 'NVDA').includes('9:31 AM'))

  const at45 = et(D1, 9, 45, 5)
  applyBatch(s, {
    status: status(iso(at45 + 5000), { sessionDate: D1, session: 'open' }),
    alerts: [cum('NVDA US', iso(at45), { alertId: 'r45', eventType: 'tick', cumRatio: 1.3, minuteEt: 585, session: 'rth' })],
  }, at45 + 5000)
  recomputeFlags(s, watch)
  const after = at45 + 10000
  assert.equal(s.sessionDate, D1)
  const html = render(<VolumePage {...props(feedOf(s, after), after, [PRE, OPEN])} />)
  assert.ok(!html.includes('PRIOR SESSION'))
  assert.ok(heatRow(html, 'NVDA').includes('9:31 AM'))
  assert.ok(!html.includes('9:05 AM'))
})

test('banner from 09:00 mentions today block trades; before 09:00 the original line 2 stays', () => {
  const s = priorState()
  const feed = feedOf(s, et(D1, 8, 59))
  const before = renderToStaticMarkup(<Banner phase="premarket" feed={feed} nowMs={et(D1, 8, 59)} />)
  assert.match(before, /Market not open\. Today&#x27;s volume starts after 09:35 ET\./)
  assert.ok(!before.includes('block trades'))
  const after = renderToStaticMarkup(<Banner phase="premarket" feed={feedOf(s, et(D1, 9, 0))} nowMs={et(D1, 9, 0)} />)
  assert.match(after, /Today&#x27;s block trades from 9:00 AM ET are shown/)
})
