// Watchlist Timeline with block trades: news dots and block X marks on the same lanes and the same time axis, hover
// details, and the story / block panel on the right. Timing only: it never says that a headline and a block are
// connected. WatchlistTimeline.tsx renders this once block data has loaded, otherwise the news-only Timeline.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { displayTimeOf, type NewsArticle } from '../../djStory'
import { isNewArticle } from '../../newArticle'
import { EmptyFeed, FILTERS, fmtTimeET, LEVEL_CLASS, Segmented, useSavedWindow, windowStartMs, WINDOWS, type WatchlistVizProps } from '../../timelineParts'
import { groupStories, type StoryGroup } from '../../watchlistGroups'
import { shownMs, timeTicks, type LevelFilter } from '../../watchlistViz'
import { useSavedSetting } from '../useSavedSetting'
import type { VolumeFeed } from '../useVolumeFeed'
import { BlockX } from './BlockX'
import {
  blockKey, blockLabel, blockMs, buildTimelineLanes, clusterOf, DEFAULT_LAYERS, DEFAULT_MIN_BLOCK, DEFAULT_ROWS, firstMarkMs, LAYERS,
  MIN_BLOCKS, newsKey, ROWS, type TimelineLane,
} from './blockModel'
import { LaneMetrics } from './LaneMetrics'
import { hasBlocksForDay } from './metricsModel'
import { TipEntry } from './MarkDetails'
import { TimelinePanel, type PanelState } from './TimelinePanel'
import './timelineBlocks.css'

const values = <T extends string>(options: [T, string][]) => options.map(([v]) => v)
const TIP_W = 340
/** Long enough to move the pointer from a mark into its tooltip. */
const TIP_CLOSE_MS = 200
/** After a click the lanes may change width and slide another mark under a pointer that did not move: no tooltip then. */
const QUIET_MS = 400

interface Tip { lane: string; mark: string; left: number; top?: number; bottom?: number; maxHeight: number }

/** Beside the mark, inside the window: below it, or above when there is more room there. */
function tipPlace(r: DOMRect): Pick<Tip, 'left' | 'top' | 'bottom' | 'maxHeight'> {
  const left = Math.max(8, Math.min(r.left + r.width / 2 - TIP_W / 2, window.innerWidth - TIP_W - 8))
  const below = window.innerHeight - r.bottom
  return below >= 300 || below >= r.top
    ? { left, top: r.bottom + 4, maxHeight: below - 12 }
    : { left, bottom: window.innerHeight - r.top + 4, maxHeight: r.top - 12 }
}

export default function BlockTimeline({ feed, blocks, nowMs, watching, displayTicker, renderStory, volumeFeed }: WatchlistVizProps & { blocks: BlockTrade[]; volumeFeed?: VolumeFeed }) {
  const [win, setWin] = useSavedWindow('watchlistTimelineWindow')
  const [filter, setFilter] = useState<LevelFilter>('all')
  const [layers, setLayers] = useSavedSetting('watchlistTimelineLayers', values(LAYERS), DEFAULT_LAYERS)
  const [minBlock, setMinBlock] = useSavedSetting('watchlistTimelineMinBlock', values(MIN_BLOCKS), DEFAULT_MIN_BLOCK)
  const [rows, setRows] = useSavedSetting('watchlistTimelineBlockRows', values(ROWS), DEFAULT_ROWS)
  const [panel, setPanel] = useState<PanelState | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null)

  const groupOf = useMemo(() => {
    const m = new Map<string, StoryGroup<NewsArticle>>()
    for (const g of groupStories(feed)) for (const r of g.rows) m.set(newsKey(r.id), g)
    return m
  }, [feed])

  const quietUntil = useRef(0)

  const keepTip = () => { if (closing.current) clearTimeout(closing.current); closing.current = null }
  const closeTip = () => { keepTip(); setTip(null) }
  const closeTipSoon = () => { keepTip(); closing.current = setTimeout(() => setTip(null), TIP_CLOSE_MS) }
  const tipOpen = tip !== null
  useEffect(() => {
    if (!tipOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeTip() }
    // The tooltip does not move with the lanes; scrolling inside it is fine.
    const onScroll = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.tlb-tip'))) closeTip() }
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => { document.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll, true) }
  }, [tipOpen])
  useEffect(() => keepTip, [])

  if (feed.length === 0 && blocks.length === 0) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const minShares = Number(minBlock)
  const firstMs = firstMarkMs(feed, blocks, layers, minShares)
  const latestMs = Math.max(nowMs, ...feed.map(shownMs).filter(Number.isFinite), ...(layers === 'news' ? [] : blocks.filter(b => b.size >= minShares).map(blockMs)))
  const rawStart = win !== 'session' ? windowStartMs(win, nowMs) : Number.isFinite(firstMs) ? firstMs : nowMs - 30 * 60000
  const startMs = win === 'session' ? Math.min(rawStart - Math.max((latestMs - rawStart) * 0.03, 60000), latestMs - 30 * 60000) : rawStart
  const endMs = latestMs
  const xOf = (ms: number) => `${(((ms - startMs) / (endMs - startMs)) * 100).toFixed(2)}%`
  const ticks = timeTicks(startMs, endMs)
  const hidePrevVol = useMemo(() => hasBlocksForDay(blocks, nowMs), [blocks, nowMs])
  const lanes = buildTimelineLanes(feed, blocks, { startMs, filter, layers, minShares, blockOnlyRows: rows === 'show' })

  const selGroup = panel?.mark ? groupOf.get(panel.mark) : undefined
  const select = (lane: string, mark: string | null) => {
    closeTip()
    quietUntil.current = performance.now() + QUIET_MS
    setPanel(p => (p && p.lane === lane && p.mark === mark ? null : { lane, mark }))
  }

  const hover = (lane: TimelineLane, mark: string) => ({
    onMouseEnter: (e: React.MouseEvent) => {
      if (performance.now() < quietUntil.current) return
      keepTip()
      setTip({ lane: lane.key, mark, ...tipPlace(e.currentTarget.getBoundingClientRect()) })
    },
    onMouseLeave: closeTipSoon,
    onFocus: (e: React.FocusEvent) => {
      // Keyboard focus only: a click selects and closes the tooltip.
      if (e.currentTarget.matches(':focus-visible')) { keepTip(); setTip({ lane: lane.key, mark, ...tipPlace(e.currentTarget.getBoundingClientRect()) }) }
    },
    onBlur: closeTipSoon,
  })
  const tipOf = (lane: TimelineLane, mark: string) => tip?.lane === lane.key && tip.mark === mark && (
    <div className="tlb-tip" role="group" aria-label={`${displayTicker(lane.ticker)}: events around this time`}
      style={{ left: tip.left, top: tip.top, bottom: tip.bottom, maxHeight: tip.maxHeight, width: TIP_W }}
      onMouseEnter={keepTip} onMouseLeave={closeTipSoon} onFocus={keepTip} onBlur={closeTipSoon}>
      {clusterOf(lane, mark).map(m => (
        <TipEntry key={m.key} mark={m} ticker={displayTicker(lane.ticker)} feed={feed} onSelect={() => select(lane.key, m.key)} />
      ))}
    </div>
  )

  return (
    <div className="viz tlb">
      <div className="viz-toolbar">
        <div className="viz-controls">
          <Segmented label="Window" options={WINDOWS} value={win} onChange={setWin} />
          <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
          <Segmented label="Layers" options={LAYERS} value={layers} onChange={setLayers} />
          <Segmented label="Min block" options={MIN_BLOCKS} value={minBlock} onChange={setMinBlock} />
          <Segmented label="Block-only rows" options={ROWS} value={rows} onChange={setRows} />
        </div>
      </div>
      <div className="viz-legend">
        <span><i className="viz-dot high" />High</span>
        <span><i className="viz-dot mid" />Medium</span>
        <span><i className="viz-dot low" />Low</span>
        <span><i className="viz-dot mid viz-pulse" />New (last 2 min)</span>
        <span><i className="viz-dot low viz-ring" />Selected story, in every lane it is tagged to</span>
        <span><BlockX block={{ side: 'buy', isDarkPool: false, size: 50_000 }} />Buy, lit</span>
        <span><BlockX block={{ side: 'buy', isDarkPool: true, size: 50_000 }} />Buy, dark pool</span>
        <span><BlockX block={{ side: 'sell', isDarkPool: false, size: 50_000 }} />Sell (dashed = dark pool)</span>
        <span><BlockX block={{ side: 'unknown', isDarkPool: false, size: 50_000 }} />Midpoint / unknown side</span>
        <span>X size = shares</span>
      </div>

      <div className="tlb-layout">
        <div className="viz-lanes-box">
          <div className={`viz-lanes${volumeFeed?.enabled ? ' has-metrics' : ''}`}>
            <div className="viz-lane viz-lane-head">
              <div>Ticker</div>
              <div className="viz-axis">
                {ticks.map(t => (
                  <span key={t} style={{ left: xOf(t), transform: (t - startMs) / (endMs - startMs) > 0.92 ? 'translateX(-100%)' : undefined }}>{fmtTimeET(t)}</span>
                ))}
              </div>
              <div className="viz-latest-h">Latest headline</div>
            </div>
            {lanes.length === 0 && (feed.length === 0 && layers === 'news'
              ? <EmptyFeed watching={watching} displayTicker={displayTicker} />
              : <p className="viz-empty">No stories or blocks in this window with these settings.</p>)}
            {lanes.map(lane => {
              const hasSel = panel?.lane === lane.key || (!!selGroup && lane.dots.some(d => d.storyKey === selGroup.key))
              return (
                <div key={lane.key} className={`viz-lane${hasSel ? ' has-sel' : ''}`}>
                  <div className="viz-tk">
                    <button className="tlb-tk" aria-expanded={panel?.lane === lane.key} title={`Show ${displayTicker(lane.ticker)}'s headlines and blocks`}
                      onClick={() => select(lane.key, null)}>{displayTicker(lane.ticker)}</button>
                    <LaneMetrics feed={volumeFeed} ticker={lane.ticker} nowMs={nowMs} hidePrevVol={hidePrevVol} />
                  </div>
                  <div className="viz-track">
                    {ticks.map(t => <span key={t} className="viz-grid" style={{ left: xOf(t) }} aria-hidden="true" />)}
                    <span className="viz-now" style={{ left: xOf(nowMs) }} aria-hidden="true" />
                    {lane.dots.slice().reverse().map(d => {
                      const key = newsKey(d.row.id)
                      const ring = panel?.mark === key ? ' viz-ring' : selGroup?.key === d.storyKey ? ' viz-ring-soft' : ''
                      const pulse = !ring && isNewArticle(displayTimeOf(d.row), nowMs) ? ' viz-pulse' : ''
                      return [
                        <button key={key} className="viz-dot-btn" style={{ left: xOf(d.ms) }} {...hover(lane, key)}
                          aria-label={`${displayTicker(lane.ticker)}, ${fmtTimeET(d.ms)}, ${d.level}: ${d.row.headline}`} onClick={() => select(lane.key, key)}>
                          <i className={`viz-dot ${LEVEL_CLASS[d.level]}${ring}${pulse}`} />
                        </button>,
                        <TipSlot key={`${key}-tip`}>{tipOf(lane, key)}</TipSlot>,
                      ]
                    })}
                    {/* Largest first, so a small X is not hidden under a big one. */}
                    {lane.blocks.slice().sort((a, b) => b.block.size - a.block.size).map(({ block, ms, raised }) => {
                      const key = blockKey(block.tradeId)
                      return [
                        <button key={key} className={`viz-dot-btn tlb-btn${raised ? ' tlb-raised' : ''}`} style={{ left: xOf(ms) }} {...hover(lane, key)}
                          aria-label={blockLabel(block, displayTicker(lane.ticker), fmtTimeET(ms))} onClick={() => select(lane.key, key)}>
                          <i className={panel?.mark === key ? 'tlb-sel viz-ring' : undefined}><BlockX block={block} /></i>
                        </button>,
                        <TipSlot key={`${key}-tip`}>{tipOf(lane, key)}</TipSlot>,
                      ]
                    })}
                  </div>
                  {lane.latest ? (
                    <button className={`viz-latest lvl-${LEVEL_CLASS[lane.latest.level]}`} title={lane.latest.row.headline}
                      onClick={() => select(lane.key, newsKey(lane.latest!.row.id))}>
                      {lane.latest.row.headline}
                    </button>
                  ) : (
                    <div className="tlb-no-news">{lane.noNewsToday ? 'No news — blocks only' : 'No news in this view — blocks only'}</div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {panel && (
          <TimelinePanel panel={panel} feed={feed} blocks={blocks} minBlock={minBlock} displayTicker={displayTicker} renderStory={renderStory}
            onSelect={(mark) => setPanel({ lane: panel.lane, mark })} onClose={() => setPanel(null)} />
        )}
      </div>
      {!panel && <p className="viz-hint">Select a dot, an X or a ticker to open its details. Stories tagged to several tickers light up in each lane.</p>}
    </div>
  )
}

/** Keeps the tooltip right after its mark in the page, so Tab goes from the mark into it. */
const TipSlot = ({ children }: { children: React.ReactNode }) => <>{children}</>
