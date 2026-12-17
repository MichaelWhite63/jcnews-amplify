import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { newLabel } from './lastSeen'
import { fmtAge, FRESH_MS } from './newsVolume'
import { clipHeadline, type TickerItem } from './tickerNews'
import type { TileModel } from './viewModel'

/** Scroll speed when the items overflow, px per second. */
export const TICKER_PX_PER_S = 40

/**
 * The bottom news ticker (HEATMAP_III_DESIGN.md, item 3; Michael, Dec 17): one line, "Latest news" fixed at the left,
 * then the newest High / Medium stories. Static when they fit; otherwise they scroll right to left as a seamless loop
 * (the list twice, translateX 0 to -50%), paused on hover or keyboard focus, never under reduced motion (heatmap3.css).
 */
export function NewsTicker({ items, nowMs, tiles, sel, onSelect, displayTicker, span }: {
  items: TickerItem[]
  nowMs: number
  tiles: ReadonlyMap<string, TileModel>
  sel: string | null
  onSelect: (ticker: string) => void
  displayTicker: (t: string) => string
  /** "in the last 30 min" / "in the last hour" / "this session". */
  span: string
}) {
  const viewRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef<HTMLUListElement>(null)
  const [run, setRun] = useState<{ on: boolean; width: number }>({ on: false, width: 0 })
  const itemsKey = items.map(i => i.key).join('|')

  // Overflow is measured after render, on resize and when the items change.
  useLayoutEffect(() => {
    const view = viewRef.current, copy = copyRef.current
    if (!view || !copy) { setRun(r => (r.on ? { on: false, width: 0 } : r)); return }
    const measure = () => {
      const width = copy.scrollWidth
      const on = width > view.clientWidth + 1
      setRun(r => (r.on === on && r.width === width ? r : { on, width }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(view)
    ro.observe(copy)
    return () => ro.disconnect()
  }, [itemsKey])

  const list = (dup: boolean) => (
    <ul className="hm3-ticker-copy" ref={dup ? undefined : copyRef} aria-hidden={dup ? true : undefined}>
      {items.map((it, i) => {
        const tk = displayTicker(it.ticker)
        const age = fmtAge(nowMs - it.ms)
        const fresh = nowMs - it.ms < FRESH_MS
        const newN = tiles.get(it.ticker)?.newN ?? 0
        const nl = newLabel(newN)
        const ago = age === '<1m' ? 'under 1m ago' : `${age} ago`
        return (
          <li key={it.key}>
            <button className="hm3-ticker-item" aria-pressed={sel === it.ticker} tabIndex={dup ? -1 : undefined} title={it.headline}
              aria-label={dup ? undefined : `${it.level}, ${tk}, ${it.headline}, ${ago}${newN > 0 ? `, ${newN} new since you last opened it` : ''}`} onClick={() => onSelect(it.ticker)}>
              <span className={`hm3-tag ${it.level === 'High' ? 'hm3-high' : 'hm3-mid'}`}>{it.level}</span>
              <b>{tk}</b>
              <span className="hm3-ticker-hl">{clipHeadline(it.headline)}</span>
              <span className={`hm3-age${fresh ? ' fresh' : ''}`}>{age}</span>
              {nl && <span className="hm3-new">{nl}</span>}
            </button>
            {(run.on || i < items.length - 1) && <span className="hm3-ticker-sep" aria-hidden="true">•</span>}
          </li>
        )
      })}
    </ul>
  )

  const style = { '--hm3-ticker-dur': `${Math.max(4, run.width / TICKER_PX_PER_S).toFixed(1)}s` } as CSSProperties
  return (
    <section className="hm3-ticker" role="region" aria-label="Latest High and Medium news">
      <span className="hm3-ticker-label">Latest news</span>
      <div className="hm3-ticker-view" ref={viewRef}>
        {items.length === 0 ? <p className="hm3-ticker-empty">No High or Medium news {span}.</p> : (
          <div className={`hm3-ticker-track${run.on ? ' hm3-ticker-run' : ''}`} style={run.on ? style : undefined}>
            {list(false)}
            {run.on && list(true)}
          </div>
        )}
      </div>
    </section>
  )
}
