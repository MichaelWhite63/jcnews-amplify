/**
 * Where volume data comes from. The hook (useVolumeFeed) only sees this interface, so moving from the local dev
 * server to AppSync is a transport swap (design doc section 6).
 *
 *   dev:     amplify/scripts/volume/dev-server.ts: SSE /events + POST /getVolumeSnapshot
 *            (only under `vite dev` with VITE_VOLUME_DEV_API, like VITE_ACCESS_DEV_API)
 *   appsync: onVolumeBatch subscription + getVolumeSnapshot query with the session (authMode 'lambda').
 *            PHASE 1: not deployed yet. If the client has no such operations (production amplify_outputs.json),
 *            it reports "unavailable" and makes no call. Verify the selection set in the sandbox phase.
 */
import { validateBatch } from '../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeBatch, VolumeSnapshot } from '../../amplify/functions/volume-ingest/types'
import { Hub } from 'aws-amplify/utils'
import { CONNECTION_STATE_CHANGE, ConnectionState } from 'aws-amplify/api'

export interface TransportHandlers {
  onBatch(batch: VolumeBatch): void
  /** The live stream (re)connected after a drop: refetch the snapshot. */
  onReconnect(): void
  onError(message: string): void
  /** The stream ended and will not deliver again by itself: the caller resubscribes (feedSupervisor). */
  onClosed?(): void
}

export interface SnapshotRequest { tickers: string[]; scope?: string; sessionDate?: string }

export interface VolumeTransport {
  kind: 'dev' | 'appsync'
  subscribe(h: TransportHandlers): () => void
  snapshot(req: SnapshotRequest): Promise<VolumeSnapshot>
}

let warned = false
/** Validates a live batch (AWSJSON counts arrive as a string through AppSync). Invalid batches are dropped. */
export function normalizeBatch(raw: unknown): VolumeBatch | null {
  const v = validateBatch(raw)
  if (v.ok) return v.batch
  if (!warned) { warned = true; console.warn('[volume] dropped an invalid batch:', v.errors[0]) }
  return null
}

/** Snapshot from either transport: status.countAtOrAbove may be a JSON string; lists may be null. */
export function normalizeSnapshot(raw: any): VolumeSnapshot {
  const status = raw?.status ?? null
  let counts = status?.countAtOrAbove ?? null
  for (let i = 0; i < 2 && typeof counts === 'string'; i++) {
    try { counts = JSON.parse(counts) } catch { counts = null }
  }
  return {
    sessionDate: raw?.sessionDate ?? status?.sessionDate ?? null,
    status: status ? { ...status, countAtOrAbove: counts } : null,
    latest: (raw?.latest ?? []).filter(Boolean),
    curves: (raw?.curves ?? []).filter(Boolean).map((c: any) => ({ ticker: c.ticker, points: (c.points ?? []).filter(Boolean) })),
    spikes: (raw?.spikes ?? []).filter(Boolean),
  }
}

export function devTransport(baseUrl: string): VolumeTransport {
  const base = baseUrl.replace(/\/$/, '')
  return {
    kind: 'dev',
    subscribe(h) {
      const es = new EventSource(`${base}/events`)
      let dropped = false
      es.addEventListener('batch', (e) => {
        try {
          const b = normalizeBatch(JSON.parse((e as MessageEvent).data))
          if (b) h.onBatch(b)
        } catch { /* ignore a bad frame */ }
      })
      es.addEventListener('open', () => { if (dropped) { dropped = false; h.onReconnect() } })
      es.addEventListener('error', () => { dropped = true; h.onError('Volume dev server not reachable; retrying') })
      return () => es.close()
    },
    async snapshot(req) {
      const r = await fetch(`${base}/getVolumeSnapshot`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req),
      })
      if (!r.ok) throw new Error(`volume dev server ${r.status}`)
      return normalizeSnapshot(await r.json())
    },
  }
}

type AuthOpts = () => Record<string, unknown>

/** The part of Amplify's Hub the transport uses (tests pass a fake). */
export interface HubLike {
  listen(channel: 'api', cb: (data: { payload: { event: string; data?: any } }) => void): () => void
}

const DISRUPTED = new Set<string>([ConnectionState.ConnectionDisrupted, ConnectionState.ConnectionDisruptedPendingNetwork])

export function appsyncTransport(client: any, authOpts: AuthOpts, hub: HubLike = Hub as unknown as HubLike): VolumeTransport {
  return {
    kind: 'appsync',
    subscribe(h) {
      const make = client?.subscriptions?.onVolumeBatch
      if (typeof make !== 'function') { h.onError('Volume API not available on this backend'); return () => {} }
      let sub: { unsubscribe?: () => void } | undefined
      let closed = false
      const close = (m: string) => { if (closed) return; closed = true; h.onError(m); h.onClosed?.() }
      // Amplify reconnects a disrupted socket by itself but does not replay what was missed: when the
      // connection comes back after a disruption, tell the caller so it reloads the snapshot.
      let disrupted = false
      let stopHub: (() => void) | undefined
      try {
        stopHub = hub.listen('api', ({ payload }) => {
          if (payload?.event !== CONNECTION_STATE_CHANGE) return
          const state = payload.data?.connectionState
          if (DISRUPTED.has(state)) disrupted = true
          else if (state === ConnectionState.Connected && disrupted) { disrupted = false; if (!closed) h.onReconnect() }
        })
      } catch { /* no Hub: the supervisor's watchdog still covers a dead stream */ }
      try {
        sub = make(authOpts()).subscribe({
          next: (raw: any) => {
            const b = normalizeBatch(raw?.data?.onVolumeBatch ?? raw?.onVolumeBatch ?? raw)
            if (b) h.onBatch(b)
          },
          error: () => close('Volume subscription error'),
        })
      } catch {
        close('Volume subscription setup failed')
      }
      return () => { stopHub?.(); sub?.unsubscribe?.() }
    },
    async snapshot(req) {
      const q = client?.queries?.getVolumeSnapshot
      if (typeof q !== 'function') throw new Error('Volume API not available on this backend')
      const { data, errors } = await q({ tickers: req.tickers, scope: req.scope ?? null, sessionDate: req.sessionDate ?? null }, authOpts())
      if (errors?.length) throw new Error(errors[0].message)
      return normalizeSnapshot(data)
    },
  }
}
