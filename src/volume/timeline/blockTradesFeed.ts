/**
 * Where the Timeline's block trades come from, without React: today's blocks on open, then live ones. Two transports,
 * like volumeTransport.ts: the local dev server, or AppSync with the session.
 *
 * Failing quietly is the point: a backend without the block-trade operations (not deployed yet), a refusal or an
 * outage only means "no block data", never an error on screen or in the console.
 */
import { CONNECTION_STATE_CHANGE, ConnectionState } from 'aws-amplify/api'
import { Hub } from 'aws-amplify/utils'
import { supersedes, validateBlock, type BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import type { HubLike } from '../volumeTransport'
import { laneKey } from './blockModel'

/** The backend has no block trades for this viewer: asking again will not help. */
export class BlocksUnavailable extends Error {}

export interface BlockHandlers {
  onBlocks(sessionDate: string, blocks: unknown[]): void
  /** The stream is back after a drop: what was missed has to be loaded. */
  onReconnect(): void
  /** The stream ended for good. */
  onClosed(): void
}

export interface BlockTransport {
  load(sessionDate: string, tickers: string[]): Promise<unknown[]>
  subscribe(h: BlockHandlers): () => void
}

export function devBlockTransport(baseUrl: string): BlockTransport {
  const base = baseUrl.replace(/\/$/, '')
  return {
    async load(sessionDate, tickers) {
      const r = await fetch(`${base}/getBlockTrades`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionDate, tickers }),
      })
      if (r.status === 404) throw new BlocksUnavailable('dev server without block trades')
      if (!r.ok) throw new Error(`dev server ${r.status}`)
      return (await r.json())?.blocks ?? []
    },
    subscribe(h) {
      const es = new EventSource(`${base}/events`)
      let dropped = false
      es.addEventListener('blocks', (e) => {
        try {
          const b = JSON.parse((e as MessageEvent).data)
          h.onBlocks(b.sessionDate, b.blocks ?? [])
        } catch { /* a bad frame */ }
      })
      es.addEventListener('open', () => { if (dropped) { dropped = false; h.onReconnect() } })
      es.addEventListener('error', () => { dropped = true }) // EventSource reconnects by itself
      return () => es.close()
    },
  }
}

/** GraphQL answers that mean "not in this API" or "not for you", as opposed to a passing failure. */
const NOT_THERE = /FieldUndefined|UnknownType|Cannot query field|Unknown type|is undefined|Unauthorized|Not Authorized/i
const messagesOf = (e: any): string =>
  [e?.message, e?.errorType, ...(Array.isArray(e?.errors) ? e.errors.flatMap((x: any) => [x?.message, x?.errorType]) : [])].filter(Boolean).join(' ')
const asError = (e: unknown) => (NOT_THERE.test(messagesOf(e)) ? new BlocksUnavailable('not available') : new Error('block trades not loaded'))

export function appsyncBlockTransport(client: any, authOpts: () => Record<string, unknown>, hub: HubLike = Hub as unknown as HubLike): BlockTransport {
  return {
    async load(sessionDate, tickers) {
      // Built from amplify_outputs.json: without the operation there is no such method.
      const q = client?.queries?.getBlockTrades
      if (typeof q !== 'function') throw new BlocksUnavailable('not in this client')
      let r: any
      try { r = await q({ sessionDate, tickers }, authOpts()) } catch (e) { throw asError(e) }
      if (r?.errors?.length) throw asError(r)
      return r?.data?.blocks ?? []
    },
    subscribe(h) {
      const make = client?.subscriptions?.onBlockTrades
      if (typeof make !== 'function') return () => {}
      let done = false
      const closed = () => { if (!done) { done = true; h.onClosed() } }
      let disrupted = false
      let stopHub: (() => void) | undefined
      let sub: { unsubscribe?: () => void } | undefined
      try {
        // Amplify reconnects by itself but does not replay what was missed.
        stopHub = hub.listen('api', ({ payload }) => {
          if (payload?.event !== CONNECTION_STATE_CHANGE) return
          const s = payload.data?.connectionState
          if (s === ConnectionState.ConnectionDisrupted || s === ConnectionState.ConnectionDisruptedPendingNetwork) disrupted = true
          else if (s === ConnectionState.Connected && disrupted) { disrupted = false; if (!done) h.onReconnect() }
        })
        sub = make(authOpts()).subscribe({
          next: (raw: any) => {
            const b = raw?.data?.onBlockTrades ?? raw?.onBlockTrades ?? raw
            if (b?.sessionDate) h.onBlocks(b.sessionDate, b.blocks ?? [])
          },
          error: closed,
        })
      } catch { closed() }
      return () => { done = true; stopHub?.(); sub?.unsubscribe?.() }
    },
  }
}

export const RETRY_MIN_MS = 15_000
export const RETRY_MAX_MS = 5 * 60_000

/**
 * Keeps one session's blocks for `tickers` up to date. `onChange` gets the list (oldest first) after every change, or
 * null when there is no block data for this viewer. Until the first load answers, it is not called.
 */
export function startBlockFeed(o: {
  transport: BlockTransport
  sessionDate: string
  tickers: string[]
  onChange(blocks: BlockTrade[] | null): void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (id: any) => void
}): { reload(): void; stop(): void } {
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = o.clearTimer ?? ((id) => clearTimeout(id))
  const mine = new Set(o.tickers.map(laneKey))
  // A share class may be stored under the other spelling ("BRK/B US" / "BRK.B US"): ask for both.
  const ask = [...new Set(o.tickers.flatMap(t => (/[./]/.test(t) ? [t, t.replace(/[./]/g, '.'), t.replace(/[./]/g, '/')] : [t])))]
  let byId = new Map<string, BlockTrade>()
  /** Live blocks received while a load is running: applied again on top of its answer. */
  let sinceLoad: BlockTrade[] = []
  let loaded = false
  let loadNo = 0
  let stopped = false
  let retryMs = RETRY_MIN_MS
  let timer: unknown = null
  let off: (() => void) | null = null

  const valid = (raw: unknown[]) => raw.flatMap((r) => {
    const v = validateBlock(r, o.sessionDate)
    return v.ok && mine.has(laneKey(v.block.ticker)) ? [v.block] : []
  })
  const apply = (into: Map<string, BlockTrade>, list: BlockTrade[]) => {
    let changed = false
    for (const b of list) if (supersedes(into.get(b.tradeId), b)) { into.set(b.tradeId, b); changed = true }
    return changed
  }
  // Cancelled blocks stay in the map as markers (a late copy must not bring them back) but are never shown.
  const emit = () => o.onChange([...byId.values()].filter(b => b.correction !== 'cancel').sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0)))

  const retryLater = () => {
    if (timer !== null || stopped) return
    timer = setTimer(() => { timer = null; connect(); void load() }, retryMs)
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS)
  }
  const stop = () => {
    stopped = true
    if (timer !== null) clearTimer(timer)
    off?.()
    off = null
  }
  const load = async () => {
    const no = ++loadNo
    sinceLoad = []
    try {
      const raw = await o.transport.load(o.sessionDate, ask)
      if (stopped || no !== loadNo) return
      const next = new Map<string, BlockTrade>()
      apply(next, valid(raw))
      apply(next, sinceLoad)
      // A producer that re-sent the same tradeId many times still yields one mark per print.
      byId = next
      loaded = true
      retryMs = RETRY_MIN_MS
      emit()
    } catch (e) {
      if (stopped || no !== loadNo) return
      if (e instanceof BlocksUnavailable) { stop(); o.onChange(null); return }
      retryLater() // what is already on screen stays
    }
  }
  const connect = () => {
    off?.()
    off = o.transport.subscribe({
      onBlocks: (date, raw) => {
        if (stopped || date !== o.sessionDate) return
        const list = valid(raw)
        sinceLoad.push(...list)
        if (loaded && apply(byId, list)) emit()
      },
      onReconnect: () => { if (!stopped) void load() },
      onClosed: retryLater,
    })
  }
  connect()
  void load()
  return { reload: () => { if (!stopped) void load() }, stop }
}
