import { test } from 'node:test'
import assert from 'node:assert/strict'
import { etToUtcMs, validateBatch } from '../../../functions/volume-ingest/volumeCore'
import { buildUniverse, csvRowToSpike, DetectorSim, generateSpikes, parseCsv, parseWatchlist } from '../fakeModel'

// Same columns as ~/Documents/newsTrades/live/alerts/*.csv (rows written here, not read from disk).
const CSV = `date,time_et,ticker,vol_mult,move_mult,ret5_excess_pct,ret5_raw_pct,price,vol5,base_vol5,strict10,opt_flag,opt_dtd_ratio,opt_contracts_dtd,news_prior_120m,in_study_window,detected_at_et,source
2026-12-10,09:45,COTY,5.28,6.76,-2.489,-2.471,3.828,265720,50212.6,N,,,,N,Y,09:45:02,snapshot
2026-12-10,09:45,MEI,66.82,8.72,-7.875,-7.857,5.16,264268,3856.3,Y,Y,4.76,142,N,Y,09:45:02,snapshot
2026-12-10,09:48,KNSA,9.56,5.1,-2.172,-2.57,105.76,43629,4476.1,N,,,,Y,Y,09:48:02,snapshot
`

test('CSV row -> spike5m alert: " US" added, Y/N to booleans, blanks to null, UTC time', () => {
  const rows = parseCsv(CSV)
  assert.equal(rows.length, 3)
  const mei = csvRowToSpike(rows[1], new Set(['MEI US']))!
  assert.deepEqual(
    { ...mei },
    {
      alertId: '2026-12-10:MEI US:spike5m:144502', alertKind: 'spike5m', eventType: 'cross', ticker: 'MEI US',
      onWatchlist: true, detectedAt: '2026-12-10T14:45:02Z', minuteEt: 585,
      cumVol: null, baseCumVol: null, cumRatio: null, price: 5.16, pctChange: null,
      firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
      newsPrior120m: false, newsHeadline: null, newsAt: null,
      volMult: 66.82, moveMult: 8.72, ret5ExcessPct: -7.875, ret5RawPct: -7.857, vol5: 264268, baseVol5: 3856.3,
      strict10: true, optFlag: true, optDtdRatio: 4.76, optContractsDtd: 142,
    },
  )
  const coty = csvRowToSpike(rows[0], new Set())!
  assert.equal(coty.optFlag, null, 'blank -> null, never ""')
  assert.equal(coty.optDtdRatio, null)
  assert.equal(coty.strict10, false)
  assert.equal(csvRowToSpike(rows[2], new Set())!.newsPrior120m, true)
  // Replaying an old file onto another date moves the timestamp, keeps the ET time.
  assert.equal(csvRowToSpike(rows[1], new Set(), '2026-12-11')!.detectedAt, '2026-12-11T14:45:02Z')
  // Every converted row passes the contract validation.
  const v = validateBatch({ status: { sessionDate: '2026-12-10', asOf: '2026-12-10T14:45:15Z', session: 'open' }, alerts: rows.map(r => csvRowToSpike(r, new Set())) })
  assert.ok(v.ok, JSON.stringify(!v.ok && v.errors))
})

test('parseCsv handles quotes and CRLF; watchlist file parsing', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n'), [{ a: 'x, y', b: 'say "hi"' }])
  assert.deepEqual([...parseWatchlist('# comment\nAAPL US\nnvda\n\n  TSLA US  # trailing\nnot a ticker!\n')], ['AAPL US', 'NVDA US', 'TSLA US'])
})

const DATE = '2026-12-11'
const universe = buildUniverse({ size: 2800, seed: 7, scenario: 'normal', include: ['AAPL US'] })

test('universe: 2,800 unique names in "XXX US" form; scale matches the replay figures', () => {
  assert.equal(universe.length, 2800)
  assert.equal(new Set(universe).size, 2800)
  const normal = new DetectorSim({ date: DATE, scenario: 'normal', universe }).crossShares()
  assert.ok(Math.abs(normal['1.2'] - 0.48) < 0.06, `1.2x: ${normal['1.2']}`)
  assert.ok(Math.abs(normal['1.5'] - 0.32) < 0.06, `1.5x: ${normal['1.5']}`)
  assert.ok(Math.abs(normal['2.0'] - 0.18) < 0.05, `2.0x: ${normal['2.0']}`)
  const busy = new DetectorSim({ date: DATE, scenario: 'busy', universe }).crossShares()
  assert.ok(busy['2.0'] > normal['2.0'] + 0.08, 'busy day flags clearly more names')
})

test('detector emulation: valid batches, warm-up suppressed, crosses/updates/clears, one tick a minute', () => {
  const watch = new Set(['AAPL US', 'ZZQQ US'])
  const sim = new DetectorSim({ date: DATE, scenario: 'normal', universe, spikes: generateSpikes(DATE, universe, 400, 7) })
  const at = (h: number, m: number, s = 0) => etToUtcMs(DATE, h * 60 + m) + s * 1000

  const pre = sim.poll(at(9, 20), watch)
  assert.equal(pre.status.session, 'pre')
  assert.equal(pre.alerts.length, 0)
  const warm = sim.poll(at(9, 40), watch)
  assert.equal(warm.status.session, 'open')
  assert.equal(warm.alerts.filter(a => a.alertKind === 'cumVolume').length, 0, 'first 15 minutes not scored')

  const kinds: Record<string, number> = {}
  const ticks = new Map<string, number>()
  let maxBatch = 0
  for (let t = at(9, 45); t <= at(16, 0); t += 15000) {
    const b = sim.poll(t, watch)
    const v = validateBatch(JSON.parse(JSON.stringify(b)))
    if (!v.ok) assert.fail(`invalid batch at ${b.status.asOf}: ${v.errors.slice(0, 3).join('; ')}`)
    maxBatch = Math.max(maxBatch, b.alerts.length)
    for (const a of b.alerts) {
      kinds[a.alertKind === 'spike5m' ? 'spike' : a.eventType] = (kinds[a.alertKind === 'spike5m' ? 'spike' : a.eventType] ?? 0) + 1
      if (a.onWatchlist !== watch.has(a.ticker)) assert.fail(`onWatchlist wrong for ${a.ticker}`)
      if (a.alertKind === 'cumVolume' && watch.has(a.ticker)) ticks.set(`${a.ticker}@${a.minuteEt}`, (ticks.get(`${a.ticker}@${a.minuteEt}`) ?? 0) + 1)
    }
  }
  assert.ok(kinds.cross > 1000, `crosses: ${kinds.cross}`)
  assert.ok(kinds.update > 1000 && kinds.clear > 10 && kinds.tick > 600, JSON.stringify(kinds))
  assert.ok(kinds.spike > 350, `spikes released: ${kinds.spike}`)
  assert.ok(maxBatch > 500, 'the 09:45 batch carries the burst of crosses')
  // Each watchlist name gets an event every minute (a tick, or a cross/update/clear that minute),
  // including ZZQQ US, which is only on the watchlist file (it joins the coverage).
  for (const t of watch) {
    for (let m = 585; m <= 959; m++) assert.ok((ticks.get(`${t}@${m}`) ?? 0) >= 1, `${t} has no event at minute ${m}`)
  }
})

test('closed scenario: one final batch with status closed', () => {
  const sim = new DetectorSim({ date: DATE, scenario: 'closed', universe: universe.slice(0, 300) })
  const b = sim.closingBatch(etToUtcMs(DATE, 965), new Set(['AAPL US']))
  assert.equal(b.status.session, 'closed')
  assert.ok(b.alerts.some(a => a.ticker === 'AAPL US'))
  assert.ok(validateBatch(JSON.parse(JSON.stringify(b))).ok)
})
