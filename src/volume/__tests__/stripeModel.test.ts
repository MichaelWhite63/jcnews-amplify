// Heatmap III stripe model (HEATMAP_II_DESIGN.md section 5, items 1-4, and the contrast rule in 3.4).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { VolumeAlert } from '../volumeModel'
import { contrastRatio, emptyFeed, tierOf, type Phase } from '../volumeModel'
import {
  feedStatusLine, gaugeGeom, NEWS_COLORS, STRIPE_COLORS, STRIPE_MAX, STRIPE_MIN, stripeCapped, stripeFill, stripeHeight,
  stripeInfo, stripeInset, stripeTicks, stripeWidth, tickVisible, type StripeFeed,
} from '../stripeModel'

const near = (a: number | null, b: number, eps = 1e-9) => assert.ok(a !== null && Math.abs(a - b) < eps, `${a} != ${b}`)

// ── 1. stripeFill ──

test('stripeFill: 1.0x is exactly half, each doubling adds a quarter, 0.25x..4x range', () => {
  assert.equal(STRIPE_MIN, 0.25)
  assert.equal(STRIPE_MAX, 4)
  assert.equal(stripeFill(1), 0.5)
  near(stripeFill(0.25), 0)
  near(stripeFill(0.5), 0.25)
  near(stripeFill(2), 0.75)
  near(stripeFill(4), 1)
  near(stripeFill(1.2), 0.5 + Math.log2(1.2) / 4)
  near(stripeFill(1.5), 0.6462, 1e-3)
  near(stripeFill(3), 0.8962, 1e-3)
  assert.equal(stripeFill(34.9), 1)
  assert.equal(stripeFill(0.1), 0)
})

test('stripeFill: no usable ratio means no fill, never half', () => {
  for (const r of [null, undefined, NaN, 0, -1, Infinity]) assert.equal(stripeFill(r as number), null, String(r))
})

test('stripeFill: monotonic and symmetric around 1.0x', () => {
  let prev = -1
  for (let r = 0.05; r < 40; r *= 1.07) {
    const f = stripeFill(r)!
    assert.ok(f >= prev, `not monotonic at ${r}`)
    prev = f
  }
  for (const k of [1.2, 1.5, 2, 3, 4]) near(stripeFill(k)! - 0.5, 0.5 - stripeFill(1 / k)!)
})

test('capped only above the top of the scale', () => {
  assert.equal(stripeCapped(34.9), true)
  assert.equal(stripeCapped(4.01), true)
  assert.equal(stripeCapped(4), false)
  assert.equal(stripeCapped(1), false)
  assert.equal(stripeCapped(null), false)
})

// ── helpers ──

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
function feed(alerts: VolumeAlert[], phase: Phase = 'live', watch = ['NVDA US', 'AMD US', 'TSLA US', 'MEI US', 'THIN US']): StripeFeed {
  const s = emptyFeed()
  s.loaded = true
  for (const a of alerts) s.latest.set(a.ticker, a)
  s.lastUpdateMs = T0
  return { state: s, watch: new Set(watch), phase }
}

// ── 2. Tier / threshold wiring ──

test('tier equals tierOf; flag tick is 1.2 for a watchlist name and 2.0 otherwise; 1.0x tick at half', () => {
  const f = feed([alert('NVDA US', 1.5), alert('ORCL US', 2.5)])
  for (const r of [0.6, 1.2, 1.9, 2, 4.9, 5, 34.9]) {
    const i = stripeInfo(feed([alert('NVDA US', r)]), 'NVDA US', T0)
    assert.equal(i.tier, tierOf(r), String(r))
  }
  const w = stripeInfo(f, 'NVDA US', T0)
  assert.equal(w.threshold, 1.2)
  assert.deepEqual(w.ticks.map(t => [t.kind, t.ratio]), [['one', 1], ['minor', 0.5], ['minor', 2], ['flag', 1.2]])
  assert.equal(w.ticks[0].pos, 0.5)
  const m = stripeInfo(f, 'ORCL US', T0)
  assert.equal(m.threshold, 2)
  assert.equal(m.isWatch, false)
  assert.deepEqual(m.ticks.map(t => [t.kind, t.ratio]), [['one', 1], ['minor', 0.5], ['minor', 2], ['flag', 2]])
  // Ruler at 0.5x / 1x / 2x = 25% / 50% / 75%; 4x is the top of the track.
  assert.deepEqual(stripeTicks(2).map(t => t.pos), [0.5, 0.25, 0.75, 0.75])
})

test('thresholds follow the viewer watchlist, not the event onWatchlist field', () => {
  const f = feed([alert('ORCL US', 1.5, { onWatchlist: true })])
  const i = stripeInfo(f, 'orcl  us', T0)
  assert.equal(i.isWatch, false)
  assert.equal(i.threshold, 2)
  assert.equal(i.label, 'Volume 1.5x normal.')
})

// ── 3. States and wording ──

test('ok: full sentence at or above the flag level', () => {
  const f = feed([alert('NVDA US', 1.5, { firstCrossedAt12: '2026-12-11T15:12:00Z' })])
  const i = stripeInfo(f, 'NVDA US', T0 + 30_000)
  assert.equal(i.state, 'ok')
  near(i.fill, stripeFill(1.5)!)
  assert.equal(i.label, 'Volume 1.5x normal, Elevated (watchlist flag 1.2x), first at or above 1.2x at 10:12 AM ET, as of 10:41 AM ET.')
  assert.equal(i.tooltip, i.label)
})

test('ok: capped wording with the real number', () => {
  const i = stripeInfo(feed([alert('MEI US', 34.9, { detectedAt: '2026-12-11T17:58:00Z' })]), 'MEI US', Date.parse('2026-12-11T17:58:30Z'))
  assert.equal(i.capped, true)
  assert.equal(i.fill, 1)
  assert.equal(i.tier, 3)
  assert.equal(i.label, 'Volume 34.9x normal, Extreme (gauge full at 4x and above), as of 12:58 PM ET.')
})

test('ok: below the flag level there is no alert wording', () => {
  const i = stripeInfo(feed([alert('TSLA US', 0.6)]), 'TSLA US', T0)
  assert.equal(i.state, 'ok')
  assert.equal(i.label, 'Volume 0.6x normal.')
  assert.equal(stripeInfo(feed([alert('TSLA US', 0.1)]), 'TSLA US', T0).fill, 0)
})

test('nodata: no entry, null ratio, and a name that is not tracked', () => {
  const f = feed([alert('TSLA US', null)])
  const none = stripeInfo(f, 'AMD US', T0)
  assert.equal(none.state, 'nodata')
  assert.equal(none.fill, null)
  assert.equal(none.label, 'No volume data yet for AMD.')
  assert.equal(stripeInfo(f, 'TSLA US', T0).state, 'nodata')
  assert.equal(stripeInfo(f, 'ZZZ US', T0).label, 'Not tracked: below 2.0x or not on the volume watchlist.')
  assert.equal(stripeInfo(feed([], 'closed'), 'AMD US', T0).label, 'No volume data for AMD today.')
})

test('warmup, offline and loading draw no fill', () => {
  for (const [phase, state, label] of [
    ['warmup', 'warmup', 'Volume is scored from 9:45 AM ET.'],
    ['premarket', 'warmup', 'Volume is scored from 9:45 AM ET.'],
    ['offline', 'offline', 'Volume feed not connected.'],
    ['loading', 'offline', 'Volume feed connecting.'],
  ] as const) {
    const i = stripeInfo(feed([alert('NVDA US', 1.5)], phase), 'NVDA US', T0)
    assert.equal(i.state, state, phase)
    assert.equal(i.fill, null, phase)
    assert.equal(i.label, label, phase)
  }
})

const withAsOf = (f: StripeFeed, ms: number): StripeFeed => {
  f.state.status = { sessionDate: '2026-12-11', asOf: new Date(ms).toISOString(), session: 'open', universeCount: null,
    medianRatio: null, countAtOrAbove: null, baselineDays: null, baselineMethod: null, thresholdFloor: null }
  return f
}

test('stale: feed phase stale, or this name 150 s older than the feed\'s latest poll while live', () => {
  assert.equal(stripeInfo(withAsOf(feed([alert('NVDA US', 1.5)]), T0 + 150_000), 'NVDA US', T0 + 150_000).state, 'ok')
  const f = withAsOf(feed([alert('NVDA US', 1.5)]), T0 + 180_000)
  // The browser clock alone does not fade a name (replays, simulated times): only the feed's own poll time does.
  assert.equal(stripeInfo(withAsOf(feed([alert('NVDA US', 1.5)]), T0), 'NVDA US', T0 + 3_600_000).state, 'ok')
  const old = stripeInfo(f, 'NVDA US', T0 + 180_000)
  assert.equal(old.state, 'stale')
  assert.equal(old.label, 'Volume 1.5x normal, Elevated (watchlist flag 1.2x), as of 10:41 AM ET (3 min ago).')
  const st = stripeInfo(feed([alert('TSLA US', 0.7)], 'stale'), 'TSLA US', T0 + 20_000)
  assert.equal(st.state, 'stale')
  assert.equal(st.label, 'Volume 0.7x normal, as of 10:41 AM ET (just now).')
})

test('closed: final ratio at full strength', () => {
  const i = stripeInfo(feed([alert('NVDA US', 2.4, { detectedAt: '2026-12-11T20:59:00Z', firstCrossedAt12: '2026-12-11T15:12:00Z' })], 'closed'), 'NVDA US', T0 + 9e6)
  assert.equal(i.state, 'closed')
  near(i.fill, stripeFill(2.4)!)
  assert.equal(i.label, 'Volume 2.4x normal, High (watchlist flag 1.2x), first at or above 1.2x at 10:12 AM ET, final as of 3:59 PM ET.')
})

test('thin baseline is flagged in the wording', () => {
  const i = stripeInfo(feed([alert('THIN US', 3, { baseCumVol: 5000 })]), 'THIN US', T0)
  assert.equal(i.thin, true)
  assert.match(i.label, / Thin baseline, ratio is noisy\.$/)
  assert.equal(stripeInfo(feed([alert('NVDA US', 3)]), 'NVDA US', T0).thin, false)
})

test('feed status line', () => {
  assert.equal(feedStatusLine(feed([], 'live'), T0 + 1000), 'Volume: live, updated 10:41 AM ET')
  assert.equal(feedStatusLine(feed([], 'warmup'), T0), 'Volume: warming up (scored from 9:45 AM ET)')
  assert.equal(feedStatusLine(feed([], 'closed'), T0), 'Volume: market closed, final ratios')
  assert.equal(feedStatusLine(feed([], 'stale'), T0 + 200_000), 'Volume: delayed, last update 10:41 AM ET')
  assert.equal(feedStatusLine(feed([], 'offline'), T0), 'Volume feed not connected')
})

// ── 4. Geometry ──

test('gauge width buckets (8 / 10 / 14) and no gauge on tiny boxes', () => {
  assert.equal(stripeWidth(44, 200), 0)
  assert.equal(stripeWidth(200, 28), 0)
  assert.equal(stripeWidth(45, 29), 8)
  assert.equal(stripeWidth(80, 100), 8)
  assert.equal(stripeWidth(81, 100), 10)
  assert.equal(stripeWidth(140, 100), 10)
  assert.equal(stripeWidth(141, 100), 14)
})

test('gauge sits inside the coloured area: inset 12 px on large boxes, down to 4 px, on right / top / bottom', () => {
  assert.equal(stripeInset(400, 300), 12)
  assert.equal(stripeInset(144, 144), 12)
  assert.equal(stripeInset(300, 96), 8)
  assert.equal(stripeInset(50, 40), 4)
  const g = gaugeGeom(400, 300)
  assert.deepEqual([g.right, g.top, g.bottom, g.width], [14, 14, 14, 14]) // 2 px box pad + 12 px inset
  assert.equal(g.trackH, 272)
  assert.equal(stripeHeight(400, 300), 272)
  // The box colour shows to the right of the 1x line's 4 px extension, even at the minimum inset.
  for (const [w, h] of [[45, 29], [60, 40], [200, 100], [900, 520]]) {
    const x = gaugeGeom(w, h)
    assert.ok(x.right - 2 - 4 >= 0, `${w}x${h}`)
    assert.ok(x.top >= 6 && x.bottom >= 6, `${w}x${h} top/bottom inset`)
  }
  assert.deepEqual(gaugeGeom(44, 200), { width: 0, right: 0, top: 0, bottom: 0, trackH: 0, labels: [], reserve: 0 })
})

test('ruler labels: 1x from 120 px tall, 2x and 4x too from 240 px, none on narrow boxes; reserve covers them', () => {
  assert.deepEqual(gaugeGeom(300, 119).labels, [])
  assert.deepEqual(gaugeGeom(300, 120).labels, [1])
  assert.deepEqual(gaugeGeom(300, 239).labels, [1])
  assert.deepEqual(gaugeGeom(300, 240).labels, [1, 2, 4])
  assert.deepEqual(gaugeGeom(99, 400).labels, [])
  const a = gaugeGeom(300, 100), b = gaugeGeom(300, 300)
  assert.equal(a.reserve, a.right + a.width + 4 + 4)
  assert.equal(b.reserve, b.right + b.width + 4 + 4 + 18)
})

test('on a box too narrow for badge and gauge side by side, the gauge starts below the ticker badge', () => {
  const wide = gaugeGeom(400, 300, 4)
  assert.equal(wide.top, 14)
  const narrow = gaugeGeom(70, 300, 4) // NVDA at 14 px ~ 55 px wide, gauge from x = 70 - 6 - 8 - 4
  assert.ok(narrow.top > 8 + 14 * 1.25 + 4, `top ${narrow.top}`)
  assert.equal(narrow.trackH, 300 - narrow.top - narrow.bottom)
  const short = gaugeGeom(70, 40, 4) // no room below the badge: keep the inset, rather than no gauge
  assert.equal(short.top, 6)
})

test('tick hiding by track height', () => {
  assert.equal(tickVisible('one', 10), true)
  assert.equal(tickVisible('minor', 39), false)
  assert.equal(tickVisible('minor', 40), true)
  assert.equal(tickVisible('flag', 89), false)
  assert.equal(tickVisible('flag', 90), true)
})

// ── Colours ──

test('gauge colours: ruler, fill and track contrast, and the 1x line (or its halo) >= 3:1 on track, fills, red and amber', () => {
  const c = STRIPE_COLORS
  assert.ok(contrastRatio(c.tickOnTrack, c.track) >= 3, 'tick vs track')
  for (const tier of [0, 1, 2, 3] as const) {
    assert.ok(contrastRatio(c.tickOnFill, c.fill[tier]) >= 3, `tick vs fill t${tier}`)
    assert.ok(contrastRatio(c.fill[tier], c.track) >= 3, `fill t${tier} vs track`)
  }
  const lineShows = (bg: string) => Math.max(contrastRatio(c.one, bg), contrastRatio(c.halo, bg))
  for (const [name, bg] of [['track', c.track], ...Object.entries(c.fill).map(([t, v]) => [`fill t${t}`, v]),
    ['news red', NEWS_COLORS.high], ['news amber', NEWS_COLORS.mid]] as const) {
    assert.ok(lineShows(bg) >= 3, `1x line vs ${name}`)
  }
  assert.ok(contrastRatio(c.one, c.track) >= 3, '1x line itself vs track')
  // The gauge stands out on the news colours: the dark track (or its light outline) >= 3:1 on red and amber.
  for (const bg of [NEWS_COLORS.high, NEWS_COLORS.mid]) {
    assert.ok(Math.max(contrastRatio(c.track, bg), contrastRatio(c.outline, bg)) >= 3, `track vs ${bg}`)
    assert.ok(contrastRatio(c.halo, bg) >= 3, `label shadow vs ${bg}`)
  }
})

test('gauge colours are never the news red / amber, and stripe.css uses the same values', () => {
  const own = readFileSync(new URL('../stripe.css', import.meta.url), 'utf8').toLowerCase()
  const news = ['#dc2626', '#f59e0b', '#f87171', '#fbbf24']
  const c = STRIPE_COLORS
  for (const hex of [c.track, c.outline, c.hatch, c.tickOnTrack, c.tickOnFill, c.one, c.halo, ...Object.values(c.fill)]) {
    assert.ok(!news.includes(hex), hex)
    assert.ok(own.includes(hex), `${hex} missing from stripe.css`)
  }
  for (const hex of news) assert.ok(!own.includes(hex), `stripe.css uses news colour ${hex}`)
})
