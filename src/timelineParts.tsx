// Pieces shared by the Watchlist Timeline (news only, and with block trades) and the heatmaps. WatchlistTimeline.tsx
// re-exports them.
import { useState, type ReactNode } from 'react'
import type { NewsArticle } from './djStory'
import type { Level, LevelFilter } from './watchlistViz'

export type Win = '30' | '60' | 'session'

export const WINDOWS: [Win, string][] = [['30', '30 min'], ['60', '1 hour'], ['session', 'Session']]
export const FILTERS: [LevelFilter, string][] = [['all', 'All'], ['hm', 'High + Med'], ['high', 'High']]
export const SORTS: ['latest' | 'importance', string][] = [['latest', 'Latest'], ['importance', 'Importance']]
export const LEVEL_CLASS: Record<Level, string> = { High: 'high', Medium: 'mid', Low: 'low' }

export const fmtTimeET = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })

export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: [T, string][]; value: T; onChange: (v: T) => void
}) {
  return (
    <div className="viz-ctl">
      <span className="viz-ctl-label">{label}</span>
      <div className="viz-seg" role="group" aria-label={label}>
        {options.map(([v, text]) => (
          <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>
        ))}
      </div>
    </div>
  )
}

export interface WatchlistVizProps {
  feed: NewsArticle[]
  nowMs: number
  watching: string[]
  displayTicker: (t: string) => string
  /** The expanded-story block (actions + StoryDetail) the Watchlist table uses. */
  renderStory: (a: NewsArticle) => ReactNode
}

/** Start of a 30 min / 1 hour window, or -Infinity for the whole session. */
export const windowStartMs = (win: Win, nowMs: number) => (win === 'session' ? -Infinity : nowMs - Number(win) * 60000)

/** Window choice that survives switching views and reloads (kept per view in localStorage). */
export function useSavedWindow(key: string): [Win, (w: Win) => void] {
  const [win, setWin] = useState<Win>(() => {
    try {
      const saved = localStorage.getItem(key)
      return WINDOWS.some(([w]) => w === saved) ? (saved as Win) : '30'
    } catch { return '30' }
  })
  const save = (w: Win) => {
    setWin(w)
    try { localStorage.setItem(key, w) } catch {}
  }
  return [win, save]
}

export function EmptyFeed({ watching, displayTicker }: Pick<WatchlistVizProps, 'watching' | 'displayTicker'>) {
  return (
    <p className="viz-empty">
      No activity yet this session.
      {watching.length === 0 ? ' Waiting for ticker-of-interest events…' : ` Watching: ${watching.map(displayTicker).join(', ')}`}
    </p>
  )
}
