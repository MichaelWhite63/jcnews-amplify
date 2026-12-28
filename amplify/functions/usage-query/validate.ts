import { MAX_VISIBLE_MS } from './dates'
import { normalizeScreen, type UsageScreen } from './screens'
import type { UsageKind } from './store'

const EVENT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/

export interface ValidEvent {
  eventId: string
  screen: UsageScreen
  kind: UsageKind
  visibleMs: number
}

export function validateUsageEvent(args: unknown): { ok: true; event: ValidEvent } | { ok: false; error: string } {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  if (typeof a.eventId !== 'string' || !EVENT_ID_RE.test(a.eventId)) return { ok: false, error: 'eventId: expected 8-80 [A-Za-z0-9_-]' }
  const screen = normalizeScreen(a.screen)
  if (!screen) return { ok: false, error: 'screen: unknown' }
  if (a.kind !== 'open' && a.kind !== 'time') return { ok: false, error: 'kind: expected open or time' }
  let visibleMs = 0
  if (a.kind === 'time') {
    const n = typeof a.visibleMs === 'number' ? a.visibleMs : Number(a.visibleMs)
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'visibleMs: expected a non-negative number' }
    visibleMs = Math.min(Math.round(n), MAX_VISIBLE_MS)
    if (visibleMs === 0) return { ok: false, error: 'visibleMs: expected a positive duration' }
  }
  return { ok: true, event: { eventId: a.eventId, screen, kind: a.kind, visibleMs } }
}
