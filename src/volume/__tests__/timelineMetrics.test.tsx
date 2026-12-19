// Watchlist Timeline: live volume and day change beside each ticker, in both Timeline views.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import type { NewsArticle } from '../../djStory'
import WatchlistTimeline from '../../WatchlistTimeline'
import { contrast, HM3, over } from '../heatmap3/palette'
import { feedKey, laneMetrics } from '../timeline/metricsModel'
import type { VolumeFeed } from '../useVolumeFeed'
import { applyBatch, emptyFeed, type Phase, type VolumeAlert, type VolumeBatch } from '../volumeModel'

const D = '2026-12-17'
const NOW = Date.parse(`${D}T15:40:00Z`) // 10:40 ET
const iso = (secAgo: number) => new Date(NOW - secAgo * 1000).toISOString()

const alert = (ticker: string, o: Partial<VolumeAlert> = {}): VolumeAlert => ({
  alertId: `${ticker}-${o.detectedAt ?? ''}`, alertKind: 'cumVolume', eventType: 'update', ticker, onWatchlist: true, detectedAt: iso(60), minuteEt: 639,
  cumVol: 12_345_678, baseCumVol: 3_858_024, cumRatio: 3.2, price: 180.4, pctChange: 2.4, ...o,
}) as VolumeAlert
const batch = (secAgo: number, alerts: VolumeAlert[]): VolumeBatch =>
  ({ status: { sessionDate: D, asOf: iso(secAgo), session: 'open', universeCount: null }, alerts }) as unknown as VolumeBatch
function feedOf(alerts: VolumeAlert[], o: { phase?: Phase; enabled?: boolean } = {}): VolumeFeed {
  const state = emptyFeed()
  state.loaded = true
  applyBatch(state, batch(60, alerts), NOW)
  return {
    enabled: o.enabled ?? true, version: 1, state, watch: new Set(['NVDA US', 'AMD US']), phase: o.phase ?? 'live',
    flaggedWatchCount: 0, titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

const news = (id: number, ticker: string, headline: string) =>
  ({ id, ticker, headline, importance: '2', publishedDate: iso(600), source: 'Dow Jones', summary: '', article: '', url: '', category: '' }) as unknown as NewsArticle
const BLOCKS = [{
  tradeId: '1', ticker: 'NVDA US', timestamp: iso(500), size: 120_000, price: 180.4, notional: 21_648_000, exchange: 4, isDarkPool: true, conditions: [],
  pctAdv: 0.06, source: 'massive-rest', session: 'rth', side: 'buy', sideMethod: 'nbbo', correction: null,
} as BlockTrade]
const VIEWS: [string, BlockTrade[] | null][] = [['with blocks', BLOCKS], ['news only', null]]

function render(blocks: BlockTrade[] | null, volumeFeed?: VolumeFeed, feed = [news(1, 'NVDA US', 'Nvidia wins order'), news(2, 'AMD US', 'AMD chip launch')]) {
  ;(globalThis as any).localStorage = { getItem: () => null, setItem() {} }
  try {
    return renderToStaticMarkup(createElement(WatchlistTimeline, {
      feed, blocks, volumeFeed, nowMs: NOW, watching: ['NVDA US', 'AMD US'], displayTicker: (t: string) => t.replace(/ US$/, ''), renderStory: () => null,
    }))
  } finally { delete (globalThis as any).localStorage }
}
/** The ticker cell of a lane, up to the track. */
const cell = (html: string, tk: string) => {
  const c = html.match(/<div class="viz-tk">.*?<\/div>/gs)!.find(x => new RegExp(`>${tk}<`).test(x))
  assert.ok(c, `no lane for ${tk}`)
  return c
}
const shown = (c: string) => [...c.matchAll(/<span class="(viz-(?:vol|pct)[^"]*)">([^<]*)</g)].map(m => [m[1], m[2]])

for (const [name, blocks] of VIEWS) {
  test(`${name}: volume and signed day change beside the ticker, with the direction's class`, () => {
    const html = render(blocks, feedOf([alert('NVDA US'), alert('AMD US', { cumRatio: 0.8, pctChange: -1.1 })]))
    assert.match(html, /<div class="viz-lanes has-metrics">/)
    assert.deepEqual(shown(cell(html, 'NVDA')), [['viz-vol vol-t2', '3.2x'], ['viz-pct viz-up', '+2.4%']])
    assert.deepEqual(shown(cell(html, 'AMD')), [['viz-vol vol-t0', '0.8x'], ['viz-pct viz-down', '−1.1%']])
    const title = cell(html, 'NVDA').match(/class="viz-metrics"[^>]* title="([^"]*)"/)![1]
    for (const t of ['Volume 3.2x normal', '12,345,678 shares (normal by then: 3,858,024)', 'Price $180.40.', 'Day change +2.4%.']) assert.ok(title.includes(t), `${t} in ${title}`)
  })

  test(`${name}: a ticker without a row, a feed that is off and no feed at all show the ticker alone`, () => {
    const html = render(blocks, feedOf([alert('NVDA US')]))
    const off = render(blocks, feedOf([alert('NVDA US')], { enabled: false }))
    for (const c of [cell(html, 'AMD'), cell(off, 'NVDA')]) {
      assert.ok(!/viz-metrics|N\/A|–|NaN/.test(c), c)
      assert.equal(c.replace(/<[^>]+>/g, ''), c.includes('NVDA') ? 'NVDA' : 'AMD')
    }
    assert.equal(off, render(blocks), 'off: the same page as without the prop')
    assert.ok(!off.includes('has-metrics'))
  })

  test(`${name}: a new batch updates the numbers`, () => {
    const vf = feedOf([alert('NVDA US')])
    assert.deepEqual(shown(cell(render(blocks, vf), 'NVDA')).map(s => s[1]), ['3.2x', '+2.4%'])
    // As the hook does: the same state object, changed in place, under a new version.
    applyBatch(vf.state, batch(5, [alert('NVDA US', { detectedAt: iso(5), cumRatio: 4.7, pctChange: -0.6 })]), NOW)
    assert.deepEqual(shown(cell(render(blocks, { ...vf, version: 2 }), 'NVDA')), [['viz-vol vol-t2', '4.7x'], ['viz-pct viz-down', '−0.6%']])
  })

  test(`${name}: "NVDA" and "NVDA US" match each other`, () => {
    for (const [lane, row] of [['NVDA', 'NVDA US'], ['NVDA US', 'NVDA'], ['NVDA', 'NVDA'], ['NVDA US', 'NVDA US']]) {
      const html = render(blocks && [{ ...blocks[0], ticker: lane }], feedOf([alert(row)]), [news(1, lane, 'Nvidia wins order')])
      assert.deepEqual(shown(cell(html, 'NVDA')).map(s => s[1]), ['3.2x', '+2.4%'], `${lane} / ${row}`)
    }
  })
}

test('feedKey: share classes match, other exchanges do not', () => {
  const { state } = feedOf([alert('BRK.B US'), alert('SAP US')])
  assert.equal(feedKey(state, 'BRK/B US'), 'BRK.B US')
  assert.equal(feedKey(state, 'brk/b'), 'BRK.B US')
  assert.equal(feedKey(state, 'SAP GR'), null)
})

test('no usable ratio: shares traded; never "0x", "0.0x" or NaN', () => {
  const m = (o: Partial<VolumeAlert>, phase?: Phase) => laneMetrics(feedOf([alert('NVDA US', o)], { phase }), 'NVDA US', NOW)
  for (const cumRatio of [null, 0, NaN]) {
    assert.deepEqual([m({ cumRatio })?.vol, m({ cumRatio })?.pct], ['12.3M', null], `${cumRatio}: no day change without a ratio, as in the Heatmap`)
    assert.equal(m({ cumRatio, cumVol: null }), null)
    assert.equal(m({ cumRatio, cumVol: 0 }), null)
  }
  assert.equal(m({ cumRatio: 0.02 })?.vol, '<0.1x')
  assert.equal(m({}, 'warmup')?.vol, '12.3M', 'no ratio before 9:45')
  assert.deepEqual([m({ pctChange: 0 })?.pct, m({ pctChange: 0 })?.dir], ['0.0%', 'flat'])
})

test('delayed or previous-session volume is muted; yesterday\'s day change is never shown', () => {
  assert.equal(laneMetrics(feedOf([alert('NVDA US')]), 'NVDA US', NOW)!.volDim, false)
  assert.equal(laneMetrics(feedOf([alert('NVDA US')], { phase: 'stale' }), 'NVDA US', NOW)!.volDim, true)
  const next = laneMetrics(feedOf([alert('NVDA US')], { phase: 'premarket' }), 'NVDA US', NOW + 22 * 3_600_000)!
  assert.deepEqual([next.vol, next.volDim, next.pct], ['3.2x', true, null])
  assert.match(next.title, /^Prev close \(Dec 17 close\): volume 3\.2x normal\./)
})

test('colours: the Heatmap palette, readable on the card in both themes; header and lanes share the wider column', () => {
  const css = readFileSync(new URL('../../watchlistViz.css', import.meta.url), 'utf8')
  for (const [theme, rule] of [['dark', /^\.viz-lanes \{ (--viz-up[^}]*)\}/m], ['light', /^:root\.light \.viz-lanes \{ ([^}]*)\}/m], ['light', /:root:not\(\.dark\) \.viz-lanes \{ ([^}]*)\}/]] as const) {
    const c = HM3[theme]
    assert.equal(css.match(rule)![1].trim(), `--viz-up: ${c.up}; --viz-down: ${c.down};`)
    const selected = over('#6366f1', theme === 'dark' ? 0.12 : 0.08, c.card)
    for (const bg of [c.card, selected]) for (const fg of [c.up, c.down]) assert.ok(contrast(fg, bg) >= 4.5, `${fg} on ${bg}: ${contrast(fg, bg)}`)
  }
  assert.match(css, /\.viz-lanes\.has-metrics \.viz-lane \{ grid-template-columns: 220px /)
})
