import test from 'node:test'
import assert from 'node:assert/strict'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades.ts'
import type { VolumeFeed } from '../useVolumeFeed.ts'
import { emptyFeed } from '../volumeModel.ts'
import { hasBlocksForDay, laneMetrics } from '../timeline/metricsModel.ts'

const mkBlock = (ts: string): BlockTrade => ({
  id: 'b1',
  ticker: 'CSCO US',
  timestamp: ts,
  price: 60,
  size: 75000,
  dollarVol: 4_500_000,
  side: 'buy',
  venue: 'dark',
  session: 'pre',
} as any)

test('hasBlocksForDay matches blocks from today ET and ignores prior-day blocks', () => {
  const preMarketMon = Date.parse('2026-12-21T13:55:00Z') // 8:55 AM ET Monday
  assert.equal(hasBlocksForDay([], preMarketMon), false)
  assert.equal(hasBlocksForDay([mkBlock('2026-12-18T20:55:00Z')], preMarketMon), false)
  assert.equal(hasBlocksForDay([mkBlock('2026-12-21T13:34:00Z')], preMarketMon), true)
})

test('laneMetrics hides prior-day volume pill during pre-market once hidePrevVol is true, and restores it during live RTH', () => {
  const state = emptyFeed()
  state.sessionDate = '2026-12-18'
  state.latest.set('CSCO US', {
    ticker: 'CSCO US',
    cumRatio: 1.6,
    cumVol: 18_000_000,
    baseCumVol: 11_250_000,
    price: 60.5,
    pctChange: 1.2,
    detectedAt: '2026-12-18T21:00:00Z',
  } as any)
  const feed: VolumeFeed = {
    enabled: true,
    phase: 'premarket',
    state,
    watch: new Set(['CSCO US']),
    stale: false,
    retry: () => {},
  } as any
  const preMarketMon = Date.parse('2026-12-21T13:55:00Z') // 8:55 AM ET Monday

  const beforeBlocks = laneMetrics(feed, 'CSCO US', preMarketMon, { hidePrevVol: false })
  assert.equal(beforeBlocks?.vol, '1.6x')
  assert.equal(beforeBlocks?.volDim, true)

  const afterBlocks = laneMetrics(feed, 'CSCO US', preMarketMon, { hidePrevVol: true })
  assert.equal(afterBlocks, null)

  // Once RTH is live on today's session, live volume shows even with hidePrevVol: true
  state.sessionDate = '2026-12-21'
  state.latest.get('CSCO US')!.detectedAt = '2026-12-21T14:44:00Z'
  const liveFeed: VolumeFeed = { ...feed, phase: 'live' }
  const rthMon = Date.parse('2026-12-21T14:45:00Z') // 9:45 AM ET Monday
  const duringRth = laneMetrics(liveFeed, 'CSCO US', rthMon, { hidePrevVol: true })
  assert.equal(duringRth?.vol, '1.6x')
  assert.equal(duringRth?.volDim, false)
})
