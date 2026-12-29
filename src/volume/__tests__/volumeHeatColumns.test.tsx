
// Volume page: Ratio by time of day shows TICKER, RATIO, CHG (as the top rows), the 15-minute slices up to 30 minutes
// ahead, and NEWS on the right; spike cells are green / red by the stock's day change, lighter for smaller spikes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { VolumeHeatmap } from '../volumeParts'
import { buildRow, emptyFeed, heatBucketLabel, heatBucketLabelShort, spikesByTicker, visibleHeatBuckets, type CurvePoint, type FeedState, type VolRow, type VolumeAlert } from '../volumeModel'

const DATE = '2026-12-11'
const T = (hhmmss: string) => DATE + 'T' + hhmmss + 'Z'

function cum(ticker: string, x: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    alertId: DATE + ':' + ticker + ':cumVolume:update', alertKind: 'cumVolume', eventType: 'update', ticker,
    onWatchlist: true, detectedAt: T('15:55:00'), minuteEt: 655, cumVol: 1_000_000, baseCumVol: 500_000, cumRatio: 2,
    price: 10, pctChange: 1, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: false, newsHeadline: null, newsAt: null, volMult: null, moveMult: null, ret5ExcessPct: null,
    ret5RawPct: null, vol5: null, baseVol5: null, strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    ...x,
  }
}

function dense(): CurvePoint[] {
  const out: CurvePoint[] = []
  const ratios = [1.5, 3, 6, 0.8]
  let c = 0, b = 0
  for (let m = 585; m <= 645; m += 5) {
    out.push({ m, cum: c, base: b })
    const k = Math.floor((m - 585) / 15)
    c += (100 * (ratios[k] ?? 1)) / 3
    b += 100 / 3
  }
  return out
}

const names = ['UP US', 'DN US', 'FL US', 'NA US']
function rowsAndCurves() {
  const alerts = [
    cum('UP US', { cumRatio: 2.4, newsPrior120m: true }),
    cum('DN US', { cumRatio: 1.4 }),
    cum('FL US', { cumRatio: 0.9 }),
    cum('NA US', { cumRatio: 6.2 }),
  ]
  const latest = new Map(alerts.map(a => [a.ticker, a]))
  const curves = new Map(names.map(n => [n, dense()]))
  const s: FeedState = { ...emptyFeed(), latest, curves }
  for (const n of names) s.flags.set(n, { flagged: true, watch: true })
  const rows: VolRow[] = names.map(n => buildRow(s, n, new Set(names), spikesByTicker([])))
  return { rows, curves }
}

const pct: Record<string, number | null> = { 'UP US': 1.8, 'DN US': -2.3, 'FL US': 0.02, 'NA US': null }
const displayTicker = (t: string) => t.replace(/ US$/, '')

function heatRows(html: string): string[] {
  return html.split(/<div class="vol-heat-row vol-heat-pick[^"]*"[^>]*>/).slice(1)
}

test('Ratio by time of day: TICKER, RATIO, CHG headers and values, NEWS on the right, 30-minute-ahead slices', () => {
  const { rows, curves } = rowsAndCurves()
  const html = renderToStaticMarkup(<VolumeHeatmap rows={rows} curves={curves} displayTicker={displayTicker} onSelect={() => {}}
    pctOf={t => pct[t] ?? null}
    newsOf={r => ({ thin: false, solid: r.ticker === 'UP US', news: false })} />)
  const head = html.slice(html.indexOf('vol-heat-head'), html.indexOf('vol-heat-row vol-heat-pick'))
  const labels = [...head.matchAll(/<span(?: class="[^"]*")?>([^<]*)<\/span>/g)].map(m => m[1]).filter(t => t !== '')
  assert.deepEqual(labels.slice(0, 3), ['Ticker', 'Ratio', 'Chg'])
  assert.equal(labels[labels.length - 1], 'News')
  const buckets = visibleHeatBuckets(645)
  assert.equal(buckets[0], 9 * 60 + 30)
  assert.equal(buckets[buckets.length - 1], 11 * 60 + 15)
  assert.ok(html.includes('--heat-cols:' + buckets.length), html.slice(0, 200))
  const timeLabels = [...head.matchAll(/class="vol-heat-lbl-full">([^<]*)</g)].map(m => m[1])
  assert.deepEqual(timeLabels, buckets.map(heatBucketLabel), 'every 15-minute column has its h:mm label')
  assert.deepEqual(timeLabels, ['9:30', '9:45', '10:00', '10:15', '10:30', '10:45', '11:00', '11:15'])

  const rr = heatRows(html)
  assert.equal(rr.length, 4)
  const up = rr[0]
  assert.match(up, /<span class="vol-heat-tk">UP<\/span>/)
  assert.match(up, /vol-heat-ratio vol-ratio vol-t\d">2\.4x/)
  assert.match(up, /vol-heat-chg vol-chg vol-up"[^>]*>\+1\.8%/)
  assert.match(up, /vol-heat-news vol-newscol"[^>]*><span class="vol-signal solid"[^>]*>News<\/span>/)
  assert.match(rr[1], /vol-heat-chg vol-chg vol-down"[^>]*>-2\.3%/)
  assert.match(rr[3], /vol-chg--none"[^>]*>\u2014/)
  // each data row: 3 leading cells + visible buckets + NEWS
  for (const r of rr) assert.equal((r.match(/vol-heat-cell/g) ?? []).length, buckets.length)
})

test('Ratio by time of day cells: green up, red down, slate flat/unknown; lighter for smaller spikes; normal stays slate', () => {
  const { rows, curves } = rowsAndCurves()
  const html = renderToStaticMarkup(<VolumeHeatmap rows={rows} curves={curves} displayTicker={displayTicker} onSelect={() => {}} pctOf={t => pct[t] ?? null} />)
  const cls = heatRows(html).map(r => [...r.matchAll(/vol-heat-cell ([^"]+)"/g)].map(m => m[1]))
  // dense() starts at 09:45 with (0, 0), so 09:30-09:45 has no normal increment and stays empty.
  assert.deepEqual(cls[0].slice(0, 6), ['empty', 'vol-heat-up1', 'vol-heat-up2', 'vol-heat-up3', 'vol-bg0', 'empty'])
  assert.deepEqual(cls[1].slice(0, 6), ['empty', 'vol-heat-down1', 'vol-heat-down2', 'vol-heat-down3', 'vol-bg0', 'empty'])
  assert.deepEqual(cls[2].slice(0, 6), ['empty', 'vol-heat-flat1', 'vol-heat-flat2', 'vol-heat-flat3', 'vol-bg0', 'empty'])
  assert.deepEqual(cls[3].slice(0, 6), ['empty', 'vol-heat-flat1', 'vol-heat-flat2', 'vol-heat-flat3', 'vol-bg0', 'empty'])
  assert.match(heatRows(html)[0], /title="UP 9:45\u201310:00 ET: 1\.5x \(Elevated\)"/)
})

test('Ratio by time of day CSS: grid uses the visible bucket count and a NEWS column; tier colors light to dark', () => {
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  assert.match(css, /grid-template-columns: 60px 64px 54px repeat\(var\(--heat-cols, 26\), minmax\(0, 1fr\)\) 96px/)
  for (const c of ['up1 { background: #86efac', 'up2 { background: #22c55e', 'up3 { background: #15803d',
    'down1 { background: #fca5a5', 'down2 { background: #ef4444', 'down3 { background: #b91c1c',
    'flat1 { background: #cbd5e1', 'flat2 { background: #94a3b8', 'flat3 { background: #475569']) {
    assert.ok(css.includes('.vol-heat-' + c), c)
  }
})

function lateCurves(last: number): Map<string, CurvePoint[]> {
  const pts: CurvePoint[] = []
  for (let m = 570; m <= last; m += 5) pts.push({ m, cum: (m - 565) * 100, base: (m - 565) * 50 })
  return new Map(names.map(n => [n, pts]))
}

test('every visible 15-minute column is labeled in the morning and in the compact afternoon layout', () => {
  const morning = rowsAndCurves()
  const morningHtml = renderToStaticMarkup(<VolumeHeatmap rows={morning.rows} curves={morning.curves} displayTicker={displayTicker} onSelect={() => {}} />)
  assert.match(morningHtml, /class="vol-heat" /)
  const morningHead = morningHtml.slice(morningHtml.indexOf('vol-heat-head'), morningHtml.indexOf('vol-heat-row vol-heat-pick'))
  const morningBuckets = visibleHeatBuckets(645)
  assert.deepEqual([...morningHead.matchAll(/class="vol-heat-lbl-full">([^<]*)</g)].map(m => m[1]), morningBuckets.map(heatBucketLabel))
  assert.ok(morningBuckets.length <= 14)

  const late = rowsAndCurves()
  const lateHtml = renderToStaticMarkup(<VolumeHeatmap rows={late.rows} curves={lateCurves(15 * 60)} displayTicker={displayTicker} onSelect={() => {}} />)
  assert.match(lateHtml, /class="vol-heat vol-heat-compact"/)
  const lateBuckets = visibleHeatBuckets(15 * 60)
  assert.equal(lateBuckets.length, 25)
  const lateHead = lateHtml.slice(lateHtml.indexOf('vol-heat-head'), lateHtml.indexOf('vol-heat-row vol-heat-pick'))
  const full = [...lateHead.matchAll(/class="vol-heat-lbl-full">([^<]*)</g)].map(m => m[1])
  const short = [...lateHead.matchAll(/class="vol-heat-lbl-short">([^<]*)</g)].map(m => m[1])
  assert.deepEqual(full, lateBuckets.map(heatBucketLabel))
  assert.deepEqual(short, lateBuckets.map(heatBucketLabelShort))
  assert.equal(full[0], '9:30')
  assert.equal(full[full.length - 1], '15:30')
  assert.ok(full.includes('9:45') && full.includes('10:15') && full.includes('14:45'))
  assert.equal(short[1], ':45')
  assert.equal(short[2], '10:00')
  assert.equal(short[3], ':15')

  const closeHtml = renderToStaticMarkup(<VolumeHeatmap rows={late.rows} curves={lateCurves(15 * 60 + 20)} displayTicker={displayTicker} onSelect={() => {}} />)
  const closeBuckets = visibleHeatBuckets(15 * 60 + 20)
  assert.equal(closeBuckets.length, 26)
  const closeHead = closeHtml.slice(closeHtml.indexOf('vol-heat-head'), closeHtml.indexOf('vol-heat-row vol-heat-pick'))
  assert.deepEqual([...closeHead.matchAll(/class="vol-heat-lbl-full">([^<]*)</g)].map(m => m[1]), closeBuckets.map(heatBucketLabel))
  assert.equal(closeBuckets[closeBuckets.length - 1], 15 * 60 + 45)
})

test('heatmap header labels: h:mm for every slice; compact CSS centers them and narrow compact uses short marks', () => {
  assert.equal(heatBucketLabel(9 * 60 + 30), '9:30')
  assert.equal(heatBucketLabel(9 * 60 + 45), '9:45')
  assert.equal(heatBucketLabel(10 * 60), '10:00')
  assert.equal(heatBucketLabel(15 * 60 + 45), '15:45')
  assert.equal(heatBucketLabelShort(9 * 60 + 30), '9:30')
  assert.equal(heatBucketLabelShort(9 * 60 + 45), ':45')
  assert.equal(heatBucketLabelShort(10 * 60), '10:00')
  assert.equal(heatBucketLabelShort(10 * 60 + 15), ':15')
  assert.equal(heatBucketLabelShort(10 * 60 + 30), ':30')
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  assert.match(css, /\.vol-heat-head \.vol-heat-lbl \{ display: flex; justify-content: center;/)
  assert.match(css, /\.vol-heat-compact \.vol-heat-head \.vol-heat-lbl \{ height: 1\.9rem; align-items: flex-end; font-size: 0\.5625rem;/)
  assert.match(css, /transform: rotate\(-58deg\)/)
  assert.match(css, /@container \(max-width: 700px\)/)
  assert.match(css, /\.vol-heat-compact \.vol-heat-lbl-full \{ display: none; \}/)
  assert.doesNotMatch(css, /vol-heat-lbl-end/)
})
