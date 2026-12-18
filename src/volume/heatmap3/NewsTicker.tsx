import { useLayoutEffect, useRef } from 'react'
import { newLabel } from './lastSeen'
import { fmtAge, FRESH_MS } from './newsVolume'
import { arrivals, clipHeadline, type TickerItem } from './tickerNews'
import type { TileModel } from './viewModel'
import './newsTicker.css'

/** How long the line takes to move over for a new story, ms. */
export const ARRIVAL_MS = 700

const reducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The bottom news ticker (HEATMAP_III_DESIGN.md, item 3; Michael, Dec 17): one line, "Latest news" fixed at the left,
 * then the High / Medium stories, newest first, as many as fit. The line stands still. When a new story arrives it
 * moves over one slot (one per new story) so the new story comes in at the front; nothing loops and nothing is shown
 * twice. No movement on page load, on a window change, or under reduced motion. No High / Medium pill (Michael, Dec 17):
 * the item's text is red (High) or amber (Medium) via hm3-ticker-high / hm3-ticker-mid; the level stays in aria-label.
 */
export function NewsTicker({ items, nowMs, tiles, sel, onSelect, displayTicker, span, resetKey }: {
  items: TickerItem[]
  nowMs: number
  /** Where the NEW counts come from; left out (Equity News), no item is marked NEW. */
  tiles?: ReadonlyMap<string, Pick<TileModel, 'newN'>>
  sel: string | null
  onSelect: (ticker: string) => void
  displayTicker: (t: string) => string
  /** "in the last 30 min" / "in the last hour" / "this session". */
  span: string
  /** The window: a new value is a new list, shown without moving. */
  resetKey: string
}) {
  const viewRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const knownRef = useRef<{ reset: string; keys: Set<string> } | null>(null)
  const keys = items.map(i => i.key)
  const itemsKey = keys.join('|')

  // After render: count the new stories at the front and slide the line in from that many slots back.
  useLayoutEffect(() => {
    const prev = knownRef.current && knownRef.current.reset === resetKey ? knownRef.current.keys : null
    const n = arrivals(prev, keys)
    knownRef.current = { reset: resetKey, keys: new Set([...(prev ?? []), ...keys]) }
    const list = listRef.current, view = viewRef.current
    if (n === 0 || !list || !view) return
    view.scrollLeft = 0
    if (reducedMotion() || typeof list.animate !== 'function') return
    const first = list.children[0] as HTMLElement | undefined
    const after = list.children[n] as HTMLElement | undefined
    const shift = first ? (after ? after.offsetLeft - first.offsetLeft : list.scrollWidth) : 0
    if (shift > 0) list.animate([{ transform: `translateX(${-shift}px)` }, { transform: 'translateX(0)' }], { duration: ARRIVAL_MS, easing: 'ease-out' })
  }, [itemsKey, resetKey])

  return (
    <section className="hm3-ticker" role="region" aria-label="Latest High and Medium news">
      <span className="hm3-ticker-label">Latest news</span>
      <div className="hm3-ticker-view" ref={viewRef}>
        {items.length === 0 ? <p className="hm3-ticker-empty">No High or Medium news {span}.</p> : (
          <ul className="hm3-ticker-list" ref={listRef}>
            {items.map((it, i) => {
              const tk = displayTicker(it.ticker)
              const age = fmtAge(nowMs - it.ms)
              const fresh = nowMs - it.ms < FRESH_MS
              const newN = tiles?.get(it.ticker)?.newN ?? 0
              const nl = newLabel(newN)
              const ago = age === '<1m' ? 'under 1m ago' : `${age} ago`
              return (
                <li key={it.key}>
                  <button className={`hm3-ticker-item ${it.level === 'High' ? 'hm3-ticker-high' : 'hm3-ticker-mid'}`} aria-pressed={sel === it.ticker} title={it.headline}
                    aria-label={`${it.level}, ${tk}, ${it.headline}, ${ago}${newN > 0 ? `, ${newN} new since you last opened it` : ''}`}
                    onClick={() => onSelect(it.ticker)}>
                    <b>{tk}</b>
                    <span className="hm3-ticker-hl">{clipHeadline(it.headline)}</span>
                    <span className={`hm3-age${fresh ? ' fresh' : ''}`}>{age}</span>
                    {nl && <span className="hm3-new">{nl}</span>}
                  </button>
                  {i < items.length - 1 && <span className="hm3-ticker-sep" aria-hidden="true">•</span>}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
