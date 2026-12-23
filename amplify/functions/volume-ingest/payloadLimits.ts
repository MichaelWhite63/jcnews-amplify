/**
 * AppSync payload limits for the volume operations (docs/volume/AWS_PHASE_B_RUNBOOK.md, "Payload limits").
 *
 *   - A subscription message (what onVolumeBatch pushes to each browser) may be at most ~240 KB.
 *   - A request or a response (publishVolumeBatch, getVolumeSnapshot) may be at most ~1 MB.
 *
 * The publisher splits a poll into chunks whose serialised selection-set output stays under CHUNK_BUDGET_BYTES;
 * every chunk repeats the same status (the handler and the UI already accept a repeated or older status).
 * Pure: no Node or browser APIs beyond TextEncoder.
 */
import type { VolumeAlert, VolumeBatch, VolumeSnapshot, VolumeStatus } from './types'

/** AppSync subscription message limit (about 240 KB). */
export const APPSYNC_SUBSCRIPTION_LIMIT_BYTES = 240 * 1024
/** AppSync request / response limit (about 1 MB). */
export const APPSYNC_RESPONSE_LIMIT_BYTES = 1024 * 1024
/** One publish chunk's serialised output stays under this (headroom below the 240 KB subscription limit). */
export const CHUNK_BUDGET_BYTES = 200_000
/** getVolumeSnapshot's realistic worst case must stay under this (headroom below the 1 MB response limit). */
export const SNAPSHOT_BUDGET_BYTES = 700_000

const enc = new TextEncoder()
export const jsonBytes = (v: unknown): number => enc.encode(JSON.stringify(v)).length

/** AWSJSON travels as a JSON string. */
const gqlStatus = (s: VolumeStatus) =>
  ({ ...s, countAtOrAbove: s.countAtOrAbove ? JSON.stringify(s.countAtOrAbove) : null })

/** The subscription frame around the batch: {"data":{"onVolumeBatch": ... }} plus the WebSocket envelope. */
const ENVELOPE_BYTES = 200

/** Serialised size of a batch as subscribers receive it (every field selected, AWSJSON as a string). */
export function batchOutputBytes(b: VolumeBatch): number {
  return jsonBytes({ status: gqlStatus(b.status), alerts: b.alerts }) + ENVELOPE_BYTES
}

/**
 * Splits a batch into chunks whose output stays under `budget` bytes. Alerts keep their order; each chunk carries
 * the same status. A batch with no alerts gives one status-only chunk (the heartbeat). A single alert larger than
 * the budget (impossible within validateBatch's field limits) still goes out alone.
 */
export function chunkBatch(b: VolumeBatch, budget = CHUNK_BUDGET_BYTES): VolumeBatch[] {
  const base = jsonBytes({ status: gqlStatus(b.status), alerts: [] }) + ENVELOPE_BYTES
  if (!b.alerts.length) return [{ status: b.status, alerts: [] }]
  const out: VolumeBatch[] = []
  let cur: VolumeAlert[] = []
  let size = base
  for (const a of b.alerts) {
    const n = jsonBytes(a) + 1 // + the comma
    if (cur.length && size + n > budget) {
      out.push({ status: b.status, alerts: cur })
      cur = []
      size = base
    }
    cur.push(a)
    size += n
  }
  if (cur.length) out.push({ status: b.status, alerts: cur })
  return out
}

/** Serialised size of a snapshot as the browser receives it. */
export function snapshotOutputBytes(s: VolumeSnapshot): number {
  return jsonBytes({ ...s, status: s.status ? gqlStatus(s.status) : null }) + ENVELOPE_BYTES
}

/** Benchmark curves always sent first by fitSnapshot (the Volume page's SPY / QQQ overlays). */
export const SNAPSHOT_BENCHMARKS: readonly string[] = ['SPY US', 'QQQ US']

/** At most this many spikes in a snapshot (the requested tickers' spikes first, then the newest others). */
export const SNAPSHOT_FIT_SPIKES = 200

/**
 * Keeps a snapshot under `budget` bytes (getVolumeSnapshot goes through AppSync's ~1 MB response limit; a busy
 * day's full snapshot is ~1.6-2 MB, mostly curves). States are never dropped. Spikes: the requested tickers'
 * spikes plus the newest others, at most SNAPSHOT_FIT_SPIKES, newest first, and fewer (oldest others first) when the
 * states leave no room for them. Curves: added in priority order (the SPY / QQQ benchmarks first, whatever their
 * ratio: the detail chart's overlays need their whole-day curve and each is only a few KB; then the requested tickers,
 * then the market names, each by the order of `latest`, i.e. by ratio) while they fit.
 * A name without a snapshot curve builds one from live batches after the reload.
 */
export function fitSnapshot(snap: VolumeSnapshot, requested: readonly string[], budget = SNAPSHOT_BUDGET_BYTES): VolumeSnapshot {
  const wanted = new Set(requested)
  const t = (a: VolumeAlert) => Date.parse(a.detectedAt)
  const newestFirst = (x: VolumeAlert, y: VolumeAlert) => t(y) - t(x)
  const mine = snap.spikes.filter(s => wanted.has(s.ticker)).sort(newestFirst).slice(0, SNAPSHOT_FIT_SPIKES)
  const others = snap.spikes.filter(s => !wanted.has(s.ticker)).sort(newestFirst).slice(0, SNAPSHOT_FIT_SPIKES - mine.length)
  // Very large watchlists (800 states, ~670 KB since the pre-market fields) leave no room for 200 spikes: then the
  // oldest spikes go first, other names' before the requested tickers' (states are never dropped).
  const keep = [...mine, ...others]
  const base = snapshotOutputBytes({ ...snap, spikes: [], curves: [] })
  const room = budget - base
  const dropOrder = [...others.slice().reverse(), ...mine.slice().reverse()]
  let used = keep.reduce((n, a) => n + jsonBytes(a) + 1, 0)
  const dropped = new Set<VolumeAlert>()
  for (const a of dropOrder) {
    if (used <= room) break
    dropped.add(a)
    used -= jsonBytes(a) + 1
  }
  const spikes = keep.filter(a => !dropped.has(a)).sort(newestFirst)

  const byTicker = new Map(snap.curves.map(c => [c.ticker, c]))
  const isBench = (t: string) => SNAPSHOT_BENCHMARKS.includes(t)
  const order = [
    ...SNAPSHOT_BENCHMARKS,
    ...snap.latest.filter(a => !isBench(a.ticker) && wanted.has(a.ticker)).map(a => a.ticker),
    ...snap.latest.filter(a => !isBench(a.ticker) && !wanted.has(a.ticker)).map(a => a.ticker),
  ]
  let size = snapshotOutputBytes({ ...snap, spikes, curves: [] })
  const curves: VolumeSnapshot['curves'] = []
  for (const ticker of order) {
    const c = byTicker.get(ticker)
    if (!c) continue
    const n = jsonBytes(c) + 1
    if (size + n > budget) break
    curves.push(c)
    size += n
  }
  return { ...snap, spikes, curves }
}
