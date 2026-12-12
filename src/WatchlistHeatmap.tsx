import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { displayTimeOf } from './djStory'
import { isNewArticle } from './newArticle'
import { heatmapCounts, levelOf, shownMs, squarify, storiesOfLevel } from './watchlistViz'
import type { NewsArticle } from './djStory'
import type { StoryGroup } from './watchlistGroups'
import { EmptyFeed, fmtTimeET, Segmented, WINDOWS, windowStartMs, useSavedWindow, type WatchlistVizProps, type Win } from './WatchlistTimeline'
import './watchlistViz.css'

/**
 * Optional extra drawn inside the right side of each box (Watchlist Heatmap II's volume gauge). The heatmap's news
 * logic does not change: box sizes, order and colours still come from the news counts only.
 */
export interface HeatmapStripe {
  /** Room in px the stripe takes from the box's right edge (0 = no stripe on this box); the centred count is kept clear of it. */
  width(boxW: number, boxH: number): number
  /** The stripe element for a ticker (absolutely positioned, aria-hidden). */
  node(ticker: string, boxW: number, boxH: number): ReactNode
  /** Extra words for the box's aria-label / title, e.g. "Volume 1.5x normal, Elevated ...". '' = nothing. */
  label(ticker: string): string
  /** Optional block under the ticker name in the side panel. */
  side?(ticker: string): ReactNode
  /** Optional extra after the ticker in the badge (e.g. the day's price change) and its estimated width in px; null = none. */
  badgeExtra?(ticker: string, boxW: number, boxH: number): { node: ReactNode; width: number } | null
}

/** Where a High / Medium section sits in its box (box coordinates, px), for fitting a label into it. */
export interface HeatmapSectionGeom {
  x: number
  y: number
  w: number
  h: number
  /** Box x where the stripe's reserved room starts (the box width when there is no stripe). */
  gaugeLeft: number
  /** px the section's centred content is moved left to clear the stripe (stripe.css), 0 when not. */
  shift: number
  /** Bottom-right corner of the ticker badge (top-left of the box), null when the badge is not drawn. */
  badge: { right: number; bottom: number } | null
  /** Font size of the count above the label, px. */
  nSize: number
}

/** What the heatmap tells a volume-only row about the current window. */
export interface VolumeOnlyContext {
  /** Names with no High/Medium box in this window (watching + feed tickers), in the quiet line's order. */
  quiet: string[]
  /** "in the last 30 min" / "in the last hour" / "this session". */
  span: string
  win: Win
  /** The ticker selected on the map or in the row (null = none). */
  selected: string | null
  /** Click on a tile: select it, or clear the selection when it is already selected. */
  select(ticker: string): void
}

/** A row drawn under the map (above the quiet line), e.g. Watchlist Heatmap II's "Volume, no news" tiles. */
export interface VolumeOnlyRow {
  node: ReactNode
  /** Quiet names the row shows: removed from the quiet line, and selectable (side panel). */
  tiled: ReadonlySet<string>
  /** Side panel block for a selected row name (under its ticker, above "No High or Medium news ..."). */
  side(ticker: string): ReactNode
}

/** Optional row under the map for quiet names (Watchlist Heatmap II). Box sizes, order and colours do not change. */
export interface HeatmapVolumeOnly {
  /** The row for this window, or null for none. */
  render(ctx: VolumeOnlyContext): VolumeOnlyRow | null
}

export interface WatchlistHeatmapProps extends WatchlistVizProps {
  /** Absent: the heatmap renders exactly as it always has. */
  stripe?: HeatmapStripe
  /** localStorage key for the window choice (default 'watchlistHeatmapWindow'). */
  windowKey?: string
  /** Extra line under the legend. */
  subtitle?: ReactNode
  /** Absent: no row, and the quiet line and the empty feed render exactly as they always have. */
  volumeOnly?: HeatmapVolumeOnly
  /**
   * Tooltip for a box's High or Medium section, from that section's stories (newest first, as the side panel lists
   * them). When given, the box button keeps its sentence as aria-label only (no title). Absent: unchanged.
   */
  sectionTitle?(ticker: string, level: 'High' | 'Medium', stories: StoryGroup<NewsArticle>[]): string
  /**
   * Replaces the "High" / "Medium" word under a section's count (null = the count alone). Absent: the word, as always.
   */
  sectionLabel?(ticker: string, level: 'High' | 'Medium', stories: StoryGroup<NewsArticle>[], geom: HeatmapSectionGeom): ReactNode
}

/** One box per ticker, sized by its High + Medium story count and split into a High part and a Medium part. */
export default function WatchlistHeatmap({
  feed, nowMs, watching, displayTicker, renderStory, stripe, windowKey = 'watchlistHeatmapWindow', subtitle, volumeOnly, sectionTitle, sectionLabel,
}: WatchlistHeatmapProps) {
  const [win, setWin] = useSavedWindow(windowKey)
  const [selTicker, setSelTicker] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<number | null>(null)
  const mapRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  const sinceMs = windowStartMs(win, nowMs)
  const counts = useMemo(() => heatmapCounts(feed, sinceMs), [feed, sinceMs])
  const span = win === 'session' ? 'this session' : win === '30' ? 'in the last 30 min' : 'in the last hour'
  const counted = new Set(counts.map(c => c.ticker))
  const allQuiet = [...new Set([...watching, ...feed.map(r => r.ticker)])].filter(t => !counted.has(t))
  const row = volumeOnly ? volumeOnly.render({
    quiet: allQuiet, span, win, selected: selTicker,
    select: t => { setSelTicker(s => (s === t ? null : t)); setOpenKey(null) },
  }) : null
  const hasRow = row !== null && row.tiled.size > 0
  const showMap = feed.length > 0 || hasRow

  // Fill the space down to the bottom of the window, like the Watchlist table (less the volume-only row, if any).
  useLayoutEffect(() => {
    const el = mapRef.current
    if (!el) return
    const measure = () => {
      const top = el.getBoundingClientRect().top
      const below = rowRef.current?.offsetHeight ?? 0
      const h = Math.max(window.innerHeight - top - 24 - below, 360)
      el.style.height = `${h}px`
      setSize({ w: el.clientWidth, h })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (rowRef.current) ro.observe(rowRef.current)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [showMap, hasRow])

  if (!showMap) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const boxes = squarify(counts.map(c => ({ item: c, value: c.total })), size.w, size.h)
  const quiet = hasRow ? allQuiet.filter(t => !row!.tiled.has(t)) : allQuiet
  const sel = counts.find(c => c.ticker === selTicker) ?? null
  const rowSel = !sel && hasRow && selTicker !== null && row!.tiled.has(selTicker) ? selTicker : null

  return (
    <div className="viz">
      <div className="viz-toolbar">
        <p className="viz-sub">A box per ticker, sized and ordered by its High + Medium news {span}. Red is its High stories, amber its Medium. Click a box for its stories.</p>
        <div className="viz-controls">
          <Segmented label="Window" options={WINDOWS} value={win} onChange={setWin} />
        </div>
      </div>
      <div className="viz-legend">
        <span><i className="viz-swatch high" />High importance stories</span>
        <span><i className="viz-swatch mid" />Medium importance stories</span>
        <span>Box size = number of High + Medium stories · Low stories not shown · glowing = news in the last 2 min</span>
      </div>
      {subtitle}

      <div className="viz-heat-layout">
        <div className="viz-map" ref={mapRef} role="group" aria-label="Watchlist news heatmap">
          {counts.length === 0 && <p className="viz-empty">No High or Medium stories {span}.</p>}
          {boxes.map(({ item: c, x, y, w, h }) => {
            const tall = h > w
            const small = Math.min(w, h) < 70
            const tkSize = Math.max(12, Math.min(28, Math.min(w, h) / 5))
            const nSize = Math.max(14, Math.min(40, Math.min(w, h) / 4))
            const isNew = c.stories.some(g => isNewArticle(displayTimeOf(g.latest), nowMs))
            const extra = stripe ? stripe.label(c.ticker) : ''
            const label = `${displayTicker(c.ticker)}: ${c.high} High, ${c.medium} Medium${extra ? `. ${extra}` : ''}`
            const sw = stripe ? stripe.width(w, h) : 0
            const be = w > 44 && h > 28 ? stripe?.badgeExtra?.(c.ticker, w, h) ?? null : null
            const boxStyle: CSSProperties = { left: x, top: y, width: w, height: h }
            if (sw > 0) (boxStyle as Record<string, string | number>)['--stripe-w'] = `${sw}px`
            // Section rectangle and what overlaps it (only computed for sectionLabel): .viz-secs is inset 2 px, the
            // sections split it by count, and stripe.css moves the last (row) or every (column) section's text left.
            const geomOf = (level: 'High' | 'Medium', n: number): HeatmapSectionGeom => {
              const total = c.high + c.medium, before = level === 'Medium' ? c.high : 0
              const iw = w - 4, ih = h - 4
              const rect = tall
                ? { x: 2, y: 2 + (ih * before) / total, w: iw, h: (ih * n) / total }
                : { x: 2 + (iw * before) / total, y: 2, w: (iw * n) / total, h: ih }
              const last = level === 'Medium' || c.medium === 0
              return {
                ...rect, gaugeLeft: sw > 0 ? w - sw : w, shift: sw > 0 && (tall || last) ? sw / 2 : 0, nSize,
                badge: w > 44 && h > 28 ? { right: 8 + 16 + 0.7 * tkSize * displayTicker(c.ticker).length + (be?.width ?? 0), bottom: 8 + 1.25 * tkSize + 4 } : null,
              }
            }
            const section = (cls: string, n: number, text: 'High' | 'Medium') => n > 0 && (
              <div className={`viz-sec ${cls}`} style={{ flex: `${n} 1 0` }}
                title={sectionTitle ? sectionTitle(c.ticker, text, storiesOfLevel(c, text)) : undefined}>
                {!small && <><span className="viz-n" style={{ fontSize: nSize }}>{n}</span>{sectionLabel
                  ? sectionLabel(c.ticker, text, storiesOfLevel(c, text), geomOf(text, n))
                  : <span className="viz-lbl">{text}</span>}</>}
              </div>
            )
            return (
              <button key={c.ticker} className={`viz-box${selTicker === c.ticker ? ' sel' : ''}${isNew ? ' new' : ''}${sw > 0 ? (tall ? ' has-stripe stripe-col' : ' has-stripe') : ''}`}
                style={boxStyle} aria-label={label} title={sectionTitle ? undefined : label}
                aria-pressed={selTicker === c.ticker}
                onClick={() => { setSelTicker(t => (t === c.ticker ? null : c.ticker)); setOpenKey(null) }}>
                <div className="viz-secs" style={{ flexDirection: tall ? 'column' : 'row' }}>
                  {section('high', c.high, 'High')}
                  {section('mid', c.medium, 'Medium')}
                </div>
                {w > 44 && h > 28 && <span className="viz-box-tk" style={{ fontSize: tkSize }}>{displayTicker(c.ticker)}{be?.node}</span>}
                {sw > 0 && stripe!.node(c.ticker, w, h)}
              </button>
            )
          })}
        </div>

        <aside className="viz-side">
          {!sel ? (rowSel !== null ? (
            <>
              <h3>{displayTicker(rowSel)}</h3>
              {row!.side(rowSel)}
              <p className="viz-sub">No High or Medium news {span}.</p>
            </>
          ) : (
            <>
              <h3>Stories</h3>
              <p className="viz-sub">Click a box to list that ticker's High and Medium stories here.</p>
            </>
          )) : (
            <>
              <h3>{displayTicker(sel.ticker)}</h3>
              {stripe?.side?.(sel.ticker)}
              <div className="viz-counts">
                <span className="importance-badge importance-high">{sel.high} High</span>
                <span className="importance-badge importance-mid">{sel.medium} Medium</span>
              </div>
              {sel.stories.map(g => {
                const level = levelOf(g.importance)
                const open = openKey === g.key
                return (
                  <div key={g.key} className="viz-story">
                    <small>{level} · {fmtTimeET(shownMs(g.latest))}{g.times.length > 1 ? ` · updated ${g.times.length}×` : ''}</small>
                    <button className={`viz-story-h lvl-${level === 'High' ? 'high' : 'mid'}`} aria-expanded={open}
                      onClick={() => setOpenKey(k => (k === g.key ? null : g.key))}>
                      <span className="accordion-chevron">{open ? '▾' : '▸'}</span>{g.latest.headline}
                    </button>
                    {open && renderStory(g.latest)}
                  </div>
                )
              })}
            </>
          )}
        </aside>
      </div>
      {hasRow && <div ref={rowRef}>{row!.node}</div>}
      {quiet.length > 0 && (
        <p className="viz-quiet">No High or Medium news {span}: <b>{quiet.map(displayTicker).join(', ')}</b></p>
      )}
    </div>
  )
}
