/**
 * Storage interface for the Volume page. The ingest and snapshot logic (service.ts) only talks to this
 * interface, so it runs unchanged against:
 *   - MemoryVolumeStore (tests; the base of the local JSON-file store),
 *   - DynamoVolumeStore against DynamoDB Local (local dev server),
 *   - DynamoVolumeStore against the real table (sandbox / production, once it exists).
 *
 * Logical layout (section 2.10 / 4.3): per session date, per ticker one latest state and one curve, and each
 * spike kept separately (sessionDate#ticker#time). Plus one status per session date and a pointer to the
 * latest session date.
 */
import type { BlockStore } from './blockService'
import type { SignalTrialStore } from './signalTrial'
import { supersedes, type BlockTrade } from './blockTrades'
import type { CurvePoint, TickerCurve, VolumeAlert, VolumeStatus } from './types'

export interface VolumeStore extends BlockStore, SignalTrialStore {
  /** Session date of the newest status written, or null if nothing was ever written. */
  latestSessionDate(): Promise<string | null>
  getStatus(sessionDate: string): Promise<VolumeStatus | null>
  putStatus(status: VolumeStatus): Promise<void>
  /** Latest state per ticker. `tickers` undefined = every ticker of the day. */
  getLatest(sessionDate: string, tickers?: string[]): Promise<VolumeAlert[]>
  putLatest(sessionDate: string, states: VolumeAlert[]): Promise<void>
  getCurves(sessionDate: string, tickers: string[]): Promise<TickerCurve[]>
  putCurves(sessionDate: string, curves: TickerCurve[]): Promise<void>
  /** Idempotent: writing the same alertId twice keeps one copy. */
  putSpikes(sessionDate: string, spikes: VolumeAlert[]): Promise<void>
  getSpikes(sessionDate: string): Promise<VolumeAlert[]>
}

interface Day {
  status: VolumeStatus | null
  latest: Map<string, VolumeAlert>
  curves: Map<string, CurvePoint[]>
  spikes: Map<string, VolumeAlert>
  /** Block trades by tradeId (cancelled ones stay as markers). */
  blocks: Map<string, BlockTrade>
}

export interface MemoryDump {
  latestSessionDate: string | null
  days: Record<string, { status: VolumeStatus | null; latest: VolumeAlert[]; curves: TickerCurve[]; spikes: VolumeAlert[]; blocks?: BlockTrade[] }>
  /** Signal trial documents by session date. */
  signals?: Record<string, string>
}

/** In-memory store. Keeps the last `keepDays` session dates (like the ~3 day TTL of the table). */
export class MemoryVolumeStore implements VolumeStore {
  protected days = new Map<string, Day>()
  protected latestDate: string | null = null
  protected signals = new Map<string, string>()

  constructor(private keepDays = 3) {}

  protected day(date: string): Day {
    let d = this.days.get(date)
    if (!d) {
      d = { status: null, latest: new Map(), curves: new Map(), spikes: new Map(), blocks: new Map() }
      this.days.set(date, d)
      const dates = [...this.days.keys()].sort()
      for (const old of dates.slice(0, Math.max(0, dates.length - this.keepDays))) this.days.delete(old)
    }
    return d
  }

  /** Called after every write; the JSON-file store overrides it to persist. */
  protected changed(): void {}

  async latestSessionDate() { return this.latestDate }
  async getStatus(date: string) { return this.days.get(date)?.status ?? null }
  async putStatus(status: VolumeStatus) {
    this.day(status.sessionDate).status = status
    if (!this.latestDate || status.sessionDate >= this.latestDate) this.latestDate = status.sessionDate
    this.changed()
  }
  async getLatest(date: string, tickers?: string[]) {
    const d = this.days.get(date)
    if (!d) return []
    if (!tickers) return [...d.latest.values()]
    return tickers.map(t => d.latest.get(t)).filter((a): a is VolumeAlert => !!a)
  }
  async putLatest(date: string, states: VolumeAlert[]) {
    const d = this.day(date)
    for (const s of states) d.latest.set(s.ticker, s)
    this.changed()
  }
  async getCurves(date: string, tickers: string[]) {
    const d = this.days.get(date)
    if (!d) return []
    return tickers.flatMap(t => { const p = d.curves.get(t); return p ? [{ ticker: t, points: p }] : [] })
  }
  async putCurves(date: string, curves: TickerCurve[]) {
    const d = this.day(date)
    for (const c of curves) d.curves.set(c.ticker, c.points)
    this.changed()
  }
  async putSpikes(date: string, spikes: VolumeAlert[]) {
    const d = this.day(date)
    for (const s of spikes) d.spikes.set(s.alertId, s)
    this.changed()
  }
  async getSpikes(date: string) { return [...(this.days.get(date)?.spikes.values() ?? [])] }

  async putBlocks(date: string, blocks: BlockTrade[]) {
    const d = this.day(date)
    const changed: BlockTrade[] = []
    for (const b of blocks) {
      if (!supersedes(d.blocks.get(b.tradeId), b)) continue
      d.blocks.set(b.tradeId, b)
      changed.push(b)
    }
    if (changed.length) this.changed()
    return changed
  }
  async getBlocks(date: string, tickers: string[]) {
    const want = new Set(tickers)
    return [...(this.days.get(date)?.blocks.values() ?? [])].filter(b => want.has(b.ticker))
  }
  async latestBlockDate() {
    return [...this.days].filter(([, d]) => d.blocks.size).map(([date]) => date).sort().pop() ?? null
  }

  async putSignalDoc(date: string, doc: string) { this.signals.set(date, doc); this.changed() }
  async getSignalDoc(date: string) { return this.signals.get(date) ?? null }
  async latestSignalDate() { return [...this.signals.keys()].sort().pop() ?? null }

  dump(): MemoryDump {
    const days: MemoryDump['days'] = {}
    for (const [date, d] of this.days) {
      days[date] = {
        status: d.status,
        latest: [...d.latest.values()],
        curves: [...d.curves.entries()].map(([ticker, points]) => ({ ticker, points })),
        spikes: [...d.spikes.values()],
        blocks: [...d.blocks.values()],
      }
    }
    return { latestSessionDate: this.latestDate, days, ...(this.signals.size ? { signals: Object.fromEntries(this.signals) } : {}) }
  }

  load(dump: MemoryDump): void {
    this.days.clear()
    this.latestDate = dump.latestSessionDate ?? null
    this.signals = new Map(Object.entries(dump.signals ?? {}))
    for (const [date, d] of Object.entries(dump.days ?? {})) {
      this.days.set(date, {
        status: d.status ?? null,
        latest: new Map((d.latest ?? []).map(a => [a.ticker, a])),
        curves: new Map((d.curves ?? []).map(c => [c.ticker, c.points])),
        spikes: new Map((d.spikes ?? []).map(s => [s.alertId, s])),
        blocks: new Map((d.blocks ?? []).map(b => [b.tradeId, b])),
      })
    }
  }
}
