/**
 * Ingest and snapshot against a VolumeStore. Shared by the AppSync handler (handler.ts) and the local dev
 * server (amplify/scripts/volume/dev-server.ts), so both apply batches the same way.
 */
import { fitSnapshot } from './payloadLimits'
import type { VolumeStore } from './store'
import type { VolumeBatch, VolumeSnapshot } from './types'
import {
  assembleSnapshot, EMPTY_SNAPSHOT, newerStatus, reduceBatch, requestedTickers, selectSnapshotStates,
  type SnapshotArgs,
} from './volumeCore'

export interface IngestResult {
  sessionDate: string
  states: number
  curves: number
  spikes: number
}

/** Stores one validated batch: status, latest state per ticker, curve points, spikes. */
export async function ingestBatch(store: VolumeStore, batch: VolumeBatch): Promise<IngestResult> {
  const date = batch.status.sessionDate
  const cumTickers = [...new Set(batch.alerts.filter(a => a.alertKind === 'cumVolume').map(a => a.ticker))]
  const [prevLatest, prevCurves, prevStatus] = await Promise.all([
    cumTickers.length ? store.getLatest(date, cumTickers) : Promise.resolve([]),
    cumTickers.length ? store.getCurves(date, cumTickers) : Promise.resolve([]),
    store.getStatus(date),
  ])
  const latestBy = new Map(prevLatest.map(a => [a.ticker, a]))
  const curveBy = new Map(prevCurves.map(c => [c.ticker, c.points]))
  const r = reduceBatch(batch, { latest: t => latestBy.get(t), curve: t => curveBy.get(t) })

  const writes: Promise<void>[] = []
  // An out-of-order (older) batch must not move the status backwards.
  if (newerStatus(prevStatus, r.status) === r.status) writes.push(store.putStatus(r.status))
  if (r.latest.length) writes.push(store.putLatest(date, r.latest))
  if (r.curves.length) writes.push(store.putCurves(date, r.curves))
  if (r.spikes.length) writes.push(store.putSpikes(date, r.spikes))
  await Promise.all(writes)
  return { sessionDate: date, states: r.latest.length, curves: r.curves.length, spikes: r.spikes.length }
}

/**
 * Snapshot for page load: the requested session date, else the newest one in the store. Trimmed by fitSnapshot to
 * stay under AppSync's response limit (curves and spikes; states are never dropped).
 */
export async function readSnapshot(store: VolumeStore, args: SnapshotArgs): Promise<VolumeSnapshot> {
  const date = args.sessionDate || (await store.latestSessionDate())
  if (!date) return EMPTY_SNAPSHOT
  const status = await store.getStatus(date)
  // Watchlist scope reads only the requested keys; otherwise the whole day is ranked (a few thousand items).
  const pool = args.scope === 'watchlist'
    ? await store.getLatest(date, requestedTickers(args))
    : await store.getLatest(date)
  const latest = selectSnapshotStates(pool, args)
  const [curves, spikes] = await Promise.all([
    store.getCurves(date, latest.map(a => a.ticker)),
    store.getSpikes(date),
  ])
  const snap = assembleSnapshot({ status, latest, curves, spikes })
  return fitSnapshot({ ...snap, sessionDate: date }, requestedTickers(args))
}
