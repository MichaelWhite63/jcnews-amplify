import { useMemo, useState, type ReactNode } from 'react'
import { displayTimeOf, type NewsArticle } from './djStory'
import { isNewArticle } from './newArticle'
import { groupStories } from './watchlistGroups'
import { buildLanes, levelOf, shownMs, timeTicks, type Level, type LevelFilter } from './watchlistViz'
import './watchlistViz.css'

export type Win = '30' | '60' | 'session'

export const WINDOWS: [Win, string][] = [['30', '30 min'], ['60', '1 hour'], ['session', 'Session']]
const FILTERS: [LevelFilter, string][] = [['all', 'All'], ['hm', 'High + Med'], ['high', 'High']]
const SORTS: ['latest' | 'importance', string][] = [['latest', 'Latest'], ['importance', 'Importance']]
const LEVEL_CLASS: Record<Level, string> = { High: 'high', Medium: 'mid', Low: 'low' }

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

/** One lane per ticker on a shared time axis; each story is a dot sized and colored by importance. */
export default function WatchlistTimeline({ feed, nowMs, watching, displayTicker, renderStory }: WatchlistVizProps) {
  const [win, setWin] = useSavedWindow('watchlistTimelineWindow')
  const [filter, setFilter] = useState<LevelFilter>('all')
  const [sort, setSort] = useState<'latest' | 'importance'>('latest')
  const [selectedId, setSelectedId] = useState<number | null>(null)

  const groups = useMemo(() => groupStories(feed), [feed])
  const groupOf = useMemo(() => {
    const m = new Map<number, (typeof groups)[number]>()
    for (const g of groups) for (const r of g.rows) m.set(r.id, g)
    return m
  }, [groups])

  if (feed.length === 0) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const times = feed.map(shownMs).filter(Number.isFinite)
  const latestMs = Math.max(nowMs, ...times)
  const firstMs = Math.min(...times)
  const rawStart = win === 'session' ? firstMs : nowMs - Number(win) * 60000
  const pad = Math.max((latestMs - rawStart) * 0.03, 60000)
  const startMs = win === 'session' ? rawStart - pad : rawStart
  // Less room after "now" than before the first story, so the headline column starts close to the now-line.
  const endMs = latestMs + Math.max((latestMs - rawStart) * 0.01, 20000)
  const xOf = (ms: number) => `${(((ms - startMs) / (endMs - startMs)) * 100).toFixed(2)}%`
  const ticks = timeTicks(startMs, endMs)

  const lanes = buildLanes(feed, { startMs, filter, sort })
  const selected = selectedId == null ? null : feed.find(r => r.id === selectedId) ?? null
  const selGroup = selected ? groupOf.get(selected.id) : undefined
  const select = (id: number) => setSelectedId(prev => (prev === id ? null : id))

  return (
    <div className="viz">
      <div className="viz-toolbar">
        <p className="viz-sub">One lane per ticker. Each dot is a story: size and color show importance. Click a dot or a headline to open it.</p>
        <div className="viz-controls">
          <Segmented label="Window" options={WINDOWS} value={win} onChange={setWin} />
          <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
          <Segmented label="Sort" options={SORTS} value={sort} onChange={setSort} />
        </div>
      </div>
      <div className="viz-legend">
        <span><i className="viz-dot high" />High</span>
        <span><i className="viz-dot mid" />Medium</span>
        <span><i className="viz-dot low" />Low</span>
        <span><i className="viz-dot mid viz-pulse" />New (last 2 min)</span>
        <span><i className="viz-dot low viz-ring" />Selected story, in every lane it is tagged to</span>
      </div>

      <div className="viz-lanes-box">
        <div className="viz-lanes">
          <div className="viz-lane viz-lane-head">
            <div>Ticker</div>
            <div className="viz-axis">
              {ticks.map(t => (
                // Labels near the right edge end at their tick instead of centring on it, so they stay out of the headline column.
                <span key={t} style={{ left: xOf(t), transform: (t - startMs) / (endMs - startMs) > 0.92 ? 'translateX(-100%)' : undefined }}>{fmtTimeET(t)}</span>
              ))}
            </div>
            <div className="viz-latest-h">Latest headline</div>
            <div className="viz-right">Last</div>
          </div>
          {lanes.length === 0 && <p className="viz-empty">No stories in this window at this importance.</p>}
          {lanes.map(lane => {
            const hasSel = !!selGroup && lane.dots.some(d => d.storyKey === selGroup.key)
            return (
              <div key={lane.ticker} className={`viz-lane${hasSel ? ' has-sel' : ''}`}>
                <div className="viz-tk">{displayTicker(lane.ticker)}</div>
                <div className="viz-track">
                  {ticks.map(t => <span key={t} className="viz-grid" style={{ left: xOf(t) }} aria-hidden="true" />)}
                  <span className="viz-now" style={{ left: xOf(nowMs) }} aria-hidden="true" />
                  {lane.dots.slice().reverse().map(d => {
                    const ring = selected?.id === d.row.id ? ' viz-ring' : selGroup?.key === d.storyKey ? ' viz-ring-soft' : ''
                    const pulse = !ring && isNewArticle(displayTimeOf(d.row), nowMs) ? ' viz-pulse' : ''
                    const label = `${displayTicker(lane.ticker)}, ${fmtTimeET(d.ms)}, ${d.level}: ${d.row.headline}`
                    return (
                      <button key={d.row.id} className="viz-dot-btn" style={{ left: xOf(d.ms) }}
                        aria-label={label} title={label} onClick={() => select(d.row.id)}>
                        <i className={`viz-dot ${LEVEL_CLASS[d.level]}${ring}${pulse}`} />
                      </button>
                    )
                  })}
                </div>
                <button className={`viz-latest lvl-${LEVEL_CLASS[lane.latest.level]}`} title={lane.latest.row.headline}
                  onClick={() => select(lane.latest.row.id)}>
                  {lane.latest.row.headline}
                </button>
                <div className="viz-right viz-when">
                  <strong>{fmtTimeET(lane.latest.ms)}</strong>
                  <small>{lane.dots.length === 1 ? '1 story' : `${lane.dots.length} stories`}</small>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {selected && selGroup ? (
        <div className="viz-detail">
          <div className="viz-detail-meta">
            <span className={`importance-badge importance-${LEVEL_CLASS[levelOf(selected.importance)]}`}>{levelOf(selected.importance)}</span>
            <span>{fmtTimeET(shownMs(selected))}</span>
            {selGroup.times.length > 1 && (
              <span>Updated {selGroup.times.length} times: {selGroup.times.slice().reverse().map(fmtTimeET).join(', ')}</span>
            )}
            <span className="viz-chips">Tagged to {selGroup.tickers.map(t => <span key={t} className="ticker-chip">{displayTicker(t)}</span>)}</span>
            <button className="viz-close" onClick={() => setSelectedId(null)}>Close</button>
          </div>
          <h3 className={`viz-detail-h lvl-${LEVEL_CLASS[levelOf(selected.importance)]}`}>{selected.headline}</h3>
          {renderStory(selected)}
        </div>
      ) : (
        <p className="viz-hint">Select a dot or a headline to open the story. Stories tagged to several tickers light up in each lane.</p>
      )}
    </div>
  )
}
