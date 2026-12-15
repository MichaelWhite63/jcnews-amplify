/**
 * Keeps the live volume subscription alive (design doc 3.7). A page opened before the open must start receiving
 * volume without a reload, even after the machine slept or the subscription errored.
 *
 *   - Error: the transport reports the stream closed (onClosed). Resubscribe after 5 s, 10 s, 20 s, ... up to
 *     60 s in market hours (15 min outside them).
 *   - Watchdog: in market hours (weekday 09:25-16:05 ET), no batch for 2 min means resubscribe. The wait doubles
 *     after every silent attempt (2, 4, 8, 15 min) and goes back to 2 min when a batch arrives, so a holiday or a
 *     stopped publisher costs a few small reconnects a day, not a reload every 2 min.
 *   - Wake: a 5 s timer that fires more than 30 s late, on a visible page, means the machine slept: resubscribe now.
 *   - Reload guard: recovery never fetches the snapshot by itself. It marks a reload as needed and fetches it once
 *     the connection is proven back: the first batch, or the transport's reconnect signal. At most one recovery
 *     reload a minute.
 *
 * Traffic: a reconnect is a few KB (the subscription start, or a new socket); a reload is one snapshot (at most
 * ~0.7 MB, SNAPSHOT_BUDGET_BYTES). Nothing is sent while batches arrive. No React, no DOM: clock and visibility
 * are passed in, so tests drive it with a fake clock.
 */
import { etParts } from '../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeBatch } from '../../amplify/functions/volume-ingest/types'
import type { VolumeTransport } from './volumeTransport'

export const TICK_MS = 5_000
export const WAKE_GAP_MS = 30_000
export const RETRY_FIRST_MS = 5_000
export const RETRY_MAX_MARKET_MS = 60_000
export const WATCH_FIRST_MS = 120_000
export const QUIET_MAX_MS = 15 * 60_000
export const RELOAD_GAP_MS = 60_000
/** 09:25 to 16:05 ET, Monday to Friday: from just before the open to just after the close. */
export const WATCH_FROM_MIN = 9 * 60 + 25
export const WATCH_TO_MIN = 16 * 60 + 5

export function inMarketWindow(nowMs: number): boolean {
  const p = etParts(nowMs)
  return p.weekday >= 1 && p.weekday <= 5 && p.minute >= WATCH_FROM_MIN && p.minute < WATCH_TO_MIN
}

export interface SupervisorClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(id: unknown): void
}

const realClock: SupervisorClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
}

export interface SupervisorOpts {
  transport: VolumeTransport
  onBatch(b: VolumeBatch): void
  onError(message: string): void
  /** Fetch the snapshot (the hook's loadSnapshot). */
  reload(): void
  /** Whether the page is visible (wake detection only counts a late timer on a visible page). */
  visible?(): boolean
  marketWindow?(nowMs: number): boolean
  clock?: SupervisorClock
}

export function superviseFeed(o: SupervisorOpts): { stop(): void } {
  const c = o.clock ?? realClock
  const visible = o.visible ?? (() => true)
  const market = o.marketWindow ?? inMarketWindow
  let unsub: (() => void) | null = null
  let stopped = false
  let lastHeard = c.now()
  let retryTimer: unknown = null
  let retryMs = RETRY_FIRST_MS
  let watchWait = WATCH_FIRST_MS
  let needsReload = false
  let lastReload = -Infinity

  const recoveryReload = () => {
    const now = c.now()
    if (now - lastReload < RELOAD_GAP_MS) { needsReload = true; return }
    needsReload = false
    lastReload = now
    o.reload()
  }

  const connect = () => {
    if (stopped) return
    const old = unsub
    unsub = null
    old?.()
    lastHeard = c.now()
    let mine = true
    const off = o.transport.subscribe({
      onBatch: (b) => {
        if (!mine || stopped) return
        lastHeard = c.now()
        retryMs = RETRY_FIRST_MS
        watchWait = WATCH_FIRST_MS
        o.onBatch(b)
        if (needsReload) recoveryReload()
      },
      onReconnect: () => { if (mine && !stopped) recoveryReload() },
      onError: (m) => { if (mine && !stopped) o.onError(m) },
      onClosed: () => { if (mine && !stopped) scheduleRetry() },
    })
    unsub = () => { mine = false; off() }
  }

  const scheduleRetry = () => {
    if (retryTimer !== null || stopped) return
    needsReload = true
    const cap = market(c.now()) ? RETRY_MAX_MARKET_MS : QUIET_MAX_MS
    const wait = Math.min(retryMs, cap)
    retryMs = Math.min(retryMs * 2, QUIET_MAX_MS)
    retryTimer = c.setTimeout(() => { retryTimer = null; connect() }, wait)
  }

  const clearRetry = () => { if (retryTimer !== null) { c.clearTimeout(retryTimer); retryTimer = null } }

  let lastTick = c.now()
  let lastTickVisible = visible()
  const tick = () => {
    const now = c.now()
    const gap = now - lastTick
    const wasVisible = lastTickVisible
    lastTick = now
    lastTickVisible = visible()
    if (gap > WAKE_GAP_MS && wasVisible && lastTickVisible) {
      // The machine slept (a visible page's timer is not throttled): the socket is probably gone.
      clearRetry()
      retryMs = RETRY_FIRST_MS
      watchWait = WATCH_FIRST_MS
      needsReload = true
      connect()
      return
    }
    if (retryTimer !== null || !market(now)) return
    if (now - lastHeard > watchWait) {
      needsReload = true
      watchWait = Math.min(watchWait * 2, QUIET_MAX_MS)
      connect()
    }
  }

  connect()
  const interval = c.setInterval(tick, TICK_MS)

  return {
    stop() {
      stopped = true
      clearRetry()
      c.clearInterval(interval)
      const old = unsub
      unsub = null
      old?.()
    },
  }
}
