import { useEffect, useMemo, useRef, useState } from 'react'
import {
  applyBatch, applySnapshot, emptyFeed, FLUSH_MS, loadPriorSession, marketPhase, needsPriorSession, normTicker, pruneMarket,
  recomputeFlags, titleCount, watchFlaggedCount, type FeedState, type Phase, type VolumeBatch,
} from './volumeModel'
import type { VolumeTransport } from './volumeTransport'
import { superviseFeed } from './feedSupervisor'
import { snapshotRequestTickers } from './volumeOverlay'

export interface VolumeFeed {
  enabled: boolean
  /** Bumped on every applied flush; use it as a memo key (state is a mutable object kept in a ref). */
  version: number
  state: FeedState
  watch: Set<string>
  phase: Phase
  /** Nav count: watchlist names flagged (>= 1.2x, cleared below 1.1x). */
  flaggedWatchCount: number
  /** Tab-title count (0 when closed / pre-market / offline). */
  titleCount: number
  /** Bumped when a watchlist name newly crosses (not on page load); `lastCrossed` lists them. */
  crossSeq: number
  lastCrossed: string[]
  error: string | null
  transportKind: VolumeTransport['kind'] | null
}

const OFF_STATE = emptyFeed()

/**
 * App-level volume feed (design doc 2.6): subscribe first and buffer, then fetch the snapshot, apply it, replay
 * buffered batches newer than its asOf. Live batches are flushed to React at most once a second; a cross/clear
 * for a watchlist name flushes at once. Refetches the snapshot on reconnect, when the tab is visible again after
 * more than 60 s, and when a ticker joins the watchlist without data. feedSupervisor resubscribes after an error,
 * a silent stretch in market hours or a sleep, and reloads the snapshot once the stream is back (design doc 3.7).
 * Does nothing when `enabled` is false.
 */
export function useVolumeFeed(opts: {
  enabled: boolean
  watchTickers: string[]
  nowMs: number
  /** Created once per session key; returns null when no transport is configured. */
  makeTransport: () => VolumeTransport | null
  /** Re-subscribe when this changes (the access session). */
  sessionKey: string
}): VolumeFeed {
  const { enabled, nowMs } = opts
  const watchKey = opts.watchTickers.map(normTicker).sort().join('|')
  const watch = useMemo(() => new Set(watchKey ? watchKey.split('|') : []), [watchKey])
  const watchRef = useRef(watch)
  watchRef.current = watch

  const stateRef = useRef<FeedState>(emptyFeed())
  const [version, setVersion] = useState(0)
  const [cross, setCross] = useState<{ seq: number; last: string[] }>({ seq: 0, last: [] })
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<VolumeTransport['kind'] | null>(null)
  const refetchRef = useRef<() => void>(() => {})
  const makeRef = useRef(opts.makeTransport)
  makeRef.current = opts.makeTransport

  useEffect(() => {
    if (!enabled) return
    const transport = makeRef.current()
    setKind(transport?.kind ?? null)
    if (!transport) { setError('No volume data source configured'); stateRef.current.loaded = true; setVersion(v => v + 1); return }
    let alive = true
    let snapshotReady = false
    let queue: { b: VolumeBatch; at: number }[] = []
    let urgent: ReturnType<typeof setTimeout> | null = null

    const flush = (announce: boolean) => {
      if (!alive) return
      const s = stateRef.current
      const had = queue.length
      for (const { b, at } of queue) applyBatch(s, b, at)
      queue = []
      const crossed = recomputeFlags(s, watchRef.current)
      if (had) pruneMarket(s, watchRef.current)
      if (announce && crossed.length) setCross(c => ({ seq: c.seq + 1, last: crossed }))
      setVersion(v => v + 1)
    }

    const loadSnapshot = async () => {
      try {
        const snap = await transport.snapshot({ tickers: snapshotRequestTickers(watchRef.current) })
        if (!alive) return
        const s = stateRef.current
        applySnapshot(s, snap, Date.now())
        // Today holds only pre-market ticks (before today's first ratio): also load the previous session, whose closing volume stays
        // on screen until today's volume starts (applySnapshot keeps today's pre ticks apart).
        if (needsPriorSession(s)) {
          const prior = await loadPriorSession(d => transport.snapshot({ tickers: snapshotRequestTickers(watchRef.current), sessionDate: d }), s.preDate!)
          if (!alive) return
          if (prior) applySnapshot(s, prior, Date.now())
        }
        const asOf = snap.status ? Date.parse(snap.status.asOf) : -Infinity
        queue = queue.filter(q => Date.parse(q.b.status.asOf) >= asOf)
        snapshotReady = true
        setError(null)
        flush(false)
      } catch (e) {
        if (!alive) return
        stateRef.current.loaded = true
        setError(e instanceof Error ? e.message : 'Volume snapshot failed')
        setVersion(v => v + 1)
      }
    }
    refetchRef.current = () => { void loadSnapshot() }

    const isUrgent = (b: VolumeBatch) => b.alerts.some(a =>
      a.alertKind === 'cumVolume' && (a.eventType === 'cross' || a.eventType === 'clear') && watchRef.current.has(a.ticker))

    const supervisor = superviseFeed({
      transport,
      onBatch: (b) => {
        queue.push({ b, at: Date.now() })
        if (snapshotReady && !urgent && isUrgent(b)) urgent = setTimeout(() => { urgent = null; flush(true) }, 0)
      },
      reload: () => { void loadSnapshot() },
      onError: (m) => setError(m),
      visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    })
    void loadSnapshot()

    const timer = setInterval(() => { if (snapshotReady && queue.length) flush(true) }, FLUSH_MS)

    let hiddenAt: number | null = null
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return }
      if (hiddenAt !== null && Date.now() - hiddenAt > 60_000) void loadSnapshot()
      else flush(false)
      hiddenAt = null
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      alive = false
      supervisor.stop()
      clearInterval(timer)
      if (urgent) clearTimeout(urgent)
      document.removeEventListener('visibilitychange', onVisibility)
      stateRef.current = emptyFeed()
      refetchRef.current = () => {}
    }
  }, [enabled, opts.sessionKey])

  // Watchlist changes: thresholds move at once (1.2 <-> 2.0); unknown new names trigger a snapshot refetch.
  const prevWatch = useRef(watch)
  useEffect(() => {
    if (!enabled) return
    const s = stateRef.current
    const added = [...watch].filter(t => !prevWatch.current.has(t))
    prevWatch.current = watch
    if (!s.loaded) return
    recomputeFlags(s, watch)
    setVersion(v => v + 1)
    if (added.some(t => !s.latest.has(t))) {
      const id = setTimeout(() => refetchRef.current(), 500)
      return () => clearTimeout(id)
    }
  }, [enabled, watch])

  const state = enabled ? stateRef.current : OFF_STATE
  const phase = enabled ? marketPhase(state, nowMs) : 'loading'
  return {
    enabled,
    version,
    state,
    watch,
    phase,
    flaggedWatchCount: enabled ? watchFlaggedCount(state, watch) : 0,
    titleCount: enabled ? titleCount(state, watch, phase) : 0,
    crossSeq: cross.seq,
    lastCrossed: cross.last,
    error,
    transportKind: kind,
  }
}
