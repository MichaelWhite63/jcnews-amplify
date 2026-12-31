/** Split-order detection: qualifying clusters, filters, retail / block exclusion, FRAF-like burst. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import {
  DEFAULT_SPLIT_PARAMS, detectSplitClusters, isRetailPrint, isSplitCandidate, type SplitPrint,
} from '../blocks/splitDetect'

const D = '2026-12-30'
const ms = (h: number, m: number, s = 0) => etToUtcMs(D, h * 60 + m) + s * 1000
const print = (i: number, t: number, size: number, price = 10, extra: Partial<SplitPrint> = {}): SplitPrint => ({
  tradeId: `p${i}`, sip: String(BigInt(t) * 1_000_000n), ms: t, size, price, exchange: 12, dark: false, ...extra,
})

function burst(n: number, size: number, start: number, stepMs: number, extra: Partial<SplitPrint> = {}): SplitPrint[] {
  return Array.from({ length: n }, (_, i) => print(i + 1, start + i * stepMs, size, 10, extra))
}

test('retail: TRF + exchange 4 + sub-penny; a penny TRF print is not retail', () => {
  assert.equal(isRetailPrint({ exchange: 4, trf_id: 202, price: 10.001 }), true)
  assert.equal(isRetailPrint({ exchange: 4, trf_id: 202, price: 10.00 }), false)
  assert.equal(isRetailPrint({ exchange: 12, trf_id: 202, price: 10.001 }), false)
  assert.equal(isRetailPrint({ exchange: 4, price: 10.001 }), false)
  assert.equal(isSplitCandidate({ size: 100, price: 10.001, exchange: 4, trf_id: 202 }), false)
  assert.equal(isSplitCandidate({ size: 100, price: 10, exchange: 12 }), true)
})

test('qualifying cluster: 20+ uniform 100-share prints totaling the share floor', () => {
  // 250 × 100 = 25,000, spanning several overlapping 2-minute windows
  const prints = burst(250, 100, ms(14, 49), 400)
  const c = detectSplitClusters(prints, D, 'FRAF US')
  assert.equal(c.length, 1)
  assert.equal(c[0].printCount, 250)
  assert.equal(c[0].size, 25_000)
  assert.equal(c[0].commonSize, 100)
  assert.equal(c[0].commonPct, 100)
})

test('too few prints: 19 × 500 = 9,500 never qualifies even inside the window', () => {
  const prints = burst(19, 500, ms(14, 49), 1000)
  assert.equal(detectSplitClusters(prints, D, 'FRAF US', { ...DEFAULT_SPLIT_PARAMS, minTotalShares: 1 }).length, 0)
})

test('non-uniform sizes: most common size under 50% of prints is rejected', () => {
  const start = ms(14, 49)
  const prints = [
    ...burst(40, 100, start, 500),
    ...Array.from({ length: 50 }, (_, i) => print(100 + i, start + 20_000 + i * 500, 200 + (i % 5) * 50)),
  ]
  // 40/90 ≈ 44% at size 100
  assert.ok(40 / 90 < 0.5)
  assert.equal(detectSplitClusters(prints, D, 'FRAF US').length, 0)
})

test('retail prints are excluded from the cluster', () => {
  const start = ms(14, 49)
  const good = burst(250, 100, start, 400)
  const retail = Array.from({ length: 40 }, (_, i) => print(1000 + i, start + i * 400, 100, 10.001, { exchange: 4, dark: true }))
  const mixed = [...good, ...retail]
  const c = detectSplitClusters(mixed.filter(p => isSplitCandidate({ size: p.size, price: p.price, exchange: p.exchange, trf: p.dark })), D, 'FRAF US')
  assert.equal(c.length, 1)
  assert.equal(c[0].printCount, 250)
  assert.equal(detectSplitClusters(retail.filter(p => isSplitCandidate({ size: p.size, price: p.price, exchange: p.exchange, trf: true })), D, 'FRAF US').length, 0)
})

test('block prints (size >= 25,000) are not candidates and do not count toward an S', () => {
  assert.equal(isSplitCandidate({ size: 25_000, price: 10, exchange: 12 }), false)
  const start = ms(14, 49)
  const small = burst(250, 100, start, 400)
  const block = print(999, start + 10_000, 50_000)
  const c = detectSplitClusters([...small, block].filter(p => isSplitCandidate(p)), D, 'FRAF US')
  assert.equal(c[0].printCount, 250)
  assert.ok(!c[0].prints.some(p => p.size >= 25_000))
})

test('threshold filtering: 30k cluster publishes at 25k floor and is hidden at 50k', () => {
  const prints = burst(300, 100, ms(14, 49), 300) // 30,000 shares
  const at25 = detectSplitClusters(prints, D, 'FRAF US', { ...DEFAULT_SPLIT_PARAMS, minTotalShares: 25_000 })
  const at50 = detectSplitClusters(prints, D, 'FRAF US', { ...DEFAULT_SPLIT_PARAMS, minTotalShares: 50_000 })
  assert.equal(at25.length, 1)
  assert.equal(at25[0].size, 30_000)
  assert.equal(at50.length, 0)
})

test('overlapping 2-minute windows merge into one cluster', () => {
  // 4 minutes of uniform prints: successive windows overlap and become one S
  const prints = burst(400, 150, ms(14, 49), 600) // 60,000 shares over 4 minutes
  const c = detectSplitClusters(prints, D, 'FRAF US')
  assert.equal(c.length, 1)
  assert.equal(c[0].printCount, 400)
  assert.ok(c[0].windowEndMs - c[0].windowStartMs > 120_000)
})

test('FRAF-like burst: Dec 30 14:49–15:08 ET, 456 trades, median 100, 0% retail', () => {
  const start = ms(14, 49)
  const end = ms(15, 8)
  const span = end - start
  // 456 trades: ~53% of volume in 100–500 non-retail. Median size 100.
  const prints: SplitPrint[] = []
  let vol = 0, candVol = 0
  for (let i = 0; i < 456; i++) {
    const t = start + Math.round((i / 455) * span)
    let size: number
    if (i < 300) size = 100
    else if (i < 380) size = 200
    else if (i < 420) size = 400
    else size = 1500
    prints.push(print(i + 1, t, size, 4.25))
    vol += size
    if (size >= 100 && size <= 500) candVol += size
  }
  const sizes = prints.map(p => p.size).sort((a, b) => a - b)
  const median = sizes[Math.floor(sizes.length / 2)]
  assert.equal(prints.length, 456)
  assert.equal(median, 100)
  assert.ok(candVol / vol >= 0.52 && candVol / vol <= 0.55, `candidate volume share ${candVol / vol}`)
  assert.equal(prints.filter(p => isRetailPrint({ exchange: p.exchange, trf: p.dark, price: p.price })).length, 0)
  const cand = prints.filter(p => isSplitCandidate(p))
  const clusters = detectSplitClusters(cand, D, 'FRAF US')
  assert.ok(clusters.length >= 1, 'the burst is detected as at least one split cluster')
  const total = clusters.reduce((a, c) => a + c.size, 0)
  assert.ok(total >= 50_000, `cluster shares ${total}`)
  assert.ok(clusters.every(c => c.commonSize === 100 || c.commonPct >= 50))
})
