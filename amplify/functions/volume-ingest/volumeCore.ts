/**
 * Pure logic for the Volume page backend: batch validation, batch reduction (latest state per ticker,
 * 5-minute curve points, spikes) and snapshot shaping. No I/O, no Node or browser APIs, so the same code runs
 * in the AppSync Lambda, the local dev server and the UI (src/volume imports it).
 */
import {
  ALERT_KINDS, ALERT_SESSIONS, EVENT_TYPES, SESSION_PHASES,
  type CurvePoint, type TickerCurve, type VolumeAlert, type VolumeBatch, type VolumeSnapshot, type VolumeStatus,
} from './types'

// ── ET clock ─────────────────────────────────────────────────────────────────

/** 09:30 ET, 09:35 ET (scoring starts after the 5-minute warm-up), 09:45 ET (legacy first-ratio time), 16:00 ET, as minutes since 00:00 ET. */
export const OPEN_MIN = 570
export const SCORING_START_MIN = 575
/** If the detector still sends its first ratios at 09:45, null-ratio 09:30-09:44 ticks stay pre-open until then. */
export const SCORING_FALLBACK_MIN = 585
export const CLOSE_MIN = 960
/** 5-minute curve buckets. */
export const CURVE_STEP_MIN = 5
/** Upper bound on curve points kept per ticker (78 regular-session buckets plus slack). */
export const MAX_CURVE_POINTS = 96
/** Snapshot returns the requested tickers plus at most this many market names by ratio. */
export const SNAPSHOT_MARKET_LIMIT = 300
/** Snapshot returns at most this many spikes (newest first). */
export const SNAPSHOT_SPIKE_LIMIT = 500
/** One batch may hold at most this many alerts (worst case ~1,300 crosses at the first scored minute plus ticks). */
export const MAX_ALERTS_PER_BATCH = 6000

let etFmt: Intl.DateTimeFormat | null = null
function etFormatter(): Intl.DateTimeFormat {
  etFmt ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  })
  return etFmt
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** ET calendar date (YYYY-MM-DD), minutes since 00:00 ET and weekday (0 = Sunday) of an instant. */
export function etParts(ms: number): { date: string; minute: number; weekday: number } {
  const p: Record<string, string> = {}
  for (const part of etFormatter().formatToParts(new Date(ms))) p[part.type] = part.value
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minute: Number(p.hour) * 60 + Number(p.minute),
    weekday: WEEKDAYS.indexOf(p.weekday),
  }
}

/** The UTC instant of `minuteEt` (minutes since 00:00 ET) on ET date `date` (DST-aware). */
export function etToUtcMs(date: string, minuteEt: number): number {
  const [y, m, d] = date.split('-').map(Number)
  const base = Date.UTC(y, m - 1, d) + minuteEt * 60000
  for (const offsetH of [5, 4]) {
    const cand = base + offsetH * 3600000
    const p = etParts(cand)
    if (p.date === date && p.minute === minuteEt % 1440) return cand
  }
  return base + 5 * 3600000
}

/** Session phase for a minute of the ET day (no holiday calendar: the detector's status is authoritative). */
export function phaseAtMinute(minuteEt: number): 'pre' | 'open' | 'closed' {
  return minuteEt < OPEN_MIN ? 'pre' : minuteEt < CLOSE_MIN ? 'open' : 'closed'
}

// ── Validation ───────────────────────────────────────────────────────────────

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
/** "AAPL US", "BRK.B US", "BF/B US": symbol, one space, 2-letter country. */
export const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-/]{0,14} [A-Z]{2}$/

export type ValidationResult = { ok: true; batch: VolumeBatch } | { ok: false; errors: string[] }

class Errors {
  list: string[] = []
  add(msg: string) { if (this.list.length < 25) this.list.push(msg) }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const blank = (v: unknown) => v === undefined || v === null || v === ''

function num(v: unknown, path: string, e: Errors): number | null {
  if (blank(v)) return null
  if (typeof v === 'number' && Number.isFinite(v)) return v
  e.add(`${path}: expected a finite number or null`)
  return null
}

function bool(v: unknown, path: string, e: Errors): boolean | null {
  if (blank(v)) return null
  if (typeof v === 'boolean') return v
  e.add(`${path}: expected true, false or null`)
  return null
}

function str(v: unknown, path: string, e: Errors, max = 1000): string | null {
  if (blank(v)) return null
  if (typeof v === 'string' && v.length <= max) return v
  e.add(`${path}: expected a string (max ${max} chars) or null`)
  return null
}

function isoTime(v: unknown, path: string, e: Errors, required = false): string | null {
  if (blank(v)) {
    if (required) e.add(`${path}: required (UTC ISO time ending in Z)`)
    return null
  }
  if (typeof v === 'string' && ISO_UTC.test(v) && Number.isFinite(Date.parse(v))) return v
  e.add(`${path}: expected a UTC ISO time ending in Z`)
  return null
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string, e: Errors): T | null {
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T
  e.add(`${path}: expected one of ${allowed.join(', ')}`)
  return null
}

/** AWSJSON arrives as a JSON string through AppSync (and double-encoded when a Lambda returns a JSON string). */
function counts(v: unknown, path: string, e: Errors): Record<string, number> | null {
  if (blank(v)) return null
  let obj: unknown = v
  for (let i = 0; i < 2 && typeof obj === 'string'; i++) {
    try { obj = JSON.parse(obj) } catch { e.add(`${path}: invalid JSON`); return null }
  }
  if (obj === null) return null
  if (!isObj(obj)) { e.add(`${path}: expected an object of threshold -> count`); return null }
  const out: Record<string, number> = {}
  for (const [k, n] of Object.entries(obj)) {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) { e.add(`${path}.${k}: expected a count`); continue }
    out[k] = n
  }
  return out
}

export function normalizeTicker(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim().toUpperCase().replace(/\s+/g, ' ')
  return TICKER_RE.test(t) ? t : null
}

function validateStatus(v: unknown, e: Errors): VolumeStatus | null {
  if (!isObj(v)) { e.add('status: required object'); return null }
  const sessionDate = typeof v.sessionDate === 'string' && DATE_ONLY.test(v.sessionDate) ? v.sessionDate : null
  if (!sessionDate) e.add('status.sessionDate: expected YYYY-MM-DD')
  const asOf = isoTime(v.asOf, 'status.asOf', e, true)
  const session = oneOf(v.session, SESSION_PHASES, 'status.session', e)
  const status: VolumeStatus = {
    sessionDate: sessionDate ?? '',
    asOf: asOf ?? '',
    session: session ?? 'closed',
    universeCount: num(v.universeCount, 'status.universeCount', e),
    medianRatio: num(v.medianRatio, 'status.medianRatio', e),
    countAtOrAbove: counts(v.countAtOrAbove, 'status.countAtOrAbove', e),
    baselineDays: num(v.baselineDays, 'status.baselineDays', e),
    baselineMethod: str(v.baselineMethod, 'status.baselineMethod', e, 40),
    thresholdFloor: num(v.thresholdFloor, 'status.thresholdFloor', e),
  }
  return status
}

/** The pre-market fields, as they are read and validated (loosely). */
export const PRE_MARKET_FIELDS = ['prevClose', 'session', 'priceSource', 'priceAt', 'preMarketVol', 'preMarketChangePct'] as const
export type PreMarketFields = Required<Pick<VolumeAlert, typeof PRE_MARKET_FIELDS[number]>>

const finiteOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * The six pre-market fields (NPT-16), validated loosely: a missing or invalid value becomes null and never rejects the
 * alert (a price tick must not be lost because of one bad extra field). prevClose must be > 0, preMarketVol >= 0;
 * session "pre" / "rth"; priceSource a short string; priceAt a UTC ISO time (fractional seconds and +00:00 are
 * normalised to "...Z", as the publisher does for the other times).
 */
export function preMarketFields(v: Record<string, unknown>): PreMarketFields {
  const prevClose = finiteOrNull(v.prevClose)
  const vol = finiteOrNull(v.preMarketVol)
  let priceAt: string | null = null
  if (typeof v.priceAt === 'string') {
    const t = v.priceAt.trim().replace(/\.\d+Z$/, 'Z').replace(/(\.\d+)?\+00:00$/, 'Z')
    if (ISO_UTC.test(t) && Number.isFinite(Date.parse(t))) priceAt = t
  }
  return {
    prevClose: prevClose !== null && prevClose > 0 ? prevClose : null,
    session: typeof v.session === 'string' && (ALERT_SESSIONS as readonly string[]).includes(v.session) ? v.session as PreMarketFields['session'] : null,
    priceSource: typeof v.priceSource === 'string' && v.priceSource.length > 0 && v.priceSource.length <= 40 ? v.priceSource : null,
    priceAt,
    preMarketVol: vol !== null && vol >= 0 ? vol : null,
    preMarketChangePct: finiteOrNull(v.preMarketChangePct),
  }
}

function validateAlert(v: unknown, i: number, e: Errors): VolumeAlert | null {
  const p = `alerts[${i}]`
  if (!isObj(v)) { e.add(`${p}: expected an object`); return null }
  const alertId = typeof v.alertId === 'string' && v.alertId.length > 0 && v.alertId.length <= 200 ? v.alertId : null
  if (!alertId) e.add(`${p}.alertId: required string (max 200 chars)`)
  const alertKind = oneOf(v.alertKind, ALERT_KINDS, `${p}.alertKind`, e)
  const eventType = oneOf(v.eventType, EVENT_TYPES, `${p}.eventType`, e)
  if (alertKind === 'spike5m' && eventType && eventType !== 'cross') e.add(`${p}.eventType: spike5m alerts use "cross" only`)
  const ticker = normalizeTicker(v.ticker)
  if (!ticker) e.add(`${p}.ticker: expected "XXX US" form`)
  const detectedAt = isoTime(v.detectedAt, `${p}.detectedAt`, e, true)
  const minuteEt = num(v.minuteEt, `${p}.minuteEt`, e)
  if (minuteEt !== null && !(Number.isInteger(minuteEt) && minuteEt >= 0 && minuteEt < 1440)) e.add(`${p}.minuteEt: expected 0..1439`)
  const a: VolumeAlert = {
    alertId: alertId ?? '',
    alertKind: alertKind ?? 'cumVolume',
    eventType: eventType ?? 'tick',
    ticker: ticker ?? '',
    onWatchlist: bool(v.onWatchlist, `${p}.onWatchlist`, e),
    detectedAt: detectedAt ?? '',
    minuteEt,
    cumVol: num(v.cumVol, `${p}.cumVol`, e),
    baseCumVol: num(v.baseCumVol, `${p}.baseCumVol`, e),
    cumRatio: num(v.cumRatio, `${p}.cumRatio`, e),
    price: num(v.price, `${p}.price`, e),
    pctChange: num(v.pctChange, `${p}.pctChange`, e),
    firstCrossedAt12: isoTime(v.firstCrossedAt12, `${p}.firstCrossedAt12`, e),
    firstCrossedAt2: isoTime(v.firstCrossedAt2, `${p}.firstCrossedAt2`, e),
    firstCrossedAt5: isoTime(v.firstCrossedAt5, `${p}.firstCrossedAt5`, e),
    newsPrior120m: bool(v.newsPrior120m, `${p}.newsPrior120m`, e),
    newsHeadline: str(v.newsHeadline, `${p}.newsHeadline`, e, 1000),
    newsAt: isoTime(v.newsAt, `${p}.newsAt`, e),
    volMult: num(v.volMult, `${p}.volMult`, e),
    moveMult: num(v.moveMult, `${p}.moveMult`, e),
    ret5ExcessPct: num(v.ret5ExcessPct, `${p}.ret5ExcessPct`, e),
    ret5RawPct: num(v.ret5RawPct, `${p}.ret5RawPct`, e),
    vol5: num(v.vol5, `${p}.vol5`, e),
    baseVol5: num(v.baseVol5, `${p}.baseVol5`, e),
    strict10: bool(v.strict10, `${p}.strict10`, e),
    optFlag: bool(v.optFlag, `${p}.optFlag`, e),
    optDtdRatio: num(v.optDtdRatio, `${p}.optDtdRatio`, e),
    optContractsDtd: num(v.optContractsDtd, `${p}.optContractsDtd`, e),
    ...preMarketFields(v),
  }
  for (const k of ['cumVol', 'baseCumVol', 'cumRatio', 'vol5', 'baseVol5'] as const) {
    const n = a[k]
    if (n !== null && n < 0) e.add(`${p}.${k}: must not be negative`)
  }
  return a
}

/**
 * Checks a publishVolumeBatch payload against the 4.1 contract and returns a normalised copy (tickers
 * upper-cased, "" and undefined turned into null). Any error rejects the whole batch: the detector must not
 * half-apply a poll.
 */
export function validateBatch(input: unknown): ValidationResult {
  const e = new Errors()
  if (!isObj(input)) return { ok: false, errors: ['batch: expected an object { status, alerts }'] }
  const status = validateStatus(input.status, e)
  const rawAlerts = input.alerts ?? []
  if (!Array.isArray(rawAlerts)) {
    e.add('alerts: expected an array')
  } else if (rawAlerts.length > MAX_ALERTS_PER_BATCH) {
    e.add(`alerts: at most ${MAX_ALERTS_PER_BATCH} per batch`)
  }
  const alerts = Array.isArray(rawAlerts) && rawAlerts.length <= MAX_ALERTS_PER_BATCH
    ? rawAlerts.map((a, i) => validateAlert(a, i, e)).filter((a): a is VolumeAlert => a !== null)
    : []
  if (e.list.length || !status) return { ok: false, errors: e.list.length ? e.list : ['status: invalid'] }
  return { ok: true, batch: { status, alerts } }
}

// ── Reduction ────────────────────────────────────────────────────────────────

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN)

function earliest(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return ms(a) <= ms(b) ? a : b
}

/**
 * Latest cumVolume state for one ticker. The newer event wins; the first-crossed times keep the earliest
 * value seen, so a later event without them never erases "crossed 2x at 10:21".
 */
export function mergeLatest(prev: VolumeAlert | undefined, next: VolumeAlert): VolumeAlert {
  if (!prev) return next
  const newer = ms(next.detectedAt) >= ms(prev.detectedAt) ? next : prev
  return {
    ...newer,
    firstCrossedAt12: earliest(prev.firstCrossedAt12, next.firstCrossedAt12),
    firstCrossedAt2: earliest(prev.firstCrossedAt2, next.firstCrossedAt2),
    firstCrossedAt5: earliest(prev.firstCrossedAt5, next.firstCrossedAt5),
  }
}

const bucketOf = (m: number) => m - (m % CURVE_STEP_MIN)

/**
 * Adds an alert's (cumVol, baseCumVol) to a 5-minute curve. One point per bucket: a later update inside the
 * same 5 minutes replaces the earlier one. Returns the same array when nothing changes.
 */
export function addCurvePoint(points: CurvePoint[], a: VolumeAlert): CurvePoint[] {
  if (a.alertKind !== 'cumVolume' || a.minuteEt === null || a.cumVol === null || a.baseCumVol === null) return points
  const b = bucketOf(a.minuteEt)
  const i = points.findIndex(p => bucketOf(p.m) === b)
  if (i >= 0) {
    if (points[i].m > a.minuteEt) return points
    if (points[i].m === a.minuteEt && points[i].cum === a.cumVol && points[i].base === a.baseCumVol) return points
  }
  const pt = { m: a.minuteEt, cum: a.cumVol, base: a.baseCumVol }
  const next = i >= 0 ? points.map((p, j) => (j === i ? pt : p)) : [...points, pt].sort((x, y) => x.m - y.m)
  return next.length > MAX_CURVE_POINTS ? next.slice(next.length - MAX_CURVE_POINTS) : next
}

export interface ReducedBatch {
  status: VolumeStatus
  /** New latest state for every ticker touched by a cumVolume alert. */
  latest: VolumeAlert[]
  /** Curves that gained or changed a point. */
  curves: TickerCurve[]
  /** spike5m alerts in the batch (deduped by alertId). */
  spikes: VolumeAlert[]
}

export interface PrevState {
  latest: (ticker: string) => VolumeAlert | undefined
  curve: (ticker: string) => CurvePoint[] | undefined
}

/** Applies one batch to the previous per-ticker state. Alerts are applied oldest first. */
export function reduceBatch(batch: VolumeBatch, prev: PrevState): ReducedBatch {
  const latest = new Map<string, VolumeAlert>()
  const curves = new Map<string, CurvePoint[]>()
  const spikes = new Map<string, VolumeAlert>()
  const ordered = batch.alerts.slice().sort((a, b) => ms(a.detectedAt) - ms(b.detectedAt))
  for (const a of ordered) {
    if (a.alertKind === 'spike5m') { spikes.set(a.alertId, a); continue }
    latest.set(a.ticker, mergeLatest(latest.get(a.ticker) ?? prev.latest(a.ticker), a))
    const before = curves.get(a.ticker) ?? prev.curve(a.ticker) ?? []
    const after = addCurvePoint(before, a)
    if (after !== before) curves.set(a.ticker, after)
  }
  return {
    status: batch.status,
    latest: [...latest.values()],
    curves: [...curves.entries()].map(([ticker, points]) => ({ ticker, points })),
    spikes: [...spikes.values()],
  }
}

/** Keep the newer status; a batch for a later session date always wins. */
export function newerStatus(a: VolumeStatus | null, b: VolumeStatus | null): VolumeStatus | null {
  if (!a) return b
  if (!b) return a
  if (a.sessionDate !== b.sessionDate) return a.sessionDate > b.sessionDate ? a : b
  return ms(b.asOf) >= ms(a.asOf) ? b : a
}

// ── Snapshot ─────────────────────────────────────────────────────────────────

export interface SnapshotArgs {
  /** 'watchlist' = only `tickers`; anything else = `tickers` plus the top market names. */
  scope?: string | null
  tickers?: (string | null)[] | null
  sessionDate?: string | null
  marketLimit?: number
}

/** Requested tickers (normalised, deduped, at most 500). */
export function requestedTickers(args: SnapshotArgs): string[] {
  const out = new Set<string>()
  for (const t of args.tickers ?? []) {
    const n = normalizeTicker(t)
    if (n) out.add(n)
    if (out.size >= 500) break
  }
  return [...out]
}

/** Higher ratio first; ties by dollar volume, then ticker, so the order is stable. */
export function byRatioDesc(a: VolumeAlert, b: VolumeAlert): number {
  return ((b.cumRatio ?? -1) - (a.cumRatio ?? -1)) ||
    (((b.price ?? 0) * (b.cumVol ?? 0)) - ((a.price ?? 0) * (a.cumVol ?? 0))) ||
    a.ticker.localeCompare(b.ticker)
}

/** The states a snapshot returns: every requested ticker that has a state, plus the top market names by ratio. */
export function selectSnapshotStates(all: VolumeAlert[], args: SnapshotArgs): VolumeAlert[] {
  const wanted = new Set(requestedTickers(args))
  const mine = all.filter(a => wanted.has(a.ticker))
  if (args.scope === 'watchlist') return mine.sort(byRatioDesc)
  const limit = Math.max(0, Math.min(args.marketLimit ?? SNAPSHOT_MARKET_LIMIT, SNAPSHOT_MARKET_LIMIT))
  const market = all.filter(a => !wanted.has(a.ticker)).sort(byRatioDesc).slice(0, limit)
  return [...mine, ...market].sort(byRatioDesc)
}

export function assembleSnapshot(parts: {
  status: VolumeStatus | null
  latest: VolumeAlert[]
  curves: TickerCurve[]
  spikes: VolumeAlert[]
}): VolumeSnapshot {
  const keep = new Set(parts.latest.map(a => a.ticker))
  return {
    sessionDate: parts.status?.sessionDate ?? null,
    status: parts.status,
    latest: parts.latest,
    curves: parts.curves.filter(c => keep.has(c.ticker)),
    spikes: parts.spikes.slice().sort((a, b) => ms(b.detectedAt) - ms(a.detectedAt)).slice(0, SNAPSHOT_SPIKE_LIMIT),
  }
}

export const EMPTY_SNAPSHOT: VolumeSnapshot = { sessionDate: null, status: null, latest: [], curves: [], spikes: [] }
