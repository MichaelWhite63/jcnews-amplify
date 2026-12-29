// tests/publish-volume.mjs helpers (HEATMAP_II_DESIGN.md section 5, item 7): argument parsing, the loopback-only URL
// guard, ramp steps, --set parsing, batch building, detector JSONL normalising. Every batch the script can build must
// pass validateBatch (the dev server's and the Lambda's validator).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { validateBatch } from '../../../amplify/functions/volume-ingest/volumeCore'
import * as publishLib from '../../../tests/publishVolumeLib.mjs'
import { applyBatch, emptyFeed, marketPhase } from '../volumeModel'
import { stripeInfo } from '../stripeModel'

// Plain JS module: its inferred types are too narrow for a test that pokes at every shape, so it is used untyped here.
const {
  autoEvent, buildBatch, DEFAULT_URL, etParts, localPublishUrl, normalizeDetectorAlert, parseArgs, parseSet, rampSteps,
  replayBatches, SCENES, shiftAlertDate, summaryLine, warmupHint,
} = publishLib as any

const valid = (b: unknown, what: string) => {
  const v = validateBatch(b)
  assert.ok(v.ok, `${what}: ${v.ok ? '' : v.errors.join('; ')}`)
}
const SAT = Date.parse('2026-12-12T15:41:05Z') // Saturday 10:41:05 AM ET
const run = (args: string): any => parseArgs(args.match(/"[^"]*"|\S+/g)!.map(s => s.replace(/^"|"$/g, '')))

test('URL guard: only this machine', () => {
  assert.equal(localPublishUrl(), DEFAULT_URL)
  assert.equal(localPublishUrl('http://localhost:8790'), 'http://localhost:8790/publishVolumeBatch')
  assert.equal(localPublishUrl('http://127.0.0.1:9999/publishVolumeBatch'), 'http://127.0.0.1:9999/publishVolumeBatch')
  assert.equal(localPublishUrl('http://[::1]:8790'), 'http://[::1]:8790/publishVolumeBatch')
  for (const bad of [
    'https://abc.appsync-api.us-east-2.amazonaws.com/graphql', 'http://10.0.0.5:8790', 'http://localhost.evil.com:8790',
    'http://127.0.0.1.nip.io:8790', 'file:///etc/passwd', 'http://user:pw@localhost:8790', 'not a url',
  ]) assert.throws(() => localPublishUrl(bad), /--url/, bad)
  assert.throws(() => run('--ticker NVDA --ratio 1 --url https://example.com --dry-run'), /refused/)
})

test('--set and ramp steps', () => {
  assert.deepEqual(parseSet('NVDA US=1.5, aapl=0.6,TSLA  US=3'), [['NVDA US', 1.5], ['AAPL US', 0.6], ['TSLA US', 3]])
  assert.throws(() => parseSet('NVDA US'), /TICKER=RATIO/)
  assert.throws(() => parseSet('NVDA US=abc'), /expected a number/)
  assert.throws(() => parseSet('nvda us us=1'), /not a ticker/)
  const up = rampSteps(0.5, 5, 12)
  assert.equal(up.length, 12)
  assert.equal(up[0], 0.5)
  assert.equal(up[11], 5)
  for (let i = 1; i < up.length; i++) assert.ok(up[i] > up[i - 1])
  // log spacing: constant ratio between steps
  assert.ok(Math.abs(up[6] / up[5] - up[2] / up[1]) < 0.01)
  const down = rampSteps(3, 0.8, 10)
  assert.equal(down[0], 3)
  assert.equal(down[9], 0.8)
  assert.throws(() => rampSteps(0, 2, 5), /--from/)
  assert.throws(() => rampSteps(1, 2, 1), /--steps/)
})

test('argument parsing', () => {
  const once = run('--ticker "NVDA US" --ratio 1.5')
  assert.equal(once.mode, 'once')
  assert.deepEqual(once.pairs, [['NVDA US', 1.5]])
  assert.equal(once.url, DEFAULT_URL)
  assert.equal(once.session, 'open')
  assert.equal(run('--ticker NVDA --clear').event, 'clear')
  assert.deepEqual(run('--ticker NVDA --clear').pairs, [['NVDA US', 1]])
  assert.equal(run('--scene spread').pairs.length, 8)
  const ramp = run('--scenario ramp --ticker "NVDA US" --from 0.5 --to 5 --steps 12 --every 5')
  assert.equal(ramp.mode, 'steps')
  assert.equal(ramp.everySec, 5)
  assert.equal(ramp.ratios.length, 12)
  assert.deepEqual(run('--scenario fade --ticker NVDA').ratios.slice(0, 1), [3])
  const rp = run('--replay /tmp/x.jsonl --speed 30 --dry-run')
  assert.equal(rp.mode, 'replay')
  assert.equal(rp.dryRun, true)
  assert.equal(run('--ticker NVDA --ratio 2 --session closed --date 2026-12-12 --at 15:59 --crossed-at 10:12 --news --base 5000').atMin, 959)
  assert.equal(run('--help').mode, 'help')
  for (const [args, re] of [
    ['--ticker NVDA', /--ratio/],
    ['--ticker NVDA --ratio 1 --set NVDA=1', /exactly one/],
    ['--scenario ramp', /--ticker is required/],
    ['--scenario zigzag --ticker NVDA', /ramp or fade/],
    ['--ticker NVDA --ratio 1 --event spike', /--event/],
    ['--ticker NVDA --ratio 1 --session lunch', /--session/],
    ['--ticker NVDA --ratio 1 --date 12/12/2026', /--date/],
    ['--ticker NVDA --ratio 1 --at 25:00', /HH:MM/],
    ['--ticker NVDA --ratio', /missing value/],
    ['--bogus', /unknown argument/],
    ['--replay x.jsonl --ticker NVDA', /cannot be combined/],
    ['--set NVDA=1 --clear', /--clear needs --ticker/],
  ] as const) assert.throws(() => run(args), re, args)
})

test('auto events: cross at 1.2x once, clear below 1.1x after a cross, tick otherwise', () => {
  const crossed = new Set<string>()
  const seq = [0.5, 1.0, 1.2, 1.5, 3, 1.15, 1.05, 0.9, 1.3].map(r => autoEvent(crossed, 'NVDA US', r))
  assert.deepEqual(seq, ['tick', 'tick', 'cross', 'tick', 'tick', 'tick', 'clear', 'tick', 'cross'])
})

test('every batch the script builds passes validateBatch', () => {
  const plans = [
    '--ticker "NVDA US" --ratio 1.5', '--ticker NVDA --ratio 0', '--ticker NVDA --ratio 34.9', '--ticker NVDA --clear',
    '--set "NVDA US=1.5,AAPL US=0.6,TSLA US=3,MEI US=12,AMD US=1.0"', '--scene spread',
    '--ticker NVDA --ratio 2 --event update', '--ticker NVDA --ratio 2 --event tick', '--ticker NVDA --ratio 2 --event cross',
    '--ticker NVDA --ratio 2 --session closed', '--ticker NVDA --ratio 2 --session pre', '--ticker NVDA --ratio 6 --news',
    '--ticker NVDA --ratio 6 --crossed-at 9:50', '--ticker NVDA --ratio 2 --base 5000', '--ticker NVDA --ratio 2 --date 2026-12-12 --at 10:30',
    '--ticker "BRK.B US" --ratio 1.3',
  ]
  for (const p of plans) valid(buildBatch(run(p).pairs, run(p), SAT), p)
  for (const p of ['--scenario ramp --ticker NVDA --from 0.5 --to 5 --steps 12', '--scenario fade --ticker NVDA --from 3 --to 0.8 --steps 10']) {
    const plan = run(p)
    const crossed = new Set<string>()
    const events = plan.ratios.map((r: number, i: number) => {
      const b = buildBatch([[plan.ticker, r]], plan, SAT + i * 5000, crossed)
      valid(b, `${p} step ${i}`)
      return b.alerts[0].eventType
    })
    assert.ok(events.includes(p.includes('ramp') ? 'cross' : 'clear') || p.includes('fade'), p)
  }
})

test('batch contents: Saturday date, ET minute, crossed times, thin base, status block', () => {
  const plan = run('--set "NVDA US=6,AAPL US=1.5,TSLA US=0.6" --crossed-at 10:12')
  const b = buildBatch(plan.pairs, plan, SAT)
  assert.equal(b.status.sessionDate, '2026-12-12')
  assert.equal(b.status.asOf, '2026-12-12T15:41:05Z')
  assert.equal(b.status.session, 'open')
  assert.deepEqual(b.status.countAtOrAbove, { '1.2': 2, '1.5': 2, '2.0': 1 })
  assert.equal(b.status.medianRatio, null)
  const [nvda, aapl, tsla] = b.alerts
  assert.equal(nvda.minuteEt, 641)
  assert.equal(nvda.eventType, 'cross')
  assert.equal(nvda.firstCrossedAt12, '2026-12-12T15:12:00Z')
  assert.equal(nvda.firstCrossedAt5, '2026-12-12T15:12:00Z')
  assert.equal(aapl.firstCrossedAt2, null)
  assert.equal(tsla.eventType, 'tick')
  assert.equal(tsla.firstCrossedAt12, null)
  assert.equal(nvda.cumVol, 6_000_000)
  assert.equal(nvda.pctChange, null)
  assert.equal(new Set(b.alerts.map((a: any) => a.alertId)).size, 3)
  assert.equal(summaryLine(b), '2026-12-12 10:41:05 ET session=open alerts=3 (cross 2, tick 1) NVDA=6x AAPL=1.5x TSLA=0.6x')
  assert.equal(buildBatch([['NVDA US', 2]], run('--ticker NVDA --ratio 2 --base 5000'), SAT).alerts[0].baseCumVol, 5000)
  assert.match(warmupHint(buildBatch([['NVDA US', 2]], run('--ticker NVDA --ratio 2 --at 9:00'), SAT))!, /--at 10:30/)
  assert.equal(warmupHint(b), null)
})

test('a published batch, applied by the UI model, gives the expected stripe', () => {
  const plan = run('--set "NVDA US=1.5,MEI US=12,AAPL US=1.0"')
  const b = validateBatch(buildBatch(plan.pairs, plan, SAT))
  assert.ok(b.ok)
  const s = emptyFeed()
  s.loaded = true
  applyBatch(s, b.batch, SAT + 500)
  const feed = { state: s, watch: new Set(['NVDA US', 'MEI US', 'AAPL US']), phase: marketPhase(s, SAT + 1000) }
  assert.equal(feed.phase, 'live', 'a Saturday batch for today reads as a live session')
  assert.equal(stripeInfo(feed, 'AAPL US', SAT + 1000).fill, 0.5)
  assert.equal(stripeInfo(feed, 'MEI US', SAT + 1000).capped, true)
  assert.equal(stripeInfo(feed, 'NVDA US', SAT + 1000).label, 'Volume 1.5x normal, Elevated (watchlist flag 1.2x), first at or above 1.2x at 10:41 AM ET, as of 10:41 AM ET.')
  const closed = run('--ticker NVDA --ratio 1.5 --session closed')
  const c = emptyFeed(); c.loaded = true
  applyBatch(c, buildBatch(closed.pairs, closed, SAT), SAT)
  assert.equal(marketPhase(c, SAT + 1000), 'closed')
})

// Detector lines as documented in ~/Documents/newsTrades/live/CUMVOL_README.md (detector field names).
const DETECTOR_LINES = [
  '{"alertId": "2026-12-11:AVGO:spike5m:11:34:04", "alertKind": "spike5m", "eventType": "spike", "ticker": "AVGO US", "detectedAt": "2026-12-11T16:34:04Z", "alertTimeEt": "11:34", "volMult": 5.59, "moveMult": 6.19, "ret5ExcessPct": 0.666, "ret5RawPct": 0.794, "price": 347.255, "vol5": 894089, "baseVol5": 159946.8, "strict10": false, "optFlag": "Y", "optDtdRatio": 3.91, "optContractsDtd": 493085, "newsPrior120m": false, "newsHeadline": null, "inStudyWindow": true, "cumVol": null, "baseCumVol": null, "cumRatio": null, "dayChangePct": null, "threshold": null, "onWatchlist": false, "firstCrossedAt12": null, "firstCrossedAt2": null, "firstCrossedAt5": null, "feed": "snapshot", "source": "VolumeSpike"}',
  '{"alertId": "2026-12-11:MEI:cumVolume:cross:12:52:52", "alertKind": "cumVolume", "eventType": "cross", "ticker": "MEI US", "detectedAt": "2026-12-11T17:52:52Z", "alertTimeEt": "12:52", "volMult": null, "moveMult": null, "ret5ExcessPct": null, "ret5RawPct": null, "price": 5.36, "vol5": null, "baseVol5": null, "strict10": null, "optFlag": null, "optDtdRatio": null, "optContractsDtd": null, "newsPrior120m": null, "newsHeadline": null, "inStudyWindow": null, "cumVol": 4697199, "baseCumVol": 134618.9, "cumRatio": 34.893, "dayChangePct": 23.788, "threshold": 1.2, "onWatchlist": true, "firstCrossedAt12": "2026-12-11T17:52:52Z", "firstCrossedAt2": "2026-12-11T17:52:52Z", "firstCrossedAt5": "2026-12-11T17:52:52Z", "feed": "shadow-test", "source": "VolumeSpike"}',
  '{"alertId": "2026-12-11:NVDA:cumVolume:tick:12:58:09", "alertKind": "cumVolume", "eventType": "tick", "ticker": "NVDA US", "detectedAt": "2026-12-11T17:58:09Z", "alertTimeEt": "12:58", "volMult": null, "moveMult": null, "ret5ExcessPct": null, "ret5RawPct": null, "price": 127.425, "vol5": null, "baseVol5": null, "strict10": null, "optFlag": null, "optDtdRatio": null, "optContractsDtd": null, "newsPrior120m": null, "newsHeadline": null, "inStudyWindow": null, "cumVol": 123795632, "baseCumVol": 173497923.3, "cumRatio": 0.714, "dayChangePct": 1.477, "threshold": 1.2, "onWatchlist": true, "firstCrossedAt12": null, "firstCrossedAt2": null, "firstCrossedAt5": null, "feed": "shadow-test", "source": "VolumeSpike"}',
]

test('detector JSONL normalising: detector names mapped onto the contract', () => {
  const spike = normalizeDetectorAlert(JSON.parse(DETECTOR_LINES[0]))
  assert.equal(spike.eventType, 'cross')
  assert.equal(spike.optFlag, true)
  assert.equal(spike.minuteEt, 694)
  assert.ok(!('threshold' in spike) && !('feed' in spike) && !('dayChangePct' in spike))
  const mei = normalizeDetectorAlert(JSON.parse(DETECTOR_LINES[1]))
  assert.equal(mei.pctChange, 23.788)
  assert.equal(mei.minuteEt, 772)
  const shifted = shiftAlertDate(mei, '2026-12-11', '2026-12-12')
  assert.equal(shifted.detectedAt, '2026-12-12T17:52:52Z')
  assert.equal(shifted.firstCrossedAt5, '2026-12-12T17:52:52Z')
  assert.equal(shifted.alertId, '2026-12-12:MEI:cumVolume:cross:12:52:52')
})

test('replay: one batch per detector minute, moved onto the target date, all valid', () => {
  const { batches, skipped, count } = replayBatches([...DETECTOR_LINES, 'not json', ''].join('\n'), { toDate: '2026-12-12' })
  assert.equal(count, 3)
  assert.equal(skipped, 1)
  assert.deepEqual(batches.map((b: any) => [b.status.sessionDate, b.status.asOf, b.alerts.length]), [
    ['2026-12-12', '2026-12-12T16:34:04Z', 1], ['2026-12-12', '2026-12-12T17:52:52Z', 1], ['2026-12-12', '2026-12-12T17:58:09Z', 1],
  ])
  batches.forEach((b: unknown, i: number) => valid(b, `replay batch ${i}`))
  assert.equal(replayBatches(DETECTOR_LINES.join('\n')).batches[0].status.sessionDate, '2026-12-11', 'no target = keep the date')
})

// Read-only: if the detector's shadow output from today is on this machine, every replay batch from it must validate.
const SHADOW = `${homedir()}/Documents/newsTrades/live/alerts_cum_shadow/2026-12-11_prod_prod.jsonl`
test('replay of a real detector JSONL (read-only, skipped when absent)', { skip: !existsSync(SHADOW) }, () => {
  const { batches, count } = replayBatches(readFileSync(SHADOW, 'utf8'), { toDate: etParts(SAT).date })
  assert.ok(count > 0)
  batches.forEach((b: unknown, i: number) => valid(b, `shadow batch ${i}`))
})

test('replay of the committed pre-market fixture (NPT-16): moved onto another day, priceAt moves too; pre-open in the client', () => {
  const text = readFileSync(new URL('../../../tests/fixtures/premarket/2026-12-16.jsonl', import.meta.url), 'utf8')
  const { batches, count, skipped } = replayBatches(text, { toDate: '2026-12-17' })
  assert.equal(skipped, 0)
  assert.equal(count, 55)
  batches.forEach((b: unknown, i: number) => valid(b, `premarket batch ${i}`))
  const first = (batches[0] as any)
  assert.equal(first.status.session, 'pre', 'status stamped from the data\'s own time, not the clock')
  const a = first.alerts[0]
  assert.equal(a.session, 'pre')
  assert.equal(a.cumRatio, null)
  assert.equal(a.priceAt.slice(0, 10), '2026-12-17', 'priceAt shifted with detectedAt')
  assert.ok(!('feed' in a))
  // Applied in the client: kept apart as pre-market ticks; no new day before today's first ratio.
  const s = emptyFeed()
  for (const b of batches as any[]) applyBatch(s, b, Date.parse(b.status.asOf))
  assert.equal(s.sessionDate, null)
  assert.equal(s.preDate, '2026-12-17')
  const lastNvda = text.trim().split('\n').map(l => JSON.parse(l)).filter(d => d.ticker === 'NVDA US').at(-1)
  assert.equal(s.pre.get('NVDA US')!.price, lastNvda.price, 'the newest NVDA pre tick (07:50 in the fixture)')
})

test('scenes are valid watchlist-style tickers', () => {
  for (const [t, r] of SCENES.spread as [string, number][]) assert.ok(/^[A-Z]+ US$/.test(t) && r > 0)
})

test('day price change: --pct for --ticker events, RATIO@PCT in --set (optional), sent as pctChange', () => {
  assert.deepEqual(parseSet('AAPL US=2.6@+3.1,MSFT US=3.4@-0.8,GS US=1.5'), [['AAPL US', 2.6, 3.1], ['MSFT US', 3.4, -0.8], ['GS US', 1.5]])
  assert.deepEqual(parseSet('AAPL US=2@0'), [['AAPL US', 2, 0]])
  assert.throws(() => parseSet('AAPL US=2@x'), /@pct: expected a percent/)
  assert.throws(() => parseSet('AAPL US=2@'), /@pct: expected a percent/)
  assert.throws(() => parseSet('AAPL US=2@1@2'), /RATIO@PCT/)
  assert.deepEqual(run('--ticker "NVDA US" --ratio 2.6 --pct -1.4').pairs, [['NVDA US', 2.6, -1.4]])
  assert.deepEqual(run('--ticker "NVDA US" --ratio 2.6').pairs, [['NVDA US', 2.6]])
  assert.equal(run('--scenario ramp --ticker NVDA --pct 2').pct, 2)
  assert.equal(run('--scenario ramp --ticker NVDA').pct, null)
  assert.throws(() => run('--set "AAPL US=2" --pct 1'), /--pct applies to --ticker/)
  assert.throws(() => run('--ticker NVDA --ratio 2 --pct abc'), /--pct: expected a percent/)
  assert.match(publishLib.USAGE, /--pct N/)
  assert.match(publishLib.USAGE, /RATIO@PCT/)

  const plan = run('--set "AAPL US=2.6@+3.1,GS US=1.5" --at 10:30')
  const b = buildBatch(plan.pairs, plan, SAT)
  valid(b, 'pct batch')
  assert.deepEqual(b.alerts.map((a: any) => [a.ticker, a.pctChange]), [['AAPL US', 3.1], ['GS US', null]])
  const s = applyBatch(emptyFeed(), b, SAT)
  assert.equal(s.dayChange.get('AAPL US')?.pct, 3.1)
  assert.equal(s.dayChange.has('GS US'), false)
})
