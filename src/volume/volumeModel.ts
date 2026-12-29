// Volume page logic. Pure functions, no React (docs/volume/VOLUME_PAGE_DESIGN.md sections 2 and 3).
// Batch reduction is shared with the backend (amplify/functions/volume-ingest/volumeCore.ts).

import type {
  CurvePoint, VolumeAlert, VolumeBatch, VolumeSnapshot, VolumeStatus,
} from '../../amplify/functions/volume-ingest/types'
import {
  addCurvePoint, CLOSE_MIN, etParts, etToUtcMs, mergeLatest, newerStatus, OPEN_MIN, SCORING_FALLBACK_MIN, SCORING_START_MIN,
} from '../../amplify/functions/volume-ingest/volumeCore'

export type { CurvePoint, VolumeAlert, VolumeBatch, VolumeSnapshot, VolumeStatus }

/** Build-time flag: only the exact value 'true' turns the Volume page on (same rule as VITE_SINGLE_TAB_HANDOFF). */
export const isVolumePageEnabled = (flag: string | undefined | null): boolean => flag === 'true'

// ── Thresholds (section 2.1) ─────────────────────────────────────────────────

export const WATCH_ON = 1.2
export const WATCH_OFF = 1.1
export const OTHER_ON = 2.0
export const OTHER_OFF = 1.8

/** Flag level and clear level for a row: 1.2 / 1.1 for the viewer's watchlist, 2.0 / 1.8 for every other stock. */
export const thresholdFor = (isWatch: boolean) => (isWatch ? { on: WATCH_ON, off: WATCH_OFF } : { on: OTHER_ON, off: OTHER_OFF })

/** Hysteresis memory per ticker; `watch` remembers which threshold the flag was decided under. */
export interface FlagMemo { flagged: boolean; watch: boolean }

/**
 * Flag with hysteresis: once flagged, a row stays flagged until it drops below the clear level. When watchlist
 * membership changes, the flag is decided afresh under the new threshold (a 1.5x name joining the watchlist is
 * flagged at once; a 1.9x name leaving it is not, because it is below 2.0).
 */
export function nextFlag(prev: FlagMemo | undefined, ratio: number | null, isWatch: boolean): FlagMemo {
  if (ratio === null || !Number.isFinite(ratio)) return { flagged: false, watch: isWatch }
  const { on, off } = thresholdFor(isWatch)
  if (!prev || prev.watch !== isWatch) return { flagged: ratio >= on, watch: isWatch }
  return { flagged: prev.flagged ? ratio >= off : ratio >= on, watch: isWatch }
}

// ── Tiers, bar scale, colors (sections 2.3, 2.7, 3.1) ────────────────────────

export type Tier = 0 | 1 | 2 | 3
/** 0 below 1.2x, 1 Elevated 1.2-2x, 2 High 2-5x, 3 Extreme >= 5x (same pattern as levelOf). */
export function tierOf(ratio: number | null): Tier {
  if (ratio === null || !Number.isFinite(ratio)) return 0
  return ratio >= 5 ? 3 : ratio >= 2 ? 2 : ratio >= 1.2 ? 1 : 0
}
export const TIER_NAME: Record<Tier, string> = { 0: 'Normal', 1: 'Elevated', 2: 'High', 3: 'Extreme' }
export const TIER_MARK: Record<Tier, string> = { 0: '', 1: '▲', 2: '▲▲', 3: '▲▲▲' }

/**
 * CSS class for a Ratio-by-time-of-day cell (standalone 15-minute slice ratio):
 * - null: 'empty' (dark empty track);
 * - tier 0 (< 1.2x, Normal): 'vol-bg0' (faint neutral slate, not a volume spike);
 * - tiers 1-3 (1.2x-2x Elevated, 2x-5x High, >= 5x Extreme): 'vol-heat-{up|down|flat}{tier}', green when the stock's
 *   day change is up, red when down, slate when flat / unknown (same threshold as barFillClass: |pctChange| < 0.05).
 *   Lighter for smaller spikes, darker for larger spikes (tier 1 lightest, tier 3 darkest).
 */
export function heatCellClass(ratio: number | null, pctChange: number | null | undefined): string {
  if (ratio === null || !Number.isFinite(ratio)) return 'empty'
  const tier = tierOf(ratio)
  if (tier === 0) return 'vol-bg0'
  const flat = pctChange == null || !Number.isFinite(pctChange) || Math.abs(pctChange) < 0.05
  const dir = flat ? 'flat' : pctChange! > 0 ? 'up' : 'down'
  return `vol-heat-${dir}${tier}`
}

export const BAR_CAP = 6
/**
 * CSS fill class for a Volume page bullet bar: grey when below the row's flag threshold,
 * otherwise green for up, red for down, or neutral slate when flat / unknown.
 */
export function barFillClass(flagged: boolean, pctChange: number | null | undefined): string {
  if (!flagged) return 'vol-bg0'
  if (pctChange == null || !Number.isFinite(pctChange) || Math.abs(pctChange) < 0.05) return 'vol-bar-flat'
  return pctChange > 0 ? 'vol-bar-up' : 'vol-bar-down'
}

/**
 * Share of the bar width given to 0x..1.0x. Rows on the list are at or above ~1.0x, so that stretch is squeezed to
 * 9% (it was ~41% on the plain square-root scale); values below 1.0x scale linearly inside it.
 */
export const BAR_BELOW_ONE = 0.09
/**
 * Bar length 0..1: linear 0..1.0x over the first BAR_BELOW_ONE of the width, then the square-root scale from 1.0x
 * to 6x (clipped) over the rest, so 1.2x and 5x stay readable. 1.0x sits at BAR_BELOW_ONE.
 */
export function barFraction(ratio: number | null): number {
  if (ratio === null || !(ratio > 0)) return 0
  const r = Math.min(ratio, BAR_CAP)
  if (r <= 1) return r * BAR_BELOW_ONE
  const root1 = 1 / Math.sqrt(BAR_CAP)
  const t = (Math.sqrt(r) / Math.sqrt(BAR_CAP) - root1) / (1 - root1)
  return BAR_BELOW_ONE + t * (1 - BAR_BELOW_ONE)
}

/** Text colors per tier, checked for 4.5:1 contrast on the card background in both themes (test). */
export const TIER_TEXT = {
  dark: { bg: '#181b25', 1: '#67e8f9', 2: '#06b6d4', 3: '#e879f9' },
  light: { bg: '#ffffff', 1: '#0e7490', 2: '#155e75', 3: '#a21caf' },
} as const

const lum = (hex: string) => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
/** WCAG contrast ratio of two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/**
 * Prior-session warning (Volume page banner): a solid amber fill with near-black text, the same in both themes.
 * Checked for 4.5:1 in src/volume/__tests__/priorBanner.test.tsx.
 */
export const PRIOR_COLORS = {
  fill: '#f59e0b', text: '#111111', accent: '#78350f',
} as const

// ── Formatting ───────────────────────────────────────────────────────────────

export const fmtRatio = (r: number | null) => (r === null ? '–' : `${r >= 10 ? r.toFixed(0) : r.toFixed(1)}x`)
/** Shares, short: "1.2M", "340k". */
export const fmtVol = (n: number | null) => (n === null ? '–' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(Math.round(n)))
export const fmtTimeEtMs = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })
export const fmtClockEt = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false })
const fmtPct = (p: number | null) => (p === null ? '' : `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`)

/** "Spike 6.8x vol, +5.8% vs SPY, 10:12 AM" (section 2.10). */
export function spikeLabel(s: VolumeAlert): string {
  const parts = [`Spike ${s.volMult === null ? '?' : s.volMult.toFixed(1)}x vol`]
  if (s.ret5ExcessPct !== null) parts.push(`${fmtPct(s.ret5ExcessPct)} vs SPY`)
  parts.push(fmtTimeEtMs(Date.parse(s.detectedAt)))
  return parts.join(', ')
}

/** Upper-case, single-spaced "XXX US" (watchlist entries can come from several places). */
export const normTicker = (t: string) => t.trim().toUpperCase().replace(/\s+/g, ' ')

// ── Feed state (section 2.6) ─────────────────────────────────────────────────

/** Client keeps all watchlist names plus the top 300 market names by ratio. */
export const MARKET_KEEP = 300
export const MARKET_PAGE = 100
/** Spikes kept client-side (feed shows the newest 200). */
export const SPIKE_KEEP = 500
export const SPIKE_FEED = 200
/** No batch for this long during the session = stale (detector polls every 15 s). */
export const STALE_MS = 90_000
export const FLUSH_MS = 1000
export const RESORT_MS = 5000
/** Below this many baseline shares by now, a ratio is noise: the row is marked "thin" and ranked after the rest. */
export const THIN_BASE = 20_000

export interface FeedState {
  loaded: boolean
  sessionDate: string | null
  status: VolumeStatus | null
  latest: Map<string, VolumeAlert>
  curves: Map<string, CurvePoint[]>
  /** Newest first, deduped by alertId. */
  spikes: VolumeAlert[]
  flags: Map<string, FlagMemo>
  /** Browser time of the last live batch (or the snapshot's asOf until one arrives). */
  lastUpdateMs: number | null
  /**
   * Newest non-null day price change per ticker (pctChange, the detector's dayChangePct) from any cumVolume event.
   * Kept apart from `latest` (whose newest event may carry null) so `latest` and the Volume page do not change.
   */
  dayChange: Map<string, DayChange>
  /**
   * Today's pre-market price ticks (NPT-16), newest per ticker, kept apart from the volume state: while today has only
   * pre-open data, `sessionDate` / `status` / `latest` / `curves` / `spikes` stay the previous session's (its closing
   * volume) and every view reads prices from here through preMarketPrice.ts. Cleared when today's regular data starts.
   */
  pre: Map<string, VolumeAlert>
  /** ET date of `pre` (null: none). */
  preDate: string | null
  /** The newest status received for `preDate` (the publisher's clock). */
  preStatus: VolumeStatus | null
}

export interface DayChange { pct: number; atMs: number }

export const emptyFeed = (): FeedState => ({
  loaded: false, sessionDate: null, status: null, latest: new Map(), curves: new Map(), spikes: [], flags: new Map(),
  lastUpdateMs: null, dayChange: new Map(), pre: new Map(), preDate: null, preStatus: null,
})

function resetForDate(s: FeedState, date: string) {
  // Today's regular data starts (or a later day): the pre-market ticks are no longer used. An earlier date (the prior
  // session loaded under today's pre ticks) keeps them.
  if (s.preDate !== null && date >= s.preDate) clearPre(s)
  s.sessionDate = date
  s.status = null
  s.latest.clear()
  s.curves.clear()
  s.spikes = []
  s.flags.clear()
  s.dayChange.clear()
}

function clearPre(s: FeedState) {
  s.pre.clear()
  s.preDate = null
  s.preStatus = null
}

/**
 * A pre-market price tick (DETECTOR_PUBLISHER_INTERFACE.md section 6): a cumVolume event with no volume and no ratio,
 * from the "pre" session or before 09:45 ET (09:30-09:44 ticks say "rth" but still carry null ratios when the detector
 * has not started scoring). A tick with a real ratio is never a pre tick, including at 09:35. Never keyed on `feed`.
 */
export function isPreTick(a: VolumeAlert): boolean {
  if (a.alertKind !== 'cumVolume' || a.cumRatio != null || a.cumVol != null) return false
  return a.session === 'pre' || (a.minuteEt !== null && a.minuteEt < SCORING_FALLBACK_MIN)
}

/**
 * Pre-open data for a day: the status is from before 09:45 ET and every alert is a pre-market tick (a heartbeat with no
 * alerts counts too). Such a batch or snapshot does not start the new day in the client: the previous session's
 * volume stays on screen until today's first real ratio (from 09:35) or until 09:45 if ratios still start then
 * (CLAUDE_PROMPT_PREMARKET_TICKS.md 3.1). A spike or a regular tick with a ratio starts it.
 */
export function isPreOpen(status: VolumeStatus | null, alerts: readonly VolumeAlert[]): boolean {
  if (!status) return false
  const at = Date.parse(status.asOf)
  if (!Number.isFinite(at) || etParts(at).minute >= SCORING_FALLBACK_MIN) return false
  return alerts.every(isPreTick)
}

/** Stores a day's pre-open status and pre-market ticks (newest per ticker). */
function notePre(s: FeedState, status: VolumeStatus | null, alerts: readonly VolumeAlert[], date: string) {
  if (s.preDate !== date) { clearPre(s); s.preDate = date }
  s.preStatus = newerStatus(s.preStatus, status)
  for (const a of alerts) {
    if (!isPreTick(a)) continue
    const prev = s.pre.get(a.ticker)
    if (!prev || Date.parse(a.detectedAt) >= Date.parse(prev.detectedAt)) s.pre.set(a.ticker, a)
  }
}

/** Remembers a cumVolume event's pctChange when it is non-null and not older than the one kept. */
function noteDayChange(s: FeedState, a: VolumeAlert) {
  if (a.alertKind !== 'cumVolume' || a.pctChange === null || a.pctChange === undefined || !Number.isFinite(a.pctChange)) return
  const at = Date.parse(a.detectedAt)
  const atMs = Number.isFinite(at) ? at : 0
  const prev = s.dayChange.get(a.ticker)
  if (!prev || atMs >= prev.atMs) s.dayChange.set(a.ticker, { pct: a.pctChange, atMs })
}

/** The newest non-null day price change for a ticker, in percent (null = none seen today). */
export const dayChangeOf = (s: FeedState, ticker: string): number | null => s.dayChange.get(ticker)?.pct ?? null

/** "▲ +2.3%" / "▼ −1.4%" / "0.0%" (shared with the heatmap badge). */
export { fmtDayChange } from '../heatmapBadge'

/**
 * The day change to show for a name: only while it has a usable volume ratio (live, delayed or closed; never with no
 * data, during warm-up or offline), so it always goes with a volume reading.
 */
export function dayChangeFor(feed: { state: FeedState; phase: Phase }, ticker: string): number | null {
  if (feed.phase !== 'live' && feed.phase !== 'stale' && feed.phase !== 'closed') return null
  const t = normTicker(ticker)
  const r = feed.state.latest.get(t)?.cumRatio
  if (r === null || r === undefined || !Number.isFinite(r) || r <= 0) return null
  return dayChangeOf(feed.state, t)
}

/** Union of two curves by 5-minute bucket (later minute wins). */
export function mergeCurves(a: CurvePoint[], b: CurvePoint[]): CurvePoint[] {
  let out = a
  for (const p of b) {
    out = addCurvePoint(out, {
      alertKind: 'cumVolume', minuteEt: p.m, cumVol: p.cum, baseCumVol: p.base,
    } as VolumeAlert)
  }
  return out
}

function addSpikes(s: FeedState, spikes: VolumeAlert[]) {
  if (!spikes.length) return
  const seen = new Set(s.spikes.map(x => x.alertId))
  const fresh = spikes.filter(x => !seen.has(x.alertId))
  if (!fresh.length) return
  s.spikes = [...fresh, ...s.spikes].sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt)).slice(0, SPIKE_KEEP)
}

/**
 * Applies a snapshot (page load, reconnect, tab visible again). A snapshot for a later session date resets the
 * state (new trading day). Mutates and returns `s`.
 */
export function applySnapshot(s: FeedState, snap: VolumeSnapshot, receivedMs: number): FeedState {
  s.loaded = true
  if (!snap.sessionDate) return s
  if (s.sessionDate && snap.sessionDate < s.sessionDate) return s
  // Today holds only pre-open data: keep the previous session's volume, store the pre-market ticks.
  if (s.sessionDate !== snap.sessionDate && isPreOpen(snap.status, [...snap.latest, ...snap.spikes])) {
    notePre(s, snap.status, snap.latest, snap.sessionDate)
    return s
  }
  if (s.sessionDate !== snap.sessionDate) resetForDate(s, snap.sessionDate)
  const before = s.status
  s.status = newerStatus(s.status, snap.status)
  for (const a of snap.latest) {
    if (isPreTick(a)) { notePre(s, null, [a], snap.sessionDate); continue }
    s.latest.set(a.ticker, mergeLatest(s.latest.get(a.ticker), a)); noteDayChange(s, a)
  }
  for (const c of snap.curves) s.curves.set(c.ticker, mergeCurves(s.curves.get(c.ticker) ?? [], c.points))
  addSpikes(s, snap.spikes)
  if (s.status && s.status !== before) {
    const asOf = Date.parse(s.status.asOf)
    s.lastUpdateMs = Math.max(s.lastUpdateMs ?? 0, Number.isFinite(asOf) ? Math.min(asOf, receivedMs) : 0)
  }
  return s
}

/** Applies one live batch. A batch for an earlier session date is ignored; a later one starts a new day. */
export function applyBatch(s: FeedState, b: VolumeBatch, receivedMs: number): FeedState {
  const date = b.status.sessionDate
  if (s.sessionDate && date < s.sessionDate) return s
  // First batches of today with only pre-market ticks or heartbeats: keep the previous session's volume.
  if (s.sessionDate !== date && isPreOpen(b.status, b.alerts)) {
    notePre(s, b.status, b.alerts, date)
    return s
  }
  if (s.sessionDate !== date) resetForDate(s, date)
  s.status = newerStatus(s.status, b.status)
  const spikes: VolumeAlert[] = []
  for (const a of b.alerts) {
    if (a.alertKind === 'spike5m') { spikes.push(a); continue }
    // A pre-market tick never enters the volume state (no ratio; its pctChange is the pre-market change).
    if (isPreTick(a)) { notePre(s, null, [a], date); continue }
    s.latest.set(a.ticker, mergeLatest(s.latest.get(a.ticker), a))
    noteDayChange(s, a)
    const before = s.curves.get(a.ticker) ?? []
    const after = addCurvePoint(before, a)
    if (after !== before) s.curves.set(a.ticker, after)
  }
  addSpikes(s, spikes)
  s.lastUpdateMs = receivedMs
  return s
}

/** Up to `n` weekdays before `date` (YYYY-MM-DD), newest first (a Monday gives Friday first). */
export function priorWeekdays(date: string, n = 5): string[] {
  const out: string[] = []
  const d = new Date(`${date}T12:00:00Z`)
  while (out.length < n) {
    d.setUTCDate(d.getUTCDate() - 1)
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10))
  }
  return out
}

/**
 * The previous session's snapshot, for a page loaded while today holds only pre-open data (CLAUDE_PROMPT_PREMARKET_TICKS
 * 3.1): getVolumeSnapshot for the previous weekday, walking back over a holiday (a day with no status) at most `max`
 * weekdays. A failed request counts as a day without data. null: none found.
 */
export async function loadPriorSession(fetchSnap: (sessionDate: string) => Promise<VolumeSnapshot>, today: string, max = 5): Promise<VolumeSnapshot | null> {
  for (const d of priorWeekdays(today, max)) {
    try {
      const snap = await fetchSnap(d)
      if (snap.status && snap.sessionDate) return snap
    } catch { /* try the day before */ }
  }
  return null
}

/** Today's pre-open data is loaded but no previous session is (page load before today's first ratio): load the prior session. */
export const needsPriorSession = (s: FeedState) => s.preDate !== null && s.status === null

/** Drops market names outside the top MARKET_KEEP by ratio (watchlist names are always kept). */
export function pruneMarket(s: FeedState, watch: Set<string>, keep = MARKET_KEEP): void {
  if (s.latest.size <= keep + watch.size) return
  // SPY / QQQ are kept for the detail chart's benchmark overlays even when their ratio is low.
  const market = [...s.latest.values()].filter(a => !watch.has(a.ticker) && a.ticker !== 'SPY US' && a.ticker !== 'QQQ US')
    .sort((a, b) => (b.cumRatio ?? -1) - (a.cumRatio ?? -1))
  for (const a of market.slice(keep)) {
    s.latest.delete(a.ticker)
    s.curves.delete(a.ticker)
    s.flags.delete(a.ticker)
    s.dayChange.delete(a.ticker)
  }
}

/** Recomputes every flag; returns the watchlist names that became flagged in this pass. */
export function recomputeFlags(s: FeedState, watch: Set<string>): string[] {
  const crossed: string[] = []
  const names = new Set([...s.latest.keys(), ...s.flags.keys()])
  for (const t of names) {
    const isWatch = watch.has(t)
    const prev = s.flags.get(t)
    const next = nextFlag(prev, s.latest.get(t)?.cumRatio ?? null, isWatch)
    if (isWatch && next.flagged && !(prev?.flagged && prev.watch === isWatch)) crossed.push(t)
    s.flags.set(t, next)
  }
  return crossed.sort()
}

export const isFlagged = (s: FeedState, t: string) => s.flags.get(t)?.flagged === true

/** Watchlist names currently flagged (>= 1.2x, cleared below 1.1x). Market names are never counted. */
export function watchFlaggedCount(s: FeedState, watch: Set<string>): number {
  let n = 0
  for (const t of watch) if (isFlagged(s, t)) n++
  return n
}

// ── Session phase (section 2.5) ──────────────────────────────────────────────

export type Phase = 'loading' | 'offline' | 'premarket' | 'warmup' | 'live' | 'stale' | 'closed'

/**
 * The page state from the detector's status (not from a holiday calendar) plus the browser clock for
 * staleness and for data left over from an earlier session.
 */
export function marketPhase(s: FeedState, nowMs: number): Phase {
  if (!s.loaded) return 'loading'
  const st = s.status
  const now = etParts(nowMs)
  const weekday = now.weekday >= 1 && now.weekday <= 5
  // Today's pre-open data is here (pre-market ticks or heartbeats): stay pre-market until today's first ratio
  // (from 09:35) or until 09:45 if the detector still starts then.
  const preToday = s.preDate === now.date && weekday && now.minute < SCORING_FALLBACK_MIN
  if (!st) return preToday ? 'premarket' : 'offline'
  if (st.sessionDate < now.date) {
    if (weekday && now.minute < OPEN_MIN) return 'premarket'
    if (preToday) return 'premarket'
    if (weekday && now.minute < CLOSE_MIN) return 'offline'
    return 'closed'
  }
  if (st.session === 'closed') return 'closed'
  if (st.session === 'pre') return 'premarket'
  if (nowMs - (s.lastUpdateMs ?? 0) > STALE_MS) return 'stale'
  if (etParts(Date.parse(st.asOf)).minute < SCORING_START_MIN) return 'warmup'
  return 'live'
}

/**
 * Tab-title count (section 3.4): watchlist names flagged right now. 0 (prefix removed) when the session is
 * closed, before the open, or the detector is offline; a new session date resets the state before counting.
 */
export function titleCount(s: FeedState, watch: Set<string>, phase: Phase): number {
  if (phase === 'loading' || phase === 'closed' || phase === 'premarket' || phase === 'offline') return 0
  return watchFlaggedCount(s, watch)
}

export const formatTitle = (base: string, count: number) => (count > 0 ? `(${count}) ${base}` : base)

// ── Rows, sorting, filtering (sections 2.2, 2.4, 2.9, 2.10, 3.3) ─────────────

export type Scope = 'watchlist' | 'market'
export type ShowFilter = 'all' | 'flagged'
export type SpikeFilter = 'on' | 'off'
export type NewsFilter = 'any' | 'with' | 'without'
export type SortKey = 'ratio' | 'crossed' | 'dollar' | 'pct' | 'az' | 'news'

export interface RowQuery {
  scope: Scope
  show: ShowFilter
  spikes: SpikeFilter
  news: NewsFilter
  sort: SortKey
  search: string
  /** Market scope: how many top names to show (100, 200 or 300). */
  marketLimit: number
  /** "% Chg" sort: the change to sort by (before the open today's pre-market change, preMarketPrice.dayChangeNow). Absent: alert.pctChange. */
  pctOf?: (ticker: string) => number | null
  /** Start of the analysis window (SINCE control). Absent or 'open': the 09:30 open, the original behaviour. */
  since?: VolumeSince
  /**
   * Per-ticker start times (keyed by the normalized ticker, "AAPL US") that override `since` for those tickers only.
   * Absent or empty: every ticker uses `since`.
   */
  tickerSince?: Readonly<Record<string, VolumeSince>>
  /** Tickers with a High / Medium story from today's ET session: they count as "with news" for the NEWS filter. */
  sessionNews?: ReadonlySet<string>
}

export interface VolRow {
  ticker: string
  alert: VolumeAlert | null
  ratio: number | null
  isWatch: boolean
  flagged: boolean
  tier: Tier
  /** Flag level that applies to this row (1.2 or 2.0). */
  threshold: number
  noData: boolean
  thin: boolean
  /** Today's spikes for this ticker, newest first (empty when the Spikes filter is off). */
  spikes: VolumeAlert[]
  /** When the ratio first reached this row's threshold (ms), from firstCrossedAt12 / firstCrossedAt2. */
  crossedAtMs: number | null
  dollarVol: number | null
  news: boolean
  /** ratio / market median, shown when the median is above 1.1 (busy days). */
  relative: number | null
  /** Combined news + volume label for flagged rows (section 3.3). */
  signal: 'newsvol' | 'unexplained' | null
  /**
   * SINCE window (null / absent: since the open). When set, ratio, flagged, tier, thin, crossedAtMs, dollarVol and
   * spikes describe the window from sinceMin to now, and window* hold the window's volumes.
   */
  sinceMin?: number | null
  /** Volume traded since sinceMin (null: since the open, or no data in the window). */
  windowCumVol?: number | null
  /** Normal (20-day baseline) volume for the same window. */
  windowBaseCumVol?: number | null
  /** Per-ticker start time override: the SINCE choice used for this row instead of the toolbar SINCE. */
  sinceSpec?: VolumeSince
  /** True when this row has its own start time (tickerSince). Absent otherwise. */
  sinceOverridden?: boolean
}

export const marketTilt = (st: VolumeStatus | null) => {
  const median = st?.medianRatio ?? null
  return { median, relativeMode: median !== null && median > 1.1 }
}

export function spikesByTicker(spikes: VolumeAlert[]): Map<string, VolumeAlert[]> {
  const m = new Map<string, VolumeAlert[]>()
  for (const s of spikes) {
    const list = m.get(s.ticker)
    if (list) list.push(s)
    else m.set(s.ticker, [s])
  }
  return m
}

export function buildRow(s: FeedState, ticker: string, watch: Set<string>, spikeMap: Map<string, VolumeAlert[]>, sinceMin: number | null = null): VolRow {
  if (sinceMin !== null) return buildSinceRow(s, ticker, watch, spikeMap, sinceMin)
  const alert = s.latest.get(ticker) ?? null
  const ratio = alert?.cumRatio ?? null
  const isWatch = watch.has(ticker)
  const threshold = thresholdFor(isWatch).on
  const flagged = isFlagged(s, ticker)
  const crossIso = threshold === WATCH_ON ? alert?.firstCrossedAt12 : alert?.firstCrossedAt2
  const crossedAtMs = crossIso ? Date.parse(crossIso) : null
  const dollarVol = alert?.price != null && alert.cumVol != null ? alert.price * alert.cumVol : null
  const news = alert?.newsPrior120m === true
  const { median, relativeMode } = marketTilt(s.status)
  return {
    ticker, alert, ratio, isWatch, flagged, tier: tierOf(ratio), threshold,
    noData: ratio === null,
    thin: alert?.baseCumVol != null && alert.baseCumVol < THIN_BASE,
    spikes: spikeMap.get(ticker) ?? [],
    crossedAtMs, dollarVol, news,
    relative: relativeMode && ratio !== null && median ? ratio / median : null,
    signal: flagged ? (news ? 'newsvol' : 'unexplained') : null,
  }
}

// ── SINCE: volume analysis from a time other than the open ───────────────────

/**
 * SINCE control: 'open' (09:30, default), 'last1h' (rolling hour before the latest data), or a fixed start as minutes
 * since 00:00 ET in 5-minute steps (600 = 10:00 AM, 660 = 11:00 AM, ...).
 */
export type VolumeSince = 'open' | 'last1h' | number

/** Selectable fixed starts: 09:35 through 15:55 ET. */
export const SINCE_FIRST_MIN = OPEN_MIN + 5
export const SINCE_LAST_MIN = CLOSE_MIN - 5
export const SINCE_CHOICES: number[] = Array.from({ length: (SINCE_LAST_MIN - SINCE_FIRST_MIN) / 5 + 1 }, (_, i) => SINCE_FIRST_MIN + i * 5)

/** "11:00 AM" for minutes since 00:00 ET. */
export function fmtMinEt(m: number): string {
  const h = Math.floor(m / 60), mm = m % 60
  return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}

/** Minute of day (ET) of the latest data: the detector status clock, else the newest latest-event minute. */
export function latestDataMin(s: FeedState): number | null {
  const asOf = s.status ? Date.parse(s.status.asOf) : NaN
  if (Number.isFinite(asOf)) return etParts(asOf).minute
  let m: number | null = null
  for (const a of s.latest.values()) if (a.minuteEt !== null && (m === null || a.minuteEt > m)) m = a.minuteEt
  return m
}

/**
 * The window start a SINCE choice means, or null for "since the open" (the original behaviour). 'last1h' is 60 minutes
 * before the latest data, snapped down to a 5-minute mark and never before 09:30; within the first hour after the open
 * it is the open itself (null).
 */
export function effectiveSinceMin(since: VolumeSince | undefined, latestMin: number | null): number | null {
  if (since === undefined || since === 'open') return null
  if (since === 'last1h') {
    if (latestMin === null || latestMin <= OPEN_MIN + 60) return null
    const m = Math.max(OPEN_MIN, Math.floor((latestMin - 60) / 5) * 5)
    return m <= OPEN_MIN ? null : m
  }
  return Number.isFinite(since) ? since : null
}

/** Short label for a SINCE choice: "open", "11:00 AM", or "Last 1h · 2:55 PM" (the resolved start). */
export function sinceLabel(since: VolumeSince, sinceMin: number | null): string {
  if (since === 'open' || sinceMin === null) return since === 'last1h' ? 'Last 1h' : 'open'
  if (since === 'last1h') return `Last 1h · ${fmtMinEt(sinceMin)}`
  return fmtMinEt(sinceMin)
}

/** Last curve point at or before minute (points sorted by m), or null. */
function anchorAt(points: CurvePoint[], minute: number): CurvePoint | null {
  let a: CurvePoint | null = null
  for (const p of points) { if (p.m <= minute) a = p; else break }
  return a
}

/**
 * Curve rebased to a SINCE start: the original points when sinceMin is null; otherwise (sinceMin, 0, 0) followed by
 * every later point minus the anchor (the last point at or before sinceMin). No anchor: no points.
 */
export function rebaseCurve(points: CurvePoint[], sinceMin: number | null): { points: CurvePoint[]; anchor: CurvePoint | null } {
  if (sinceMin === null) return { points, anchor: null }
  const anchor = anchorAt(points, sinceMin)
  if (!anchor) return { points: [], anchor: null }
  return {
    anchor,
    points: [
      { m: sinceMin, cum: 0, base: 0 },
      ...points.filter(p => p.m > sinceMin).map(p => ({ m: p.m, cum: Math.max(0, p.cum - anchor.cum), base: Math.max(0, p.base - anchor.base) })),
    ],
  }
}

const spikeMinute = (sp: VolumeAlert): number | null =>
  sp.minuteEt ?? (Number.isFinite(Date.parse(sp.detectedAt)) ? etParts(Date.parse(sp.detectedAt)).minute : null)

/** buildRow for a SINCE window: volumes and ratio measured from the anchor at sinceMin. */
function buildSinceRow(s: FeedState, ticker: string, watch: Set<string>, spikeMap: Map<string, VolumeAlert[]>, sinceMin: number): VolRow {
  const alert = s.latest.get(ticker) ?? null
  const isWatch = watch.has(ticker)
  const threshold = thresholdFor(isWatch).on
  const news = alert?.newsPrior120m === true
  const curve = s.curves.get(ticker) ?? []
  const spikes = (spikeMap.get(ticker) ?? []).filter(sp => { const m = spikeMinute(sp); return m !== null && m >= sinceMin })
  const anchor = anchorAt(curve, sinceMin)
  const lastPt = curve.length ? curve[curve.length - 1] : null
  const latestMin = alert?.minuteEt ?? lastPt?.m ?? null
  const latestCum = alert?.cumVol ?? lastPt?.cum ?? null
  const latestBase = alert?.baseCumVol ?? lastPt?.base ?? null
  const none = (): VolRow => ({
    ticker, alert, ratio: null, isWatch, flagged: false, tier: 0, threshold, noData: true, thin: false, spikes,
    crossedAtMs: null, dollarVol: null, news, relative: null, signal: null,
    sinceMin, windowCumVol: null, windowBaseCumVol: null,
  })
  // No anchor before the start (never subtract 0: that would report the whole day as window volume), nothing after the
  // start yet, or no baseline growth in the window.
  if (!anchor || latestMin === null || latestMin <= sinceMin || latestCum === null || latestBase === null) return none()
  const deltaBase = latestBase - anchor.base
  if (!(deltaBase > 0)) return none()
  const deltaCum = Math.max(0, latestCum - anchor.cum)
  const ratio = deltaCum / deltaBase
  const flagged = ratio >= threshold
  let crossedAtMs: number | null = null
  const date = s.sessionDate ?? (alert ? etParts(Date.parse(alert.detectedAt)).date : null)
  for (const p of curve) {
    if (p.m <= sinceMin) continue
    const db = p.base - anchor.base
    if (db > 0 && Math.max(0, p.cum - anchor.cum) / db >= threshold) {
      crossedAtMs = date ? etToUtcMs(date, p.m) : null
      break
    }
  }
  if (crossedAtMs === null && flagged && alert) crossedAtMs = Date.parse(alert.detectedAt)
  const { median, relativeMode } = marketTilt(s.status)
  return {
    ticker, alert, ratio, isWatch, flagged, tier: tierOf(ratio), threshold, noData: false,
    thin: deltaBase < THIN_BASE, spikes, crossedAtMs,
    dollarVol: alert?.price != null ? alert.price * deltaCum : null,
    news,
    relative: relativeMode && median ? ratio / median : null,
    signal: flagged ? (news ? 'newsvol' : 'unexplained') : null,
    sinceMin, windowCumVol: deltaCum, windowBaseCumVol: deltaBase,
  }
}

/**
 * The SINCE choice for one ticker: its own override when tickerSince has one, otherwise the toolbar SINCE.
 * Looked up by the normalized key ("AAPL US"); a bare "AAPL" key is accepted for the same ticker.
 */
export function resolveTickerSince(
  ticker: string, globalSince: VolumeSince, tickerSince?: Readonly<Record<string, VolumeSince>>,
): { value: VolumeSince; overridden: boolean } {
  if (tickerSince) {
    const key = normTicker(ticker)
    let v: VolumeSince | undefined = Object.prototype.hasOwnProperty.call(tickerSince, key) ? tickerSince[key] : undefined
    if (v === undefined && key.endsWith(' US')) {
      const bare = key.slice(0, -3)
      if (Object.prototype.hasOwnProperty.call(tickerSince, bare)) v = tickerSince[bare]
    }
    if (v !== undefined && isVolumeSince(v)) return { value: v, overridden: true }
  }
  return { value: globalSince, overridden: false }
}

/** A valid SINCE choice: 'open', 'last1h', or a whole number of minutes 09:35..15:55 ET on a 5-minute step. */
export function isVolumeSince(v: unknown): v is VolumeSince {
  if (v === 'open' || v === 'last1h') return true
  return typeof v === 'number' && Number.isInteger(v) && v >= SINCE_FIRST_MIN && v <= SINCE_LAST_MIN && v % 5 === 0
}

/** Compact label for a per-ticker start time pill: "Open", "Last 1h", "11:00", "1:00". */
export function volumeSinceBadge(since: VolumeSince): string {
  if (since === 'open') return 'Open'
  if (since === 'last1h') return 'Last 1h'
  const h = Math.floor(since / 60), mm = since % 60
  return `${h % 12 || 12}:${String(mm).padStart(2, '0')}`
}

/** Human label for a SINCE choice in notes: "Open", "Last 1h", "11:00 AM". */
export function sinceChoiceText(since: VolumeSince): string {
  if (since === 'open') return 'Open'
  if (since === 'last1h') return 'Last 1h'
  return fmtMinEt(since)
}

/** selectRows builder that applies each ticker's own start time. */
function rowBuilder(s: FeedState, watch: Set<string>, spikeMap: Map<string, VolumeAlert[]>, q: RowQuery) {
  const globalSince = q.since ?? 'open'
  const latestMin = latestDataMin(s)
  const overrides = q.tickerSince && Object.keys(q.tickerSince).length ? q.tickerSince : undefined
  const globalMin = effectiveSinceMin(globalSince, latestMin)
  return (ticker: string): VolRow => {
    if (!overrides) return buildRow(s, ticker, watch, spikeMap, globalMin)
    const r = resolveTickerSince(ticker, globalSince, overrides)
    const row = buildRow(s, ticker, watch, spikeMap, r.overridden ? effectiveSinceMin(r.value, latestMin) : globalMin)
    return r.overridden ? { ...row, sinceSpec: r.value, sinceOverridden: true } : row
  }
}

// ── Per-ticker start times: persistence (localStorage, one trading day) ───────

export const TICKER_SINCE_KEY = 'volumeTickerSince'
export type TickerSinceMap = Record<string, VolumeSince>

/**
 * Per-ticker start times saved for `sessionDate`. Empty when nothing is saved, the saved date is another trading day,
 * or the JSON is malformed; malformed entries are skipped. Safe when localStorage is unavailable.
 */
export function loadTickerSince(sessionDate: string | null, storage?: Pick<Storage, 'getItem'>): TickerSinceMap {
  if (!sessionDate) return {}
  try {
    const st = storage ?? localStorage
    const raw = st.getItem(TICKER_SINCE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const { date, overrides } = parsed as { date?: unknown; overrides?: unknown }
    if (date !== sessionDate || !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return {}
    const out: TickerSinceMap = {}
    for (const [k, v] of Object.entries(overrides as Record<string, unknown>)) {
      if (typeof k === 'string' && k.trim() && isVolumeSince(v)) out[normTicker(k)] = v
    }
    return out
  } catch { return {} }
}

/** Saves the overrides for `sessionDate` (removes the entry when there are none). */
export function saveTickerSince(sessionDate: string | null, overrides: TickerSinceMap, storage?: Pick<Storage, 'setItem' | 'removeItem'>): void {
  if (!sessionDate) return
  try {
    const st = storage ?? localStorage
    if (Object.keys(overrides).length === 0) st.removeItem(TICKER_SINCE_KEY)
    else st.setItem(TICKER_SINCE_KEY, JSON.stringify({ date: sessionDate, overrides }))
  } catch {}
}

/** Copy of `overrides` with `ticker` set to `value`, or removed when `value` is null (back to Default). */
export function withTickerSince(overrides: TickerSinceMap, ticker: string, value: VolumeSince | null): TickerSinceMap {
  const key = normTicker(ticker)
  const next = { ...overrides }
  if (value === null) delete next[key]
  else if (isVolumeSince(value)) next[key] = value
  return next
}

const desc = (a: number | null, b: number | null) => (b ?? -Infinity) - (a ?? -Infinity)

/** Default order: thin names last, then tier, then ratio; ties by dollar volume so illiquid names do not crowd the top. */
export function compareRows(sort: SortKey, pctOf?: (ticker: string) => number | null) {
  return (a: VolRow, b: VolRow): number => {
    const base = (Number(a.thin) - Number(b.thin)) || (b.tier - a.tier) || desc(a.ratio, b.ratio) ||
      desc(a.dollarVol, b.dollarVol) || a.ticker.localeCompare(b.ticker)
    switch (sort) {
      case 'crossed': return desc(a.crossedAtMs, b.crossedAtMs) || base
      case 'dollar': return desc(a.dollarVol, b.dollarVol) || base
      case 'pct': return (pctOf ? desc(pctOf(a.ticker), pctOf(b.ticker)) : desc(a.alert?.pctChange ?? null, b.alert?.pctChange ?? null)) || base
      case 'az': return a.ticker.localeCompare(b.ticker)
      case 'news': {
        const score = (r: VolRow) => r.tier * 2 + (r.news ? 1 : 0)
        return (score(b) - score(a)) || desc(a.ratio, b.ratio) ||
          desc(a.alert ? Date.parse(a.alert.detectedAt) : null, b.alert ? Date.parse(b.alert.detectedAt) : null) || base
      }
      default: return base
    }
  }
}

/**
 * NEWS filter. A ticker counts as "with news" when the detector saw news in the prior 120 minutes (r.news) or, when the
 * page passes sessionNews, when it has a High / Medium story from today's ET session (the High / Med badges).
 */
const passesNews = (r: VolRow, f: NewsFilter, sessionNews?: ReadonlySet<string>) => {
  if (f === 'any') return true
  const has = r.news || !!sessionNews?.has(r.ticker)
  return f === 'with' ? has : !has
}
const matchesSearch = (r: VolRow, q: string) => !q || r.ticker.replace(/ US$/, '').includes(q.trim().toUpperCase())

/**
 * Spike feed: the spikes that match the top Volume controls, with the same rules selectRows applies to rows.
 * Scope 'watchlist': only spikes on watchlist tickers. Scope 'market': every spike (watchlist tickers included),
 * except SPY / QQQ fetched only for the chart overlay unless the viewer watches them. NEWS uses the spike's own
 * newsPrior120m flag (the same flag its News / Unexplained spike badge shows). FIND is a ticker substring match.
 */
export function filterSpikes(
  spikes: readonly VolumeAlert[], watch: ReadonlySet<string>,
  q: { scope: Scope; news: NewsFilter; search: string; sessionNews?: ReadonlySet<string> },
): VolumeAlert[] {
  const needle = q.search.trim().toUpperCase()
  return spikes.filter(s => {
    if (q.scope === 'watchlist' ? !watch.has(s.ticker) : (!watch.has(s.ticker) && (s.ticker === 'SPY US' || s.ticker === 'QQQ US'))) return false
    const hasNews = s.newsPrior120m === true || !!q.sessionNews?.has(s.ticker)
    if (q.news === 'with' && !hasNews) return false
    if (q.news === 'without' && hasNews) return false
    return !needle || s.ticker.replace(/ US$/, '').includes(needle)
  })
}

export interface RowSelection {
  rows: VolRow[]
  /** Watchlist scope: names below their threshold with no spike today, listed greyed under "Quiet (n)". */
  quiet: VolRow[]
  /** Market scope: names with data before the top-N cut (after filters). */
  marketTotal: number
}

/**
 * Watchlist scope: every watchlist name (even with no data); flagged names and names with a spike today first,
 * the rest in the quiet group. Market scope: the top N by the chosen sort among names with data; rows below
 * their threshold stay in the ranking (shown dimmed).
 */
export function selectRows(s: FeedState, watch: Set<string>, q: RowQuery): RowSelection {
  const spikeMap = q.spikes === 'on' ? spikesByTicker(s.spikes) : new Map<string, VolumeAlert[]>()
  const cmp = compareRows(q.sort, q.pctOf)
  const keep = (r: VolRow) => passesNews(r, q.news, q.sessionNews) && matchesSearch(r, q.search)
  const build = rowBuilder(s, watch, spikeMap, q)
  if (q.scope === 'watchlist') {
    const all = [...watch].map(build).filter(keep)
    const main = all.filter(r => r.flagged || r.spikes.length > 0)
      .sort((a, b) => (Number(b.flagged) - Number(a.flagged)) || cmp(a, b))
    const quiet = q.show === 'flagged' ? [] : all.filter(r => !r.flagged && r.spikes.length === 0).sort(cmp)
    return { rows: q.show === 'flagged' ? main.filter(r => r.flagged) : main, quiet, marketTotal: 0 }
  }
  // Benchmarks fetched only for the chart overlay are not market rows unless the viewer watches them.
  const all = [...s.latest.keys()].filter(t => watch.has(t) || (t !== 'SPY US' && t !== 'QQQ US')).map(build)
    .filter(r => keep(r) && (q.show === 'all' || r.flagged))
    .sort(cmp)
  return { rows: all.slice(0, Math.max(0, Math.min(q.marketLimit, MARKET_KEEP))), quiet: [], marketTotal: all.length }
}

/**
 * Keeps rows where they were (so they do not jump under the cursor) until a re-sort is allowed. New rows are
 * appended in sorted order; rows that left the list are dropped.
 */
export function stableOrder(prevOrder: string[], sorted: VolRow[], resort: boolean): VolRow[] {
  if (resort || prevOrder.length === 0) return sorted
  const by = new Map(sorted.map(r => [r.ticker, r]))
  const kept = prevOrder.filter(t => by.has(t)).map(t => by.get(t)!)
  const known = new Set(prevOrder)
  return [...kept, ...sorted.filter(r => !known.has(r.ticker))]
}

/** Chip for a ticker elsewhere in the app (section 3.2): hidden below the threshold that applies. */
export function chipFor(s: FeedState, ticker: string, watch: Set<string>): { ratio: number; tier: Tier; text: string; title: string } | null {
  const t = normTicker(ticker)
  if (!isFlagged(s, t)) return null
  const row = buildRow(s, t, watch, new Map())
  if (row.ratio === null) return null
  const since = row.crossedAtMs !== null ? ` since ${fmtTimeEtMs(row.crossedAtMs)} ET` : ''
  return { ratio: row.ratio, tier: row.tier, text: `Vol ${fmtRatio(row.ratio)}`, title: `Volume ${fmtRatio(row.ratio)} normal${since}` }
}

// ── Sparkline and heatmap (section 2.3) ──────────────────────────────────────

export interface SparkGeometry {
  today: string
  base: string
  /** Polygons (SVG points) where today is above normal. */
  above: string[]
  markers: { x: number; y: number; spike: VolumeAlert }[]
  xOf: (minuteEt: number) => number
  maxY: number
}

/** Cumulative volume interpolated at a minute (clamped to the curve's ends). */
export function cumAt(points: CurvePoint[], minuteEt: number): number | null {
  if (!points.length) return null
  if (minuteEt <= points[0].m) return points[0].cum
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (minuteEt <= b.m) return a.cum + ((b.cum - a.cum) * (minuteEt - a.m)) / (b.m - a.m || 1)
  }
  return points[points.length - 1].cum
}

/** Top inset of the detail sparkline: room for a block X (up to 20px plus its contrast halo) sitting on the highest point. */
export const SPARK_PAD_TOP = 14

/** SVG geometry for the cumulative-volume-vs-normal sparkline on a fixed 09:30-16:00 axis. */
export function sparkGeometry(
  points: CurvePoint[], spikes: VolumeAlert[], w: number, h: number, pad = 4,
  /** Extra values (overlay lines) that must fit under the top of the chart. */
  extraValues: readonly number[] = [],
): SparkGeometry & { yOf: (v: number) => number; pt: (m: number, v: number) => string } {
  const maxY = Math.max(1, ...points.map(p => Math.max(p.cum, p.base)), ...extraValues.filter(v => Number.isFinite(v)))
  const xOf = (m: number) => pad + ((Math.min(CLOSE_MIN, Math.max(OPEN_MIN, m)) - OPEN_MIN) / (CLOSE_MIN - OPEN_MIN)) * (w - 2 * pad)
  const yOf = (v: number) => h - pad - (v / maxY) * (h - pad - SPARK_PAD_TOP)
  const pt = (m: number, v: number) => `${xOf(m).toFixed(1)},${yOf(v).toFixed(1)}`
  const above: string[] = []
  let run: CurvePoint[] = []
  const close = () => {
    if (run.length > 1) above.push([...run.map(p => pt(p.m, p.cum)), ...run.slice().reverse().map(p => pt(p.m, p.base))].join(' '))
    run = []
  }
  for (const p of points) { if (p.cum > p.base) run.push(p); else close() }
  close()
  const markers = spikes
    .filter(s => s.minuteEt !== null)
    .map(s => ({ x: xOf(s.minuteEt!), y: yOf(cumAt(points, s.minuteEt!) ?? 0), spike: s }))
  return {
    today: points.map(p => pt(p.m, p.cum)).join(' '),
    base: points.map(p => pt(p.m, p.base)).join(' '),
    above, markers, xOf, maxY, yOf, pt,
  }
}

/**
 * Bucket start minutes shown in Ratio by time of day: 09:30 through the bucket 30 minutes after the current bucket,
 * so early in the day the table does not stretch to 15:45 (the saved space holds the NEWS column).
 * latestMin: latest data minute (ET) across the rows; null / before 09:30 counts as 09:30.
 * The last bucket shown is min(15:45, max(10:00, currentBucketStart + 30)): at 09:45 (current bucket 09:45) it ends at
 * 10:15 and includes 09:30; at 10:55 (current bucket 10:45) it ends at 11:15; at 12:05 (current bucket 12:00) it ends
 * at 12:30; from about 15:15 on it ends at 15:45.
 */
export function visibleHeatBuckets(latestMin: number | null): number[] {
  const m = latestMin === null || !Number.isFinite(latestMin) ? OPEN_MIN : latestMin
  const current = Math.max(OPEN_MIN, Math.floor((m - OPEN_MIN) / HEAT_STEP) * HEAT_STEP + OPEN_MIN)
  const lastShown = HEAT_BUCKETS[HEAT_BUCKETS.length - 1]
  const end = Math.min(lastShown, Math.max(OPEN_MIN + 30, current + 30))
  return HEAT_BUCKETS.filter(b => b <= end)
}

/** Latest curve minute across the given tickers, or null when none has points. */
export function latestCurveMin(curves: ReadonlyMap<string, CurvePoint[]>, tickers: readonly string[]): number | null {
  let m: number | null = null
  for (const t of tickers) for (const p of curves.get(t) ?? []) if (m === null || p.m > m) m = p.m
  return m
}

/**
 * True when any 15-minute slice of the curve traded at 1.2x normal or more (tier >= 1), even if the cumulative
 * ratio has since fallen back below 1.2x.
 */
export function hasAbnormalSlice(points: readonly CurvePoint[] | undefined, buckets: readonly number[] = HEAT_BUCKETS): boolean {
  if (!points || points.length === 0) return false
  return ratioBuckets([...points], buckets).some(v => v !== null && tierOf(v) >= 1)
}

/**
 * Rows of the primary Ratio by time of day table: every ticker (no top-N cap) with any abnormal volume, i.e. flagged
 * now, with a spike today, or with at least one 1.2x+ 15-minute slice. rows / quiet come from selectRows, already
 * filtered by SCOPE, SHOW, NEWS and FIND and sorted by SORT; tickers without data are dropped. Order is kept.
 */
export function selectHeatmapRows(rows: readonly VolRow[], quiet: readonly VolRow[], curves: ReadonlyMap<string, CurvePoint[]>, buckets: readonly number[] = HEAT_BUCKETS): VolRow[] {
  return [...rows, ...quiet].filter(r => !r.noData
    && (r.flagged || r.spikes.length > 0 || hasAbnormalSlice(curves.get(r.ticker), buckets)))
}

export const HEAT_STEP = 15
/** More visible slices than this (after about noon): the heatmap tightens the gap between slices so all fit. */
export const HEAT_COMPACT_AFTER = 14
/** Bucket start minutes: 09:30, 09:45, 10:00, ... 15:45. */
export const HEAT_BUCKETS: number[] = Array.from({ length: (CLOSE_MIN - OPEN_MIN) / HEAT_STEP }, (_, i) => OPEN_MIN + i * HEAT_STEP)

/** Header label for a Ratio-by-time column: 9:30, 9:45, 10:00, 15:45. */
export function heatBucketLabel(m: number): string {
  return String(Math.floor(m / 60)) + ':' + String(m % 60).padStart(2, '0')
}

/** Narrow compact axis: the open and hour marks keep h:mm; :15 / :30 / :45 drop the hour. */
export function heatBucketLabelShort(m: number): string {
  if (m === OPEN_MIN || m % 60 === 0) return heatBucketLabel(m)
  return ':' + String(m % 60).padStart(2, '0')
}

/** cum and normal linearly interpolated at minute m; null before the first point, the last point after the last. */
function curveAtMin(points: CurvePoint[], m: number): { cum: number; base: number } | null {
  if (!points.length || m < points[0].m) return null
  const last = points[points.length - 1]
  if (m >= last.m) return { cum: last.cum, base: last.base }
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (m <= b.m) {
      const f = b.m === a.m ? 0 : (m - a.m) / (b.m - a.m)
      return { cum: a.cum + (b.cum - a.cum) * f, base: a.base + (b.base - a.base) * f }
    }
  }
  return null
}

/**
 * Standalone volume ratio of each 15-minute slice [b, b + 15): volume traded in the slice / normal volume for the
 * slice = (cum(end) - cum(b)) / (normal(end) - normal(b)), with cum/normal linearly interpolated at the slice edges.
 * - First slice (09:30): start is (0, 0) at the open. A point at 09:35 or later inside (09:30, 09:45] colors the
 *   cell as soon as that snapshot arrives; later points up to 09:45 update it.
 * - 09:45 slice: with a point at or before 09:45, start is curveAtMin(pts, 09:45). Live curves sometimes start
 *   around 09:49; with no point at or before 09:45 the 09:30 slice stays null and 09:45 starts from (0, 0), covering
 *   the open through 10:00.
 * - In-progress slice (latest point before b + 15): the end is the latest point inside the slice.
 * - null when no data has reached the slice, when the curve has no point inside (b, b + 15] (a gap is not filled
 *   with a stale ratio), when a later slice has no point at or before b, or when the normal increment is not positive.
 */
export function ratioBuckets(points: CurvePoint[], buckets: readonly number[] = HEAT_BUCKETS): (number | null)[] {
  const pts = points.length > 1 && points.some((p, i) => i > 0 && p.m < points[i - 1].m)
    ? [...points].sort((a, b) => a.m - b.m) : points
  const last = pts.length ? pts[pts.length - 1].m : -1
  return buckets.map((b) => {
    const end = b + HEAT_STEP
    if (last <= b) return null
    if (!pts.some(p => p.m > b && p.m <= end)) return null
    let start: { cum: number; base: number } | null
    if (b === OPEN_MIN) start = { cum: 0, base: 0 }
    else if (pts[0].m > b) {
      if (b > SCORING_FALLBACK_MIN) return null
      start = { cum: 0, base: 0 }
    } else start = curveAtMin(pts, b)
    if (!start) return null
    let stop: { cum: number; base: number } | null
    if (last >= end) stop = curveAtMin(pts, end)
    else {
      let v: CurvePoint | null = null
      for (const p of pts) { if (p.m > b && p.m <= end) v = p }
      stop = v ? { cum: v.cum, base: v.base } : null
    }
    if (!stop) return null
    const dCum = Math.max(0, stop.cum - start.cum)
    const dBase = stop.base - start.base
    if (!(dBase > 0)) return null
    return Math.round((dCum / dBase) * 100) / 100
  })
}
