import { useMemo, useState } from 'react'
import type { BlockTrade } from '../amplify/functions/volume-ingest/blockTrades'
import { displayTimeOf } from './djStory'
import { isNewArticle } from './newArticle'
import { groupStories } from './watchlistGroups'
import { buildLanes, levelOf, shownMs, timeTicks, type LevelFilter } from './watchlistViz'
import { EmptyFeed, FILTERS, fmtTimeET, LEVEL_CLASS, Segmented, useSavedWindow, WINDOWS, type WatchlistVizProps } from './timelineParts'
import BlockTimeline from './volume/timeline/BlockTimeline'
import { LaneMetrics } from './volume/timeline/LaneMetrics'
import { useBlockTrades } from './volume/timeline/useBlockTrades'
import type { VolumeFeed } from './volume/useVolumeFeed'
import './watchlistViz.css'

export * from './timelineParts'

/** The App-level volume feed, for the volume and day change beside each ticker. Left out or off: tickers alone. */
interface TimelineProps extends WatchlistVizProps { volumeFeed?: VolumeFeed }

export interface WatchlistTimelineProps extends TimelineProps {
  /** Block trades the parent keeps loaded (null: none yet, or not available). Left out: the Timeline loads its own. */
  blocks?: BlockTrade[] | null
}

/**
 * The Watchlist Timeline: with block trades once they have loaded, otherwise (turned off, not deployed yet, refused,
 * or still loading) the news-only view below, unchanged.
 */
export default function WatchlistTimeline({ blocks, ...props }: WatchlistTimelineProps) {
  return blocks === undefined ? <SelfLoadingTimeline {...props} /> : <TimelineView {...props} blocks={blocks} />
}

/** Its own component, so the hook (a second load and subscription) does not run when the parent passes the blocks. */
function SelfLoadingTimeline(props: TimelineProps) {
  return <TimelineView {...props} blocks={useBlockTrades(props.watching, props.nowMs)} />
}

function TimelineView({ blocks, ...props }: TimelineProps & { blocks: BlockTrade[] | null }) {
  return blocks ? <BlockTimeline {...props} blocks={blocks} /> : <NewsTimeline {...props} />
}

/** One lane per ticker on a shared time axis; each story is a dot sized and colored by importance. */
export function NewsTimeline({ feed, nowMs, watching, displayTicker, renderStory, volumeFeed }: TimelineProps) {
  const [win, setWin] = useSavedWindow('watchlistTimelineWindow')
  const [filter, setFilter] = useState<LevelFilter>('all')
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
  const startMs = win === 'session' ? Math.min(rawStart - pad, latestMs - 30 * 60000) : rawStart
  // The now-line sits at the right edge of the track, right next to the headline column. A time-based pad here
  // became a big empty stretch when the session is short; the room for the newest dot is a fixed CSS margin instead.
  const endMs = latestMs
  const xOf = (ms: number) => `${(((ms - startMs) / (endMs - startMs)) * 100).toFixed(2)}%`
  const ticks = timeTicks(startMs, endMs)

  const lanes = buildLanes(feed, { startMs, filter })
  const selected = selectedId == null ? null : feed.find(r => r.id === selectedId) ?? null
  const selGroup = selected ? groupOf.get(selected.id) : undefined
  const select = (id: number) => setSelectedId(prev => (prev === id ? null : id))

  return (
    <div className="viz">
      <div className="viz-toolbar">
        <div className="viz-controls">
          <Segmented label="Window" options={WINDOWS} value={win} onChange={setWin} />
          <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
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
        <div className={`viz-lanes${volumeFeed?.enabled ? ' has-metrics' : ''}`}>
          <div className="viz-lane viz-lane-head">
            <div>Ticker</div>
            <div className="viz-axis">
              {ticks.map(t => (
                // Labels near the right edge end at their tick instead of centring on it, so they stay out of the headline column.
                <span key={t} style={{ left: xOf(t), transform: (t - startMs) / (endMs - startMs) > 0.92 ? 'translateX(-100%)' : undefined }}>{fmtTimeET(t)}</span>
              ))}
            </div>
            <div className="viz-latest-h">Latest headline</div>
          </div>
          {lanes.length === 0 && <p className="viz-empty">No stories in this window at this importance.</p>}
          {lanes.map(lane => {
            const hasSel = !!selGroup && lane.dots.some(d => d.storyKey === selGroup.key)
            return (
              <div key={lane.ticker} className={`viz-lane${hasSel ? ' has-sel' : ''}`}>
                <div className="viz-tk">
                  <span className="viz-tk-name">{displayTicker(lane.ticker)}</span>
                  <LaneMetrics feed={volumeFeed} ticker={lane.ticker} nowMs={nowMs} />
                </div>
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
