/**
 * Detector JSONL line -> VolumeAlert contract. TypeScript port of normalizeDetectorAlert in
 * tests/publishVolumeLib.mjs (a parity test runs real detector lines through both):
 *   dayChangePct -> pctChange, spike5m eventType "spike" -> "cross", empty cumVolume eventType -> "tick",
 *   "Y"/"N" -> booleans, minuteEt from alertTimeEt (or detectedAt), bare ticker -> "XXX US", fractional or
 *   +00:00 times -> "...Z". Extra detector fields (threshold, feed, source, alertTimeEt, inStudyWindow) are dropped.
 * The six pre-market fields (prevClose, session, priceSource, priceAt, preMarketVol, preMarketChangePct; NPT-16) are
 * kept and validated loosely (preMarketFields): an invalid value becomes null, never dropping the line.
 * Then validateBatch's per-alert rules decide; a line that fails is dropped on its own (counted, never logged).
 */
import type { VolumeAlert, VolumeStatus } from '../../../functions/volume-ingest/types'
import { etParts, preMarketFields, validateBatch } from '../../../functions/volume-ingest/volumeCore'
import { ALERT_FIELDS } from './graphqlDoc'

const TIMES = ['detectedAt', 'firstCrossedAt12', 'firstCrossedAt2', 'firstCrossedAt5', 'newsAt'] as const
const BOOLS = ['onWatchlist', 'newsPrior120m', 'strict10', 'optFlag'] as const

const blankToNull = (v: unknown) => (v === undefined || v === '' ? null : v)
const toBool = (v: unknown) => (v === true || v === 'Y' || v === 'y' || v === 'true' ? true
  : v === false || v === 'N' || v === 'n' || v === 'false' ? false : null)

function parseHhmm(s: unknown): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim())
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('expected HH:MM (ET)')
  return Number(m[1]) * 60 + Number(m[2])
}

/** Same output as normalizeDetectorAlert (tests/publishVolumeLib.mjs). Throws on an impossible alertTimeEt. */
export function normalizeDetectorAlert(raw: Record<string, unknown>): Record<string, unknown> {
  const a: Record<string, unknown> = {}
  for (const k of ALERT_FIELDS) a[k] = blankToNull(raw[k])
  if (a.pctChange === null && raw.dayChangePct !== undefined) a.pctChange = blankToNull(raw.dayChangePct)
  if (a.alertKind === 'spike5m' && a.eventType === 'spike') a.eventType = 'cross'
  if (a.alertKind === 'cumVolume' && !a.eventType) a.eventType = 'tick'
  for (const k of BOOLS) a[k] = a[k] === null ? null : toBool(a[k])
  if (a.minuteEt === null) {
    if (typeof raw.alertTimeEt === 'string' && /^\d{1,2}:\d{2}/.test(raw.alertTimeEt)) a.minuteEt = parseHhmm(raw.alertTimeEt.slice(0, 5))
    else if (a.detectedAt) a.minuteEt = etParts(Date.parse(String(a.detectedAt))).minute
  }
  if (typeof a.ticker === 'string') {
    const t = a.ticker.trim().toUpperCase().replace(/\s+/g, ' ')
    a.ticker = t.includes(' ') ? t : `${t} US`
  }
  for (const k of TIMES) if (typeof a[k] === 'string') a[k] = (a[k] as string).replace(/\.\d+Z$/, 'Z').replace(/\+00:00$/, 'Z')
  Object.assign(a, preMarketFields(a))
  return a
}

const PROBE_STATUS: VolumeStatus = {
  sessionDate: '2000-01-01', asOf: '2000-01-01T00:00:00Z', session: 'closed', universeCount: null, medianRatio: null,
  countAtOrAbove: null, baselineDays: null, baselineMethod: null, thresholdFloor: null,
}

export type LineResult = { ok: true; alert: VolumeAlert } | { ok: false; why: 'json' | 'invalid' }

/** One JSONL line -> a validated VolumeAlert, or the reason it was dropped (never the payload). */
export function parseDetectorLine(line: string): LineResult {
  let raw: unknown
  try { raw = JSON.parse(line) } catch { return { ok: false, why: 'json' } }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'json' }
  let a: Record<string, unknown>
  try { a = normalizeDetectorAlert(raw as Record<string, unknown>) } catch { return { ok: false, why: 'invalid' } }
  const v = validateBatch({ status: PROBE_STATUS, alerts: [a] })
  return v.ok ? { ok: true, alert: v.batch.alerts[0] } : { ok: false, why: 'invalid' }
}
