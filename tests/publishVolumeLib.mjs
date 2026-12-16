/**
 * Pure helpers for tests/publish-volume.mjs (argument parsing, batch building, ramp steps, --set parsing, the
 * loopback-only URL guard, detector JSONL normalising for --replay). Node built-ins only, no I/O, no AWS.
 * Unit-tested in src/volume/__tests__/publishVolume.test.ts, which also runs every batch through validateBatch.
 *
 * Batches use the VolumeBatch contract of amplify/functions/volume-ingest/types.ts: tickers "XXX US", UTC ISO
 * times ending in Z, null (never "") for missing values.
 */

export const DEFAULT_URL = 'http://127.0.0.1:8790/publishVolumeBatch'
/** Baseline shares by "now" for a test name (above THIN_BASE = 20,000, so the ratio is not marked thin). */
export const DEFAULT_BASE = 1_000_000
export const SCORING_START_MIN = 585 // 09:45 ET
const OPEN_MIN = 570
const CLOSE_MIN = 960

/** 8 names from 0.3x to 9x, to see the whole stripe scale at once. */
export const SCENES = {
  spread: [
    ['NVDA US', 0.3], ['AAPL US', 0.6], ['TSLA US', 1.0], ['AMD US', 1.2],
    ['MEI US', 1.5], ['MSFT US', 2.0], ['COTY US', 4.0], ['JACK US', 9.0],
  ],
}

// ── ET clock (same algorithm as volumeCore.etParts / etToUtcMs) ──────────────

const etFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

/** ET date (YYYY-MM-DD), minutes since 00:00 ET and seconds of an instant. */
export function etParts(ms) {
  const p = {}
  for (const part of etFmt.formatToParts(new Date(ms))) p[part.type] = part.value
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute), second: Number(p.second) }
}

/** UTC instant of `minuteEt` (+ seconds) on ET date `date`, DST-aware. */
export function etToUtcMs(date, minuteEt, second = 0) {
  const [y, m, d] = date.split('-').map(Number)
  const base = Date.UTC(y, m - 1, d) + minuteEt * 60000 + second * 1000
  for (const offsetH of [5, 4]) {
    const cand = base + offsetH * 3600000
    const p = etParts(cand)
    if (p.date === date && p.minute === minuteEt % 1440) return cand
  }
  return base + 5 * 3600000
}

/** "2026-12-12T15:41:05Z" (seconds precision, as the detector writes). */
export const isoUtc = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')

export const parseHhmm = (s) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim())
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`expected HH:MM (ET), got "${s}"`)
  return Number(m[1]) * 60 + Number(m[2])
}

const fmtEt = (minute) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`

// ── URL guard ────────────────────────────────────────────────────────────────

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/**
 * The publish URL, forced onto this machine. Anything that is not http(s)://127.0.0.1 / localhost / [::1] is refused,
 * so this script can never reach AppSync or any other remote endpoint. A bare origin gets /publishVolumeBatch.
 */
export function localPublishUrl(raw = DEFAULT_URL) {
  let u
  try { u = new URL(raw) } catch { throw new Error(`--url: not a URL: ${raw}`) }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`--url: only http(s) on this machine is allowed (got ${u.protocol})`)
  if (!LOCAL_HOSTS.has(u.hostname)) throw new Error(`--url: refused, ${u.hostname} is not this machine (only 127.0.0.1 / localhost; this script never talks to AWS)`)
  if (u.username || u.password) throw new Error('--url: credentials in the URL are not allowed')
  if (u.pathname === '/' || u.pathname === '') u.pathname = '/publishVolumeBatch'
  return u.toString()
}

// ── Tickers, --set ───────────────────────────────────────────────────────────

const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-/]{0,14} [A-Z]{2}$/

/** "nvda" -> "NVDA US", "nvda us" -> "NVDA US". */
export function normTicker(raw) {
  let t = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
  if (t && !t.includes(' ')) t += ' US'
  if (!TICKER_RE.test(t)) throw new Error(`not a ticker: "${raw}" (expected e.g. "NVDA US")`)
  return t
}

export function parseRatio(raw, what = '--ratio') {
  const n = Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n) || n < 0) throw new Error(`${what}: expected a number >= 0, got "${raw}"`)
  return n
}

/** Day price change in percent ("+3.1", "-0.8", "0"): any finite number. */
export function parsePct(raw, what = '--pct') {
  const n = Number(raw)
  if (raw === undefined || raw === null || String(raw).trim() === '' || !Number.isFinite(n)) throw new Error(`${what}: expected a percent such as +3.1 or -0.8, got "${raw}"`)
  return n
}

/**
 * "NVDA US=1.5,AAPL US=0.6" -> [["NVDA US", 1.5], ["AAPL US", 0.6]].
 * "AAPL US=2.6@+3.1" -> [["AAPL US", 2.6, 3.1]] (ratio@pct: the day price change; the @pct part is optional).
 */
export function parseSet(raw) {
  const out = []
  for (const part of String(raw ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const i = part.lastIndexOf('=')
    if (i < 1) throw new Error(`--set: expected TICKER=RATIO or TICKER=RATIO@PCT, got "${part}"`)
    const name = part.slice(0, i).trim()
    const [ratioRaw, pctRaw, extra] = part.slice(i + 1).split('@')
    if (extra !== undefined) throw new Error(`--set ${name}: expected RATIO or RATIO@PCT, got "${part.slice(i + 1)}"`)
    const pair = [normTicker(name), parseRatio(ratioRaw, `--set ${name}`)]
    if (pctRaw !== undefined) pair.push(parsePct(pctRaw, `--set ${name} @pct`))
    out.push(pair)
  }
  if (!out.length) throw new Error('--set: no TICKER=RATIO pairs')
  return out
}

/** `steps` ratios from `from` to `to` (inclusive), evenly spaced on a log scale so the stripe moves evenly. */
export function rampSteps(from, to, steps) {
  if (!(from > 0) || !(to > 0)) throw new Error('--from / --to: expected numbers > 0')
  if (!Number.isInteger(steps) || steps < 2 || steps > 500) throw new Error('--steps: expected a whole number 2..500')
  const a = Math.log(from), b = Math.log(to)
  return Array.from({ length: steps }, (_, i) => Math.round(Math.exp(a + ((b - a) * i) / (steps - 1)) * 1000) / 1000)
}

// ── Arguments ────────────────────────────────────────────────────────────────

const VALUE_FLAGS = new Set(['--ticker', '--ratio', '--set', '--scene', '--scenario', '--from', '--to', '--steps', '--every',
  '--event', '--session', '--date', '--crossed-at', '--url', '--replay', '--speed', '--at', '--base', '--pct'])
const BOOL_FLAGS = new Set(['--clear', '--news', '--dry-run', '--help'])
const EVENTS = ['cross', 'update', 'clear', 'tick']
const SESSIONS = ['open', 'closed', 'pre']

export const USAGE = `Usage (local dev server only, no AWS):
  node tests/publish-volume.mjs --ticker "NVDA US" --ratio 1.5
  node tests/publish-volume.mjs --set "NVDA US=1.5,AAPL US=0.6,TSLA US=3"
  node tests/publish-volume.mjs --set "AAPL US=2.6@+3.1,MSFT US=3.4@-0.8"   (RATIO@PCT: with the day price change)
  node tests/publish-volume.mjs --ticker "NVDA US" --ratio 2.6 --pct -1.4
  node tests/publish-volume.mjs --scene spread
  node tests/publish-volume.mjs --scenario ramp --ticker "NVDA US" --from 0.5 --to 5 --steps 12 --every 5
  node tests/publish-volume.mjs --scenario fade --ticker "NVDA US" --from 3 --to 0.8 --steps 10 --every 5
  node tests/publish-volume.mjs --ticker "NVDA US" --clear
  node tests/publish-volume.mjs --replay FILE.jsonl[.gz] --speed 30
Options: --event cross|update|clear|tick  --session open|closed|pre  --date YYYY-MM-DD  --at HH:MM (ET time stamped
  on the batch; default now)  --crossed-at HH:MM  --news  --base N (baseline shares; < 20000 = thin)
  --pct N (day price change in percent for --ticker events, e.g. 2.3 or -1.4; default none, sent as null)
  --url http://127.0.0.1:8790  --dry-run (print the batch, send nothing)`

/** Parses argv (without node and the script path) into a plan. Throws Error with a readable message. */
export function parseArgs(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (BOOL_FLAGS.has(a)) { o[a.slice(2)] = true; continue }
    if (VALUE_FLAGS.has(a)) {
      const v = argv[i + 1]
      if (v === undefined || (v.startsWith('--') && v.length > 2)) throw new Error(`${a}: missing value`)
      o[a.slice(2)] = v
      i++
      continue
    }
    throw new Error(`unknown argument: ${a}`)
  }
  if (o.help) return { mode: 'help' }

  const url = localPublishUrl(o.url ?? DEFAULT_URL)
  if (o.event !== undefined && !EVENTS.includes(o.event)) throw new Error(`--event: expected ${EVENTS.join('|')}`)
  if (o.session !== undefined && !SESSIONS.includes(o.session)) throw new Error(`--session: expected ${SESSIONS.join('|')}`)
  if (o.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) throw new Error('--date: expected YYYY-MM-DD')
  const common = {
    url,
    dryRun: Boolean(o['dry-run']),
    event: o.event ?? null,
    session: o.session ?? 'open',
    date: o.date ?? null,
    atMin: o.at !== undefined ? parseHhmm(o.at) : null,
    crossedAtMin: o['crossed-at'] !== undefined ? parseHhmm(o['crossed-at']) : null,
    news: Boolean(o.news),
    base: o.base !== undefined ? parseRatio(o.base, '--base') : DEFAULT_BASE,
  }
  if (!(common.base > 0)) throw new Error('--base: expected a number > 0')

  const pct = o.pct !== undefined ? parsePct(o.pct) : null
  if (pct !== null && o.ticker === undefined) throw new Error('--pct applies to --ticker events (use TICKER=RATIO@PCT with --set)')
  const sources = ['ticker', 'set', 'scene', 'replay'].filter(k => o[k] !== undefined && !(k === 'ticker' && o.scenario))
  if (o.replay !== undefined) {
    if (sources.length > 1 || o.scenario) throw new Error('--replay cannot be combined with --ticker / --set / --scene / --scenario')
    const speed = o.speed !== undefined ? Number(o.speed) : 30
    if (!(speed > 0 && speed <= 10000)) throw new Error('--speed: expected a number > 0')
    return { ...common, mode: 'replay', file: o.replay, speed }
  }
  if (o.scenario !== undefined) {
    if (o.scenario !== 'ramp' && o.scenario !== 'fade') throw new Error('--scenario: expected ramp or fade')
    if (o.ticker === undefined) throw new Error(`--scenario ${o.scenario}: --ticker is required`)
    if (o.set !== undefined || o.scene !== undefined) throw new Error('--scenario cannot be combined with --set / --scene')
    const [dFrom, dTo] = o.scenario === 'ramp' ? [0.5, 5] : [3, 0.8]
    const from = o.from !== undefined ? parseRatio(o.from, '--from') : dFrom
    const to = o.to !== undefined ? parseRatio(o.to, '--to') : dTo
    const steps = o.steps !== undefined ? Number(o.steps) : 12
    const every = o.every !== undefined ? Number(o.every) : 5
    if (!(every > 0 && every <= 3600)) throw new Error('--every: expected seconds > 0')
    return { ...common, mode: 'steps', ticker: normTicker(o.ticker), ratios: rampSteps(from, to, steps), everySec: every, pct }
  }
  if (o.clear && o.ticker === undefined) throw new Error('--clear needs --ticker')
  if (sources.length !== 1) throw new Error('give exactly one of --ticker, --set, --scene, --replay (or --scenario with --ticker)')
  let pairs
  if (o.set !== undefined) pairs = parseSet(o.set)
  else if (o.scene !== undefined) {
    if (!SCENES[o.scene]) throw new Error(`--scene: unknown scene "${o.scene}" (known: ${Object.keys(SCENES).join(', ')})`)
    pairs = SCENES[o.scene].map(([t, r]) => [t, r])
  } else {
    const ticker = normTicker(o.ticker)
    if (o.clear) pairs = [[ticker, o.ratio !== undefined ? parseRatio(o.ratio) : 1.0]]
    else pairs = [[ticker, parseRatio(o.ratio)]]
    if (pct !== null) pairs[0].push(pct)
  }
  return { ...common, mode: 'once', pairs, event: o.clear ? 'clear' : common.event }
}

// ── Events and batches ───────────────────────────────────────────────────────

/** Default event per name in this run: cross the first time >= 1.2x, clear below 1.1x after a cross, tick otherwise. */
export function autoEvent(crossed, ticker, ratio) {
  if (!crossed.has(ticker) && ratio >= 1.2) { crossed.add(ticker); return 'cross' }
  if (crossed.has(ticker) && ratio < 1.1) { crossed.delete(ticker); return 'clear' }
  return 'tick'
}

/** The ET date and minute/second the batch is stamped with: --date / --at, or now. */
export function batchClock({ date, atMin }, nowMs) {
  const now = etParts(nowMs)
  const d = date ?? now.date
  const minute = atMin ?? now.minute
  const second = atMin !== null && atMin !== undefined ? 0 : now.second
  return { date: d, minute, ms: etToUtcMs(d, minute, second) }
}

let seq = 0

/** One cumVolume VolumeAlert (every contract field present; null where not applicable). */
export function buildAlert({ ticker, ratio, eventType, date, atMs, minuteEt, base = DEFAULT_BASE, crossedAtMin = null, news = false, pct = null }) {
  const cumVol = Math.round(base * ratio)
  const crossIso = (level) => {
    if (!(ratio >= level)) return null
    return isoUtc(crossedAtMin !== null ? etToUtcMs(date, crossedAtMin) : atMs)
  }
  const detectedAt = isoUtc(atMs)
  seq = (seq + 1) % 1000
  return {
    alertId: `${date}:${ticker.split(' ')[0]}:cumVolume:${eventType}:${detectedAt.slice(11, 19)}:t${seq}`,
    alertKind: 'cumVolume',
    eventType,
    ticker,
    onWatchlist: true,
    detectedAt,
    minuteEt,
    cumVol,
    baseCumVol: base,
    cumRatio: Math.round(ratio * 1000) / 1000,
    price: null,
    pctChange: pct,
    firstCrossedAt12: crossIso(1.2),
    firstCrossedAt2: crossIso(2),
    firstCrossedAt5: crossIso(5),
    newsPrior120m: news ? true : null,
    newsHeadline: null,
    newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null,
    strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
  }
}

/** Status block for a batch of test names. medianRatio is null: a handful of test names say nothing about the market. */
export function buildStatus({ date, atMs, session, alerts }) {
  const ratios = alerts.map(a => a.cumRatio).filter(r => typeof r === 'number')
  const at = (lvl) => ratios.filter(r => r >= lvl).length
  return {
    sessionDate: date,
    asOf: isoUtc(atMs),
    session,
    universeCount: ratios.length || null,
    medianRatio: null,
    countAtOrAbove: { '1.2': at(1.2), '1.5': at(1.5), '2.0': at(2) },
    baselineDays: null,
    baselineMethod: null,
    thresholdFloor: null,
  }
}

/** A batch for [ticker, ratio] or [ticker, ratio, pct] pairs at one instant. `crossed` carries the auto-event state across a run. */
export function buildBatch(pairs, plan, nowMs, crossed = new Set()) {
  const clk = batchClock(plan, nowMs)
  const alerts = pairs.map(([ticker, ratio, pct = null]) => buildAlert({
    pct,
    ticker, ratio, eventType: plan.event ?? autoEvent(crossed, ticker, ratio),
    date: clk.date, atMs: clk.ms, minuteEt: clk.minute,
    base: plan.base, crossedAtMin: plan.crossedAtMin, news: plan.news,
  }))
  return { status: buildStatus({ date: clk.date, atMs: clk.ms, session: plan.session, alerts }), alerts }
}

/** Before 09:45 ET the UI shows "warming up" (nothing scored yet): a hint for the console. */
export function warmupHint(batch) {
  const m = etParts(Date.parse(batch.status.asOf)).minute
  return batch.status.session === 'open' && m < SCORING_START_MIN
    ? `note: ${fmtEt(m)} ET is before 9:45 AM ET, so the UI shows "warming up". Add --at 10:30 to stamp a market-hours time.`
    : null
}

/** "2026-12-12 10:41:05 ET session=open alerts=2 (cross 1, tick 1) NVDA=1.5x AAPL=0.6x". Counts and ratios only. */
export function summaryLine(batch, maxNames = 8) {
  const n = {}
  for (const a of batch.alerts) {
    const k = a.alertKind === 'spike5m' ? 'spike' : a.eventType
    n[k] = (n[k] ?? 0) + 1
  }
  const kinds = Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ')
  const names = batch.alerts.filter(a => a.alertKind === 'cumVolume')
    .map(a => `${a.ticker.replace(/ US$/, '')}=${a.cumRatio === null ? '–' : `${Number(a.cumRatio.toFixed(2))}x`}`)
  const more = names.length > maxNames ? ` +${names.length - maxNames} more` : ''
  const p = etParts(Date.parse(batch.status.asOf))
  const t = `${fmtEt(p.minute)}:${String(p.second).padStart(2, '0')}`
  return `${batch.status.sessionDate} ${t} ET session=${batch.status.session} alerts=${batch.alerts.length}${kinds ? ` (${kinds})` : ''}${names.length ? ` ${names.slice(0, maxNames).join(' ')}${more}` : ''}`
}

// ── Replay of the detector's own JSONL (read-only) ───────────────────────────

const FIELDS = ['alertId', 'alertKind', 'eventType', 'ticker', 'onWatchlist', 'detectedAt', 'minuteEt', 'cumVol', 'baseCumVol',
  'cumRatio', 'price', 'pctChange', 'firstCrossedAt12', 'firstCrossedAt2', 'firstCrossedAt5', 'newsPrior120m', 'newsHeadline',
  'newsAt', 'volMult', 'moveMult', 'ret5ExcessPct', 'ret5RawPct', 'vol5', 'baseVol5', 'strict10', 'optFlag', 'optDtdRatio',
  'optContractsDtd', 'prevClose', 'session', 'priceSource', 'priceAt', 'preMarketVol', 'preMarketChangePct']
const TIMES = ['detectedAt', 'firstCrossedAt12', 'firstCrossedAt2', 'firstCrossedAt5', 'newsAt']
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/
const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The six pre-market fields (NPT-16), validated loosely as preMarketFields in volumeCore.ts (parity test). */
function preMarketFields(v) {
  const prevClose = finiteOrNull(v.prevClose)
  const vol = finiteOrNull(v.preMarketVol)
  let priceAt = null
  if (typeof v.priceAt === 'string') {
    const t = v.priceAt.trim().replace(/\.\d+Z$/, 'Z').replace(/(\.\d+)?\+00:00$/, 'Z')
    if (ISO_UTC.test(t) && Number.isFinite(Date.parse(t))) priceAt = t
  }
  return {
    prevClose: prevClose !== null && prevClose > 0 ? prevClose : null,
    session: v.session === 'pre' || v.session === 'rth' ? v.session : null,
    priceSource: typeof v.priceSource === 'string' && v.priceSource.length > 0 && v.priceSource.length <= 40 ? v.priceSource : null,
    priceAt,
    preMarketVol: vol !== null && vol >= 0 ? vol : null,
    preMarketChangePct: finiteOrNull(v.preMarketChangePct),
  }
}

const toBool = (v) => (v === true || v === 'Y' || v === 'y' || v === 'true' ? true
  : v === false || v === 'N' || v === 'n' || v === 'false' ? false : null)
const blankToNull = (v) => (v === undefined || v === '' ? null : v)

/**
 * One detector JSONL line -> the VolumeAlert contract. The detector/branch name differences are mapped here
 * (there is no shared normaliser in the repo yet): dayChangePct -> pctChange, spike5m eventType "spike" -> "cross",
 * optFlag "Y"/"N" -> boolean, minuteEt from alertTimeEt (or detectedAt), extra fields (threshold, feed, source,
 * alertTimeEt, inStudyWindow) dropped. The dev server's validateBatch still has the final say.
 */
export function normalizeDetectorAlert(raw) {
  const a = {}
  for (const k of FIELDS) a[k] = blankToNull(raw[k])
  if (a.pctChange === null && raw.dayChangePct !== undefined) a.pctChange = blankToNull(raw.dayChangePct)
  if (a.alertKind === 'spike5m' && a.eventType === 'spike') a.eventType = 'cross'
  if (a.alertKind === 'cumVolume' && !a.eventType) a.eventType = 'tick'
  for (const k of ['onWatchlist', 'newsPrior120m', 'strict10', 'optFlag']) a[k] = a[k] === null ? null : toBool(a[k])
  if (a.minuteEt === null) {
    if (typeof raw.alertTimeEt === 'string' && /^\d{1,2}:\d{2}/.test(raw.alertTimeEt)) a.minuteEt = parseHhmm(raw.alertTimeEt.slice(0, 5))
    else if (a.detectedAt) a.minuteEt = etParts(Date.parse(a.detectedAt)).minute
  }
  if (typeof a.ticker === 'string') {
    const t = a.ticker.trim().toUpperCase().replace(/\s+/g, ' ')
    a.ticker = t.includes(' ') ? t : `${t} US`
  }
  for (const k of TIMES) if (typeof a[k] === 'string') a[k] = a[k].replace(/\.\d+Z$/, 'Z').replace(/\+00:00$/, 'Z')
  Object.assign(a, preMarketFields(a))
  return a
}

/** Moves an alert from one ET date to another (same ET clock time), so a past day replays as "today". */
export function shiftAlertDate(a, fromDate, toDate) {
  if (fromDate === toDate) return a
  const delta = etToUtcMs(toDate, 0) - etToUtcMs(fromDate, 0)
  const out = { ...a }
  // priceAt (pre-market ticks) moves too, so a replayed pre-market trade is a trade "today".
  for (const k of [...TIMES, 'priceAt']) if (typeof out[k] === 'string') out[k] = isoUtc(Date.parse(out[k]) + delta)
  if (typeof out.alertId === 'string' && out.alertId.startsWith(fromDate)) out.alertId = toDate + out.alertId.slice(fromDate.length)
  return out
}

/**
 * Detector JSONL text -> one batch per detector minute, in time order, shifted onto `toDate` (default: keep the
 * file's own date). Lines that are not JSON objects are counted and skipped.
 */
export function replayBatches(text, { toDate = null } = {}) {
  const alerts = []
  let skipped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let raw
    try { raw = JSON.parse(line) } catch { skipped++; continue }
    if (!raw || typeof raw !== 'object' || !raw.detectedAt) { skipped++; continue }
    alerts.push(normalizeDetectorAlert(raw))
  }
  alerts.sort((x, y) => Date.parse(x.detectedAt) - Date.parse(y.detectedAt))
  const groups = new Map()
  for (const a of alerts) {
    const p = etParts(Date.parse(a.detectedAt))
    const fromDate = p.date
    const date = toDate ?? fromDate
    const s = shiftAlertDate(a, fromDate, date)
    const key = `${date} ${p.minute}`
    if (!groups.has(key)) groups.set(key, { date, minute: p.minute, alerts: [] })
    groups.get(key).alerts.push(s)
  }
  const batches = []
  for (const g of groups.values()) {
    for (let i = 0; i < g.alerts.length; i += 5000) {
      const chunk = g.alerts.slice(i, i + 5000)
      const lastMs = Math.max(...chunk.map(a => Date.parse(a.detectedAt)))
      const session = g.minute < OPEN_MIN ? 'pre' : g.minute < CLOSE_MIN ? 'open' : 'closed'
      batches.push({ status: buildStatus({ date: g.date, atMs: lastMs, session, alerts: chunk }), alerts: chunk })
    }
  }
  return { batches, skipped, count: alerts.length }
}
