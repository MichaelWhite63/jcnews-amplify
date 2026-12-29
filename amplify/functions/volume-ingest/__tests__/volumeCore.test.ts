import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addCurvePoint, assembleSnapshot, etParts, etToUtcMs, mergeLatest, newerStatus, reduceBatch,
  selectSnapshotStates, validateBatch, MAX_ALERTS_PER_BATCH,
} from '../volumeCore'
import { batch, cum, DATE, spike, status } from './fixtures'

const T = (hhmmss: string) => `${DATE}T${hhmmss}Z`

// ── validation ───────────────────────────────────────────────────────────────

test('validate: the design-doc example batch passes and is normalised', () => {
  const input = {
    status: { ...status(T('15:42:15')), countAtOrAbove: '{"1.2":1349,"2.0":506}' }, // AWSJSON string form
    alerts: [
      { ...cum('nvda us', T('15:42:03')), newsHeadline: '', firstCrossedAt5: '' }, // lower-case, "" -> null
      spike('MEI US', T('14:45:02')),
    ],
  }
  const r = validateBatch(input)
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors))
  assert.equal(r.batch.alerts[0].ticker, 'NVDA US')
  assert.equal(r.batch.alerts[0].newsHeadline, null)
  assert.equal(r.batch.alerts[0].firstCrossedAt5, null)
  assert.deepEqual(r.batch.status.countAtOrAbove, { '1.2': 1349, '2.0': 506 })
})

test('validate: missing alerts is an empty batch (status heartbeat)', () => {
  const r = validateBatch({ status: status(T('15:42:15')) })
  assert.ok(r.ok)
  assert.equal(r.batch.alerts.length, 0)
})

test('validate: ratios at 09:35, 09:40 and 09:45 are accepted and kept', () => {
  for (const [hhmmss, minuteEt] of [['14:35:05', 575], ['14:40:05', 580], ['14:45:05', 585]] as const) {
    const r = validateBatch(batch(T(hhmmss), [cum('NVDA US', T(hhmmss), { eventType: 'tick', minuteEt, cumRatio: 1.4, cumVol: 80_000, baseCumVol: 50_000 })]))
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors))
    assert.equal(r.batch.alerts[0].minuteEt, minuteEt)
    assert.equal(r.batch.alerts[0].cumRatio, 1.4)
    const reduced = reduceBatch(r.batch, { latest: () => undefined, curve: () => undefined })
    assert.equal(reduced.latest[0].cumRatio, 1.4)
    assert.deepEqual(reduced.curves[0].points, [{ m: minuteEt, cum: 80_000, base: 50_000 }])
  }
})

test('validate: rejects bad batches with a path to the problem', () => {
  const bad = (input: unknown, expect: RegExp) => {
    const r = validateBatch(input)
    assert.equal(r.ok, false, `should reject: ${expect}`)
    if (!r.ok) assert.ok(r.errors.some(e => expect.test(e)), `${expect} not in ${JSON.stringify(r.errors)}`)
  }
  bad(null, /expected an object/)
  bad({ alerts: [] }, /status: required/)
  bad({ status: { ...status(T('15:42:15')), sessionDate: '12/11/2026' }, alerts: [] }, /sessionDate/)
  bad({ status: { ...status(T('15:42:15')), asOf: '2026-12-11 10:42:15' }, alerts: [] }, /status.asOf/)
  bad({ status: { ...status(T('15:42:15')), session: 'lunch' }, alerts: [] }, /status.session/)
  bad(batch(T('15:42:15'), [cum('NVDA', T('15:42:03'))]), /alerts\[0\]\.ticker/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), alertKind: 'cum' as never }]), /alertKind/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), eventType: 'spike' as never }]), /eventType/)
  bad(batch(T('15:42:15'), [{ ...spike('MEI US', T('14:45:02')), eventType: 'update' }]), /spike5m alerts use "cross"/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), cumVol: '18452300' as never }]), /cumVol: expected a finite number/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), cumVol: -1 }]), /must not be negative/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), strict10: 'Y' as never }]), /strict10/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), detectedAt: '2026-12-11T10:42:03-05:00' }]), /detectedAt/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), minuteEt: 2000 }]), /minuteEt/)
  bad(batch(T('15:42:15'), [{ ...cum('NVDA US', T('15:42:03')), alertId: '' }]), /alertId/)
  bad({ status: status(T('15:42:15')), alerts: 'x' }, /alerts: expected an array/)
  bad({ status: status(T('15:42:15')), alerts: new Array(MAX_ALERTS_PER_BATCH + 1).fill(cum('A US', T('15:00:00'))) }, /at most/)
})

// ── reduction ────────────────────────────────────────────────────────────────

test('mergeLatest: newer event wins, first-crossed times keep the earliest value', () => {
  const a = cum('NVDA US', T('15:05:10'), { eventType: 'cross', cumRatio: 1.25, firstCrossedAt12: T('15:05:10') })
  const b = cum('NVDA US', T('15:21:02'), { cumRatio: 2.1, firstCrossedAt12: null, firstCrossedAt2: T('15:21:02') })
  const m = mergeLatest(a, b)
  assert.equal(m.cumRatio, 2.1)
  assert.equal(m.firstCrossedAt12, T('15:05:10'))
  assert.equal(m.firstCrossedAt2, T('15:21:02'))
  // An older event arriving late does not overwrite the newer state.
  const late = mergeLatest(m, cum('NVDA US', T('15:00:00'), { cumRatio: 1.0 }))
  assert.equal(late.cumRatio, 2.1)
})

test('addCurvePoint: one point per 5-minute bucket, later value replaces, sorted', () => {
  let p = addCurvePoint([], cum('X US', T('15:00:00'), { minuteEt: 602, cumVol: 10, baseCumVol: 9 }))
  p = addCurvePoint(p, cum('X US', T('15:00:00'), { minuteEt: 595, cumVol: 5, baseCumVol: 5 }))
  p = addCurvePoint(p, cum('X US', T('15:00:00'), { minuteEt: 604, cumVol: 12, baseCumVol: 10 }))
  assert.deepEqual(p, [{ m: 595, cum: 5, base: 5 }, { m: 604, cum: 12, base: 10 }])
  // spike5m and missing volumes add nothing
  assert.equal(addCurvePoint(p, spike('X US', T('15:00:00'))), p)
  assert.equal(addCurvePoint(p, cum('X US', T('15:00:00'), { cumVol: null })), p)
})

test('reduceBatch: keeps latest state per ticker, collects curves and spikes', () => {
  const prev = cum('AAPL US', T('15:30:00'), { cumRatio: 1.2, firstCrossedAt12: T('15:31:00'), minuteEt: 630 })
  const b = batch(T('15:42:15'), [
    cum('AAPL US', T('15:42:00'), { eventType: 'tick', cumRatio: 1.3, minuteEt: 642 }),
    cum('NVDA US', T('15:42:03'), { eventType: 'cross', cumRatio: 3.4, minuteEt: 642 }),
    cum('NVDA US', T('15:41:00'), { eventType: 'tick', cumRatio: 3.3, minuteEt: 641 }), // older, out of order
    spike('MEI US', T('14:45:02')),
    spike('MEI US', T('14:45:02')), // duplicate alertId
  ])
  const r = reduceBatch(b, { latest: t => (t === 'AAPL US' ? prev : undefined), curve: () => undefined })
  const by = new Map(r.latest.map(a => [a.ticker, a]))
  assert.equal(by.get('AAPL US')!.cumRatio, 1.3)
  assert.equal(by.get('AAPL US')!.firstCrossedAt12, T('15:31:00'), 'kept from previous state')
  assert.equal(by.get('NVDA US')!.cumRatio, 3.4, 'newest wins regardless of order in the batch')
  assert.equal(r.spikes.length, 1)
  assert.equal(r.curves.find(c => c.ticker === 'NVDA US')!.points.length, 1, '641 and 642 share a bucket')
})

test('newerStatus: later asOf wins, later session date always wins', () => {
  const a = status(T('15:42:15'))
  const b = status(T('15:42:30'))
  assert.equal(newerStatus(a, b), b)
  assert.equal(newerStatus(b, a), b)
  const tomorrow = { ...status('2026-12-12T14:00:00Z'), sessionDate: '2026-12-12' }
  assert.equal(newerStatus(tomorrow, b), tomorrow)
  assert.equal(newerStatus(null, a), a)
})

// ── snapshot ─────────────────────────────────────────────────────────────────

test('snapshot: watchlist names plus the top market names by ratio', () => {
  const all = [
    cum('AAA US', T('15:00:00'), { cumRatio: 0.7 }), // watchlist, low ratio: still returned
    ...Array.from({ length: 400 }, (_, i) => cum(`M${i} US`, T('15:00:00'), { cumRatio: 1 + i / 100 })),
  ]
  const sel = selectSnapshotStates(all, { tickers: ['aaa us', 'ZZZ US'], marketLimit: 300 })
  assert.equal(sel.length, 301)
  assert.ok(sel.some(a => a.ticker === 'AAA US'))
  assert.equal(sel.filter(a => a.ticker !== 'AAA US')[0].ticker, 'M399 US')
  assert.ok(!sel.some(a => a.ticker === 'M99 US'), 'below the top 300')
  const onlyMine = selectSnapshotStates(all, { scope: 'watchlist', tickers: ['AAA US'] })
  assert.deepEqual(onlyMine.map(a => a.ticker), ['AAA US'])
})

test('snapshot: spikes newest first, curves only for returned tickers', () => {
  const snap = assembleSnapshot({
    status: status(T('15:42:15')),
    latest: [cum('NVDA US', T('15:42:03'))],
    curves: [{ ticker: 'NVDA US', points: [] }, { ticker: 'OTHER US', points: [] }],
    spikes: [spike('A US', T('14:00:00')), spike('B US', T('15:00:00'))],
  })
  assert.equal(snap.sessionDate, DATE)
  assert.deepEqual(snap.curves.map(c => c.ticker), ['NVDA US'])
  assert.deepEqual(snap.spikes.map(s => s.ticker), ['B US', 'A US'])
})

// ── ET clock ─────────────────────────────────────────────────────────────────

test('etParts / etToUtcMs: winter (EST) and summer (EDT)', () => {
  assert.deepEqual(etParts(Date.parse('2026-12-11T15:42:00Z')), { date: '2026-12-11', minute: 10 * 60 + 42, weekday: 5 })
  assert.equal(new Date(etToUtcMs('2026-12-11', 570)).toISOString(), '2026-12-11T14:30:00.000Z')
  assert.equal(new Date(etToUtcMs('2026-07-01', 570)).toISOString(), '2026-07-01T13:30:00.000Z')
})
