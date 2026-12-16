import { useEffect, useRef, useState } from 'react'
import { fmtDayChange } from '../../heatmapBadge'
import { Segmented } from '../../WatchlistTimeline'
import { dayChangeDir } from '../boxDayChange'
import { fmtClockEt } from '../volumeModel'
import { holdLayout, LAYOUT_MIN_MS, type HeldLayout, type Rect } from './layoutHold'
import { newLabel } from './lastSeen'
import { FORMULA, HALF_LIVES, type HalfLife, type Urgency } from './urgency'
import type { FiredAlert } from './alerts'
import { fmtX, preMark, type TileModel } from './viewModel'
import { fmtAge } from './newsVolume'

/** The volume part of a chip: "vol 2.4x since", "vol 2.4x since open", "vol n/a", "vol prev close". */
export function volPart(m: TileModel | undefined): string {
  if (!m || !m.volSince) return 'vol n/a'
  if (m.prev) return 'vol prev close'
  return m.volSince.short ?? 'vol n/a'
}

/** "High 12m · vol 2.4x since · ×0.91 recency". */
export const chipParts = (u: Urgency, m: TileModel | undefined) =>
  `${u.level} ${fmtAge(u.ageMin * 60000)} · ${volPart(m)} · ×${u.recency.toFixed(2)} recency`

/**
 * "Needs attention" (HEATMAP_III_DESIGN.md, item 3): the top names in the selected list by the urgency score, each with
 * the parts of its score, plus the active visual alerts. The order is held like the map's layout (hover or a selected
 * tile; at most every 10 s; "Apply order").
 */
export function NeedsAttention({ ranked, tiles, alerts, halfLife, setHalfLife, sel, onSelect, displayTicker, listName }: {
  ranked: Urgency[]
  tiles: ReadonlyMap<string, TileModel>
  /** Active alerts, newest first (one per ticker). */
  alerts: FiredAlert[]
  halfLife: HalfLife
  setHalfLife: (h: HalfLife) => void
  sel: string | null
  onSelect: (ticker: string) => void
  displayTicker: (t: string) => string
  listName: string
}) {
  const [hover, setHover] = useState(false)
  const [, setTick] = useState(0)
  const heldRef = useRef<HeldLayout | null>(null)
  const forceRef = useRef(false)
  const fresh = new Map<string, Rect>(ranked.map((u, i) => [u.ticker, { x: i, y: 0, w: 1, h: 1 }]))
  const hold = hover || sel !== null
  const res = holdLayout(heldRef.current, { key: `strip|${listName}|${halfLife}`, rects: fresh }, { hold, force: forceRef.current, nowMs: Date.now() })
  heldRef.current = res.layout
  forceRef.current = false
  useEffect(() => {
    if (res.pending === 0 || hold) return
    const id = setTimeout(() => setTick(t => t + 1), Math.max(50, LAYOUT_MIN_MS - (Date.now() - res.layout.at)))
    return () => clearTimeout(id)
  }, [res.pending, hold, res.layout.at])

  const by = new Map(ranked.map(u => [u.ticker, u]))
  const order = [...[...res.layout.rects.entries()].sort((a, b) => a[1].x - b[1].x).map(([t]) => t), ...res.newcomers]
    .filter(t => by.has(t))

  return (
    <section className="hm3-strip" aria-label="Needs attention" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="hm3-strip-head">
        <h3>Needs attention</h3>
        <span>{listName} · High / Medium news in the window, newest and heaviest first</span>
        <Segmented label="Half-life" options={HALF_LIVES.map(h => [h, `${h} min`] as [HalfLife, string])} value={halfLife} onChange={setHalfLife} />
        {res.pending > 0 && <button className="hm3-btn" onClick={() => { forceRef.current = true; setTick(t => t + 1) }}>Apply order ({res.pending})</button>}
        <details>
          <summary>How is this ranked?</summary>
          <p>{FORMULA}</p>
          <p>Half-life {halfLife} min: a story {halfLife} minutes old counts half as much as a new one. Volume after a headline is timing only.</p>
        </details>
      </div>
      {alerts.length > 0 && (
        <ul className="hm3-chips" aria-label="Alerts">
          {alerts.map(a => (
            <li key={`${a.ticker}-${a.at}`}>
              <button className="hm3-chip hm3-alerted" aria-pressed={sel !== null && sel.toUpperCase() === a.ticker}
                onClick={() => onSelect(tiles.get(a.ticker)?.ticker ?? a.ticker)}>
                <span><span className="hm3-tag hm3-alert">Alert</span> <b>{displayTicker(a.ticker)}</b> {fmtClockEt(new Date(a.at).toISOString()).slice(0, 5)} ET</span>
                <span>{a.reason}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {order.length === 0 ? <p className="viz-sub">No High or Medium stories for {listName} in this window.</p> : (
        <ol className="hm3-chips">
          {order.map(t => {
            const u = by.get(t)!
            const m = tiles.get(t)
            const pct = m?.pct ?? null
            const nl = newLabel(m?.newN ?? 0)
            const day = pct === null ? '' : `${fmtDayChange(pct).arrow} ${fmtDayChange(pct).num}`.trim()
            const parts = chipParts(u, m)
            return (
              <li key={t}>
                <button className="hm3-chip" aria-pressed={sel === t} onClick={() => onSelect(t)}
                  aria-label={`${displayTicker(t)}${nl ? `, ${nl}` : ''}: ${parts}, score ${u.score.toFixed(2)}${day ? `, ${m && preMark(m) ? 'pre-market change' : 'day change'} ${fmtDayChange(pct!).num}` : ''}`}>
                  <span>
                    <b>{displayTicker(t)}</b>{nl && <span className="hm3-new">{nl}</span>}{' '}
                    {day && <span className={`hm3-pct hm3-${dayChangeDir(pct!)}`}>{day}{m && preMark(m) ? ` ${preMark(m)}` : ''}</span>}
                  </span>
                  <span><span className={`hm3-tag ${u.level === 'High' ? 'hm3-high' : 'hm3-mid'}`}>{u.level}</span> {parts.slice(u.level.length + 1)}</span>
                  <span>score {u.score.toFixed(2)}{u.volFactor > 1 ? ` (vol ×${u.volFactor.toFixed(2)})` : ''}{m && m.cumRatio !== null ? ` · day vol ${fmtX(m.cumRatio)} ${m.prev ? 'prev close' : 'today'}` : ''}</span>
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
