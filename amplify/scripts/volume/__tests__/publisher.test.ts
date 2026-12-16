import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, validate, type OperationDefinitionNode } from 'graphql'
import { getVariableValues } from 'graphql/execution/values.js'
import { appsyncGraphqlSchema } from '../../../functions/volume-ingest/__tests__/generatedSchema'
import { batch, cum, DATE, spike, status } from '../../../functions/volume-ingest/__tests__/fixtures'
import { bigBatch } from '../../../functions/volume-ingest/__tests__/worstCase'
import { batchOutputBytes, CHUNK_BUDGET_BYTES } from '../../../functions/volume-ingest/payloadLimits'
import { etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import { parseCredentialsProfile, resolveCredentials, ConfigError } from '../publisher/credentials'
import { ALERT_FIELDS, PUBLISH_MUTATION, publishBody, publishVariables, STATUS_FIELDS } from '../publisher/graphqlDoc'
import { normalizeDetectorAlert, parseDetectorLine } from '../publisher/normalize'
import { DetectorPublisher } from '../publisher/publisher'
import { AlertQueue } from '../publisher/queue'
import { derivedStatus, inHeartbeatWindow, RatioBook, statusFromDetectorLine } from '../publisher/status'
import { readNewLines } from '../publisher/tail'
import { appsyncTarget, appsyncUrl, devTarget, localPublishUrl } from '../publisher/targets'
import { FakeTarget, MemFs } from './publisherFakes'

// ── GraphQL document vs the generated AppSync schema ─────────────────────────

test('publish mutation validates against the generated AppSync schema; variables coerce (AWSJSON as a string)', () => {
  const schema = appsyncGraphqlSchema()
  const doc = parse(PUBLISH_MUTATION)
  assert.deepEqual(validate(schema, doc).map(e => e.message), [])
  const op = doc.definitions[0] as OperationDefinitionNode
  const b = batch(`${DATE}T15:42:15Z`, [cum('NVDA US', `${DATE}T15:42:03Z`), spike('MEI US', `${DATE}T15:40:02Z`)])
  const vars = publishVariables(b)
  assert.equal(typeof vars.status.countAtOrAbove, 'string')
  assert.deepEqual(JSON.parse(vars.status.countAtOrAbove as string), b.status.countAtOrAbove)
  const coerced = getVariableValues(schema, op.variableDefinitions ?? [], vars)
  assert.ok(!('errors' in coerced) || !coerced.errors, JSON.stringify((coerced as any).errors?.map((e: any) => e.message)))
  // The body sent over the wire is the same document and variables.
  const body = JSON.parse(publishBody(b))
  assert.equal(body.query, PUBLISH_MUTATION)
  assert.deepEqual(body.variables, vars)
})

test('selection set covers every VolumeAlert / VolumeStatus field (types.ts, fixtures and generated schema agree)', () => {
  const schema = appsyncGraphqlSchema()
  const sdlFields = (t: string) => Object.keys((schema.getType(t) as any).getFields()).sort()
  assert.deepEqual([...ALERT_FIELDS].sort(), Object.keys(cum('A US', `${DATE}T15:00:00Z`)).sort(), 'types.ts VolumeAlert')
  assert.deepEqual([...ALERT_FIELDS].sort(), sdlFields('VolumeAlert'))
  assert.deepEqual([...ALERT_FIELDS].sort(), sdlFields('VolumeAlertInput'))
  assert.deepEqual([...STATUS_FIELDS].sort(), Object.keys(status(`${DATE}T15:00:00Z`)).sort(), 'types.ts VolumeStatus')
  assert.deepEqual([...STATUS_FIELDS].sort(), sdlFields('VolumeStatus'))
  for (const f of [...ALERT_FIELDS, ...STATUS_FIELDS]) assert.match(PUBLISH_MUTATION, new RegExp(`\\b${f}\\b`))
  // Extra keys never reach AppSync.
  const v = publishVariables({ status: { ...status(`${DATE}T15:00:00Z`), extra: 1 } as any, alerts: [{ ...cum('A US', `${DATE}T15:00:00Z`), feed: 'x' } as any] })
  assert.ok(!('extra' in v.status) && !('feed' in v.alerts[0]))
})

// ── Normaliser ───────────────────────────────────────────────────────────────

const SAMPLE = join(homedir(), 'Documents/newsTrades/live/alerts_cum_shadow/2026-12-11_prod_prod.jsonl')
const SYNTHETIC = [
  // spike5m as the detector writes it (README example shape, values made up)
  '{"alertId":"2026-12-11:ZZZ:spike5m:11:34:04","alertKind":"spike5m","eventType":"spike","ticker":"ZZZ US","detectedAt":"2026-12-11T16:34:04Z","alertTimeEt":"11:34","volMult":5.59,"moveMult":6.19,"ret5ExcessPct":0.666,"ret5RawPct":0.794,"price":347.255,"vol5":894089,"baseVol5":159946.8,"strict10":false,"optFlag":"Y","optDtdRatio":3.91,"optContractsDtd":493085,"newsPrior120m":false,"newsHeadline":null,"inStudyWindow":true,"cumVol":null,"baseCumVol":null,"cumRatio":null,"dayChangePct":null,"threshold":null,"onWatchlist":false,"firstCrossedAt12":null,"firstCrossedAt2":null,"firstCrossedAt5":null,"feed":"snapshot","source":"VolumeSpike"}',
  // bare ticker, fractional seconds, +00:00, no alertTimeEt, "N" flag, empty eventType, "" headline
  '{"alertId":"x1","alertKind":"cumVolume","eventType":"","ticker":"abc","detectedAt":"2026-12-11T15:00:01.250Z","cumVol":1000,"baseCumVol":500,"cumRatio":2,"dayChangePct":1.5,"firstCrossedAt12":"2026-12-11T14:50:00+00:00","optFlag":"N","newsHeadline":""}',
]

test('normaliser: TypeScript port matches tests/publishVolumeLib.mjs on real and synthetic detector lines', async (t) => {
  const libPath = '../../../../tests/publishVolumeLib.mjs' // plain JS, no type declarations
  const lib: { normalizeDetectorAlert(raw: unknown): unknown } = await import(libPath)
  const lines = [...SYNTHETIC]
  if (existsSync(SAMPLE)) lines.push(...readFileSync(SAMPLE, 'utf8').split('\n').filter(Boolean))
  else t.diagnostic('newsTrades sample missing: synthetic lines only')
  for (const line of lines) assert.deepEqual(normalizeDetectorAlert(JSON.parse(line)), lib.normalizeDetectorAlert(JSON.parse(line)))
  const spikeOut = normalizeDetectorAlert(JSON.parse(SYNTHETIC[0]))
  assert.equal(spikeOut.eventType, 'cross')
  assert.equal(spikeOut.optFlag, true)
  assert.equal(spikeOut.minuteEt, 694)
  assert.ok(!('feed' in spikeOut) && !('threshold' in spikeOut) && !('alertTimeEt' in spikeOut))
  const b = normalizeDetectorAlert(JSON.parse(SYNTHETIC[1]))
  assert.equal(b.ticker, 'ABC US')
  assert.equal(b.eventType, 'tick')
  assert.equal(b.pctChange, 1.5)
  assert.equal(b.detectedAt, '2026-12-11T15:00:01Z')
  assert.equal(b.firstCrossedAt12, '2026-12-11T14:50:00Z')
  assert.equal(b.newsHeadline, null)
})

// ── Pre-market ticks (NPT-16, DETECTOR_PUBLISHER_INTERFACE.md section 6) ─────

/** A pre-market line as lv_premarket.py writes it (shadow run shape; feed is never used). */
const PRE_LINE = {
  alertId: '2026-12-16:NVDA:cumVolume:tick:12:34:05', alertKind: 'cumVolume', eventType: 'tick', ticker: 'NVDA US',
  detectedAt: '2026-12-16T12:34:05.412Z', alertTimeEt: '07:34', cumVol: null, baseCumVol: null, cumRatio: null,
  dayChangePct: 1.694, threshold: 1.2, onWatchlist: true, firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
  price: 121.2399, feed: 'shadow-premarket', newsPrior120m: false, newsHeadline: null,
  prevClose: 119.22, session: 'pre', priceSource: 'lastTrade', priceAt: '2026-12-16T12:34:01.250+00:00', preMarketVol: 812345,
  preMarketChangePct: 1.694,
}

test('normaliser: a pre-market tick keeps all six fields; pctChange is the pre-market change; same as the lib', async () => {
  const lib: { normalizeDetectorAlert(raw: unknown): unknown } = await import('../../../../tests/publishVolumeLib.mjs' as string)
  const r = parseDetectorLine(JSON.stringify(PRE_LINE))
  assert.ok(r.ok)
  const a = r.alert
  assert.equal(a.prevClose, 119.22)
  assert.equal(a.session, 'pre')
  assert.equal(a.priceSource, 'lastTrade')
  assert.equal(a.priceAt, '2026-12-16T12:34:01Z', 'fractional seconds and +00:00 normalised')
  assert.equal(a.preMarketVol, 812345)
  assert.equal(a.preMarketChangePct, 1.694)
  assert.equal(a.pctChange, 1.694)
  assert.equal(a.cumRatio, null)
  assert.equal(a.minuteEt, 454)
  assert.ok(!('feed' in a))
  assert.deepEqual(normalizeDetectorAlert(PRE_LINE), lib.normalizeDetectorAlert(PRE_LINE))
  // 09:30-09:44: session "rth", ratios still null; still kept.
  const rth = parseDetectorLine(JSON.stringify({ ...PRE_LINE, session: 'rth', alertTimeEt: '09:31' }))
  assert.ok(rth.ok && rth.alert.session === 'rth' && rth.alert.cumRatio === null)
  const v = publishVariables({ status: status('2026-12-16T12:34:10Z', { sessionDate: '2026-12-16', session: 'pre' }), alerts: [a] })
  assert.equal(v.alerts[0].priceAt, '2026-12-16T12:34:01Z')
  assert.equal(v.alerts[0].session, 'pre')
})

test('normaliser: an old line without the new fields gives nulls', () => {
  const r = parseDetectorLine(SYNTHETIC[1])
  assert.ok(r.ok)
  for (const k of ['prevClose', 'session', 'priceSource', 'priceAt', 'preMarketVol', 'preMarketChangePct'] as const) {
    assert.equal(r.alert[k], null, k)
  }
})

test('normaliser: an invalid new-field value becomes null; the line is kept (and the lib agrees)', async () => {
  const lib: { normalizeDetectorAlert(raw: unknown): unknown } = await import('../../../../tests/publishVolumeLib.mjs' as string)
  const bad = { ...PRE_LINE, prevClose: 'x', session: 'PRE', priceSource: 7, priceAt: '07:34', preMarketVol: -5, preMarketChangePct: 'NaN' }
  const r = parseDetectorLine(JSON.stringify(bad))
  assert.ok(r.ok, 'a bad extra field never drops the tick')
  for (const k of ['prevClose', 'session', 'priceSource', 'priceAt', 'preMarketVol', 'preMarketChangePct'] as const) {
    assert.equal(r.alert[k], null, k)
  }
  assert.equal(r.alert.price, 121.2399)
  assert.deepEqual(normalizeDetectorAlert(bad), lib.normalizeDetectorAlert(bad))
  assert.equal(parseDetectorLine(JSON.stringify({ ...PRE_LINE, prevClose: 0 })).ok && (parseDetectorLine(JSON.stringify({ ...PRE_LINE, prevClose: 0 })) as any).alert.prevClose, null)
})

test('normaliser: every real sample line passes validation (skipped without the sample)', { skip: !existsSync(SAMPLE) }, () => {
  const lines = readFileSync(SAMPLE, 'utf8').split('\n').filter(Boolean)
  assert.ok(lines.length > 0)
  for (const l of lines) assert.equal(parseDetectorLine(l).ok, true)
})

test('parseDetectorLine: bad lines are dropped one by one with a reason, never the payload', () => {
  assert.deepEqual(parseDetectorLine('{not json'), { ok: false, why: 'json' })
  assert.deepEqual(parseDetectorLine('[1,2]'), { ok: false, why: 'json' })
  assert.deepEqual(parseDetectorLine('{"alertId":"a","alertKind":"cumVolume","eventType":"cross","ticker":"A US"}'), { ok: false, why: 'invalid' })
  assert.deepEqual(parseDetectorLine('{"alertId":"a","alertKind":"cumVolume","eventType":"cross","ticker":"A US","detectedAt":"2026-12-11T15:00:00Z","alertTimeEt":"25:99"}'), { ok: false, why: 'invalid' })
  assert.equal(parseDetectorLine(SYNTHETIC[1]).ok, true)
})

// ── Tail ─────────────────────────────────────────────────────────────────────

test('tail: missing file, partial last line, new bytes only, shrink restarts', () => {
  const fs = new MemFs()
  assert.deepEqual(readNewLines(fs, '/d/f', 0), { lines: [], ends: [], offset: 0, reset: false })
  fs.append('/d/f', 'a\nb\nc')
  let r = readNewLines(fs, '/d/f', 0)
  assert.deepEqual(r.lines, ['a', 'b'])
  assert.equal(r.offset, 4)
  r = readNewLines(fs, '/d/f', r.offset)
  assert.deepEqual(r.lines, [])
  fs.append('/d/f', 'c\r\n\nd\n')
  r = readNewLines(fs, '/d/f', 4)
  assert.deepEqual(r.lines, ['cc', 'd'])
  assert.deepEqual(r.ends, [8, 11], 'byte offset after each returned line (blank lines skipped)')
  fs.files.set('/d/f', Buffer.from('x\n'))
  r = readNewLines(fs, '/d/f', 12)
  assert.deepEqual(r, { lines: ['x'], ends: [2], offset: 2, reset: true })
})

// ── Status, queue ────────────────────────────────────────────────────────────

test('status: derived counts are the latest ratio per name; detector status line wins when present', () => {
  const book = new RatioBook()
  book.add(cum('A US', `${DATE}T15:00:00Z`, { cumRatio: 2.5 }))
  book.add(cum('A US', `${DATE}T15:10:00Z`, { cumRatio: 1.0 }))
  book.add(cum('B US', `${DATE}T15:00:00Z`, { cumRatio: 1.6 }))
  book.add(cum('C US', `${DATE}T15:00:00Z`, { cumRatio: null }))
  book.add(spike('D US', `${DATE}T15:00:00Z`))
  const now = etToUtcMs(DATE, 660)
  const s = derivedStatus(DATE, now, book)
  assert.deepEqual(s.countAtOrAbove, { '1.2': 1, '1.5': 1, '2.0': 0 })
  assert.equal(s.universeCount, 3)
  assert.equal(s.session, 'open')
  assert.equal(s.medianRatio, null)
  assert.equal(derivedStatus(DATE, etToUtcMs(DATE, 560), new RatioBook()).session, 'pre')
  const d = statusFromDetectorLine('{"asOf":"2026-12-11T15:42:15.5Z","session":"open","universeCount":2812,"medianRatio":1.08,"countAtOrAbove":{"1.2":10,"2.0":3},"baselineDays":20,"baselineMethod":"median","thresholdFloor":1.2}', DATE)
  assert.deepEqual(d, { sessionDate: DATE, asOf: '2026-12-11T15:42:15Z', session: 'open', universeCount: 2812, medianRatio: 1.08, countAtOrAbove: { '1.2': 10, '2.0': 3 }, baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2 })
  assert.equal(statusFromDetectorLine('{"asOf":"x","session":"open"}', DATE), null)
  assert.equal(statusFromDetectorLine('{"asOf":"2026-12-11T15:42:15Z","session":"lunch"}', DATE), null)
})

test('heartbeat window: Mon-Fri 09:00-16:30 ET only', () => {
  assert.equal(inHeartbeatWindow(etToUtcMs('2026-12-11', 539)), false)   // Fri 08:59
  assert.equal(inHeartbeatWindow(etToUtcMs('2026-12-11', 540)), true)    // Fri 09:00
  assert.equal(inHeartbeatWindow(etToUtcMs('2026-12-11', 989)), true)    // Fri 16:29
  assert.equal(inHeartbeatWindow(etToUtcMs('2026-12-11', 990)), false)   // Fri 16:30
  assert.equal(inHeartbeatWindow(etToUtcMs('2026-12-12', 600)), false)   // Sat
})

test('queue: when full, the oldest tick/update go first; cross, clear and spikes are kept', () => {
  const q = new AlertQueue(3)
  const at = (s: string) => `${DATE}T15:00:${s}Z`
  q.push(cum('A US', at('01'), { eventType: 'tick' }), cum('B US', at('02'), { eventType: 'cross' }), cum('C US', at('03'), { eventType: 'update' }))
  q.push(spike('D US', at('04')), cum('E US', at('05'), { eventType: 'clear' }))
  const left = q.takeAll().map(a => a.ticker)
  assert.deepEqual(left, ['B US', 'D US', 'E US'])
  assert.equal(q.dropped, 2)
  const q2 = new AlertQueue(1)
  q2.push(cum('A US', at('01'), { eventType: 'cross' }), cum('B US', at('02'), { eventType: 'clear' }))
  assert.equal(q2.length, 2, 'never drops cross/clear even above the limit')
})

// ── Publisher loop ───────────────────────────────────────────────────────────

const DIR = '/detector/alerts_cum'
const STATE = '/repo/local-dev/volume/publisher-state'
const line = (a: object) => JSON.stringify(a) + '\n'
const detLine = (ticker: string, hhmmss: string, extra: Record<string, unknown> = {}) => line({
  alertId: `${DATE}:${ticker}:cumVolume:${extra.eventType ?? 'tick'}:${hhmmss}`, alertKind: 'cumVolume', eventType: 'tick',
  ticker: `${ticker} US`, detectedAt: `${DATE}T${hhmmss}Z`, cumVol: 1000, baseCumVol: 500, cumRatio: 2, dayChangePct: 0.5,
  onWatchlist: true, threshold: 1.2, feed: 'test', ...extra,
})

function setup(opts: Partial<ConstructorParameters<typeof DetectorPublisher>[0]> = {}) {
  const fs = new MemFs()
  const target = new FakeTarget()
  const logs: string[] = []
  let now = etToUtcMs(DATE, 600) // Fri 2026-12-11 10:00 ET
  const pub = (o: Partial<ConstructorParameters<typeof DetectorPublisher>[0]> = {}) => new DetectorPublisher({
    dir: DIR, date: undefined, from: 'saved', stateDir: STATE, target, fs, now: () => now,
    sleep: async () => {}, random: () => 0.5, log: (l) => logs.push(l), ...opts, ...o,
  })
  return { fs, target, logs, pub, setNow: (ms: number) => { now = ms }, getNow: () => now }
}

test('publisher: heartbeat with no file and no alerts; nothing outside the window', async () => {
  const { target, pub, setNow } = setup()
  const p = pub()
  const r = await p.cycle()
  assert.equal(r.heartbeat, true)
  assert.equal(target.sent.length, 1)
  assert.deepEqual(target.sent[0].alerts, [])
  assert.equal(target.sent[0].status.session, 'open')
  assert.equal(target.sent[0].status.sessionDate, DATE)
  setNow(etToUtcMs('2026-12-12', 600)) // Saturday: no heartbeat
  const p2 = pub()
  await p2.cycle()
  assert.equal(target.sent.length, 1)
})

test('publisher: --from start sends existing lines, tails new ones, dedupes, tolerates a partial line', async () => {
  const { fs, target, pub } = setup()
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('AAA', '15:00:00') + detLine('BBB', '15:00:00', { eventType: 'cross', cumRatio: 3 }) + '{"partial":')
  fs.append(`${DIR}/${DATE}_spike5m.jsonl`, line({ ...JSON.parse(SYNTHETIC[0]) }))
  const p = pub({ from: 'start' })
  let r = await p.cycle()
  assert.equal(r.sentAlerts, 3)
  assert.equal(r.read, 3)
  fs.append(`${DIR}/${DATE}.jsonl`, '"x"}\n' + detLine('AAA', '15:00:00') + detLine('CCC', '15:01:00') + 'not json\n')
  r = await p.cycle()
  assert.equal(r.sentAlerts, 1, 'only CCC is new')
  assert.equal(r.duplicates, 1)
  assert.equal(r.invalid, 2, 'the completed partial line and the junk line')
  assert.deepEqual(target.alerts.map(a => a.ticker), ['AAA US', 'BBB US', 'ZZZ US', 'CCC US'])
  assert.equal(target.alerts[1].pctChange, 0.5, 'dayChangePct mapped')
  assert.deepEqual(target.sent.at(-1)!.status.countAtOrAbove, { '1.2': 3, '1.5': 3, '2.0': 3 })
})

test('publisher: pre-market ticks from 07:00 ET are sent (outside the 09:00-16:30 heartbeat window), session "pre"', async () => {
  const { fs, target, pub, setNow } = setup()
  setNow(etToUtcMs(DATE, 7 * 60 + 34)) // Fri 07:34 ET: no heartbeat window
  const p = pub({ from: 'start' })
  let r = await p.cycle()
  assert.equal(target.sent.length, 0, 'no heartbeat before 09:00')
  const pre = { ...PRE_LINE, alertId: `${DATE}:NVDA:cumVolume:tick:12:34:05`, detectedAt: `${DATE}T12:34:05Z`, priceAt: `${DATE}T12:34:01Z` }
  fs.append(`${DIR}/${DATE}.jsonl`, line(pre))
  r = await p.cycle()
  assert.equal(r.sentAlerts, 1)
  const sent = target.sent.at(-1)!
  assert.equal(sent.status.session, 'pre')
  assert.equal(sent.status.sessionDate, DATE)
  assert.equal(sent.alerts[0].session, 'pre')
  assert.equal(sent.alerts[0].prevClose, 119.22)
  assert.equal(sent.alerts[0].cumRatio, null)
  assert.deepEqual(sent.status.countAtOrAbove, { '1.2': 0, '1.5': 0, '2.0': 0 }, 'null ratios count nowhere')
})

test('publisher: cursor resumes after a restart without resending; --from end skips what is there', async () => {
  const { fs, target, pub } = setup()
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('AAA', '15:00:00') + detLine('BBB', '15:00:00'))
  await pub({ from: 'start' }).cycle()
  assert.equal(target.alerts.length, 2)
  const cursor = JSON.parse(fs.readText(`${STATE}/${DATE}.dev.json`)!)
  assert.equal(cursor.offsets.cum, fs.size(`${DIR}/${DATE}.jsonl`))
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('CCC', '15:01:00'))
  const r = await pub({ from: 'saved' }).cycle()   // a restart
  assert.equal(r.sentAlerts, 1)
  assert.deepEqual(target.alerts.map(a => a.ticker), ['AAA US', 'BBB US', 'CCC US'])
  assert.deepEqual(target.sent.at(-1)!.status.countAtOrAbove, { '1.2': 3, '1.5': 3, '2.0': 3 }, 'ratios rebuilt from the lines before the cursor')
  // --from end: nothing that is already in the file goes out
  const s2 = setup()
  s2.fs.append(`${DIR}/${DATE}.jsonl`, detLine('AAA', '15:00:00'))
  const r2 = await s2.pub({ from: 'end', stateDir: null }).cycle()
  assert.equal(r2.sentAlerts, 0)
  assert.equal(r2.heartbeat, true)
  // a cursor of another file layout is ignored (falls back to end)
  s2.fs.writeAtomic(`${STATE}/${DATE}.json`, JSON.stringify({ date: DATE, names: { cum: 'other', spike: 'x' }, offsets: { cum: 0, spike: 0 } }))
  assert.equal((await s2.pub({ from: 'saved' }).cycle()).sentAlerts, 0)
  assert.throws(() => s2.pub({ stateDir: `${DIR}/state` }), /must not be inside/)
})

test('publisher: big polls are chunked under the budget; every chunk carries the same status', async () => {
  const { fs, target, pub } = setup()
  const big = bigBatch(1300).alerts.map(a => line({ ...a, pctChange: undefined, dayChangePct: a.pctChange })).join('')
  fs.append(`${DIR}/${DATE}.jsonl`, big)
  const r = await pub({ from: 'start' }).cycle()
  assert.equal(r.sentAlerts, 1300)
  assert.ok(target.sent.length >= 5)
  for (const c of target.sent) {
    assert.ok(batchOutputBytes(c) <= CHUNK_BUDGET_BYTES)
    assert.deepEqual(c.status, target.sent[0].status)
  }
})

test('publisher: retries transient errors, requeues after retries run out, drops rejected chunks', async () => {
  const { fs, target, pub } = setup()
  const p = pub({ from: 'start' })
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('AAA', '15:00:00'))
  target.script = [{ kind: 'retry', reason: 'HTTP 503' }, { kind: 'ok' }]
  let r = await p.cycle()
  assert.equal(r.sentAlerts, 1)
  assert.equal(target.calls, 2)
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('BBB', '15:00:10'))
  target.script = Array(4).fill({ kind: 'retry', reason: 'network: TypeError' })
  r = await p.cycle()
  assert.equal(r.sentAlerts, 0)
  assert.equal(r.queued, 1)
  const cursorBefore = JSON.parse(fs.readText(`${STATE}/${DATE}.dev.json`)!).offsets.cum
  assert.ok(cursorBefore < fs.size(`${DIR}/${DATE}.jsonl`)!, 'cursor not moved past unsent lines')
  r = await p.cycle()
  assert.equal(r.sentAlerts, 1, 'sent on the next cycle')
  assert.equal(JSON.parse(fs.readText(`${STATE}/${DATE}.dev.json`)!).offsets.cum, fs.size(`${DIR}/${DATE}.jsonl`))
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('CCC', '15:00:20'))
  target.script = [{ kind: 'reject', reason: 'HTTP 400: alerts[0]...' }]
  r = await p.cycle()
  assert.equal(r.rejected, 1)
  assert.equal(r.queued, 0)
})

test('publisher: midnight ET switches to the new day files and flushes the old day first', async () => {
  const { fs, target, pub, setNow } = setup()
  setNow(etToUtcMs(DATE, 1439))
  const p = pub({ from: 'start', alwaysHeartbeat: true })
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('AAA', '15:00:00'))
  target.script = Array(4).fill({ kind: 'retry', reason: 'HTTP 503' })
  await p.cycle()
  assert.equal(p.queued, 1)
  setNow(etToUtcMs('2026-12-12', 1))
  fs.append(`${DIR}/2026-12-12.jsonl`, line({ ...JSON.parse(detLine('NEW', '05:00:30')), alertId: 'n1', detectedAt: '2026-12-12T05:00:30Z' }))
  const r = await p.cycle()
  assert.equal(p.currentDate, '2026-12-12')
  const old = target.sent.find(b => b.status.sessionDate === DATE)!
  assert.equal(old.status.session, 'closed')
  assert.deepEqual(old.alerts.map(a => a.ticker), ['AAA US'])
  const fresh = target.sent.filter(b => b.status.sessionDate === '2026-12-12').flatMap(b => b.alerts)
  assert.deepEqual(fresh.map(a => a.ticker), ['NEW US'])
  assert.equal(r.date, '2026-12-12')
})

test('publisher: logs carry counts only (no tickers, ids or headlines)', async () => {
  const { fs, logs, pub } = setup()
  fs.append(`${DIR}/${DATE}.jsonl`, detLine('SECRETTKR', '15:00:00', { newsHeadline: 'Private Headline' }) + 'junk\n')
  await pub({ from: 'start' }).cycle()
  assert.ok(logs.length > 0)
  for (const l of logs) assert.ok(!/SECRETTKR|Private Headline|cumVolume:/.test(l), l)
})

// ── Targets and credentials ──────────────────────────────────────────────────

test('dev target: only this machine; 400 is a reject, 5xx and network errors are retries', async () => {
  assert.throws(() => localPublishUrl('https://example.com/publishVolumeBatch'), ConfigError)
  assert.throws(() => localPublishUrl('http://user:pw@127.0.0.1:8790'), ConfigError)
  assert.equal(localPublishUrl('http://127.0.0.1:8790'), 'http://127.0.0.1:8790/publishVolumeBatch')
  const b = batch(`${DATE}T15:42:15Z`, [])
  const t = (status: number, body = '{}') => devTarget('http://localhost:8790', (async () => new Response(body, { status })) as typeof fetch)
  assert.deepEqual(await t(200).send(b), { kind: 'ok' })
  assert.equal((await t(400, '{"errors":["status.asOf: required"]}').send(b)).kind, 'reject')
  assert.equal((await t(503).send(b)).kind, 'retry')
  const down = devTarget('http://127.0.0.1:1', (async () => { throw new TypeError('fetch failed') }) as typeof fetch)
  assert.equal((await down.send(b)).kind, 'retry')
})

test('appsync target: SigV4 for service appsync, the mutation with AWSJSON as a string, errors by message only', async () => {
  assert.throws(() => appsyncUrl(undefined), ConfigError)
  assert.throws(() => appsyncUrl('http://example.invalid/graphql'), /https/)
  const calls: { url: string; init: RequestInit }[] = []
  let reply: { status: number; body: unknown } = { status: 200, body: { data: { publishVolumeBatch: { status: null, alerts: [] } } } }
  const fake = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(reply.body), { status: reply.status }) }) as unknown as typeof fetch
  const target = appsyncTarget({
    url: 'https://abcdefghijklmnopqrstuvwxyz.appsync-api.us-east-2.amazonaws.com/graphql', region: 'us-east-2',
    creds: () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fake-secret-for-tests' }), fetchImpl: fake,
    now: () => new Date('2026-12-11T15:42:15Z'),
  })
  const b = batch(`${DATE}T15:42:15Z`, [cum('NVDA US', `${DATE}T15:42:03Z`)])
  assert.deepEqual(await target.send(b), { kind: 'ok' })
  const h = calls[0].init.headers as Record<string, string>
  assert.match(h.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261211\/us-east-2\/appsync\/aws4_request, SignedHeaders=accept;host;x-amz-date, Signature=[0-9a-f]{64}$/)
  const sent = JSON.parse(String(calls[0].init.body))
  assert.equal(sent.query, PUBLISH_MUTATION)
  assert.equal(typeof sent.variables.status.countAtOrAbove, 'string')
  reply = { status: 200, body: { data: null, errors: [{ message: 'Invalid volume batch: alerts[0].ticker' }] } }
  assert.equal((await target.send(b)).kind, 'reject')
  reply = { status: 200, body: { data: null, errors: [{ errorType: 'Unauthorized', message: 'Not Authorized to access publishVolumeBatch on type Mutation' }] } }
  const u = await target.send(b)
  assert.equal(u.kind, 'retry')
  assert.ok(u.kind === 'retry' && !u.reason.includes('AKIDEXAMPLE'))
  reply = { status: 429, body: {} }
  assert.equal((await target.send(b)).kind, 'retry')
  reply = { status: 403, body: { errors: [{ message: 'The security token included in the request is invalid.' }] } }
  assert.equal((await target.send(b)).kind, 'retry')
})

test('credentials: env first, else one profile of a shared credentials file (temp file, fake keys)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'volume-creds-'))
  try {
    const file = join(dir, 'credentials')
    writeFileSync(file, [
      '[default]', 'aws_access_key_id = AKIDDEFAULT', 'aws_secret_access_key = default-secret', '',
      '# comment', '[jcnews-volume-publisher]', 'aws_access_key_id=AKIDPUBLISHER', 'aws_secret_access_key = pub/secret+x=',
      'aws_session_token = tok', '[other]', 'aws_access_key_id = AKIDOTHER',
    ].join('\n'))
    const text = readFileSync(file, 'utf8')
    assert.deepEqual(parseCredentialsProfile(text, 'jcnews-volume-publisher'), { accessKeyId: 'AKIDPUBLISHER', secretAccessKey: 'pub/secret+x=', sessionToken: 'tok' })
    assert.equal(parseCredentialsProfile(text, 'other'), null, 'incomplete profile')
    assert.equal(parseCredentialsProfile(text, 'missing'), null)
    const viaFile = resolveCredentials({ AWS_SHARED_CREDENTIALS_FILE: file }, 'jcnews-volume-publisher')
    assert.equal(viaFile.source, 'profile')
    assert.equal(viaFile.creds.accessKeyId, 'AKIDPUBLISHER')
    const viaEnv = resolveCredentials({ AWS_ACCESS_KEY_ID: 'AKIDENV', AWS_SECRET_ACCESS_KEY: 's', AWS_SHARED_CREDENTIALS_FILE: file }, 'jcnews-volume-publisher')
    assert.deepEqual(viaEnv, { creds: { accessKeyId: 'AKIDENV', secretAccessKey: 's' }, source: 'env' })
    assert.throws(() => resolveCredentials({ AWS_SHARED_CREDENTIALS_FILE: join(dir, 'nope') }, 'x'), ConfigError)
    try { resolveCredentials({ AWS_SHARED_CREDENTIALS_FILE: file }, 'other') } catch (e) {
      assert.ok(e instanceof ConfigError && !e.message.includes('AKIDOTHER') && !e.message.includes(dir))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
