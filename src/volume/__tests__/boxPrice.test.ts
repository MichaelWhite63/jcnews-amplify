// Watchlist Heatmap II: the stock price in place of the story count (CLAUDE_PROMPT_HEATMAP_II_TILE_PRICE.md): the
// formatter, the live / prev close / stale rule, the markup, the headlines (unchanged), the day-change pill (clear of
// the price) and contrast. Heatmap I keeps its counts (also heatmapRegression.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmapII, seedSize } from './heatmapHarness'
import type { NewsArticle } from '../../djStory'
import type { HeatmapStripe } from '../../WatchlistHeatmap'
import type { VolumeFeed } from '../useVolumeFeed'
import { contrastRatio, emptyFeed, type Phase, type VolumeAlert } from '../volumeModel'
import { gaugeGeom } from '../stripeModel'
import { badgePct } from '../../heatmapBadge'
import { PILL_GAP, SMALL_BOX, type Rect, type Sections } from '../boxDayChange'
import {
  BADGE_GAP, fmtPrice, LABEL_ROOM, planBox, PRICE_COLORS, PRICE_DASH, PRICE_MIN_FONT, priceFor, priceLevels, priceSentence,
  todayEt, type BoxPrice,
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
const viz = (feed: NewsArticle[] = FEED) => ({ feed, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null })
async function render(size: { w: number; h: number }, volumeFeed: VolumeFeed, feed: NewsArticle[] = FEED) {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup, createElement } = await loadHeatmapII()
  seedSize(size)
  const plain = renderToStaticMarkup(createElement(WatchlistHeatmap, viz(feed)))
  const html = renderToStaticMarkup(createElement(WatchlistHeatmapII, { ...viz(feed), volumeFeed, Heatmap: WatchlistHeatmap }))
  seedSize(null)
  return { plain, html }
}
const boxesOf = (html: string) => [...html.matchAll(/<button class="viz-box[^"]*" style="[^"]*" aria-label="(\w+):[^"]*".*?<\/button>/gs)]
  .map(m => ({ tk: m[1], html: m[0] }))
const boxOf = (html: string, tk: string) => boxesOf(html).find(b => b.tk === tk)!.html
const secOf = (box: string, cls: 'high' | 'mid') => box.match(new RegExp(`<div class="viz-sec ${cls}"[^>]*>(.*?)</div>`, 's'))?.[1] ?? null
const PRICE_RE = /<span class="vbp vbp-(\w+)" style="font-size:([\d.]+)px;line-height:([\d.]+)px">([^<]*)(<span class="vbp-lbl">prev close<\/span>)?<\/span>/g
const pricesIn = (s: string) => [...s.matchAll(PRICE_RE)].map(m => ({ kind: m[1], font: Number(m[2]), slot: Number(m[3]), text: m[4], label: !!m[5] }))

test('Heatmap II markup: no story count; the price once per box, in the larger section; a dash with no price', async () => {
  const { plain, html } = await render({ w: 900, h: 520 }, priceFeed(PRICES))
  const boxes = boxesOf(html)
  assert.equal(boxes.length, 5)
  assert.ok(!/viz-n/.test(html), 'no count in Heatmap II')
  for (const b of boxes) assert.equal(pricesIn(b.html).length, 1, `${b.tk}: one price`)
  // NVDA: 2 High + 1 Medium, split; the price in the High section only, at the count's size (nSize 40).
  const nvda = boxOf(html, 'NVDA')
  assert.deepEqual(pricesIn(secOf(nvda, 'high')!), [{ kind: 'live', font: 40, slot: 40, text: '$181.37', label: false }])
  assert.deepEqual(pricesIn(secOf(nvda, 'mid')!), [])
  assert.match(secOf(nvda, 'mid')!, /^<span class="viz-hl"/, 'the other section: the headline only')
  // AAPL 1 + 1 (a tie): High. "$1,234.50" is shrunk to fit its section.
  const aapl = pricesIn(secOf(boxOf(html, 'AAPL'), 'high')!)[0]
  assert.equal(aapl.text, '$1,234.50')
  assert.ok(aapl.font < aapl.slot && aapl.font >= PRICE_MIN_FONT, `${aapl.font}`)
  // TSLA: Medium only.
  assert.equal(pricesIn(secOf(boxOf(html, 'TSLA'), 'mid')!)[0].text, '$402.10')
  // AMD: no volume record, so a dash, never 0 / $0.00 / empty.
  assert.deepEqual(pricesIn(boxOf(html, 'AMD')).map(p => [p.kind, p.text]), [['none', '–']])
  assert.ok(!/\$0\.00|>0</.test(html))
  // aria-label: the counts stay, plus the price.
  assert.match(nvda, /aria-label="NVDA: 2 High, 1 Medium\. [^"]*Price \$181\.37\."/)
  assert.ok(!/Price|Previous close/.test(boxOf(html, 'AMD').match(/aria-label="[^"]*"/)![0]))
  // Heatmap I: counts as always, no price.
  assert.equal((plain.match(/<span class="viz-n"/g) ?? []).length, 8)
  assert.ok(!/vbp|\$181/.test(plain))
  assert.match(boxOf(plain, 'NVDA'), /aria-label="NVDA: 2 High, 1 Medium"/)
})

test('Heatmap II markup: before the open the previous session\'s price, dimmed and labelled "prev close"; delayed: dimmed, no label', async () => {
  const pre = (await render({ w: 900, h: 520 }, priceFeed(PRICES, 'premarket', YESTERDAY))).html
  const nvda = pricesIn(boxOf(pre, 'NVDA'))
  assert.deepEqual(nvda, [{ kind: 'prevClose', font: 40, slot: 40, text: '$181.37', label: true }])
  assert.match(boxOf(pre, 'NVDA'), /aria-label="NVDA: 2 High, 1 Medium\. [^"]*Previous close \$181\.37\."/)
  assert.ok(pricesIn(pre).filter(p => p.kind === 'prevClose').length === 4)
  assert.deepEqual(pricesIn(boxOf(pre, 'AMD')).map(p => p.kind), ['none'])
  const stale = (await render({ w: 900, h: 520 }, priceFeed(PRICES, 'stale'))).html
  assert.deepEqual(pricesIn(boxOf(stale, 'NVDA')).map(p => [p.kind, p.label]), [['stale', false]])
  assert.ok(!stale.includes('vbp-lbl'))
  const closed = (await render({ w: 900, h: 520 }, priceFeed(PRICES, 'closed'))).html
  assert.deepEqual(pricesIn(boxOf(closed, 'NVDA')).map(p => [p.kind, p.label]), [['live', false]], 'closed today: normal')
})

test('Heatmap II markup: small boxes (under 70 px) still show no count and no price; narrow sections shrink or dash', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...FEED[0], id: 100 + i, headline: `Nvidia story ${i}` }))
  const tiny = { ...FEED[3], id: 200, ticker: 'MSFT US', headline: 'Microsoft tiny box' }
  const { html, plain } = await render({ w: 420, h: 360 }, priceFeed({ ...PRICES, 'MSFT US': 512.3 }), [...many, tiny])
  const msft = boxOf(html, 'MSFT')
  assert.ok(!/viz-n|vbp/.test(msft))
  assert.ok(!/viz-n/.test(boxOf(plain, 'MSFT')), 'as in Heatmap I')
  assert.match(msft, /aria-label="MSFT: 1 High, 0 Medium\.[^"]*Price \$512\.30\."/, 'the label still says the price')
  // At 420 x 360 TSLA is a ~93 px box: "$402.10" would need under 12 px left of the gauge, so the dash.
  const small = (await render({ w: 420, h: 360 }, priceFeed(PRICES))).html
  assert.deepEqual(pricesIn(boxOf(small, 'TSLA')).map(p => [p.kind, p.text]), [['none', '–']])
  assert.deepEqual(pricesIn(boxOf(small, 'MEI')).map(p => p.text), ['$9.87'])
  // A tie in a tall box whose High half is under the ticker badge: the price goes to the equal Medium half.
  const tall = (await render({ w: 300, h: 600 }, priceFeed(PRICES))).html
  assert.deepEqual(pricesIn(secOf(boxOf(tall, 'AAPL'), 'high')!), [])
  assert.equal(pricesIn(secOf(boxOf(tall, 'AAPL'), 'mid')!)[0].text, '$1,234.50')
})

// ── Headlines unchanged ──────────────────────────────────────────────────────

test('headlines: the same fitted headlines (text, width, lines) as before the change, at four map sizes', async () => {
  const before: Record<string, string[]> = JSON.parse(readFileSync(new URL('./fixtures/heatmapIIHeadlines.json', import.meta.url), 'utf8'))
  for (const [size, want] of Object.entries(before)) {
    if (size.startsWith('_')) continue
    const [w, h] = size.split('x').map(Number)
    for (const phase of ['live', 'premarket'] as const) {
      const { html } = await render({ w, h }, phase === 'live' ? priceFeed(PRICES) : priceFeed(PRICES, 'premarket', YESTERDAY))
      const got = boxesOf(html).flatMap(b => [...b.html.matchAll(/<div class="viz-sec (\w+)"[^>]*>(.*?)<\/div>/gs)]
        .map(m => `${b.tk} ${m[1]} ${m[2].replace(PRICE_RE, '')}`.trimEnd()))
      assert.deepEqual(got, want, `${size} ${phase}`)
    }
  }
})

// ── The day-change pill keeps clear of the price ─────────────────────────────

const row = (id: number, ticker: string, importance: string): NewsArticle => ({
  id, ticker, headline: `Headline ${id} for ${ticker} with enough words to wrap over a few lines`, summary: '', article: '',
  publishedDate: new Date(NOW_MS - id * 60000).toISOString(), source: 'Dow Jones', url: '', importance, category: 'MKTS',
  djAccessionNumber: null, djSeq: null, djTakeId: null, djHot: null, djCorrected: null, djTemp: null, djDisplayTime: null, djCodes: null,
})
const oneBox = (ticker: string, high: number, medium: number) => [
  ...Array.from({ length: high }, (_, i) => row(i + 1, ticker, '2')),
  ...Array.from({ length: medium }, (_, i) => row(high + i + 1, ticker, '5')),
]
async function sectionsOf(ticker: string, w: number, h: number, high: number, medium: number) {
  const { WatchlistHeatmap, renderToStaticMarkup, createElement } = await loadHeatmapII()
  let got: Sections | null = null
  const stripe: HeatmapStripe = {
    width: (bw, bh) => gaugeGeom(bw, bh).reserve, node: () => null, label: () => '',
    box: (_t, _w, _h, secs) => { got = secs; return { node: null, fit: secs, pctClass: '' } },
  }
  seedSize({ w, h })
  const html = renderToStaticMarkup(createElement(WatchlistHeatmap, { ...viz(oneBox(ticker, high, medium)), watching: [ticker], stripe }))
  seedSize(null)
  assert.ok(got)
  assert.ok(/viz-n/.test(html) || Math.min(w, h) < SMALL_BOX, 'a stripe without count() keeps the counts')
  return got as Sections
}
const clear = (a: Rect, b: Rect, gap: number) =>
  a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y

test('placement table: the price fits its section left of the gauge, clears the badge, and the pill clears price and label', async () => {
  const BOXES = [[300, 220], [260, 190], [220, 160], [200, 150], [160, 120], [140, 100], [120, 90], [100, 80], [90, 70],
    [120, 300], [150, 284], [213, 300], [100, 240], [93, 180], [400, 120], [600, 90], [500, 72], [150, 267]] as const
  const SPLITS = [[2, 1], [1, 0], [0, 1], [1, 1], [1, 5], [5, 1]] as const
  const PRICES_T: BoxPrice[] = [
    { text: '$9.87', kind: 'live', price: 9.87 }, { text: '$181.37', kind: 'prevClose', price: 181.37 },
    { text: '$1,234.50', kind: 'prevClose', price: 1234.5 }, { text: '$402.10', kind: 'stale', price: 402.1 },
    { text: '–', kind: 'none', price: null },
  ]
  const seen = new Set<string>()
  for (const [w, h] of BOXES) for (const [hi, md] of SPLITS) for (const tk of ['MU US', 'GOOGL US']) {
    const secs = await sectionsOf(tk, w, h, hi, md)
    for (const pct of [-8.7, 1.2, null]) for (const price of PRICES_T) {
      const at = `${w}x${h} ${hi}H/${md}M ${tk} ${pct} ${price.text}`
      const reserve = gaugeGeom(w, h).reserve
      const plan = planBox({ boxW: w, boxH: h, tickerLen: displayTicker(tk).length, pct, reserve, secs, price })
      const levels = priceLevels(secs)
      assert.ok(plan.level !== null && levels.includes(plan.level), at)
      if (levels.length === 1) assert.equal(plan.level, hi >= md ? 'High' : 'Medium', `${at}: the larger section`)
      const L = plan.layout!
      const g = secs[plan.level!]!
      if (L.text === PRICE_DASH) { seen.add(price.kind === 'none' ? 'dash-none' : 'dash-nofit'); continue }
      seen.add(`price-${price.kind}`)
      // Inside the section's side padding, left of the gauge's room, at most the count's size.
      assert.ok(L.rect.x >= g.x + 8 - 1e-6 && L.rect.x + L.rect.w <= Math.min(g.x + g.w - 8, g.gaugeLeft) + 1e-6, `${at}: width`)
      assert.ok(L.font <= g.nSize && L.font >= PRICE_MIN_FONT, at)
      if (L.font < g.nSize) seen.add('shrunk')
      const badge = g.badge ? { x: 0, y: 0, w: g.badge.right, h: g.badge.bottom } : null
      if (badge) {
        assert.ok(clear(L.rect, badge, BADGE_GAP - 1e-6), `${at}: price clear of the badge`)
        if (L.labelRect) assert.ok(clear(L.labelRect, badge, BADGE_GAP - 1e-6), `${at}: label clear of the badge`)
      }
      if (L.labelRect) {
        seen.add('label')
        assert.ok(L.labelRect.y >= plan.fit[plan.level!]!.y + 6 - 1e-6, `${at}: label inside the (fitted) section`)
        assert.ok(L.labelRect.y + L.labelRect.h + 1 <= L.rect.y + 1e-6, `${at}: label above the price`)
      } else if (price.kind === 'prevClose') seen.add('label-dropped')
      if (plan.day.where !== 'pill') continue
      seen.add(`pill-${plan.day.spot}${L.labelRect ? '-label' : ''}`)
      // The price's slot spans the section horizontally for the pill check: use its estimated rectangle here.
      assert.ok(clear(plan.day.rect, L.rect, PILL_GAP - 1e-6), `${at}: pill clear of the price`)
      if (L.labelRect) assert.ok(clear(plan.day.rect, L.labelRect, PILL_GAP - 1e-6), `${at}: pill clear of the label`)
    }
  }
  for (const k of ['price-live', 'price-prevClose', 'price-stale', 'dash-none', 'dash-nofit', 'shrunk', 'label', 'label-dropped', 'pill-corner', 'pill-under', 'pill-corner-label']) {
    assert.ok(seen.has(k), `the table covers ${k}`)
  }
})

test('the pill check without a price label is the count check (boxDayChange unchanged for other callers)', async () => {
  const secs = await sectionsOf('MU US', 160, 120, 2, 1)
  const live: BoxPrice = { text: '$9.87', kind: 'live', price: 9.87 }
  const { boxDayChange } = await import('../boxDayChange')
  const plan = planBox({ boxW: 160, boxH: 120, tickerLen: 2, pct: -8.7, reserve: gaugeGeom(160, 120).reserve, secs, price: live })
  assert.deepEqual(plan.day, boxDayChange({ boxW: 160, boxH: 120, tickerLen: 2, pct: -8.7, reserve: gaugeGeom(160, 120).reserve, secs }))
  assert.equal(badgePct(160, 120, 2, -8.7, 160 - gaugeGeom(160, 120).reserve), null, 'the badge has no room here')
  assert.equal(LABEL_ROOM, 12)
})

// ── Contrast ─────────────────────────────────────────────────────────────────

test('contrast: the price and its label keep the section colours (>= 4.5:1 on red and amber), as watchlistViz.css sets them', () => {
  const css = readFileSync(new URL('../../watchlistViz.css', import.meta.url), 'utf8')
  assert.match(css, /\.viz-sec\.high \{ background: #dc2626; color: #fff; \}/)
  assert.match(css, /\.viz-sec\.mid \{ background: #f59e0b; color: #1c1206; \}/)
  const own = readFileSync(new URL('../boxPrice.css', import.meta.url), 'utf8').replace(/\/\*.*?\*\//gs, '')
  assert.ok(!/color:|opacity/.test(own), 'boxPrice.css never changes the colour or the opacity')
  const red = contrastRatio(PRICE_COLORS.high.text, PRICE_COLORS.high.bg)
  const amber = contrastRatio(PRICE_COLORS.mid.text, PRICE_COLORS.mid.bg)
  assert.ok(red >= 4.5, red.toFixed(2))
  assert.ok(amber >= 4.5, amber.toFixed(2))
  assert.equal(red.toFixed(2), '4.83')
  assert.equal(amber.toFixed(2), '8.59')
})
