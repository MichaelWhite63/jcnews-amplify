/**
 * The status block of each batch. The detector writes no status yet, so by default it is derived from what the
 * publisher has seen (PARTIAL: universeCount = names seen, countAtOrAbove = latest ratio per name seen, no median).
 * If the detector writes `<date>_status.jsonl` (docs/volume/DETECTOR_PUBLISHER_INTERFACE.md), its last line wins.
 */
import type { SessionPhase, VolumeAlert, VolumeStatus } from '../../../functions/volume-ingest/types'
import { CLOSE_MIN, etParts, OPEN_MIN, phaseAtMinute } from '../../../functions/volume-ingest/volumeCore'

export const COUNT_LEVELS = ['1.2', '1.5', '2.0'] as const
/** Heartbeats are sent from 30 minutes before the open to 30 minutes after the close (09:00-16:30 ET), Mon-Fri. */
export const WINDOW_MARGIN_MIN = 30

export const isoNow = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')

export function inHeartbeatWindow(ms: number): boolean {
  const p = etParts(ms)
  if (p.weekday === 0 || p.weekday === 6) return false
  return p.minute >= OPEN_MIN - WINDOW_MARGIN_MIN && p.minute < CLOSE_MIN + WINDOW_MARGIN_MIN
}

/** Latest cumVolume ratio per ticker, from every line the publisher has read today. */
export class RatioBook {
  private latest = new Map<string, { at: number; ratio: number | null }>()
  add(a: VolumeAlert) {
    if (a.alertKind !== 'cumVolume') return
    const at = Date.parse(a.detectedAt)
    const prev = this.latest.get(a.ticker)
    if (!prev || at >= prev.at) this.latest.set(a.ticker, { at, ratio: a.cumRatio })
  }
  get size() { return this.latest.size }
  counts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const lvl of COUNT_LEVELS) out[lvl] = 0
    for (const { ratio } of this.latest.values()) {
      if (ratio === null) continue
      for (const lvl of COUNT_LEVELS) if (ratio >= Number(lvl)) out[lvl]++
    }
    return out
  }
}

export function derivedStatus(sessionDate: string, nowMs: number, book: RatioBook): VolumeStatus {
  return {
    sessionDate,
    asOf: isoNow(nowMs),
    session: phaseAtMinute(etParts(nowMs).minute),
    universeCount: book.size || null,
    medianRatio: null,
    countAtOrAbove: book.size ? book.counts() : null,
    baselineDays: null,
    baselineMethod: null,
    thresholdFloor: null,
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const PHASES: readonly SessionPhase[] = ['pre', 'open', 'closed']

/** The detector's own status line (if it writes one). Returns null for anything unusable. */
export function statusFromDetectorLine(line: string, sessionDate: string): VolumeStatus | null {
  let raw: any
  try { raw = JSON.parse(line) } catch { return null }
  if (!raw || typeof raw !== 'object') return null
  const asOf = typeof raw.asOf === 'string' ? raw.asOf.replace(/\.\d+Z$/, 'Z').replace(/\+00:00$/, 'Z') : null
  if (!asOf || !Number.isFinite(Date.parse(asOf))) return null
  const session = PHASES.includes(raw.session) ? raw.session as SessionPhase : null
  if (!session) return null
  let counts: Record<string, number> | null = null
  if (raw.countAtOrAbove && typeof raw.countAtOrAbove === 'object') {
    counts = {}
    for (const [k, v] of Object.entries(raw.countAtOrAbove)) if (typeof v === 'number' && v >= 0) counts[k] = v
  }
  return {
    sessionDate,
    asOf,
    session,
    universeCount: num(raw.universeCount),
    medianRatio: num(raw.medianRatio),
    countAtOrAbove: counts,
    baselineDays: num(raw.baselineDays),
    baselineMethod: typeof raw.baselineMethod === 'string' ? raw.baselineMethod.slice(0, 40) : null,
    thresholdFloor: num(raw.thresholdFloor),
  }
}
