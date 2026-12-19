import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consensusSummary, estimateRows, formatCalendarDate, formatEps, formatMarketCap, formatPrice, formatRevenue, priceTargetSummary, quoteCurrency, ratingChangeSummary } from '../securityCard'

test('calendar dates keep their day whatever the browser time zone', () => {
  assert.equal(formatCalendarDate('2026-10-30T00:00:00.000Z'), 'Oct 30, 2026')
  assert.equal(formatCalendarDate('2027-01-26T00:00:00.000Z'), 'Jan 26, 2027')
  assert.equal(formatCalendarDate('2020-02-13T00:00:00.000Z'), 'Feb 13, 2020')
  assert.equal(formatCalendarDate(''), null)
  assert.equal(formatCalendarDate('nonsense'), null)
})

test('prices and market cap follow the quote currency', () => {
  assert.equal(formatPrice('190.5625', 'USD'), '$190.56')
  assert.equal(formatPrice('13652', 'GBp'), '13,652.00p')
  assert.equal(formatMarketCap('54329745408', 'USD'), '$54.3B')
  assert.equal(formatMarketCap('28835903488', 'GBp'), '£28.8B')
  assert.equal(formatMarketCap('', 'USD'), null)
})

test('a missing currency means dollars for US listings only', () => {
  const cap = (ticker: string, priceCurrency: string | null) =>
    formatMarketCap('54329745408', quoteCurrency({ ticker, priceCurrency }))
  assert.equal(cap('GD US', null), '$54.3B')
  assert.equal(cap('GD US', ''), '$54.3B')
  assert.equal(cap('GD', null), '$54.3B')
  assert.equal(cap('BA LN', 'GBp'), '£54.3B')
  assert.equal(cap('AZN LN', null), '54.3B')
})

test('EPS keeps its sign and zero; revenue drops zero', () => {
  assert.equal(formatEps('-0.7723', 'USD'), '-$0.77')
  assert.equal(formatEps('0.0000', 'USD'), '$0.00')
  assert.equal(formatEps('-0.001', 'USD'), '$0.00')
  assert.equal(formatEps('0.8373', 'GBp'), '£0.84')
  assert.equal(formatEps('', 'USD'), null)
  assert.equal(formatRevenue('25518220680', 'USD'), '$25.5B')
  assert.equal(formatRevenue('420000000', 'USD'), '$420M')
  assert.equal(formatRevenue('0', 'USD'), null)
  assert.equal(formatRevenue('-5', 'USD'), null)
})

test('estimate rows name only the periods that have a value', () => {
  assert.deepEqual(estimateRows({
    ticker: 'BA US', country: 'United States', financialCurrency: null, epsEstimateCurrentQ: '-0.7723', epsEstimateNextQ: '0.00', epsEstimateFullYear: '-2.0494', epsEstimateAnalysts: '18',
    revenueEstimateCurrentQ: '25518220680', revenueEstimateNextQ: '0', revenueEstimateFullYear: '97800878280',
  }), [
    { label: 'EPS Est (Cur Q / Next Q):', value: '-$0.77 / $0.00', note: '18 analysts' },
    { label: 'EPS Est (Full Year):', value: '-$2.05', note: '' },
    { label: 'Rev Est (Cur Q):', value: '$25.5B', note: '' },
    { label: 'Rev Est (Full Year):', value: '$97.8B', note: '' },
  ])
})

test('estimates carry the reporting currency, not the trading one', () => {
  const values = (s: Parameters<typeof estimateRows>[0]) => estimateRows(s).map(r => r.value)
  const tsm = { ticker: 'TSM US', priceCurrency: 'USD', country: 'Taiwan', epsEstimateCurrentQ: '5.1641', revenueEstimateCurrentQ: '1710372945580' }
  assert.deepEqual(values({ ...tsm, financialCurrency: 'TWD', epsEstimateCurrency: 'USD' }), ['$5.16', 'NT$1.7T'])
  assert.deepEqual(values({ ...tsm, financialCurrency: null }), [])
  assert.deepEqual(values({ ...tsm, country: null }), [])

  const vod = { ticker: 'VOD LN', priceCurrency: 'GBp', country: 'United Kingdom', epsEstimateFullYear: '0.0636', revenueEstimateFullYear: '45097285480' }
  assert.deepEqual(values({ ...vod, financialCurrency: 'EUR' }), ['€0.06', '€45.1B'])
  assert.deepEqual(values({ ...vod, financialCurrency: null }), [])
  assert.deepEqual(values({ ...vod, country: 'United States' }), [])
})

test('reporting currency symbols', () => {
  const shown = (c: string) => formatRevenue('25500000000', c)
  assert.deepEqual(['EUR', 'GBP', 'GBp', 'JPY', 'CNY', 'RMB', 'HKD', 'CAD', 'AUD', 'KRW', 'INR'].map(shown),
    ['€25.5B', '£25.5B', '£25.5B', '¥25.5B', 'CN¥25.5B', 'CN¥25.5B', 'HK$25.5B', 'CA$25.5B', 'A$25.5B', '₩25.5B', '₹25.5B'])
  assert.deepEqual(['CHF', 'DKK', 'SEK', 'NOK', 'BRL'].map(shown),
    ['CHF 25.5B', 'DKK 25.5B', 'SEK 25.5B', 'NOK 25.5B', 'BRL 25.5B'])
  assert.equal(formatEps('-4.9', 'DKK'), '-DKK 4.90')
})

test('no estimates, no rows', () => {
  assert.deepEqual(estimateRows({ ticker: 'BA US', country: 'United States' }), [])
  assert.deepEqual(estimateRows({
    ticker: 'BA US', country: 'United States', epsEstimateCurrentQ: '', epsEstimateNextQ: null, epsEstimateAnalysts: '3',
    revenueEstimateCurrentQ: '0', revenueEstimateNextQ: '0', revenueEstimateFullYear: '0',
  }), [])
})

test('consensus label and counts', () => {
  assert.deepEqual(consensusSummary({ consensusStrongBuy: '2', consensusBuy: '3', consensusHold: '13', consensusSell: '0', consensusStrongSell: '0' }),
    { label: 'Hold', detail: '5 buy · 13 hold · 0 sell' })
  assert.equal(consensusSummary({ consensusStrongBuy: '5', consensusBuy: '20', consensusHold: '3' })?.label, 'Buy')
  assert.equal(consensusSummary({}), null)
})

test('price target hides when missing and copes without a range', () => {
  assert.deepEqual(priceTargetSummary({ priceTargetMean: '190.5625', priceTargetLow: '165', priceTargetHigh: '261', priceTargetAnalysts: '16', priceCurrency: 'USD' }),
    { mean: '$190.56', detail: '$165.00 – $261.00 · 16 analysts' })
  assert.deepEqual(priceTargetSummary({ priceTargetMean: '5', priceTargetAnalysts: '1', priceCurrency: 'USD' }), { mean: '$5.00', detail: '1 analyst' })
  assert.equal(priceTargetSummary({ priceTargetMean: '' }), null)
})

test('rating change: downgrade, new coverage, unchanged target, none', () => {
  const base = { lastRatingDate: '2026-10-30T00:00:00.000Z', lastRatingFirm: 'BMO Capital', priceCurrency: 'USD' }
  assert.deepEqual(ratingChangeSummary({ ...base, lastRatingAction: 'down', lastRatingFrom: 'Outperform', lastRatingTo: 'Market Perform', lastRatingTarget: '181', lastRatingPriorTarget: '213' }),
    { headline: 'Downgrade, Oct 30, 2026', detail: 'BMO Capital · Outperform → Market Perform · target $213.00 → $181.00' })
  assert.equal(ratingChangeSummary({ ...base, lastRatingAction: 'init', lastRatingTo: 'Neutral', lastRatingTarget: '190' })?.detail, 'BMO Capital · Neutral · target $190.00')
  assert.match(ratingChangeSummary({ ...base, lastRatingAction: 'up', lastRatingTarget: '205', lastRatingPriorTarget: '205' })!.detail, /target \$205\.00$/)
  assert.equal(ratingChangeSummary({}), null)
})
