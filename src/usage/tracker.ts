/**
 * Screen-usage tracker. Framework-free so it can be unit-tested.
 *
 * - Records an "open" when a screen first appears and whenever the user switches screens
 *   (including ?view= and single-tab handoff, which both change activeView).
 * - While the tab is visible, sends a "time" event every 60 s with the visible milliseconds since the last flush.
 * - Flushes remaining time on screen change, tab hide, and pagehide.
 * - start() is idempotent across React Strict Mode remounts: a second start does not emit another open.
 * - send() failures never throw to the caller. The outbound buffer is bounded.
 */

export const HEARTBEAT_MS = 60_000
export const MAX_BUFFER = 20
export const MAX_RETRIES = 2
export const MAX_FLUSH_MS = 120_000

export type UsageKind = 'open' | 'time'

export interface UsageEvent {
  eventId: string
  screen: string
  kind: UsageKind
  visibleMs: number
}

export interface TrackerEnv {
  now: () => number
  visible: () => boolean
  send: (event: UsageEvent) => Promise<void>
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (h: unknown) => void
  randomId?: () => string
}

interface Pending {
  event: UsageEvent
  tries: number
}

export class UsageTracker {
  private screen: string | null = null
  private started = false
  private running = false
  private visibleAccumMs = 0
  private sliceStartedAt: number | null = null
  private timer: unknown = null
  private buffer: Pending[] = []
  private flushing = false
  private seq = 0

  constructor(private env: TrackerEnv) {}

  /** Begin tracking `screen`. Safe to call twice (Strict Mode): the second call does not record another open. */
  start(screen: string) {
    if (this.running) {
      this.setScreen(screen)
      return
    }
    this.running = true
    if (!this.started) {
      this.started = true
      this.screen = screen
      this.emitOpen(screen)
      this.beginSlice()
    } else {
      this.setScreen(screen)
      this.beginSlice()
    }
    this.armTimer()
  }

  /** Pause timers and flush remaining visible time. Does not forget the current screen (Strict Mode remount). */
  stop() {
    if (!this.running) return
    this.flushTime()
    this.running = false
    this.clearTimer()
    this.sliceStartedAt = null
  }

  setScreen(screen: string) {
    if (!this.started) {
      this.screen = screen
      return
    }
    if (screen === this.screen) return
    this.flushTime()
    this.screen = screen
    this.emitOpen(screen)
    this.beginSlice()
  }

  onVisibilityChange() {
    if (!this.running) return
    if (this.env.visible()) {
      this.beginSlice()
      this.armTimer()
    } else {
      this.flushTime()
      this.clearTimer()
      this.sliceStartedAt = null
    }
  }

  /** Test/helper: pending outbound events not yet accepted. */
  pendingCount() { return this.buffer.length }

  private beginSlice() {
    if (!this.running || !this.env.visible() || !this.screen) {
      this.sliceStartedAt = null
      return
    }
    if (this.sliceStartedAt == null) this.sliceStartedAt = this.env.now()
  }

  private flushTime() {
    if (!this.screen) return
    const now = this.env.now()
    if (this.sliceStartedAt != null) {
      this.visibleAccumMs += Math.max(0, now - this.sliceStartedAt)
      this.sliceStartedAt = this.running && this.env.visible() ? now : null
    }
    const ms = Math.min(Math.round(this.visibleAccumMs), MAX_FLUSH_MS)
    this.visibleAccumMs = 0
    if (ms > 0) this.enqueue({ eventId: this.nextId(), screen: this.screen, kind: 'time', visibleMs: ms })
  }

  private emitOpen(screen: string) {
    this.enqueue({ eventId: this.nextId(), screen, kind: 'open', visibleMs: 0 })
  }

  private enqueue(event: UsageEvent) {
    this.buffer.push({ event, tries: 0 })
    if (this.buffer.length > MAX_BUFFER) this.buffer.splice(0, this.buffer.length - MAX_BUFFER)
    void this.drain()
  }

  private async drain() {
    if (this.flushing) return
    this.flushing = true
    try {
      while (this.buffer.length) {
        const item = this.buffer[0]
        try {
          await this.env.send(item.event)
          this.buffer.shift()
        } catch {
          item.tries += 1
          if (item.tries > MAX_RETRIES) this.buffer.shift()
          else break
        }
      }
    } finally {
      this.flushing = false
    }
  }

  private armTimer() {
    this.clearTimer()
    if (!this.running || !this.env.visible()) return
    const set = this.env.setInterval ?? ((fn, ms) => setInterval(fn, ms))
    this.timer = set(() => { this.flushTime(); this.beginSlice() }, HEARTBEAT_MS)
  }

  private clearTimer() {
    if (this.timer == null) return
    const clear = this.env.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>))
    clear(this.timer)
    this.timer = null
  }

  private nextId() {
    if (this.env.randomId) return this.env.randomId()
    this.seq += 1
    const rnd = Math.random().toString(36).slice(2, 10)
    return `u${Date.now().toString(36)}${this.seq.toString(36)}${rnd}`.slice(0, 80)
  }
}

/** One tracker per page so Strict Mode remounts share state. */
let pageTracker: UsageTracker | null = null

export function pageUsageTracker(env: TrackerEnv): UsageTracker {
  if (!pageTracker) pageTracker = new UsageTracker(env)
  return pageTracker
}

export function _resetPageUsageTrackerForTests() {
  pageTracker = null
}
