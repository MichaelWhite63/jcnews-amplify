import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { displayTimeOf } from './djStory'
import { isNewArticle } from './newArticle'
import { heatmapCounts, levelOf, shownMs, squarify } from './watchlistViz'
import { EmptyFeed, fmtTimeET, Segmented, WINDOWS, windowStartMs, useSavedWindow, type WatchlistVizProps } from './WatchlistTimeline'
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
}

export interface WatchlistHeatmapProps extends WatchlistVizProps {
  /** Absent: the heatmap renders exactly as it always has. */
  stripe?: HeatmapStripe
  /** localStorage key for the window choice (default 'watchlistHeatmapWindow'). */
  windowKey?: string
  /** Extra line under the legend. */
  subtitle?: ReactNode
}

/** One box per ticker, sized by its High + Medium story count and split into a High part and a Medium part. */
export default function WatchlistHeatmap({
  feed, nowMs, watching, displayTicker, renderStory, stripe, windowKey = 'watchlistHeatmapWindow', subtitle,
}: WatchlistHeatmapProps) {
  const [win, setWin] = useSavedWindow(windowKey)
  const [selTicker, setSelTicker] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<number | null>(null)
  const mapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  // Fill the space down to the bottom of the window, like the Watchlist table.
  useLayoutEffect(() => {
    const el = mapRef.current
    if (!el) return
    const measure = () => {
      const top = el.getBoundingClientRect().top
      const h = Math.max(window.innerHeight - top - 24, 360)
      el.style.height = `${h}px`
      setSize({ w: el.clientWidth, h })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [feed.length > 0])

  const sinceMs = windowStartMs(win, nowMs)
  const counts = useMemo(() => heatmapCounts(feed, sinceMs), [feed, sinceMs])
  const span = win === 'session' ? 'this session' : win === '30' ? 'in the last 30 min' : 'in the last hour'
  if (feed.length === 0) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const boxes = squarify(counts.map(c => ({ item: c, value: c.total })), size.w, size.h)
  const counted = new Set(counts.map(c => c.ticker))
  const quiet = [...new Set([...watching, ...feed.map(r => r.ticker)])].filter(t => !counted.has(t))
  const sel = counts.find(c => c.ticker === selTicker) ?? null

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
            const boxStyle: CSSProperties = { left: x, top: y, width: w, height: h }
            if (sw > 0) (boxStyle as Record<string, string | number>)['--stripe-w'] = `${sw}px`
            const section = (cls: string, n: number, text: string) => n > 0 && (
              <div className={`viz-sec ${cls}`} style={{ flex: `${n} 1 0` }}>
                {!small && <><span className="viz-n" style={{ fontSize: nSize }}>{n}</span><span className="viz-lbl">{text}</span></>}
              </div>
            )
            return (
              <button key={c.ticker} className={`viz-box${selTicker === c.ticker ? ' sel' : ''}${isNew ? ' new' : ''}${sw > 0 ? (tall ? ' has-stripe stripe-col' : ' has-stripe') : ''}`}
                style={boxStyle} aria-label={label} title={label}
                aria-pressed={selTicker === c.ticker}
                onClick={() => { setSelTicker(t => (t === c.ticker ? null : c.ticker)); setOpenKey(null) }}>
                <div className="viz-secs" style={{ flexDirection: tall ? 'column' : 'row' }}>
                  {section('high', c.high, 'High')}
                  {section('mid', c.medium, 'Medium')}
                </div>
                {w > 44 && h > 28 && <span className="viz-box-tk" style={{ fontSize: tkSize }}>{displayTicker(c.ticker)}</span>}
                {sw > 0 && stripe!.node(c.ticker, w, h)}
              </button>
            )
          })}
        </div>

        <aside className="viz-side">
          {!sel ? (
            <>
              <h3>Stories</h3>
              <p className="viz-sub">Click a box to list that ticker's High and Medium stories here.</p>
            </>
          ) : (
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
      {quiet.length > 0 && (
        <p className="viz-quiet">No High or Medium news {span}: <b>{quiet.map(displayTicker).join(', ')}</b></p>
      )}
    </div>
  )
}
