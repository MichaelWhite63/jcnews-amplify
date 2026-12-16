/**
 * Volume page data contract (docs/volume/VOLUME_PAGE_DESIGN.md section 4.1).
 *
 * Pure types, shared by the AppSync handler, the local dev server, the fake publisher and the UI
 * (src/volume). Keep this file free of Node or browser APIs.
 */

export type AlertKind = 'spike5m' | 'cumVolume'
export type EventType = 'cross' | 'update' | 'clear' | 'tick'
/** Detector session phase. 'pre' = before 09:30 ET, 'open' = 09:30-16:00 ET, 'closed' = after the close. */
export type SessionPhase = 'pre' | 'open' | 'closed'

export const ALERT_KINDS: readonly AlertKind[] = ['spike5m', 'cumVolume']
export const EVENT_TYPES: readonly EventType[] = ['cross', 'update', 'clear', 'tick']
export const SESSION_PHASES: readonly SessionPhase[] = ['pre', 'open', 'closed']
/**
 * Per-alert session (NPT-16, DETECTOR_PUBLISHER_INTERFACE.md section 6): "pre" before 09:30 ET, "rth" from 09:30.
 * Not the same as VolumeStatus.session (the publisher's clock: pre / open / closed). Wire name: "session".
 */
export type AlertSession = 'pre' | 'rth'
export const ALERT_SESSIONS: readonly AlertSession[] = ['pre', 'rth']

/** One event from the detector. Missing values are null, never "". */
export interface VolumeAlert {
  alertId: string
  alertKind: AlertKind
  eventType: EventType
  /** "XXX US", upper-case, same form as the app. */
  ticker: string
  /** Informational only (union of all users' lists). The UI decides thresholds from the viewer's own watchlist. */
  onWatchlist: boolean | null
  /** UTC ISO, ending in Z. */
  detectedAt: string
  /** Minutes since 00:00 ET. */
  minuteEt: number | null

  // cumVolume fields (null for spike5m)
  cumVol: number | null
  baseCumVol: number | null
  cumRatio: number | null
  price: number | null
  pctChange: number | null
  firstCrossedAt12: string | null
  firstCrossedAt2: string | null
  firstCrossedAt5: string | null

  // news (both kinds)
  newsPrior120m: boolean | null
  newsHeadline: string | null
  newsAt: string | null

  // spike5m fields (null for cumVolume)
  volMult: number | null
  moveMult: number | null
  ret5ExcessPct: number | null
  ret5RawPct: number | null
  vol5: number | null
  baseVol5: number | null
  strict10: boolean | null
  optFlag: boolean | null
  optDtdRatio: number | null
  optContractsDtd: number | null

  // Pre-market price ticks (NPT-16, section 6). Optional: lines and stored rows from before the change have none of
  // them, and validateAlert reads a missing or invalid value as null (never rejecting the alert for it).
  /** Previous official close. */
  prevClose?: number | null
  /** "pre" (before 09:30 ET) / "rth" (from 09:30). */
  session?: AlertSession | null
  /** "lastTrade" / "min" (where `price` came from). */
  priceSource?: string | null
  /** UTC ISO time of that trade / minute-bar close (pre-market ticks only). */
  priceAt?: string | null
  /** Shares traded since 04:00 ET (pre-market ticks only). */
  preMarketVol?: number | null
  /** (price / prevClose - 1) x 100. */
  preMarketChangePct?: number | null
}

export interface VolumeStatus {
  /** YYYY-MM-DD, the ET trading date. */
  sessionDate: string
  /** UTC ISO of the detector poll. */
  asOf: string
  session: SessionPhase
  universeCount: number | null
  medianRatio: number | null
  /** e.g. { "1.2": 1349, "1.5": 900, "2.0": 506 }. AWSJSON in AppSync (keys are not valid GraphQL names). */
  countAtOrAbove: Record<string, number> | null
  baselineDays: number | null
  baselineMethod: string | null
  thresholdFloor: number | null
}

export interface VolumeBatch {
  status: VolumeStatus
  alerts: VolumeAlert[]
}

/** One 5-minute point of the cumulative-volume-vs-normal curve. m = minutes since 00:00 ET. */
export interface CurvePoint {
  m: number
  cum: number
  base: number
}

export interface TickerCurve {
  ticker: string
  points: CurvePoint[]
}

/** What getVolumeSnapshot returns, so a page reload is not blank. */
export interface VolumeSnapshot {
  sessionDate: string | null
  status: VolumeStatus | null
  /** Latest cumVolume alert per ticker: the requested tickers plus the top market names by ratio. */
  latest: VolumeAlert[]
  curves: TickerCurve[]
  /** Today's spike5m alerts, newest first. */
  spikes: VolumeAlert[]
}
