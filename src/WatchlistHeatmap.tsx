import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { displayTimeOf } from './djStory'
import { isNewArticle } from './newArticle'
import { heatmapCounts, levelOf, shownMs, squarify, storiesOfLevel } from './watchlistViz'
import { badgeBottom, badgeFont, badgePct, badgeWidth, fmtDayChange } from './heatmapBadge'
import { fitHeadline } from './heatmapHeadlineFit'
import { headlineOf, sectionTip } from './heatmapHeadlineTip'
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
  /**
   * Optional per-box extra (Watchlist Heatmap II's day-change pill), given the plain geometry of the box's drawn
   * sections by level. Absent: the box renders exactly as without it.
   */
  box?(ticker: string, boxW: number, boxH: number, secs: Partial<Record<'High' | 'Medium', HeatmapSectionGeom>>): HeatmapBoxExtra
}

/** What HeatmapStripe.box adds to one box. */
export interface HeatmapBoxExtra {
  /** Drawn in the box after the ticker badge (absolutely positioned, aria-hidden, no pointer events); null = nothing. */
  node: ReactNode
  /** Section geometry the headline fitting uses instead of the plain one (kept clear of node). */
  fit: Partial<Record<'High' | 'Medium', HeatmapSectionGeom>>
  /** Extra class on the badge's day change text ('' = none). */
  pctClass: string
  /**
   * Optional (Watchlist Heatmap II's price): drawn in place of each section's story count, per level (a missing
   * level draws nothing there). Absent: every section draws its count as always.
   */
  count?: Partial<Record<'High' | 'Medium', ReactNode>>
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
  /** Extra content just under the map, above the volume-only row (if any); shown whenever the map is. */
  belowMap?: ReactNode
  /** Absent: no row, and the quiet line and the empty feed render exactly as they always have. */
  volumeOnly?: HeatmapVolumeOnly
  /**
   * The day's price change in percent for a ticker (null = unknown): shown after the ticker in the box badge when it
   * fits, and added to the box's aria-label. Absent: no price change anywhere.
   */
  dayChange?(ticker: string): number | null
  /** The words before the change in the aria-label ("Pre-market change" before the open). Absent: "Day change". */
  dayChangeLabel?(ticker: string): string
}

const fmtPct = (pct: number) => fmtDayChange(pct).num

/**
 * One box per ticker, sized by its High + Medium story count and split into a High part (red) and a Medium part
 * (amber). Each part shows its count and that level's newest headline (clamped to fit; hover for the full headline,
 * time and source); the badge shows the ticker and, when known, the day's price change.
 */
export default function WatchlistHeatmap({
  feed, nowMs, watching, displayTicker, renderStory, stripe, windowKey = 'watchlistHeatmapWindow', belowMap, volumeOnly, dayChange, dayChangeLabel,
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
  const hasBelow = belowMap !== undefined && belowMap !== null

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
  }, [showMap, hasRow, hasBelow])

  if (!showMap) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const boxes = squarify(counts.map(c => ({ item: c, value: c.total })), size.w, size.h)
  const quiet = hasRow ? allQuiet.filter(t => !row!.tiled.has(t)) : allQuiet
  const sel = counts.find(c => c.ticker === selTicker) ?? null
  const rowSel = !sel && hasRow && selTicker !== null && row!.tiled.has(selTicker) ? selTicker : null

  return (
    <div className="viz">
      <div className="viz-legend">
        <span><i className="viz-swatch high" />High importance stories</span>
        <span><i className="viz-swatch mid" />Medium importance stories</span>
        <span>Box size = number of High + Medium stories · Low stories not shown · glowing = news in the last 2 min</span>
      </div>

      <div className="viz-heat-layout">
        <div className="viz-map" ref={mapRef} role="group" aria-label="Watchlist news heatmap">
          {counts.length === 0 && <p className="viz-empty">No High or Medium stories {span}.</p>}
          {boxes.map(({ item: c, x, y, w, h }) => {
            const tall = h > w
            const small = Math.min(w, h) < 70
            const tkSize = badgeFont(w, h)
            const nSize = Math.max(14, Math.min(40, Math.min(w, h) / 4))
            const isNew = c.stories.some(g => isNewArticle(displayTimeOf(g.latest), nowMs))
            const sw = stripe ? stripe.width(w, h) : 0
            const pct = dayChange ? dayChange(c.ticker) : null
            const extra = stripe ? stripe.label(c.ticker) : ''
            const day = pct !== null ? `${dayChangeLabel ? dayChangeLabel(c.ticker) : 'Day change'} ${fmtPct(pct)}.` : ''
            const label = `${displayTicker(c.ticker)}: ${c.high} High, ${c.medium} Medium${extra ? `. ${extra}` : ''}${day ? `${extra ? ' ' : '. '}${day}` : ''}`
            const tkLen = displayTicker(c.ticker).length
            const bp = badgePct(w, h, tkLen, pct, sw > 0 ? w - sw : w - 8)
            const boxStyle: CSSProperties = { left: x, top: y, width: w, height: h }
            if (sw > 0) (boxStyle as Record<string, string | number>)['--stripe-w'] = `${sw}px`
            // Section rectangle and what overlaps it, for fitting the headline: .viz-secs is inset 2 px, the sections
            // split it by count, and stripe.css (Heatmap II) moves the last (row) or every (column) section's text left.
            const geomOf = (level: 'High' | 'Medium', n: number): HeatmapSectionGeom => {
              const total = c.high + c.medium, before = level === 'Medium' ? c.high : 0
              const iw = w - 4, ih = h - 4
              const rect = tall
                ? { x: 2, y: 2 + (ih * before) / total, w: iw, h: (ih * n) / total }
                : { x: 2 + (iw * before) / total, y: 2, w: (iw * n) / total, h: ih }
              const last = level === 'Medium' || c.medium === 0
              return {
                ...rect, gaugeLeft: sw > 0 ? w - sw : w, shift: sw > 0 && (tall || last) ? sw / 2 : 0, nSize,
                badge: w > 44 && h > 28 ? { right: badgeWidth(w, h, tkLen) + (bp?.width ?? 0), bottom: badgeBottom(w, h) } : null,
              }
            }
            const more = stripe?.box ? stripe.box(c.ticker, w, h, {
              ...(c.high > 0 ? { High: geomOf('High', c.high) } : {}),
              ...(c.medium > 0 ? { Medium: geomOf('Medium', c.medium) } : {}),
            }) : null
            // Colour says the level, so the label under the count is the level's newest headline (count only when it
            // does not fit); the full headline, time and source are the section's tooltip. Plain text (React escapes it).
            const section = (cls: string, n: number, level: 'High' | 'Medium') => {
              if (n <= 0) return false
              const stories = storiesOfLevel(c, level)
              const text = stories[0] ? headlineOf(stories[0]) : ''
              const fit = !small && text ? fitHeadline(more?.fit[level] ?? geomOf(level, n)) : null
              return (
                <div className={`viz-sec ${cls}`} style={{ flex: `${n} 1 0` }} title={sectionTip(level, stories)}>
                  {!small && <>{more?.count ? more.count[level] : <span className="viz-n" style={{ fontSize: nSize }}>{n}</span>}{fit && (
                    <span className="viz-hl" style={{ fontSize: fit.fontSize, maxWidth: fit.maxWidth, WebkitLineClamp: fit.lines }}>{text}</span>
                  )}</>}
                </div>
              )
            }
            return (
              <button key={c.ticker} className={`viz-box${selTicker === c.ticker ? ' sel' : ''}${isNew ? ' new' : ''}${sw > 0 ? (tall ? ' has-stripe stripe-col' : ' has-stripe') : ''}`}
                style={boxStyle} aria-label={label}
                aria-pressed={selTicker === c.ticker}
                onClick={() => { setSelTicker(t => (t === c.ticker ? null : c.ticker)); setOpenKey(null) }}>
                <div className="viz-secs" style={{ flexDirection: tall ? 'column' : 'row' }}>
                  {section('high', c.high, 'High')}
                  {section('mid', c.medium, 'Medium')}
                </div>
                {w > 44 && h > 28 && <span className="viz-box-tk" style={{ fontSize: tkSize }}>{displayTicker(c.ticker)}{bp && (
                  <span className={more?.pctClass ? `viz-badge-pct ${more.pctClass}` : 'viz-badge-pct'} style={{ fontSize: bp.font }}>{bp.text}</span>
                )}</span>}
                {more?.node}
                {sw > 0 && stripe!.node(c.ticker, w, h)}
              </button>
            )
          })}
        </div>

        {/* Right of the map: the window control in its own box (it sets what the whole map counts), then the stories
            panel. Not in a row above the map, so the map starts higher. */}
        <div className="viz-side-col">
        <div className="viz-window-box">
          <Segmented label="Window" options={WINDOWS} value={win} onChange={setWin} />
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
      </div>
      {(hasBelow || hasRow) && <div ref={rowRef}>{belowMap}{hasRow && row!.node}</div>}
      {quiet.length > 0 && (
        <p className="viz-quiet">No High or Medium news {span}: <b>{quiet.map(displayTicker).join(', ')}</b></p>
      )}
    </div>
  )
}
