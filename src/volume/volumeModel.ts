// Volume page logic. Pure functions, no React (docs/volume/VOLUME_PAGE_DESIGN.md sections 2 and 3).
// Batch reduction is shared with the backend (amplify/functions/volume-ingest/volumeCore.ts).

import type {
  CurvePoint, VolumeAlert, VolumeBatch, VolumeSnapshot, VolumeStatus,
} from '../../amplify/functions/volume-ingest/types'
import {
  addCurvePoint, CLOSE_MIN, etParts, mergeLatest, newerStatus, OPEN_MIN, SCORING_START_MIN,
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

export const BAR_CAP = 6
/** Bar length on a square-root scale from 0 to 6x (clipped), so 1.2x and 5x are both readable. 0..1. */
export function barFraction(ratio: number | null): number {
  if (ratio === null || !(ratio > 0)) return 0
  return Math.sqrt(Math.min(ratio, BAR_CAP)) / Math.sqrt(BAR_CAP)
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
 * Prior-session warning (Volume page banner and "As of" line): a solid amber fill with
 * near-black text, the same in both themes; the "As of" accent text is amber-400 (dark) / amber-800 (light).
 * Checked for 4.5:1 in src/volume/__tests__/priorBanner.test.tsx.
 */
export const PRIOR_COLORS = {
  fill: '#f59e0b', text: '#111111', accent: '#78350f',
  asOfDark: '#fbbf24', asOfLight: '#92400e',
} as const

// ── Formatting ───────────────────────────────────────────────────────────────

export const fmtRatio = (r: number | null) => (r === null ? '–' : `${r >= 10 ? r.toFixed(0) : r.toFixed(1)}x`)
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
}

export interface DayChange { pct: number; atMs: number }

export const emptyFeed = (): FeedState => ({
  loaded: false, sessionDate: null, status: null, latest: new Map(), curves: new Map(), spikes: [], flags: new Map(),
  lastUpdateMs: null, dayChange: new Map(),
})

function resetForDate(s: FeedState, date: string) {
  s.sessionDate = date
  s.status = null
  s.latest.clear()
  s.curves.clear()
  s.spikes = []
  s.flags.clear()
  s.dayChange.clear()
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
  if (s.sessionDate !== snap.sessionDate) resetForDate(s, snap.sessionDate)
  const before = s.status
  s.status = newerStatus(s.status, snap.status)
  for (const a of snap.latest) { s.latest.set(a.ticker, mergeLatest(s.latest.get(a.ticker), a)); noteDayChange(s, a) }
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
  if (s.sessionDate !== date) resetForDate(s, date)
  s.status = newerStatus(s.status, b.status)
  const spikes: VolumeAlert[] = []
  for (const a of b.alerts) {
    if (a.alertKind === 'spike5m') { spikes.push(a); continue }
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

/** Drops market names outside the top MARKET_KEEP by ratio (watchlist names are always kept). */
export function pruneMarket(s: FeedState, watch: Set<string>, keep = MARKET_KEEP): void {
  if (s.latest.size <= keep + watch.size) return
  const market = [...s.latest.values()].filter(a => !watch.has(a.ticker))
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
  if (!st) return 'offline'
  const now = etParts(nowMs)
  if (st.sessionDate < now.date) {
    const weekday = now.weekday >= 1 && now.weekday <= 5
    if (weekday && now.minute < OPEN_MIN) return 'premarket'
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

export function buildRow(s: FeedState, ticker: string, watch: Set<string>, spikeMap: Map<string, VolumeAlert[]>): VolRow {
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

const desc = (a: number | null, b: number | null) => (b ?? -Infinity) - (a ?? -Infinity)

/** Default order: thin names last, then tier, then ratio; ties by dollar volume so illiquid names do not crowd the top. */
export function compareRows(sort: SortKey) {
  return (a: VolRow, b: VolRow): number => {
    const base = (Number(a.thin) - Number(b.thin)) || (b.tier - a.tier) || desc(a.ratio, b.ratio) ||
      desc(a.dollarVol, b.dollarVol) || a.ticker.localeCompare(b.ticker)
    switch (sort) {
      case 'crossed': return desc(a.crossedAtMs, b.crossedAtMs) || base
      case 'dollar': return desc(a.dollarVol, b.dollarVol) || base
      case 'pct': return desc(a.alert?.pctChange ?? null, b.alert?.pctChange ?? null) || base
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

const passesNews = (r: VolRow, f: NewsFilter) => f === 'any' || (f === 'with' ? r.news : !r.news)
const matchesSearch = (r: VolRow, q: string) => !q || r.ticker.replace(/ US$/, '').includes(q.trim().toUpperCase())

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
  const cmp = compareRows(q.sort)
  const keep = (r: VolRow) => passesNews(r, q.news) && matchesSearch(r, q.search)
  if (q.scope === 'watchlist') {
    const all = [...watch].map(t => buildRow(s, t, watch, spikeMap)).filter(keep)
    const main = all.filter(r => r.flagged || r.spikes.length > 0)
      .sort((a, b) => (Number(b.flagged) - Number(a.flagged)) || cmp(a, b))
    const quiet = q.show === 'flagged' ? [] : all.filter(r => !r.flagged && r.spikes.length === 0).sort(cmp)
    return { rows: q.show === 'flagged' ? main.filter(r => r.flagged) : main, quiet, marketTotal: 0 }
  }
  const all = [...s.latest.keys()].map(t => buildRow(s, t, watch, spikeMap))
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

/** SVG geometry for the cumulative-volume-vs-normal sparkline on a fixed 09:30-16:00 axis. */
export function sparkGeometry(points: CurvePoint[], spikes: VolumeAlert[], w: number, h: number, pad = 4): SparkGeometry {
  const maxY = Math.max(1, ...points.map(p => Math.max(p.cum, p.base)))
  const xOf = (m: number) => pad + ((Math.min(CLOSE_MIN, Math.max(OPEN_MIN, m)) - OPEN_MIN) / (CLOSE_MIN - OPEN_MIN)) * (w - 2 * pad)
  const yOf = (v: number) => h - pad - (v / maxY) * (h - 2 * pad)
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
    above, markers, xOf, maxY,
  }
}

export const HEAT_STEP = 15
/** Bucket start minutes: 09:45, 10:00, ... 15:45. */
export const HEAT_BUCKETS: number[] = Array.from({ length: (CLOSE_MIN - SCORING_START_MIN) / HEAT_STEP }, (_, i) => SCORING_START_MIN + i * HEAT_STEP)

/** Ratio at each bucket end (last point at or before it), null for buckets after the latest data. */
export function ratioBuckets(points: CurvePoint[]): (number | null)[] {
  const last = points.length ? points[points.length - 1].m : -1
  return HEAT_BUCKETS.map(b => {
    if (b > last) return null
    let v: CurvePoint | null = null
    for (const p of points) { if (p.m <= b + HEAT_STEP) v = p; else break }
    return v && v.base > 0 ? Math.round((v.cum / v.base) * 100) / 100 : null
  })
}
