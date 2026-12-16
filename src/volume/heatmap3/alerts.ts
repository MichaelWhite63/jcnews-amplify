// Watchlist Heatmap III: events, the polite live region and visual-only alerts (HEATMAP_III_DESIGN.md, items 2c, 7).
// Pure, no React. No sound of any kind (Michael, Dec 15: the desk does not allow sounds).
//
// Events (for the live region and the alerts), found by comparing with what was seen before:
//   - a new High story (not seen before, shown within the last ALERT_STORY_WINDOW_MS);
//   - a new 2.0x crossing (the Volume page's flag rule nextFlag with the 2.0x / 1.8x levels, so a name hovering
//     around 2.0x does not cross again and again). The 1.2x watchlist flag is never an event here: 40% of watchlist
//     names were at or above it on Dec 15.
// The first evaluation only records what is there (a page load is not a burst of events).
//
// Alerts (opt-in, selected list only, never before the open), per name with a 15-minute cooldown:
//   - a new High story on a name at 2.0x or more, or with a 5-minute spike in the last 30 minutes;
//   - a new 2.0x crossing on a name with a High or Medium story in the last 30 minutes.

import { nextFlag, OTHER_ON, type FlagMemo } from '../volumeModel'
import type { NewsLevel } from './newsVolume'

export const ALERT_RATIO = OTHER_ON
export const ALERT_COOLDOWN_MS = 15 * 60000
export const ALERT_STORY_WINDOW_MS = 30 * 60000
export const ALERT_SPIKE_WINDOW_MS = 30 * 60000
/** The live region speaks at most once per this. */
export const ANNOUNCE_MIN_MS = 10_000
/** How long a fired alert outlines its tile. */
export const FLASH_MS = 8000

export interface StoryEvent { key: string; ticker: string; level: NewsLevel; ms: number }

export interface EventMemo {
  seeded: boolean
  stories: ReadonlySet<string>
  /** 2.0x flag memo per ticker (nextFlag with isWatch = false: on at 2.0x, off below 1.8x). */
  flags: ReadonlyMap<string, FlagMemo>
}

export const emptyMemo = (): EventMemo => ({ seeded: false, stories: new Set(), flags: new Map() })

export interface DetectedEvents {
  memo: EventMemo
  newHigh: StoryEvent[]
  /** Tickers that newly reached 2.0x. */
  crossed: string[]
}

/**
 * @param stories High / Medium stories now in view (key unique per story and ticker)
 * @param ratios the cumulative ratio per ticker now; pass none (empty) for previous-session values
 */
export function detectEvents(memo: EventMemo, stories: readonly StoryEvent[], ratios: ReadonlyMap<string, number | null>, nowMs: number): DetectedEvents {
  const seen = new Set(memo.stories)
  const newHigh: StoryEvent[] = []
  for (const s of stories) {
    if (seen.has(s.key)) continue
    seen.add(s.key)
    if (memo.seeded && s.level === 'High' && nowMs - s.ms <= ALERT_STORY_WINDOW_MS) newHigh.push(s)
  }
  const flags = new Map<string, FlagMemo>()
  const crossed: string[] = []
  for (const t of new Set([...memo.flags.keys(), ...ratios.keys()])) {
    const prev = memo.flags.get(t)
    const next = nextFlag(prev, ratios.get(t) ?? null, false)
    if (memo.seeded && next.flagged && !prev?.flagged) crossed.push(t)
    flags.set(t, next)
  }
  return { memo: { seeded: true, stories: seen, flags }, newHigh, crossed: crossed.sort() }
}

// ── Live region ──────────────────────────────────────────────────────────────

export interface AnnounceQueue { high: string[]; crossed: string[] }
export const emptyQueue = (): AnnounceQueue => ({ high: [], crossed: [] })

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** "3 new High stories: AAPL, BA, PFE. 2 names at 2.0x volume: MSFT, NVDA." ('' for an empty queue). */
export function announcementText(q: AnnounceQueue, displayTicker: (t: string) => string): string {
  const parts: string[] = []
  const hi = [...new Set(q.high)]
  const cr = [...new Set(q.crossed)]
  if (hi.length) parts.push(`${q.high.length} new High ${plural(q.high.length, 'story', 'stories')}: ${hi.map(displayTicker).join(', ')}.`)
  if (cr.length) parts.push(`${cr.length} ${plural(cr.length, 'name', 'names')} newly at ${ALERT_RATIO.toFixed(1)}x volume: ${cr.map(displayTicker).join(', ')}.`)
  return parts.join(' ')
}

/** Speaks the queue when it has something and the last announcement is at least ANNOUNCE_MIN_MS old. */
export function takeAnnouncement(q: AnnounceQueue, lastAt: number, nowMs: number, displayTicker: (t: string) => string):
  { text: string | null; queue: AnnounceQueue; lastAt: number } {
  if ((!q.high.length && !q.crossed.length) || nowMs - lastAt < ANNOUNCE_MIN_MS) return { text: null, queue: q, lastAt }
  return { text: announcementText(q, displayTicker), queue: emptyQueue(), lastAt: nowMs }
}

// ── Alerts ───────────────────────────────────────────────────────────────────

export interface AlertContext {
  nowMs: number
  /** Previous-session values or a phase without live ratios: nothing fires. */
  live: boolean
  /** The selected list (normalised tickers). */
  inList(ticker: string): boolean
  /** Today's cumulative ratio (null: none). */
  ratioOf(ticker: string): number | null
  /** A 5-minute spike in the last ALERT_SPIKE_WINDOW_MS. */
  recentSpike(ticker: string): boolean
  /** The newest High / Medium story time for the ticker (null: none). */
  lastStoryMs(ticker: string): number | null
}

export interface FiredAlert { ticker: string; at: number; reason: string }

export function fireAlerts(cooldown: ReadonlyMap<string, number>, ev: Pick<DetectedEvents, 'newHigh' | 'crossed'>, c: AlertContext):
  { fired: FiredAlert[]; cooldown: Map<string, number> } {
  const next = new Map(cooldown)
  const fired: FiredAlert[] = []
  if (!c.live) return { fired, cooldown: next }
  const fire = (ticker: string, reason: string) => {
    const last = next.get(ticker)
    if (last !== undefined && c.nowMs - last < ALERT_COOLDOWN_MS) return
    next.set(ticker, c.nowMs)
    fired.push({ ticker, at: c.nowMs, reason })
  }
  for (const s of ev.newHigh) {
    if (!c.inList(s.ticker)) continue
    const r = c.ratioOf(s.ticker)
    if (r !== null && r >= ALERT_RATIO) fire(s.ticker, `New High story at ${r.toFixed(1)}x volume`)
    else if (c.recentSpike(s.ticker)) fire(s.ticker, 'New High story after a 5-min volume spike')
  }
  for (const t of ev.crossed) {
    if (!c.inList(t)) continue
    const ms = c.lastStoryMs(t)
    if (ms !== null && c.nowMs - ms <= ALERT_STORY_WINDOW_MS) fire(t, `Volume reached ${ALERT_RATIO.toFixed(1)}x within 30 min of a story`)
  }
  return { fired, cooldown: next }
}

/** Alerts still outlined on their tile (newest per ticker within FLASH_MS). */
export const flashing = (alerts: readonly FiredAlert[], nowMs: number): Set<string> =>
  new Set(alerts.filter(a => nowMs - a.at < FLASH_MS).map(a => a.ticker))
