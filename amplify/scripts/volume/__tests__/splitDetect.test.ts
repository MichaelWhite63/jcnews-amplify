/** Split-order detection: relative activity, per-ticker floor, duration cap, FRAF cluster, large-cap flow. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import {
  bookFromPrints, DEFAULT_SPLIT_PARAMS, detectSplitClusters, emptySplitBook, isRetailPrint, isSplitCandidate,
  noteSplitBook, pruneSplitBook, sliceBaseline, splitRetainMs, type SplitPrint,
} from '../blocks/splitDetect'

const D = '2026-12-31'
const ms = (h: number, m: number, s = 0) => etToUtcMs(D, h * 60 + m) + s * 1000
const print = (i: number, t: number, size: number, price = 10, extra: Partial<SplitPrint> = {}): SplitPrint => ({
  tradeId: `p${i}`, sip: String(BigInt(t) * 1_000_000n), ms: t, size, price, exchange: 12, dark: false, ...extra,
})

function burst(n: number, size: number, start: number, stepMs: number, id0 = 1): SplitPrint[] {
  return Array.from({ length: n }, (_, i) => print(id0 + i, start + i * stepMs, size))
}

/** Quiet history: one 100-share print in each 2-minute bucket from 09:30 until `until`. */
function quiet(until: number, id0 = 10_000): SplitPrint[] {
  const out: SplitPrint[] = []
  let id = id0
  for (let t = ms(9, 30); t < until; t += 120_000) out.push(print(id++, t + 1_000, 100))
  return out
}

test('retail: TRF + exchange 4 + sub-penny; a penny TRF print is not retail', () => {
  assert.equal(isRetailPrint({ exchange: 4, trf_id: 202, price: 10.001 }), true)
  assert.equal(isRetailPrint({ exchange: 4, trf_id: 202, price: 10.00 }), false)
  assert.equal(isSplitCandidate({ size: 100, price: 10.001, exchange: 4, trf_id: 202 }), false)
  assert.equal(isSplitCandidate({ size: 100, price: 10, exchange: 12 }), true)
  assert.equal(isSplitCandidate({ size: 25_000, price: 10, exchange: 12 }), false)
})

test('FRAF 15:01:14–15:03:40 ET: 91 slice prints, 14,951 shares, produces an S', () => {
  const start = ms(15, 1, 14)
  const end = ms(15, 3, 40)
  const prints = quiet(start - 180_000)
  // 91 prints totaling 14,951; modal size 100 is at least half.
  // 50×100 + 20×200 + 21×283 = 5,000 + 4,000 + 5,943 = 14,943; add 8 shares to the last print.
  const sizes = Array.from({ length: 91 }, (_, i) => (i < 50 ? 100 : i < 70 ? 200 : 283))
  sizes[90] += 8
  assert.equal(sizes.reduce((a, b) => a + b, 0), 14_951)
  assert.ok(sizes.filter(s => s === 100).length / sizes.length >= 0.5)
  assert.ok(sizes.every(s => s >= 100 && s <= 500))
  const span = end - start
  for (let i = 0; i < 91; i++) prints.push(print(i + 1, start + Math.round((i / 90) * span), sizes[i], 4.25))
  const c = detectSplitClusters(prints, D, 'FRAF US')
  assert.equal(c.length, 1)
  assert.equal(c[0].printCount, 91)
  assert.equal(c[0].size, 14_951)
  assert.ok(c[0].windowEndMs - c[0].windowStartMs <= DEFAULT_SPLIT_PARAMS.maxClusterMs)
})

test('NVDA-like steady 100-share flow, 20+ slice prints every 2 minutes, produces no S', () => {
  const prints: SplitPrint[] = []
  let id = 1
  for (let t = ms(9, 30); t < ms(16, 0); t += 120_000) {
    for (let k = 0; k < 24; k++) prints.push(print(id++, t + k * 4_000, 100, 140))
  }
  assert.equal(detectSplitClusters(prints, D, 'NVDA US').length, 0)
})

test('insufficient history: the same FRAF-like burst before five 2-minute buckets does not fire', () => {
  const start = ms(9, 36)
  const prints = burst(91, 164, start, 1_500)
  assert.equal(sliceBaseline(prints, D, start, DEFAULT_SPLIT_PARAMS), null)
  assert.equal(detectSplitClusters(prints, D, 'FRAF US').length, 0)
})

test('duration cap: a 20-minute elevated burst is split so no cluster lasts more than 15 minutes', () => {
  const start = ms(14, 0)
  const prints = [...quiet(start - 180_000), ...burst(800, 150, start, 1_500)] // 800 * 1.5s = 20 minutes
  const c = detectSplitClusters(prints, D, 'FRAF US')
  assert.ok(c.length >= 2, `expected the burst to be split, got ${c.length}`)
  for (const x of c) assert.ok(x.windowEndMs - x.windowStartMs <= DEFAULT_SPLIT_PARAMS.maxClusterMs)
})

test('too few prints and non-uniform sizes still do not qualify', () => {
  const start = ms(14, 49)
  assert.equal(detectSplitClusters([...quiet(start - 180_000), ...burst(19, 500, start, 1000)], D, 'FRAF US').length, 0)
  const mixed = [
    ...quiet(start - 180_000),
    ...burst(40, 100, start, 500),
    ...Array.from({ length: 50 }, (_, i) => print(100 + i, start + 20_000 + i * 500, 200 + (i % 5) * 50)),
  ]
  assert.equal(detectSplitClusters(mixed, D, 'FRAF US').length, 0)
})

test('bounded retention: buckets keep the baseline after old candidate prints are dropped', () => {
  const start = ms(15, 1, 14)
  const prints = quiet(start - 180_000)
  const sizes = Array.from({ length: 91 }, (_, i) => (i < 50 ? 100 : i < 70 ? 200 : 283))
  sizes[90] += 8
  const span = ms(15, 3, 40) - start
  for (let i = 0; i < 91; i++) prints.push(print(i + 1, start + Math.round((i / 90) * span), sizes[i], 4.25))
  const book = emptySplitBook()
  for (const p of prints) noteSplitBook(book, p, D, DEFAULT_SPLIT_PARAMS, p.ms)
  const later = start + splitRetainMs() + 60_000
  pruneSplitBook(book, later)
  assert.ok(book.prints.length < prints.length)
  assert.ok(book.buckets.length >= 5)
  const live = detectSplitClusters(prints, D, 'FRAF US')
  const bounded = detectSplitClusters(book.prints, D, 'FRAF US', DEFAULT_SPLIT_PARAMS, book.buckets)
  // The FRAF cluster itself is older than the retain window, so it is gone; the baseline buckets remain.
  assert.equal(live.length, 1)
  assert.equal(bounded.length, 0)
  const rebuilt = bookFromPrints(prints, D, later)
  assert.ok(rebuilt.prints.every(p => p.ms >= later - splitRetainMs()))
  assert.ok(rebuilt.buckets.some(b => b.count > 0))

  const liveBook = emptySplitBook()
  for (const p of prints) noteSplitBook(liveBook, p, D, DEFAULT_SPLIT_PARAMS, p.ms)
  pruneSplitBook(liveBook, prints[prints.length - 1].ms)
  const still = detectSplitClusters(liveBook.prints, D, 'FRAF US', DEFAULT_SPLIT_PARAMS, liveBook.buckets)
  assert.equal(still.length, 1)
  assert.equal(still[0].printCount, 91)
})

test('retail and true-block prints do not count toward an S', () => {
  const start = ms(14, 49)
  const good = [...quiet(start - 180_000), ...burst(91, 164, start, 1_500)]
  const retail = Array.from({ length: 40 }, (_, i) => print(1000 + i, start + i * 400, 100, 10.001, { exchange: 4, dark: true }))
  const block = print(999, start + 10_000, 50_000)
  const cand = [...good, ...retail, block].filter(p => isSplitCandidate({ size: p.size, price: p.price, exchange: p.exchange, trf: p.dark }))
  const c = detectSplitClusters(cand, D, 'FRAF US')
  assert.equal(c.length, 1)
  assert.equal(c[0].printCount, 91)
  assert.ok(!c[0].prints.some(p => p.size >= 25_000))
})
