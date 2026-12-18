// Watchlist Heatmap III: the stock price on the news boxes: the formatter, the live / prev close / stale rule, the
// markup and where the price goes (contrast: heatmap3Palette.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FEED, NOW_MS, WATCHING, renderHeatmap } from './heatmapHarness'
import type { VolumeFeed } from '../useVolumeFeed'
import { emptyFeed, type Phase, type VolumeAlert } from '../volumeModel'
import { gaugeGeom } from '../stripeModel'
import { badgeBottom, badgeWidth } from '../../heatmapBadge'
import type { HeatmapSectionGeom } from '../../heatmapHeadlineFit'
import {
  BADGE_GAP, fmtPrice, planPrice, PRICE_DASH, PRICE_MIN_FONT, priceFor, priceLevels, priceSentence, todayEt,
  type BoxPrice, type Sections,
} from '../boxPrice'

// ── Formatter ────────────────────────────────────────────────────────────────

test('fmtPrice: "$", two decimals, thousands separator; a dash for nothing usable', () => {
  assert.equal(fmtPrice(37.73), '$37.73')
  assert.equal(fmtPrice(1234.5), '$1,234.50')
  assert.equal(fmtPrice(99.05), '$99.05')
  assert.equal(fmtPrice(152.27), '$152.27')
  assert.equal(fmtPrice(0.4567), '$0.46')
  assert.equal(fmtPrice(1_234_567.891), '$1,234,567.89')
  for (const bad of [null, undefined, 0, -3.2, NaN, Infinity]) assert.equal(fmtPrice(bad), PRICE_DASH, String(bad))
  assert.equal(PRICE_DASH, '–')
})

// ── The live / prev close / stale rule ───────────────────────────────────────

function alert(ticker: string, price: number | null, cumRatio: number | null = 1.5, pctChange: number | null = null): VolumeAlert {
  return {
    alertId: `${ticker}-1`, alertKind: 'cumVolume', eventType: 'tick', ticker, onWatchlist: true,
    detectedAt: new Date(NOW_MS).toISOString(), minuteEt: 640,
    cumVol: 1_500_000, baseCumVol: 1_000_000, cumRatio, price, pctChange,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: null, newsHeadline: null, newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null, strict10: null,
    optFlag: null, optDtdRatio: null, optContractsDtd: null,
  }
}
const TODAY = todayEt(NOW_MS) // 2026-12-11
const YESTERDAY = '2026-12-10'

/** A volume feed with these prices (null = a record with no price; absent = no record). */
function priceFeed(prices: Record<string, number | null>, phase: Phase = 'live', sessionDate = TODAY): VolumeFeed {
  const s = emptyFeed()
  s.loaded = true
  s.sessionDate = sessionDate
  s.lastUpdateMs = NOW_MS
  s.status = { sessionDate, asOf: new Date(NOW_MS).toISOString(), session: phase === 'closed' ? 'closed' : 'open', universeCount: null } as any
  for (const [t, p] of Object.entries(prices)) s.latest.set(t, alert(t, p))
  return {
    enabled: true, version: 1, state: s, watch: new Set(WATCHING), phase,
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

test('priceFor: live today, prev close from an earlier session or before the open, stale when delayed, none without a price', () => {
  assert.equal(TODAY, '2026-12-11')
  const kind = (f: VolumeFeed, t = 'CMG US') => priceFor(f, t, TODAY)
  assert.deepEqual(kind(priceFeed({ 'CMG US': 37.73 }, 'premarket', YESTERDAY)), { text: '$37.73', kind: 'prevClose', price: 37.73 })
  assert.deepEqual(kind(priceFeed({ 'CMG US': 37.73 }, 'live')), { text: '$37.73', kind: 'live', price: 37.73 })
  assert.equal(kind(priceFeed({ 'CMG US': 37.73 }, 'warmup')).kind, 'live')
  assert.equal(kind(priceFeed({ 'CMG US': 37.73 }, 'stale')).kind, 'stale')
  assert.equal(kind(priceFeed({ 'CMG US': 37.73 }, 'closed')).kind, 'live', 'closed today: the close, shown normally')
  // Weekend / a holiday / 09:30 before today's first data: the newest session is an earlier day.
  assert.equal(kind(priceFeed({ 'CMG US': 37.73 }, 'closed', YESTERDAY)).kind, 'prevClose')
  assert.equal(kind(priceFeed({ 'CMG US': 37.73 }, 'offline', YESTERDAY)).kind, 'prevClose')
  assert.equal(kind(priceFeed({ 'CMG US': 37.73 }, 'offline')).kind, 'stale', 'offline with today\'s data: delayed')
  // No record, a null / zero / negative / NaN price: none.
  assert.deepEqual(kind(priceFeed({}, 'live')), { text: '–', kind: 'none', price: null })
  for (const p of [null, 0, -1, NaN]) assert.equal(kind(priceFeed({ 'CMG US': p }, 'live')).kind, 'none', String(p))
  assert.equal(kind(priceFeed({}, 'premarket', YESTERDAY)).kind, 'none')
  // Not gated on the ratio (the day change is): a price with no usable ratio still shows.
  const f = priceFeed({}, 'live')
  f.state.latest.set('CMG US', alert('CMG US', 37.73, null))
  assert.equal(kind(f).kind, 'live')
  assert.equal(kind(f, ' cmg  us ').text, '$37.73', 'ticker normalised')
})

test('priceSentence: the aria-label words', () => {
  const p = (kind: BoxPrice['kind']): BoxPrice => ({ text: '$123.45', kind, price: 123.45 })
  assert.equal(priceSentence(p('live')), 'Price $123.45.')
  assert.equal(priceSentence(p('prevClose')), 'Previous close $123.45.')
  assert.equal(priceSentence(p('stale')), 'Price $123.45, delayed.')
  assert.equal(priceSentence({ text: '–', kind: 'none', price: null }), '')
})

// ── Markup ───────────────────────────────────────────────────────────────────

const PRICES = { 'NVDA US': 181.37, 'AAPL US': 1234.5, 'TSLA US': 402.1, 'MEI US': 9.87 } // AMD: no record
const boxesOf = (html: string) => [...html.matchAll(/<button class="viz-box[^"]*" style="[^"]*" aria-label="(\w+):[^"]*".*?<\/button>/gs)]
  .map(m => ({ tk: m[1], html: m[0] }))
const boxOf = (html: string, tk: string) => boxesOf(html).find(b => b.tk === tk)!.html
const secOf = (box: string, cls: 'high' | 'mid') => box.match(new RegExp(`<div class="viz-sec hm3-${cls}"[^>]*>(.*?)</div>`, 's'))?.[1] ?? null
const PRICE_RE = /<span class="vbp vbp-(\w+)" style="font-size:([\d.]+)px;line-height:([\d.]+)px"[^>]*>([^<]*)(<span class="vbp-lbl">prev close<\/span>)?<\/span>/g
const pricesIn = (s: string) => [...s.matchAll(PRICE_RE)].map(m => ({ kind: m[1], font: Number(m[2]), slot: Number(m[3]), text: m[4], label: !!m[5] }))

test('markup: the price once per box, in the larger section; a dash with no price', async () => {
  const html = await renderHeatmap(priceFeed(PRICES), { size: { w: 900, h: 520 } })
  const boxes = boxesOf(html)
  assert.equal(boxes.length, 5)
  for (const b of boxes) assert.equal(pricesIn(b.html).length, 1, `${b.tk}: one price`)
  const nvda = boxOf(html, 'NVDA') // 2 High + 1 Medium: the price in the High section only
  assert.deepEqual(pricesIn(secOf(nvda, 'high')!), [{ kind: 'live', font: 40, slot: 40, text: '$181.37', label: false }])
  assert.deepEqual(pricesIn(secOf(nvda, 'mid')!), [])
  const aapl = pricesIn(secOf(boxOf(html, 'AAPL'), 'high')!)[0] // 1 + 1 (a tie): High, shrunk to fit
  assert.equal(aapl.text, '$1,234.50')
  assert.ok(aapl.font < aapl.slot && aapl.font >= PRICE_MIN_FONT, `${aapl.font}`)
  assert.equal(pricesIn(secOf(boxOf(html, 'TSLA'), 'mid')!)[0].text, '$402.10')
  assert.deepEqual(pricesIn(boxOf(html, 'AMD')).map(p => [p.kind, p.text]), [['none', '–']])
  assert.ok(!/\$0\.00|>0</.test(html))
  assert.match(nvda, /aria-label="NVDA: 2 High, 1 Medium\. [^"]*Price \$181\.37\./)
  assert.ok(!/Price|Previous close/.test(boxOf(html, 'AMD').match(/aria-label="[^"]*"/)![0]))
})

test('markup: before the open the previous close, labelled; delayed: dimmed, no label; closed today: normal', async () => {
  const size = { w: 900, h: 520 }
  const pre = await renderHeatmap(priceFeed(PRICES, 'premarket', YESTERDAY), { size })
  assert.deepEqual(pricesIn(boxOf(pre, 'NVDA')).map(p => [p.kind, p.text, p.label]), [['prevClose', '$181.37', true]])
  assert.match(boxOf(pre, 'NVDA'), /aria-label="[^"]*Previous close \$181\.37\./)
  const stale = await renderHeatmap(priceFeed(PRICES, 'stale'), { size })
  assert.deepEqual(pricesIn(boxOf(stale, 'NVDA')).map(p => [p.kind, p.label]), [['stale', false]])
  const closed = await renderHeatmap(priceFeed(PRICES, 'closed'), { size })
  assert.deepEqual(pricesIn(boxOf(closed, 'NVDA')).map(p => [p.kind, p.label]), [['live', false]])
})

test('markup: boxes under 70 px draw no price (the label still says it); a narrow section draws the dash', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...FEED[0], id: 100 + i, headline: `Nvidia story ${i}` }))
  const tiny = { ...FEED[3], id: 200, ticker: 'MSFT US', headline: 'Microsoft tiny box' }
  const size = { w: 420, h: 360 }
  const msft = boxOf(await renderHeatmap(priceFeed({ ...PRICES, 'MSFT US': 512.3 }), { size, feed: [...many, tiny] }), 'MSFT')
  assert.ok(!/vbp/.test(msft))
  assert.match(msft, /aria-label="MSFT: 1 High, 0 Medium\.[^"]*Price \$512\.30\./)
  const small = await renderHeatmap(priceFeed(PRICES), { size })
  assert.deepEqual(pricesIn(boxOf(small, 'TSLA')).map(p => [p.kind, p.text]), [['none', '–']])
  assert.deepEqual(pricesIn(boxOf(small, 'MEI')).map(p => p.text), ['$9.87'])
})

// ── Placement ────────────────────────────────────────────────────────────────

/** The sections of a w x h box, as Hm3Map's geomOf lays them out (no meta pill, no NEW row, no change in the badge). */
function sectionsOf(tickerLen: number, w: number, h: number, high: number, medium: number): Sections {
  const tall = h > w, total = high + medium, sw = gaugeGeom(w, h).reserve
  const nSize = Math.max(14, Math.min(40, Math.min(w, h) / 4))
  const geom = (before: number, n: number, last: boolean): HeatmapSectionGeom => ({
    ...(tall ? { x: 2, y: 2 + ((h - 4) * before) / total, w: w - 4, h: ((h - 4) * n) / total }
      : { x: 2 + ((w - 4) * before) / total, y: 2, w: ((w - 4) * n) / total, h: h - 4 }),
    gaugeLeft: sw > 0 ? w - sw : w, shift: sw > 0 && (tall || last) ? sw / 2 : 0, nSize,
    badge: w > 44 && h > 28 ? { right: badgeWidth(w, h, tickerLen), bottom: badgeBottom(w, h) } : null,
  })
  return { ...(high ? { High: geom(0, high, medium === 0) } : {}), ...(medium ? { Medium: geom(high, medium, true) } : {}) }
}
type R = { x: number; y: number; w: number; h: number }
const clear = (a: R, b: R, gap: number) =>
  a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y

test('placement table: the price fits its section left of the gauge and clears the badge; the label sits above it', () => {
  const BOXES = [[300, 220], [260, 190], [220, 160], [200, 150], [160, 120], [140, 100], [120, 90], [100, 80], [90, 70],
    [120, 300], [150, 284], [213, 300], [100, 240], [93, 180], [400, 120], [600, 90], [500, 72], [150, 267]] as const
  const SPLITS = [[2, 1], [1, 0], [0, 1], [1, 1], [1, 5], [5, 1]] as const
  const PRICES_T: BoxPrice[] = [
    { text: '$9.87', kind: 'live', price: 9.87 }, { text: '$181.37', kind: 'prevClose', price: 181.37 },
    { text: '$1,234.50', kind: 'prevClose', price: 1234.5 }, { text: '$402.10', kind: 'stale', price: 402.1 },
    { text: '–', kind: 'none', price: null },
  ]
  const seen = new Set<string>()
  for (const [w, h] of BOXES) for (const [hi, md] of SPLITS) for (const len of [2, 5]) for (const price of PRICES_T) {
    const secs = sectionsOf(len, w, h, hi, md)
    const at = `${w}x${h} ${hi}H/${md}M ${len} ${price.text}`
    const plan = planPrice(secs, price)!
    const levels = priceLevels(secs)
    assert.ok(levels.includes(plan.level), at)
    if (levels.length === 1) assert.equal(plan.level, hi >= md ? 'High' : 'Medium', `${at}: the larger section`)
    const L = plan.layout, g = secs[plan.level]!
    if (L.text === PRICE_DASH) { seen.add(price.kind === 'none' ? 'dash-none' : 'dash-nofit'); continue }
    seen.add(`price-${price.kind}`)
    assert.ok(L.rect.x >= g.x + 8 - 1e-6 && L.rect.x + L.rect.w <= Math.min(g.x + g.w - 8, g.gaugeLeft) + 1e-6, `${at}: width`)
    assert.ok(L.font <= g.nSize && L.font >= PRICE_MIN_FONT, at)
    if (L.font < g.nSize) seen.add('shrunk')
    if (hi === md && plan.level === 'Medium') seen.add('tie-to-medium')
    const badge = g.badge ? { x: 0, y: 0, w: g.badge.right, h: g.badge.bottom } : null
    if (badge) assert.ok(clear(L.rect, badge, BADGE_GAP - 1e-6), `${at}: price clear of the badge`)
    if (L.labelRect) {
      seen.add('label')
      if (badge) assert.ok(clear(L.labelRect, badge, BADGE_GAP - 1e-6), `${at}: label clear of the badge`)
      assert.ok(L.labelRect.y >= g.y + 6 - 1e-6, `${at}: label inside the section`)
      assert.ok(L.labelRect.y + L.labelRect.h + 1 <= L.rect.y + 1e-6, `${at}: label above the price`)
    } else if (price.kind === 'prevClose') seen.add('label-dropped')
  }
  for (const k of ['price-live', 'price-prevClose', 'price-stale', 'dash-none', 'dash-nofit', 'shrunk', 'label', 'label-dropped', 'tie-to-medium']) {
    assert.ok(seen.has(k), `the table covers ${k}`)
  }
  assert.equal(planPrice({}, PRICES_T[0]), null, 'no section')
})
