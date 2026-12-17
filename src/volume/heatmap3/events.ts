// Watchlist Heatmap III: events for the polite live region (HEATMAP_III_DESIGN.md, item 7). Pure, no React.
// No sound of any kind (Michael, Dec 15: the desk does not allow sounds). The visual alerts were removed on Dec 17
// (Michael: all alerts are muted); the screen-reader announcements stay.
//
// Events, found by comparing with what was seen before:
//   - a new High story (not seen before, shown within the last EVENT_STORY_WINDOW_MS);
//   - a new 2.0x crossing (the Volume page's flag rule nextFlag with the 2.0x / 1.8x levels, so a name hovering
//     around 2.0x does not cross again and again). The 1.2x watchlist flag is never an event here: 40% of watchlist
//     names were at or above it on Dec 15.
// The first evaluation only records what is there (a page load is not a burst of events).

import { nextFlag, OTHER_ON, type FlagMemo } from '../volumeModel'
import type { NewsLevel } from './newsVolume'

export const EVENT_RATIO = OTHER_ON
export const EVENT_STORY_WINDOW_MS = 30 * 60000
/** The live region speaks at most once per this. */
export const ANNOUNCE_MIN_MS = 10_000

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
 * @param stories High / Medium stories in the session (key unique per story and ticker)
 * @param ratios the cumulative ratio per ticker now; pass none (empty) for previous-session values
 */
export function detectEvents(memo: EventMemo, stories: readonly StoryEvent[], ratios: ReadonlyMap<string, number | null>, nowMs: number): DetectedEvents {
  const seen = new Set(memo.stories)
  const newHigh: StoryEvent[] = []
  for (const s of stories) {
    if (seen.has(s.key)) continue
    seen.add(s.key)
    if (memo.seeded && s.level === 'High' && nowMs - s.ms <= EVENT_STORY_WINDOW_MS) newHigh.push(s)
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
  if (cr.length) parts.push(`${cr.length} ${plural(cr.length, 'name', 'names')} newly at ${EVENT_RATIO.toFixed(1)}x volume: ${cr.map(displayTicker).join(', ')}.`)
  return parts.join(' ')
}

/** Speaks the queue when it has something and the last announcement is at least ANNOUNCE_MIN_MS old. */
export function takeAnnouncement(q: AnnounceQueue, lastAt: number, nowMs: number, displayTicker: (t: string) => string):
  { text: string | null; queue: AnnounceQueue; lastAt: number } {
  if ((!q.high.length && !q.crossed.length) || nowMs - lastAt < ANNOUNCE_MIN_MS) return { text: null, queue: q, lastAt }
  return { text: announcementText(q, displayTicker), queue: emptyQueue(), lastAt: nowMs }
}
