
// Volume page: Ratio by time of day shows TICKER, RATIO, CHG (as the top rows), the 15-minute slices up to 30 minutes
// ahead, and NEWS on the right; spike cells are green / red by the stock's day change, lighter for smaller spikes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { VolumeHeatmap } from '../volumeParts'
import { buildRow, emptyFeed, spikesByTicker, visibleHeatBuckets, type CurvePoint, type FeedState, type VolRow, type VolumeAlert } from '../volumeModel'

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
  const labels = [...head.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map(m => m[1])
  assert.deepEqual(labels.slice(0, 3), ['Ticker', 'Ratio', 'Chg'])
  assert.equal(labels[labels.length - 1], 'News')
  const buckets = visibleHeatBuckets(645)
  assert.equal(labels.length, 3 + buckets.length + 1)
  assert.equal(buckets[0], 9 * 60 + 30)
  assert.equal(buckets[buckets.length - 1], 11 * 60 + 15)
  assert.ok(html.includes('--heat-cols:' + buckets.length), html.slice(0, 200))
  const timeLabels = labels.slice(3, -1)
  assert.equal(timeLabels[0], '9:30')
  assert.ok(timeLabels.includes('10:00') && timeLabels.includes('11:00'), 'hour marks labeled')
  assert.equal(timeLabels[timeLabels.length - 1], '11:15', 'last visible slice labeled')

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
