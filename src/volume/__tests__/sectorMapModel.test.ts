import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { NewsArticle } from '../../djStory'
import { emptyFeed, type FeedState, type VolumeAlert } from '../volumeModel'
import {
  buildSectorMap,
  isHighVolBar,
  parseMarketCap,
  returnBucket,
  toMetaRecord,
  volBarPercent,
  type SecurityMetaRecord,
} from '../sectorMap/sectorMapModel'

const NOW_RTH = Date.parse('2026-12-18T16:30:00Z') // 11:30 AM ET (regular trading hours)

function makeAlert(over: Partial<VolumeAlert> & { ticker: string }): VolumeAlert {
  return {
    alertId: 'a-' + over.ticker,
    alertKind: 'cumVolume',
    eventType: 'update',
    onWatchlist: true,
    detectedAt: '2026-12-18T16:29:00Z',
    minuteEt: 689,
    cumVol: 1_000_000,
    baseCumVol: 500_000,
    cumRatio: 1.5,
    price: 100,
    pctChange: 1.0,
    firstCrossedAt12: null,
    firstCrossedAt2: null,
    firstCrossedAt5: null,
    newsPrior120m: false,
    newsHeadline: null,
    newsAt: null,
    volMult: null,
    moveMult: null,
    ret5ExcessPct: null,
    ret5RawPct: null,
    vol5: null,
    baseVol5: null,
    strict10: null,
    optFlag: null,
    optDtdRatio: null,
    optContractsDtd: null,
    ...over,
  }
}

function makeFeed(alerts: VolumeAlert[]): { state: FeedState; phase: 'live' } {
  const state = emptyFeed()
  state.loaded = true
  state.sessionDate = '2026-12-18'
  state.status = {
    sessionDate: '2026-12-18',
    asOf: '2026-12-18T16:29:00Z',
    session: 'open',
    universeCount: 500,
    medianRatio: 1.0,
    countAtOrAbove: null,
    baselineDays: 20,
    baselineMethod: 'median',
    thresholdFloor: 1.2,
  }
  for (const a of alerts) state.latest.set(a.ticker, a)
  return { state, phase: 'live' }
}

function makeArticle(over: Partial<NewsArticle> & { id: number; ticker: string; headline: string }): NewsArticle {
  return {
    summary: '',
    article: '',
    publishedDate: '2026-12-18T16:00:00Z',
    source: 'Dow Jones',
    url: '',
    importance: '2',
    category: '',
    ...over,
  }
}

function makeMetaMap(items: { ticker: string; companyName: string; sector: string; marketCap: string }[]) {
  const m = new Map<string, SecurityMetaRecord>()
  for (const item of items) {
    const rec = toMetaRecord(item)
    if (rec) m.set(rec.ticker, rec)
  }
  return m
}

test('groups stocks by GICS sector with Other fallback and cap-weighted vs equal-weighted sector returns', () => {
  const feed = makeFeed([
    makeAlert({ ticker: 'AAPL US', pctChange: 2.0, cumRatio: 1.2 }),
    makeAlert({ ticker: 'INTC US', pctChange: -1.0, cumRatio: 1.5 }),
    makeAlert({ ticker: 'MYST US', pctChange: 4.0, cumRatio: 1.1 }),
    makeAlert({ ticker: 'MYST2 US', pctChange: 2.0, cumRatio: 1.0 }),
  ])
  const meta = makeMetaMap([
    { ticker: 'AAPL US', companyName: 'Apple Inc.', sector: 'Technology', marketCap: '3000000000000' },
    { ticker: 'INTC US', companyName: 'Intel Corp.', sector: 'Technology', marketCap: '1000000000000' },
  ])

  const groups = buildSectorMap({
    universe: 'watchlist',
    areaMode: 'mcap',
    spotlight: 'all',
    watching: ['AAPL US', 'INTC US', 'MYST US', 'MYST2 US'],
    volumeFeed: feed,
    interestFeed: [],
    metaByTicker: meta,
    nowMs: NOW_RTH,
  })

  assert.deepEqual(groups.map(g => g.sector), ['Technology', 'Other'])
  const tech = groups[0]
  assert.equal(tech.count, 2)
  assert.equal(tech.weightedByMcap, true)
  // (2.0 * 3T + -1.0 * 1T) / 4T = 1.25%
  assert.ok(Math.abs((tech.sectorPctChange ?? 0) - 1.25) < 1e-9)
  assert.equal(tech.tiles[0].displayTicker, 'AAPL')
  assert.equal(tech.tiles[1].displayTicker, 'INTC')
  assert.ok(tech.tiles[0].areaSharePct > tech.tiles[1].areaSharePct)

  const other = groups[1]
  assert.equal(other.count, 2)
  assert.equal(other.weightedByMcap, false)
  // Equal-weighted: (4.0 + 2.0) / 2 = 3.0%
  assert.ok(Math.abs((other.sectorPctChange ?? 0) - 3.0) < 1e-9)
})

test('areaMode switches tile weights between Market Cap and Relative Volume', () => {
  const feed = makeFeed([
    makeAlert({ ticker: 'AAPL US', cumRatio: 0.8 }),
    makeAlert({ ticker: 'INTC US', cumRatio: 3.6 }),
  ])
  const meta = makeMetaMap([
    { ticker: 'AAPL US', companyName: 'Apple', sector: 'Technology', marketCap: '3000000000000' },
    { ticker: 'INTC US', companyName: 'Intel', sector: 'Technology', marketCap: '100000000000' },
  ])

  const byMcap = buildSectorMap({
    universe: 'watchlist', areaMode: 'mcap', spotlight: 'all',
    watching: ['AAPL US', 'INTC US'], volumeFeed: feed, interestFeed: [], metaByTicker: meta, nowMs: NOW_RTH,
  })
  assert.equal(byMcap[0].tiles[0].displayTicker, 'AAPL')

  const byRvol = buildSectorMap({
    universe: 'watchlist', areaMode: 'rvol', spotlight: 'all',
    watching: ['AAPL US', 'INTC US'], volumeFeed: feed, interestFeed: [], metaByTicker: meta, nowMs: NOW_RTH,
  })
  assert.equal(byRvol[0].tiles[0].displayTicker, 'INTC')
  assert.ok(byRvol[0].tiles[0].areaSharePct > 75)
})

test('detects Unexplained Volume (>= 2.0x, no High/Med news, !newsPrior120m) and prioritizes badges', () => {
  const feed = makeFeed([
    // Unexplained: 2.5x, no news
    makeAlert({ ticker: 'ORCL US', cumRatio: 2.5, newsPrior120m: false }),
    // Not unexplained: 2.8x, but newsPrior120m is true
    makeAlert({ ticker: 'CRWV US', cumRatio: 2.8, newsPrior120m: true }),
    // High news overrides unexplained
    makeAlert({ ticker: 'NVDA US', cumRatio: 3.2, newsPrior120m: false }),
    // Medium news only
    makeAlert({ ticker: 'MCD US', cumRatio: 1.4, newsPrior120m: false }),
    // Low news only + 2.2x => still unexplained!
    makeAlert({ ticker: 'CMG US', cumRatio: 2.2, newsPrior120m: false }),
  ])
  const news: NewsArticle[] = [
    makeArticle({ id: 1, ticker: 'NVDA US', headline: 'NVIDIA announces new chip', importance: '2' }),
    makeArticle({ id: 2, ticker: 'MCD US', headline: 'McDonalds menu update', importance: '5' }),
    makeArticle({ id: 3, ticker: 'CMG US', headline: 'Chipotle routine filing', importance: '8' }),
  ]

  const groups = buildSectorMap({
    universe: 'watchlist', areaMode: 'rvol', spotlight: 'all',
    watching: ['ORCL US', 'CRWV US', 'NVDA US', 'MCD US', 'CMG US'],
    volumeFeed: feed, interestFeed: news, metaByTicker: new Map(), nowMs: NOW_RTH,
  })
  const byTk = new Map(groups[0].tiles.map(t => [t.displayTicker, t]))

  assert.equal(byTk.get('ORCL')?.unexplainedVol, true)
  assert.equal(byTk.get('ORCL')?.badge, 'unexplained')
  assert.equal(byTk.get('CRWV')?.unexplainedVol, false)
  assert.equal(byTk.get('CRWV')?.badge, null)
  assert.equal(byTk.get('NVDA')?.unexplainedVol, false)
  assert.equal(byTk.get('NVDA')?.badge, 'high')
  assert.equal(byTk.get('MCD')?.badge, 'medium')
  assert.equal(byTk.get('CMG')?.unexplainedVol, true)
  assert.equal(byTk.get('CMG')?.badge, 'unexplained')
})

test('spotlight filters dim non-matching tiles and keep matching tiles bright', () => {
  const feed = makeFeed([
    makeAlert({ ticker: 'ORCL US', cumRatio: 2.6, pctChange: 0.5, newsPrior120m: false }),
    makeAlert({ ticker: 'NVDA US', cumRatio: 1.4, pctChange: 3.1, newsPrior120m: true }),
    makeAlert({ ticker: 'INTC US', cumRatio: 1.1, pctChange: -2.4, newsPrior120m: false }),
    makeAlert({ ticker: 'MCD US', cumRatio: 0.9, pctChange: 0.2, newsPrior120m: false }),
  ])
  const news: NewsArticle[] = [
    makeArticle({ id: 10, ticker: 'NVDA US', headline: 'NVDA beats estimates', importance: '1' }),
  ]
  const base = {
    universe: 'watchlist' as const,
    areaMode: 'rvol' as const,
    watching: ['ORCL US', 'NVDA US', 'INTC US', 'MCD US'],
    volumeFeed: feed,
    interestFeed: news,
    metaByTicker: new Map<string, SecurityMetaRecord>(),
    nowMs: NOW_RTH,
  }

  const bright = (spotlight: 'all' | 'high_news' | 'unexplained_vol' | 'movers') =>
    buildSectorMap({ ...base, spotlight })[0].tiles.filter(t => !t.dimmed).map(t => t.displayTicker).sort()

  assert.deepEqual(bright('all'), ['INTC', 'MCD', 'NVDA', 'ORCL'])
  assert.deepEqual(bright('high_news'), ['NVDA'])
  assert.deepEqual(bright('unexplained_vol'), ['ORCL'])
  assert.deepEqual(bright('movers'), ['INTC', 'NVDA'])
})

test('universe toggles between Watchlist and Market (full volume feed)', () => {
  const feed = makeFeed([
    makeAlert({ ticker: 'ORCL US', cumRatio: 1.5 }),
    makeAlert({ ticker: 'TSLA US', cumRatio: 2.9 }),
    makeAlert({ ticker: 'META US', cumRatio: 1.8 }),
  ])
  const wl = buildSectorMap({
    universe: 'watchlist', areaMode: 'rvol', spotlight: 'all',
    watching: ['ORCL US'], volumeFeed: feed, interestFeed: [], metaByTicker: new Map(), nowMs: NOW_RTH,
  })
  assert.deepEqual(wl[0].tiles.map(t => t.displayTicker), ['ORCL'])

  const mkt = buildSectorMap({
    universe: 'market', areaMode: 'rvol', spotlight: 'all',
    watching: ['ORCL US'], volumeFeed: feed, interestFeed: [], metaByTicker: new Map(), nowMs: NOW_RTH,
  })
  assert.deepEqual(mkt[0].tiles.map(t => t.displayTicker).sort(), ['META', 'ORCL', 'TSLA'])
})

test('missing metadata falls back cleanly so every tile renders with valid area and formatting helpers work', () => {
  const feed = makeFeed([makeAlert({ ticker: 'PLAY US', cumRatio: null, pctChange: null, price: null })])
  const groups = buildSectorMap({
    universe: 'watchlist', areaMode: 'mcap', spotlight: 'all',
    watching: ['PLAY US'], volumeFeed: feed, interestFeed: [], metaByTicker: new Map(), nowMs: NOW_RTH,
  })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].sector, 'Other')
  assert.equal(groups[0].sectorPctChange, null)
  const tile = groups[0].tiles[0]
  assert.ok(tile.areaWeight > 0)
  assert.equal(tile.areaSharePct, 100)
  assert.equal(returnBucket(null), 'ret-none')
  assert.equal(returnBucket(-3.5), 'ret-dn3')
  assert.equal(returnBucket(2.1), 'ret-up2')
  assert.equal(volBarPercent(null), 0)
  assert.equal(volBarPercent(2.0), 50)
  assert.equal(volBarPercent(5.0), 100)
  assert.equal(isHighVolBar(2.4), false)
  assert.equal(isHighVolBar(2.5), true)
  assert.equal(parseMarketCap('1250000000'), 1_250_000_000)
  assert.equal(parseMarketCap(''), null)
})
