// Watchlist Heatmap III pure models (HEATMAP_III_DESIGN.md): news-to-volume, headline age, last 15 min, urgency,
// pre-market helper, layout hold, last-seen store, lists, events / live region / alerts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { CurvePoint } from '../volumeModel'
import { emptyFeed, type Phase } from '../volumeModel'
import { priceFor, todayEt } from '../boxPrice'
import {
  curveAt, fmtAge, leadStory, MIN_NORMAL_SHARES, NEWS_MIN_ELAPSED_MIN, volSinceHeadline, type LeadStory,
} from '../heatmap3/newsVolume'
import { recentRatio, recentTag, RECENT_FROM_MIN } from '../heatmap3/recentRatio'
import { DEFAULT_HALF_LIFE, rankUrgency, urgencyOf, volFactorOf, type UrgencyInput } from '../heatmap3/urgency'
import { fmtSessionDate, isPrevSession, sessionBasis } from '../heatmap3/preMarket'
import { holdLayout, LAYOUT_MIN_MS, type Rect } from '../heatmap3/layoutHold'
import { loadSeen, LAST_SEEN_KEY, markSeen, newCount, newLabel, parseSeen, pruneSeen, saveSeen } from '../heatmap3/lastSeen'
import {
  addTicker, ALL_ID, createList, deleteList, emptyLists, groupSections, inList, listOptions, parseLists, pruneToWatchlist,
  removeTicker, renameList, selectList, serializeLists,
} from '../heatmap3/lists'
import {
  ALERT_COOLDOWN_MS, announcementText, detectEvents, emptyMemo, emptyQueue, fireAlerts, takeAnnouncement, type AlertContext,
  type StoryEvent,
} from '../heatmap3/alerts'

const D = '2026-12-15'
const et = (h: number, m: number) => etToUtcMs(D, h * 60 + m)
const curve = (pts: [number, number, number][]): CurvePoint[] => pts.map(([m, cum, base]) => ({ m, cum, base }))
// A steady name: 100k normal shares per 5 minutes, trading at 2x normal from 10:00, 09:45 is the first point.
const STEADY = curve(Array.from({ length: 13 }, (_, i) => {
  const m = 585 + i * 5
  const base = 300_000 + i * 100_000
  const cum = i <= 3 ? base : base + (i - 3) * 100_000
  return [m, cum, base] as [number, number, number]
}))
const REAL: Record<string, { points: CurvePoint[]; final: { cumRatio: number } }> & { date: string } =
  JSON.parse(readFileSync(new URL('./fixtures/heatmap3.curves.2026-12-15.json', import.meta.url), 'utf8'))

// ── 1. News-to-volume ────────────────────────────────────────────────────────

test('lead story: newest High, else newest Medium', () => {
  const s = (level: 'High' | 'Medium', ms: number): LeadStory => ({ level, ms, headline: `${level} ${ms}` })
  assert.equal(leadStory([s('Medium', 9), s('High', 3), s('High', 5)])?.ms, 5)
  assert.deepEqual(leadStory([s('Medium', 9), s('Medium', 4)]), s('Medium', 9))
  assert.equal(leadStory([]), null)
})

test('headline age format', () => {
  assert.equal(fmtAge(20_000), '<1m')
  assert.equal(fmtAge(-60_000), '<1m', 'clock skew counts as 0')
  assert.equal(fmtAge(12 * 60000 + 59_000), '12m')
  assert.equal(fmtAge(65 * 60000), '1h 05m')
  assert.equal(fmtAge(125 * 60000), '2h 05m')
  assert.equal(fmtAge(50 * 3600000), '2d')
})

test('curveAt: interpolation, clamping, and the 09:30 anchor', () => {
  assert.equal(curveAt(STEADY, 587.5, 'base'), 350_000)
  assert.equal(curveAt(STEADY, 500, 'base'), 300_000, 'clamped to the first point')
  assert.equal(curveAt(STEADY, 9999, 'cum'), STEADY.at(-1)!.cum)
  assert.equal(curveAt(STEADY, 570, 'cum', true), 0)
  assert.equal(curveAt(STEADY, 579, 'base', true), 180_000, '09:39 is 9/15 of the way to the 09:45 point')
  assert.equal(curveAt([], 600, 'cum'), null)
})

test('vol since headline: a story at 10:00 on a name at 2x since then', () => {
  const v = volSinceHeadline({ points: STEADY, storyMs: et(10, 0), sessionDate: D, cumRatio: 1.5, prev: false })
  assert.equal(v.kind, 'since')
  assert.equal(v.ratio, 2)
  assert.equal(v.label, 'Vol 2.0x since 10:00 AM headline')
  assert.equal(v.short, 'vol 2.0x since')
  assert.ok(!/caus|because|driven/i.test(v.label), 'timing only')
})

test('vol since headline: story between 09:30 and the first point is approximate (≈), anchored at 0 at 09:30', () => {
  const v = volSinceHeadline({ points: STEADY, storyMs: et(9, 35), sessionDate: D, cumRatio: 1.5, prev: false })
  assert.equal(v.kind, 'approx')
  assert.match(v.label, /^Vol ≈\d\.\dx since 9:35 AM headline$/)
  const last = STEADY.at(-1)!
  const f = 5 / 15
  assert.ok(Math.abs(v.ratio! - (last.cum - 300_000 * f) / (last.base - 300_000 * f)) < 1e-9)
})

test('vol since headline: pre-open story uses the day ratio', () => {
  const v = volSinceHeadline({ points: STEADY, storyMs: et(7, 15), sessionDate: D, cumRatio: 2.43, prev: false })
  assert.deepEqual([v.kind, v.ratio, v.label, v.short], ['preopen', 2.43, 'Vol 2.4x since open (pre-open news)', 'vol 2.4x since open'])
  const yday = volSinceHeadline({ points: STEADY, storyMs: etToUtcMs('2026-12-14', 15 * 60), sessionDate: D, cumRatio: 1.2, prev: false })
  assert.equal(yday.kind, 'preopen', "yesterday's story counts as pre-open news")
  assert.equal(volSinceHeadline({ points: STEADY, storyMs: et(7, 15), sessionDate: D, cumRatio: null, prev: false }).kind, 'noBaseline')
})

test('vol since headline: too soon, no baseline, thin, after the close, before the open', () => {
  const lastM = STEADY.at(-1)!.m
  const soon = volSinceHeadline({ points: STEADY, storyMs: etToUtcMs(D, lastM - NEWS_MIN_ELAPSED_MIN + 1), sessionDate: D, cumRatio: 1, prev: false })
  assert.deepEqual([soon.kind, soon.ratio, soon.label], ['tooSoon', null, 'Vol since headline: too soon'])
  assert.equal(volSinceHeadline({ points: STEADY, storyMs: etToUtcMs(D, lastM - NEWS_MIN_ELAPSED_MIN), sessionDate: D, cumRatio: 1, prev: false }).kind, 'since')
  assert.equal(volSinceHeadline({ points: [], storyMs: et(10, 0), sessionDate: D, cumRatio: null, prev: false }).label, 'Vol since headline: no baseline')
  const thin = curve([[585, 1000, 1000], [600, 3000, 1500], [620, 9000, 1500 + MIN_NORMAL_SHARES - 1]])
  assert.equal(volSinceHeadline({ points: thin, storyMs: et(10, 0), sessionDate: D, cumRatio: 1, prev: false }).kind, 'noBaseline')
  assert.equal(volSinceHeadline({ points: STEADY, storyMs: et(16, 5), sessionDate: D, cumRatio: 1, prev: false }).kind, 'afterClose')
  const pre = volSinceHeadline({ points: STEADY, storyMs: et(10, 0), sessionDate: D, cumRatio: 3, prev: true })
  assert.deepEqual([pre.kind, pre.ratio], ['prevSession', null])
})

test('vol since headline on the real Dec 15 BA curve (extracted fixture)', () => {
  const ba = REAL['BA US']
  const v = volSinceHeadline({ points: ba.points, storyMs: et(11, 0), sessionDate: REAL.date, cumRatio: ba.final.cumRatio, prev: false })
  assert.equal(v.kind, 'since')
  assert.ok(v.ratio! > 0.2 && v.ratio! < 10, String(v.ratio))
})

// ── 4. Last 15 minutes ───────────────────────────────────────────────────────

test('last 15 min: increments of the curve, nearest points at or before each time', () => {
  const r = recentRatio(STEADY, 645, false)
  assert.equal(r.ratio, 2)
  assert.equal(r.label, 'Last 15 min 2.0x')
  assert.equal(recentRatio(STEADY, RECENT_FROM_MIN - 1, false).reason, 'early')
  assert.equal(recentRatio(STEADY.slice(0, 3), 640, false).reason, 'fewPoints')
  assert.equal(recentRatio(STEADY, 645, true).reason, 'prevSession')
  assert.equal(recentRatio(curve([[585, 0, 0], [590, 10, 10], [600, 20, 20], [605, 25, 25], [615, 35, 35]]), 615, false).reason, 'thin')
  const toClose = curve([...STEADY.map(p => [p.m + 315, p.cum, p.base] as [number, number, number])])
  assert.equal(recentRatio(toClose, 1100, false).ratio, 2, 'after the close: the last 15 min of the session (to 16:00)')
  assert.equal(recentRatio(STEADY, 1100, false).reason, 'fewPoints', 'no point in the 15 min before 16:00')
})

test('last 15 min tile tag: only at 3x or more and above the day ratio', () => {
  const r = (ratio: number | null) => ({ ratio, label: '', reason: null })
  assert.equal(recentTag(r(6.1), 2), '15m 6.1x')
  assert.equal(recentTag(r(2.9), 1), null)
  assert.equal(recentTag(r(4), 5), null)
  assert.equal(recentTag(r(4), null), '15m 4.0x')
  assert.equal(recentTag(r(null), 1), null)
})

test('last 15 min on the real Dec 15 BA curve at 15:00', () => {
  const r = recentRatio(REAL['BA US'].points, 900, false)
  assert.ok(r.ratio !== null && r.ratio > 0, r.label)
})

// ── 3. Urgency ───────────────────────────────────────────────────────────────

const NOW = et(11, 0)
const inp = (ticker: string, level: 'High' | 'Medium', minAgo: number, volSince: number | null = null, prev = false): UrgencyInput =>
  ({ ticker, level, storyMs: NOW - minAgo * 60000, volSince, prev })

test('urgency formula: weight x recency x volume factor', () => {
  const u = urgencyOf(inp('BA', 'High', 90, 2.4), NOW, 90)
  assert.equal(u.weight, 3)
  assert.equal(u.recency, 0.5)
  assert.equal(u.volFactor, 2)
  assert.equal(u.score, 3)
  assert.equal(urgencyOf(inp('X', 'Medium', 0), NOW, 90).score, 1)
  assert.equal(DEFAULT_HALF_LIFE, '90')
})

test('urgency: half-life changes the decay; volume factor clamps to [1, 3]; prev and missing ratio give 1', () => {
  assert.equal(urgencyOf(inp('A', 'High', 30), NOW, 30).recency, 0.5)
  assert.equal(urgencyOf(inp('A', 'High', 30), NOW, 120).recency, Math.pow(0.5, 0.25))
  assert.equal(volFactorOf(0.5, false), 1)
  assert.equal(volFactorOf(9, false), 3)
  assert.equal(volFactorOf(9, true), 1)
  assert.equal(volFactorOf(null, false), 1)
  assert.equal(urgencyOf({ ...inp('A', 'High', -5) }, NOW, 90).recency, 1, 'a future time counts as age 0')
})

test('urgency ranking: top 6, ties by importance, then newer story, then A-Z', () => {
  // High 3 x 0.5^(90/90) = 1.5 vs Medium 1 x 1 x 1.5 (vol 1.8x) = 1.5: equal score, High first.
  const a = rankUrgency([inp('MED', 'Medium', 0, 1.8), inp('HIGH', 'High', 90)], NOW, 90)
  assert.deepEqual(a.map(u => u.ticker), ['HIGH', 'MED'])
  const b = rankUrgency([inp('ZZ', 'High', 10), inp('AA', 'High', 10), inp('NEW', 'High', 5)], NOW, 90)
  assert.deepEqual(b.map(u => u.ticker), ['NEW', 'AA', 'ZZ'])
  const many = rankUrgency(Array.from({ length: 9 }, (_, i) => inp(`T${i}`, 'High', i)), NOW, 90)
  assert.equal(many.length, 6)
  assert.equal(many[0].ticker, 'T0')
})

// ── 8. Pre-market helper ─────────────────────────────────────────────────────

test('pre-market helper agrees with Heatmap II price rule and writes the banner', () => {
  const s = emptyFeed()
  s.latest.set('BA US', { price: 180 } as any)
  const cases: [string | null, Phase, number][] = [
    ['2026-12-14', 'premarket', et(7, 45)], ['2026-12-14', 'offline', et(11, 0)], ['2026-12-15', 'live', et(11, 0)],
    ['2026-12-15', 'premarket', et(9, 0)], ['2026-12-12', 'closed', etToUtcMs('2026-12-13', 12 * 60)], [null, 'loading', et(11, 0)],
  ]
  for (const [sd, phase, now] of cases) {
    s.sessionDate = sd
    const feed = { state: s, phase }
    assert.equal(isPrevSession(feed, now), priceFor(feed, 'BA US', todayEt(now)).kind === 'prevClose', `${sd} ${phase}`)
  }
  s.sessionDate = '2026-12-14'
  const pre = sessionBasis({ state: s, phase: 'premarket' }, et(7, 45))
  assert.equal(pre.banner, 'Pre-market. Volume is scored from 9:45 AM ET; values shown are the Dec 14 close.')
  assert.equal(pre.closeLabel, 'Dec 14 close')
  s.sessionDate = '2026-12-12'
  const sunday = sessionBasis({ state: s, phase: 'closed' }, etToUtcMs('2026-12-13', 12 * 60))
  assert.equal(sunday.banner, 'Market closed today. Volume values shown are the Dec 12 close.')
  s.sessionDate = D
  assert.deepEqual(sessionBasis({ state: s, phase: 'live' }, et(11, 0)).banner, null)
  assert.equal(fmtSessionDate('2026-01-05'), 'Jan 5')
})

// ── 2a. Layout hold ──────────────────────────────────────────────────────────

const L = (o: Record<string, Rect>) => new Map(Object.entries(o))
const r = (x: number, w = 100): Rect => ({ x, y: 0, w, h: 100 })

test('layout hold: first layout applies; unchanged data keeps it', () => {
  const a = holdLayout(null, { key: 'k', rects: L({ A: r(0) }) }, { hold: true, force: false, nowMs: 0 })
  assert.equal(a.applied, true)
  const b = holdLayout(a.layout, { key: 'k', rects: L({ A: r(0.2) }) }, { hold: false, force: false, nowMs: 1 })
  assert.deepEqual([b.applied, b.pending], [false, 0])
})

test('layout hold: held while hovering, with pending count, newcomers and gone; Apply forces it', () => {
  const held = { key: 'k', rects: L({ A: r(0), B: r(100) }), at: 0 }
  const fresh = { key: 'k', rects: L({ A: r(0, 150), C: r(150) }) }
  const h = holdLayout(held, fresh, { hold: true, force: false, nowMs: 60_000 })
  assert.equal(h.applied, false)
  assert.equal(h.layout, held)
  assert.equal(h.pending, 3, 'A resized, B gone, C new')
  assert.deepEqual(h.newcomers, ['C'])
  assert.deepEqual(h.gone, ['B'])
  const f = holdLayout(held, fresh, { hold: true, force: true, nowMs: 60_000 })
  assert.equal(f.applied, true)
  assert.equal(f.layout.rects, fresh.rects)
})

test('layout hold: applies when the hold ends, at most every 10 s; a new map size lays out at once', () => {
  const held = { key: 'k', rects: L({ A: r(0) }), at: 1000 }
  const fresh = { key: 'k', rects: L({ A: r(5) }) }
  assert.equal(holdLayout(held, fresh, { hold: false, force: false, nowMs: 1000 + LAYOUT_MIN_MS - 1 }).applied, false)
  assert.equal(holdLayout(held, fresh, { hold: false, force: false, nowMs: 1000 + LAYOUT_MIN_MS }).applied, true)
  assert.equal(holdLayout(held, { ...fresh, key: 'k2' }, { hold: true, force: false, nowMs: 1001 }).applied, true)
})

// ── 2b. Last seen ────────────────────────────────────────────────────────────

test('last-seen store: parse, prune to today\'s names, mark, NEW counts, fake localStorage', () => {
  const store = new Map<string, string>()
  const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  assert.deepEqual(loadSeen(ls), {})
  let seen = markSeen({}, ['ba us', 'PFE US'], 1000)
  seen = markSeen(seen, ['BA US'], 500)
  assert.equal(seen['BA US'], 1000, 'never moves backwards')
  saveSeen(ls, pruneSeen(seen, ['BA US']))
  assert.deepEqual(JSON.parse(store.get(LAST_SEEN_KEY)!), { 'BA US': 1000 })
  assert.deepEqual(loadSeen(ls), { 'BA US': 1000 })
  assert.deepEqual(parseSeen('{"x us": "bad", "Y US": 5}'), { 'Y US': 5 })
  assert.deepEqual(parseSeen('not json'), {})
  assert.equal(newCount([900, 1100, 1200], 1000), 2)
  assert.equal(newCount([900, 1100], undefined), 2, 'never opened: every story is new')
  assert.deepEqual([newLabel(0), newLabel(1), newLabel(2)], ['', 'NEW', '2 new'])
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  assert.deepEqual(loadSeen(broken), {})
  saveSeen(broken, {})
})

// ── 6. Lists ─────────────────────────────────────────────────────────────────

test('list model: create, rename, add / remove, delete, select, persist', () => {
  const W = ['BA US', 'PFE US', 'AAPL US']
  let s = createList(emptyLists(), '  Banks  ', 'l1')
  assert.equal(s.selected, 'l1')
  assert.deepEqual(createList(s, 'x', ALL_ID), s, 'the built-in id is reserved')
  assert.deepEqual(createList(s, '   ', 'l2'), s, 'empty name refused')
  s = addTicker(s, 'l1', 'ba us', W)
  s = addTicker(s, 'l1', 'BA US', W)
  s = addTicker(s, 'l1', 'TSLA US', W)
  assert.deepEqual(s.lists[0].tickers, ['BA US'], 'no duplicates; never adds a ticker that is not on the watchlist')
  s = renameList(s, 'l1', 'Aero')
  assert.equal(s.lists[0].name, 'Aero')
  s = createList(s, 'Pharma', 'l2')
  s = addTicker(addTicker(s, 'l2', 'PFE US', W), 'l2', 'BA US', W)
  assert.deepEqual(listOptions(s).map(o => o.name), ['All watchlist', 'Aero', 'Pharma'])
  assert.equal(inList(s, 'l2', 'PFE US', W), true)
  assert.equal(inList(s, 'l1', 'PFE US', W), false)
  assert.equal(inList(s, ALL_ID, 'AAPL US', W), true)
  assert.equal(inList(s, ALL_ID, 'TSLA US', W), false)
  assert.deepEqual(parseLists(serializeLists(s)), s)
  s = removeTicker(s, 'l2', 'BA US')
  assert.deepEqual(s.lists[1].tickers, ['PFE US'])
  s = deleteList(s, 'l2')
  assert.equal(s.selected, ALL_ID)
  assert.equal(selectList(s, 'nope').selected, ALL_ID)
  assert.deepEqual(parseLists('{"lists":[{"id":"all","name":"x","tickers":[]},{"id":"a","name":"A","tickers":["ba us",3]}],"selected":"zz"}'),
    { lists: [{ id: 'a', name: 'A', tickers: ['BA US'] }], selected: ALL_ID })
  assert.deepEqual(parseLists('garbage'), emptyLists())
})

test('lists: tickers leaving the watchlist drop out; grouping with "also in" and Other', () => {
  let s = createList(createList(emptyLists(), 'Aero', 'a'), 'Pharma', 'p')
  const W = ['BA US', 'PFE US', 'AAPL US', 'MSFT US']
  s = addTicker(s, 'a', 'BA US', W)
  s = addTicker(addTicker(s, 'p', 'PFE US', W), 'p', 'BA US', W)
  const g = groupSections(s, W)
  assert.deepEqual(g.map(x => [x.name, x.tickers]), [['Aero', ['BA US']], ['Pharma', ['PFE US', 'BA US']], ['Other', ['AAPL US', 'MSFT US']]])
  assert.deepEqual(g[0].also.get('BA US'), ['Pharma'])
  assert.deepEqual(g[1].also.get('BA US'), ['Aero'])
  const pruned = pruneToWatchlist(s, ['PFE US', 'AAPL US'])
  assert.deepEqual(pruned.lists.map(l => l.tickers), [[], ['PFE US']])
  assert.equal(pruneToWatchlist(s, []), s, 'an empty (not yet loaded) watchlist prunes nothing')
  assert.deepEqual(groupSections(pruned, ['PFE US', 'AAPL US']).map(x => x.name), ['Pharma', 'Other'], 'empty lists are left out')
})

// ── 2c / 7. Events, live region, alerts ──────────────────────────────────────

const story = (ticker: string, level: 'High' | 'Medium', ms: number, key = `${ticker}:${ms}`): StoryEvent => ({ key, ticker, level, ms })

test('events: the first pass only records; then new High stories and new 2.0x crossings (never 1.2x)', () => {
  const s1 = [story('BA US', 'High', NOW - 60_000)]
  let d = detectEvents(emptyMemo(), s1, new Map([['BA US', 2.5], ['PFE US', 1.5]]), NOW)
  assert.deepEqual([d.newHigh, d.crossed], [[], []], 'page load is not a burst of events')
  const s2 = [...s1, story('PFE US', 'High', NOW), story('MSFT US', 'Medium', NOW), story('OLD US', 'High', NOW - 31 * 60000)]
  d = detectEvents(d.memo, s2, new Map([['BA US', 2.6], ['PFE US', 1.9], ['MSFT US', 1.3]]), NOW)
  assert.deepEqual(d.newHigh.map(s => s.ticker), ['PFE US'], 'Medium and old stories are not events')
  assert.deepEqual(d.crossed, [], '1.2x / 1.5x / 1.9x are not crossings')
  d = detectEvents(d.memo, s2, new Map([['BA US', 1.9], ['PFE US', 2.0]]), NOW)
  assert.deepEqual(d.crossed, ['PFE US'], 'BA stays flagged above 1.8x, PFE crosses 2.0x')
  d = detectEvents(d.memo, s2, new Map([['BA US', 1.7], ['PFE US', 1.9]]), NOW)
  d = detectEvents(d.memo, s2, new Map([['BA US', 2.0], ['PFE US', 2.1]]), NOW)
  assert.deepEqual(d.crossed, ['BA US'], 'BA re-crosses after clearing below 1.8x; PFE held')
})

test('live region text and throttle (batched, at most one every 10 s)', () => {
  const dt = (t: string) => t.replace(/ US$/, '')
  assert.equal(announcementText({ high: ['AAPL US', 'BA US', 'PFE US'], crossed: [] }, dt), '3 new High stories: AAPL, BA, PFE.')
  assert.equal(announcementText({ high: ['BA US'], crossed: ['MSFT US'] }, dt), '1 new High story: BA. 1 name newly at 2.0x volume: MSFT.')
  assert.equal(announcementText(emptyQueue(), dt), '')
  const q = { high: ['BA US'], crossed: [] }
  assert.equal(takeAnnouncement(q, 0, 9_999, dt).text, null)
  const t = takeAnnouncement(q, 0, 10_000, dt)
  assert.equal(t.text, '1 new High story: BA.')
  assert.deepEqual(t.queue, emptyQueue())
  assert.equal(t.lastAt, 10_000)
  assert.equal(takeAnnouncement(emptyQueue(), 0, 99_999, dt).text, null)
})

const ctx = (o: Partial<AlertContext> = {}): AlertContext => ({
  nowMs: NOW, live: true, inList: () => true, ratioOf: () => null, recentSpike: () => false, lastStoryMs: () => null, ...o,
})

test('alerts: High story at 2.0x or after a spike; 2.0x crossing within 30 min of a story', () => {
  const hi = [story('BA US', 'High', NOW)]
  assert.equal(fireAlerts(new Map(), { newHigh: hi, crossed: [] }, ctx({ ratioOf: () => 2.0 })).fired.length, 1)
  assert.equal(fireAlerts(new Map(), { newHigh: hi, crossed: [] }, ctx({ recentSpike: () => true })).fired.length, 1)
  assert.equal(fireAlerts(new Map(), { newHigh: hi, crossed: [] }, ctx({ ratioOf: () => 1.5 })).fired.length, 0, 'never on the 1.2x flag alone')
  assert.equal(fireAlerts(new Map(), { newHigh: [], crossed: ['BA US'] }, ctx({ lastStoryMs: () => NOW - 29 * 60000 })).fired.length, 1)
  assert.equal(fireAlerts(new Map(), { newHigh: [], crossed: ['BA US'] }, ctx({ lastStoryMs: () => NOW - 31 * 60000 })).fired.length, 0)
  assert.equal(fireAlerts(new Map(), { newHigh: [], crossed: ['BA US'] }, ctx()).fired.length, 0, 'a crossing with no story')
})

test('alerts: 15-minute cooldown per name, selected list only, never pre-market', () => {
  const ev = { newHigh: [story('BA US', 'High', NOW)], crossed: [] }
  const c = ctx({ ratioOf: () => 3 })
  const a = fireAlerts(new Map(), ev, c)
  assert.equal(a.fired[0].reason, 'New High story at 3.0x volume')
  assert.equal(fireAlerts(a.cooldown, ev, { ...c, nowMs: NOW + ALERT_COOLDOWN_MS - 1 }).fired.length, 0)
  assert.equal(fireAlerts(a.cooldown, ev, { ...c, nowMs: NOW + ALERT_COOLDOWN_MS }).fired.length, 1)
  assert.equal(fireAlerts(new Map(), ev, { ...c, inList: () => false }).fired.length, 0)
  assert.equal(fireAlerts(new Map(), ev, { ...c, live: false }).fired.length, 0, 'before the open nothing fires')
})
