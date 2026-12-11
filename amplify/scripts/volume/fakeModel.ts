/**
 * LOCAL ONLY: pure model behind fake-publisher.ts. Simulates the detector's cumulative-volume events for a
 * universe of ~2,800 names (design doc 2.9 replay figures: about 48% cross 1.2x, 32% 1.5x, 18% 2.0x on a
 * normal day), the once-a-minute watchlist ticks, and spike5m alerts (from the detector's alert CSV, read-only,
 * or generated). Output follows the VolumeAlert contract (section 4.1) exactly.
 */
import { CLOSE_MIN, etParts, etToUtcMs, normalizeTicker, phaseAtMinute, SCORING_START_MIN, OPEN_MIN } from '../../functions/volume-ingest/volumeCore'
import type { VolumeAlert, VolumeBatch, VolumeStatus } from '../../functions/volume-ingest/types'

export type Scenario = 'normal' | 'busy' | 'stale' | 'closed' | 'preopen'
export const SCENARIOS: Scenario[] = ['normal', 'busy', 'stale', 'closed', 'preopen']

// ── random ───────────────────────────────────────────────────────────────────

export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const normal = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())

// ── CSV (detector alert files, read-only) ────────────────────────────────────

/** Minimal CSV parser (quoted fields allowed). Returns one object per row keyed by the header. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some(v => v !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); if (row.some(v => v !== '')) rows.push(row) }
  const [header, ...body] = rows
  if (!header) return []
  return body.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}

const numOrNull = (v: string | undefined) => {
  if (v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const ynOrNull = (v: string | undefined) => (v === 'Y' ? true : v === 'N' ? false : null)
const hhmmToMin = (v: string) => { const [h, m] = v.split(':').map(Number); return h * 60 + m }

/** "154203" (UTC hhmmss), the suffix of the example alertIds in section 4.1. */
export const utcHms = (iso: string) => iso.slice(11, 19).replace(/:/g, '')

const isoMs = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

/**
 * One spike5m alert from a detector CSV row
 * (date,time_et,ticker,vol_mult,move_mult,ret5_excess_pct,ret5_raw_pct,price,vol5,base_vol5,strict10,opt_flag,
 * opt_dtd_ratio,opt_contracts_dtd,news_prior_120m,...,detected_at_et,...). Bare tickers get " US"; Y/N become
 * booleans; blanks become null. `onDate` moves the alert to another session date (replaying an old file today).
 */
export function csvRowToSpike(row: Record<string, string>, watchlist: Set<string>, onDate?: string): VolumeAlert | null {
  const ticker = normalizeTicker(`${row.ticker ?? ''} US`)
  const date = onDate ?? row.date
  if (!ticker || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^\d{1,2}:\d{2}/.test(row.time_et ?? '')) return null
  const minuteEt = hhmmToMin(row.time_et)
  const [dh, dm, ds] = (row.detected_at_et || `${row.time_et}:00`).split(':').map(Number)
  const detectedMs = etToUtcMs(date, dh * 60 + dm) + (ds || 0) * 1000
  const detectedAt = isoMs(detectedMs)
  return {
    alertId: `${date}:${ticker}:spike5m:${utcHms(detectedAt)}`,
    alertKind: 'spike5m', eventType: 'cross', ticker, onWatchlist: watchlist.has(ticker), detectedAt, minuteEt,
    cumVol: null, baseCumVol: null, cumRatio: null, price: numOrNull(row.price), pctChange: null,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: ynOrNull(row.news_prior_120m), newsHeadline: null, newsAt: null,
    volMult: numOrNull(row.vol_mult), moveMult: numOrNull(row.move_mult),
    ret5ExcessPct: numOrNull(row.ret5_excess_pct), ret5RawPct: numOrNull(row.ret5_raw_pct),
    vol5: numOrNull(row.vol5), baseVol5: numOrNull(row.base_vol5),
    strict10: ynOrNull(row.strict10), optFlag: ynOrNull(row.opt_flag),
    optDtdRatio: numOrNull(row.opt_dtd_ratio), optContractsDtd: numOrNull(row.opt_contracts_dtd),
  }
}

/** Watchlist file: one "XXX US" per line, # comments. Bare symbols get " US". */
export function parseWatchlist(text: string): Set<string> {
  const out = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const s = line.replace(/#.*/, '').trim()
    if (!s) continue
    const t = normalizeTicker(s.includes(' ') ? s : `${s} US`)
    if (t) out.add(t)
  }
  return out
}

// ── universe ─────────────────────────────────────────────────────────────────

const LARGE_CAPS = ('AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO JPM LLY V UNH XOM MA JNJ PG HD COST ABBV MRK CVX ' +
  'KO PEP ADBE CRM WMT BAC NFLX AMD TMO MCD CSCO ACN ABT LIN DHR INTC WFC DIS VZ TXN PM NEE CMCSA ORCL IBM QCOM ' +
  'HON AMGN UNP LOW SPGI CAT GS BA RTX INTU ISRG SBUX PLD DE MDT BKNG GILD ADP TJX MMC AMAT LRCX MU PYPL SNOW ' +
  'UBER SHOP COIN PLTR SOFI RIVN DELL HPQ F GM NKE').split(' ')

interface Sym {
  ticker: string
  adv: number          // average daily volume, shares
  price0: number
  drift: number        // sign/size of the day's price move
  path: Float64Array   // cumRatio per minute from OPEN_MIN to CLOSE_MIN (index m - OPEN_MIN)
  first: { 12: number; 2: number; 5: number } // first minute at/above 1.2x / 2x / 5x (Infinity = never)
  newsMin: number | null
}

/** Cumulative share of a normal day's volume by minute (U-shaped intraday profile). */
export function baseFraction(minuteEt: number): number {
  const x = Math.min(1, Math.max(0, (minuteEt - OPEN_MIN) / (CLOSE_MIN - OPEN_MIN)))
  return 0.55 * Math.pow(x, 0.55) + 0.45 * Math.pow(x, 2.2)
}

/** Lognormal peak ratio. Normal day: P(>1.2) ~ 0.48, P(>1.5) ~ 0.33, P(>2.0) ~ 0.18. */
const PEAK_SIGMA = 0.5905
const PEAK_MU: Record<Scenario, number> = { normal: 0.1528, busy: 0.42, stale: 0.1528, closed: 0.1528, preopen: 0.1528 }

function makeSym(ticker: string, scenario: Scenario, seed: number): Sym {
  const r = rng(hashString(ticker) ^ seed)
  const adv = Math.round(Math.exp(12.5 + 1.4 * normal(r)))           // ~270k median, 20k..50M
  const price0 = Math.round(Math.exp(3.4 + 1.0 * normal(r)) * 100) / 100
  const peak = Math.exp(PEAK_MU[scenario] + PEAK_SIGMA * normal(r))
  const r0 = Math.exp(0.12 * normal(r))
  const start = SCORING_START_MIN - 25 + 320 * r() * r()               // surge centre 09:20 .. 14:40, front-loaded
  const width = 8 + r() * 40
  const fade = r() < 0.35 ? 0.15 + r() * 0.25 : 0                    // some names drift back after the surge
  const path = new Float64Array(CLOSE_MIN - OPEN_MIN + 1)
  const first = { 12: Infinity, 2: Infinity, 5: Infinity }
  for (let m = OPEN_MIN; m <= CLOSE_MIN; m++) {
    const s = 1 / (1 + Math.exp(-(m - start) / width))
    const after = Math.max(0, (m - start - 3 * width) / 240)
    let ln = Math.log(r0) * (1 - s) + Math.log(peak) * s * (1 - fade * Math.min(1, after))
    ln += 0.015 * normal(r)
    const ratio = Math.round(Math.exp(ln) * 100) / 100
    path[m - OPEN_MIN] = ratio
    if (m >= SCORING_START_MIN) {
      if (ratio >= 1.2 && first[12] === Infinity) first[12] = m
      if (ratio >= 2 && first[2] === Infinity) first[2] = m
      if (ratio >= 5 && first[5] === Infinity) first[5] = m
    }
  }
  const newsMin = r() < 0.3 ? Math.round(start - 20 + r() * 30) : null
  return { ticker, adv, price0, drift: normal(r), path, first, newsMin }
}

export function buildUniverse(opts: { size: number; seed: number; scenario: Scenario; include?: Iterable<string> }): string[] {
  const out = new Set<string>()
  for (const t of opts.include ?? []) { const n = normalizeTicker(t); if (n) out.add(n) }
  for (const t of LARGE_CAPS) out.add(`${t} US`)
  const r = rng(opts.seed)
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  while (out.size < opts.size) {
    const len = r() < 0.6 ? 4 : 3
    let s = ''
    for (let i = 0; i < len; i++) s += A[Math.floor(r() * 26)]
    out.add(`${s} US`)
  }
  return [...out].slice(0, Math.max(opts.size, out.size))
}

// ── detector emulation ───────────────────────────────────────────────────────

interface EmitState { flagged: boolean; lastRatio: number; lastMin: number; lastTickMin: number }

export interface SimOptions {
  date: string
  scenario: Scenario
  universe: string[]
  seed?: number
  /** spike5m alerts to release when the simulated clock passes their detectedAt. */
  spikes?: VolumeAlert[]
  /** Minimum cumulative shares before a name is scored (detector quality guard). */
  minCumVol?: number
}

/** Emulates the agreed detector behaviour (section 4.1) for one session date. */
export class DetectorSim {
  readonly date: string
  private syms = new Map<string, Sym>()
  private emit = new Map<string, EmitState>()
  private spikeQueue: VolumeAlert[]
  private seed: number

  constructor(private opts: SimOptions) {
    this.date = opts.date
    this.seed = opts.seed ?? 7
    for (const t of opts.universe) this.syms.set(t, makeSym(t, opts.scenario, this.seed))
    this.spikeQueue = (opts.spikes ?? []).slice().sort((a, b) => a.detectedAt.localeCompare(b.detectedAt))
  }

  get size() { return this.syms.size }

  private sym(t: string): Sym {
    let s = this.syms.get(t)
    if (!s) { s = makeSym(t, this.opts.scenario, this.seed); this.syms.set(t, s) } // watchlist names join coverage
    return s
  }

  ratioAt(t: string, minuteEt: number): number {
    const s = this.sym(t)
    const m = Math.min(CLOSE_MIN, Math.max(OPEN_MIN, minuteEt))
    return s.path[m - OPEN_MIN]
  }

  private alert(s: Sym, eventType: VolumeAlert['eventType'], simMs: number, minuteEt: number, watch: boolean): VolumeAlert {
    const m = Math.min(CLOSE_MIN, minuteEt)
    const ratio = s.path[m - OPEN_MIN]
    const base = Math.round(s.adv * baseFraction(m))
    const cumVol = Math.round(base * ratio)
    const pct = Math.round((s.drift * 0.8 + Math.sign(s.drift) * (ratio - 1) * 1.2) * 100) / 100
    const at = (fm: number) => (fm <= m ? isoMs(etToUtcMs(this.date, fm) + 7000) : null)
    const news = s.newsMin !== null && s.newsMin <= m && m - s.newsMin <= 120
    const detectedAt = isoMs(simMs)
    return {
      alertId: `${this.date}:${s.ticker}:cumVolume:${eventType}:${utcHms(detectedAt)}`,
      alertKind: 'cumVolume', eventType, ticker: s.ticker, onWatchlist: watch, detectedAt, minuteEt: m,
      cumVol, baseCumVol: base, cumRatio: ratio,
      price: Math.round(s.price0 * (1 + pct / 100) * 100) / 100, pctChange: pct,
      firstCrossedAt12: at(s.first[12]), firstCrossedAt2: at(s.first[2]), firstCrossedAt5: at(s.first[5]),
      newsPrior120m: news,
      newsHeadline: news ? `${s.ticker.replace(/ US$/, '')}: simulated headline for local testing` : null,
      newsAt: news ? isoMs(etToUtcMs(this.date, s.newsMin!)) : null,
      volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null,
      strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    }
  }

  /** Status block for a poll at simMs (session from the ET clock, counts from the whole universe). */
  status(simMs: number, phase?: VolumeStatus['session']): VolumeStatus {
    const minute = etParts(simMs).minute
    const session = phase ?? phaseAtMinute(minute)
    const scored = session === 'open' && minute >= SCORING_START_MIN
    let median: number | null = null
    let counts: Record<string, number> | null = null
    if (scored || session === 'closed') {
      const rs = [...this.syms.values()].map(s => s.path[Math.min(CLOSE_MIN, minute) - OPEN_MIN]).sort((a, b) => a - b)
      median = rs.length ? Math.round(rs[Math.floor(rs.length / 2)] * 100) / 100 : null
      counts = { '1.2': rs.filter(r => r >= 1.2).length, '1.5': rs.filter(r => r >= 1.5).length, '2.0': rs.filter(r => r >= 2).length }
    }
    return {
      sessionDate: this.date, asOf: isoMs(simMs), session, universeCount: this.syms.size, medianRatio: median,
      countAtOrAbove: counts, baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2,
    }
  }

  /**
   * One 15 s poll. cumVolume: cross at >= 1.2 (emission floor for every name), update on +0.5x or after 15 min,
   * clear below 1.1, nothing in the first 15 minutes, a tick once a minute for watchlist names. Spikes whose
   * time has come are released into the same batch.
   */
  poll(simMs: number, watchlist: Set<string>): VolumeBatch {
    const { minute } = etParts(simMs)
    const status = this.status(simMs)
    const alerts: VolumeAlert[] = []
    for (const t of watchlist) this.sym(t)
    const minCum = this.opts.minCumVol ?? 5000
    if (status.session === 'open' && minute >= SCORING_START_MIN) {
      for (const s of this.syms.values()) {
        const watch = watchlist.has(s.ticker)
        const ratio = s.path[minute - OPEN_MIN]
        const st = this.emit.get(s.ticker) ?? { flagged: false, lastRatio: 0, lastMin: -1, lastTickMin: -1 }
        const thin = s.adv * baseFraction(minute) * ratio < minCum
        let ev: VolumeAlert['eventType'] | null = null
        if (!thin) {
          if (!st.flagged && ratio >= 1.2) { ev = 'cross'; st.flagged = true }
          else if (st.flagged && ratio < 1.1) { ev = 'clear'; st.flagged = false }
          else if (st.flagged && (ratio - st.lastRatio >= 0.5 || minute - st.lastMin >= 15)) ev = 'update'
        }
        if (!ev && watch && st.lastTickMin !== minute) ev = 'tick'
        if (ev) {
          alerts.push(this.alert(s, ev, simMs, minute, watch))
          if (ev !== 'tick') { st.lastRatio = ratio; st.lastMin = minute }
          st.lastTickMin = watch ? minute : st.lastTickMin
        }
        this.emit.set(s.ticker, st)
      }
    }
    const nowIso = isoMs(simMs)
    while (this.spikeQueue.length && this.spikeQueue[0].detectedAt <= nowIso) {
      const sp = this.spikeQueue.shift()!
      alerts.push({ ...sp, onWatchlist: watchlist.has(sp.ticker) })
    }
    return { status, alerts }
  }

  /** "Closed" scenario: the final state after 16:00 (one update per flagged name, ticks for watchlist names). */
  closingBatch(simMs: number, watchlist: Set<string>): VolumeBatch {
    for (const t of watchlist) this.sym(t)
    const alerts: VolumeAlert[] = []
    for (const s of this.syms.values()) {
      const watch = watchlist.has(s.ticker)
      const final = s.path[CLOSE_MIN - OPEN_MIN]
      if (final >= 1.2) alerts.push(this.alert(s, 'update', simMs, CLOSE_MIN, watch))
      else if (watch) alerts.push(this.alert(s, 'tick', simMs, CLOSE_MIN, watch))
    }
    const status = this.status(simMs, 'closed')
    const spikes = this.spikeQueue.splice(0).map(sp => ({ ...sp, onWatchlist: watchlist.has(sp.ticker) }))
    return { status, alerts: [...alerts, ...spikes] }
  }

  /** Share of names that reach 1.2x / 1.5x / 2.0x at some point after 09:45 (for the scale check). */
  crossShares(): { '1.2': number; '1.5': number; '2.0': number } {
    let a = 0, b = 0, c = 0
    for (const s of this.syms.values()) {
      let mx = 0
      for (let m = SCORING_START_MIN; m <= CLOSE_MIN; m++) mx = Math.max(mx, s.path[m - OPEN_MIN])
      if (mx >= 1.2) a++
      if (mx >= 1.5) b++
      if (mx >= 2) c++
    }
    const n = this.syms.size
    return { '1.2': a / n, '1.5': b / n, '2.0': c / n }
  }
}

/** Generated spike5m alerts (when no detector CSV is used): about `perDay` across the session. */
export function generateSpikes(date: string, universe: string[], perDay: number, seed: number): VolumeAlert[] {
  const r = rng(seed ^ 0x5bd1e995)
  const out: VolumeAlert[] = []
  for (let i = 0; i < perDay; i++) {
    const ticker = universe[Math.floor(r() * universe.length)]
    const minuteEt = SCORING_START_MIN + Math.floor(r() * (CLOSE_MIN - SCORING_START_MIN))
    const detectedAt = isoMs(etToUtcMs(date, minuteEt) + Math.floor(2000 + r() * 3000))
    const volMult = Math.round((5 + Math.exp(1.2 * normal(r)) * 3) * 100) / 100
    const ex = Math.round((r() < 0.5 ? -1 : 1) * (1 + r() * 7) * 1000) / 1000
    const opt = r() < 0.4
    out.push({
      alertId: `${date}:${ticker}:spike5m:${utcHms(detectedAt)}`,
      alertKind: 'spike5m', eventType: 'cross', ticker, onWatchlist: false, detectedAt, minuteEt,
      cumVol: null, baseCumVol: null, cumRatio: null, price: Math.round(Math.exp(3 + normal(r)) * 100) / 100, pctChange: null,
      firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
      newsPrior120m: r() < 0.25, newsHeadline: null, newsAt: null,
      volMult, moveMult: Math.round((5 + r() * 5) * 100) / 100, ret5ExcessPct: ex, ret5RawPct: Math.round((ex + 0.05) * 1000) / 1000,
      vol5: Math.round(20000 + r() * 300000), baseVol5: Math.round(2000 + r() * 20000),
      strict10: volMult >= 10, optFlag: opt ? true : null, optDtdRatio: opt ? Math.round((1 + r() * 5) * 100) / 100 : null,
      optContractsDtd: opt ? Math.round(50 + r() * 1000) : null,
    })
  }
  return out
}

/** "HH:MM" -> minutes since 00:00. */
export const parseHhmm = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + (m || 0) }
