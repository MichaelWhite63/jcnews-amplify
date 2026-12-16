import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { NewsArticle } from '../../djStory'
import type { HeatmapSectionGeom } from '../../WatchlistHeatmap'
import { squarify, storiesOfLevel, type TickerCount } from '../../watchlistViz'
import { badgeBottom, badgeFont, badgePct, badgeWidth, fmtDayChange } from '../../heatmapBadge'
import { fitHeadline } from '../../heatmapHeadlineFit'
import type { HeadlineTip } from './headlineTip'
import { VolumeStripe } from '../VolumeStripe'
import { gaugeGeom, type StripeInfo } from '../stripeModel'
import { dayChangeDir } from '../boxDayChange'
import { planBox, priceLabel, priceTitle, type BoxPrice, type PriceLayout } from '../boxPrice'
import { holdLayout, LAYOUT_MIN_MS, type HeldLayout, type Rect } from './layoutHold'
import { newLabel } from './lastSeen'
import { changeLabel, preMark, tileLabel, type TileModel } from './viewModel'

/** The bottom-left meta pill (age · vol since · 15m · day change): its height and the box size it needs, px. */
export const META_H = 18
export const META_MIN_W = 110
export const META_MIN_H = 90
/** Height the NEW marker adds under the ticker badge, px. */
export const NEW_H = 16

export interface Hm3MapProps {
  /** Window / list / grouping / section: a new key is laid out at once (not held). */
  mapKey: string
  counts: TickerCount<NewsArticle>[]
  tiles: ReadonlyMap<string, TileModel>
  displayTicker: (t: string) => string
  sel: string | null
  onSelect: (ticker: string) => void
  /** Normalised tickers whose alert outline is showing. */
  flashing: ReadonlySet<string>
  /** Per normalised ticker: other lists it is in ("also in Banks"). */
  also?: ReadonlyMap<string, string[]>
  /** Fixed map height (a "Group by list" section); absent: fill the window down to the bottom, less `below`. */
  height?: number
  /** Content under the map whose height is kept free when filling the window. */
  below?: RefObject<HTMLElement | null>
  emptyText: string
  ariaLabel: string
  /** A tile is selected (the layout is held like while hovering). */
  selHold: boolean
  tip: HeadlineTip
}

/**
 * One squarified map of news tiles (sized by High + Medium story count, like Heatmap I / II), drawn in Heatmap III's
 * palette, with a held layout: positions and sizes do not change while the pointer is over the map or a tile is
 * selected (layoutHold.ts). New data still updates every tile's text, price, gauge and markers in place.
 */
export function Hm3Map(p: Hm3MapProps) {
  const { counts, tiles, displayTicker, sel, onSelect, flashing } = p
  const mapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState(false)
  const [, setTick] = useState(0)
  const heldRef = useRef<HeldLayout | null>(null)
  const forceRef = useRef(false)

  const fixedH = p.height
  useLayoutEffect(() => {
    const el = mapRef.current
    if (!el) return
    const measure = () => {
      const below = p.below?.current?.offsetHeight ?? 0
      const h = fixedH ?? Math.max(window.innerHeight - el.getBoundingClientRect().top - 24 - below, 360)
      el.style.height = `${h}px`
      setSize({ w: el.clientWidth, h })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (p.below?.current) ro.observe(p.below.current)
    window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [fixedH, p.below])

  const W = size.w, H = fixedH ?? size.h
  const fresh = useMemo(() => new Map<string, Rect>(
    squarify(counts.map(c => ({ item: c.ticker, value: c.total })), W, H).map(b => [b.item, { x: b.x, y: b.y, w: b.w, h: b.h }]),
  ), [counts, W, H])
  const hold = hover || p.selHold
  const res = holdLayout(heldRef.current, { key: `${p.mapKey}|${W}x${H}`, rects: fresh }, { hold, force: forceRef.current, nowMs: Date.now() })
  heldRef.current = res.layout
  forceRef.current = false

  // An out-of-date layout is applied once the hold ends, at most every LAYOUT_MIN_MS: wake up for it.
  useEffect(() => {
    if (res.pending === 0 || hold) return
    const id = setTimeout(() => setTick(t => t + 1), Math.max(50, LAYOUT_MIN_MS - (Date.now() - res.layout.at)))
    return () => clearTimeout(id)
  }, [res.pending, hold, res.layout.at])

  const byTicker = new Map(counts.map(c => [c.ticker, c]))
  const apply = () => { forceRef.current = true; setTick(t => t + 1) }

  return (
    <div className="viz-map hm3-map" ref={mapRef} role="group" aria-label={p.ariaLabel}
      style={fixedH !== undefined ? { height: fixedH, flex: 'none', minHeight: 0 } : undefined}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {counts.length === 0 && <p className="viz-empty">{p.emptyText}</p>}
      {[...res.layout.rects.entries()].map(([t, r]) => {
        const c = byTicker.get(t)
        const m = tiles.get(t)
        return c && m ? <Hm3Box key={t} c={c} m={m} r={r} displayTicker={displayTicker} sel={sel === t}
          flash={flashing.has(m.key)} also={p.also?.get(m.key) ?? []} onSelect={onSelect} tip={p.tip} /> : null
      })}
      {res.pending > 0 && <button className="hm3-apply" onClick={apply}>Apply layout ({res.pending})</button>}
      {res.newcomers.length > 0 && (
        <div className="hm3-newtiles" role="group" aria-label="New tiles, placed on Apply layout">
          <span>New tiles:</span>
          {res.newcomers.map(t => {
            const m = tiles.get(t)
            return (
              <button key={t} aria-pressed={sel === t} onClick={() => onSelect(t)}
                aria-label={m ? tileLabel(m, byTicker.get(t) ?? { high: 0, medium: 0 }, displayTicker) : displayTicker(t)}>
                {displayTicker(t)}{m && m.newN > 0 ? ` ${newLabel(m.newN)}` : ''}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** The gauge's own tooltip: the volume sentence, plus the day change (before the open: the pre-market change) when known. */
const gaugeTip = (info: StripeInfo, m: TileModel): StripeInfo =>
  (m.pct === null || (info.ratio === null && m.quote?.kind !== 'pre') ? info
    : { ...info, tooltip: `${info.tooltip} ${changeLabel(m)} ${fmtDayChange(m.pct).num}.` })

function Hm3Box({ c, m, r, displayTicker, sel, flash, also, onSelect, tip }: {
  c: TickerCount<NewsArticle>; m: TileModel; r: Rect; displayTicker: (t: string) => string; sel: boolean; flash: boolean
  also: string[]; onSelect: (t: string) => void; tip: HeadlineTip
}) {
  const { x, y, w, h } = r
  const tall = h > w
  const small = Math.min(w, h) < 70
  const tkSize = badgeFont(w, h)
  const nSize = Math.max(14, Math.min(40, Math.min(w, h) / 4))
  const sw = gaugeGeom(w, h).reserve
  const tk = displayTicker(c.ticker)
  const tkLen = tk.length
  const showBadge = w > 44 && h > 28
  const bp = badgePct(w, h, tkLen, m.pct, sw > 0 ? w - sw : w - 8)
  const newText = newLabel(m.newN)
  const newRow = showBadge && newText ? NEW_H : 0

  // The meta pill: age (bold while fresh), vol since the headline, the 15-minute tag, and the day change when the badge
  // has no room for it. Shown under the same size limits as the price; the tooltip and aria-label always have it all.
  const metaItems: { text: string; cls: string }[] = []
  if (m.age) metaItems.push({ text: m.age, cls: `hm3-age${m.fresh ? ' fresh' : ''}` })
  if (m.volSince?.short) metaItems.push({ text: m.volSince.short, cls: m.prev ? 'hm3-prev' : '' })
  if (m.tag15) metaItems.push({ text: m.tag15, cls: '' })
  if (m.pct !== null && !bp) metaItems.push({ text: `${fmtDayChange(m.pct).arrow} ${fmtDayChange(m.pct).num}${preMark(m) ? ` ${preMark(m)}` : ''}`.trim(), cls: `hm3-${dayChangeDir(m.pct)}` })
  if (also.length) metaItems.push({ text: `also in ${also.join(', ')}`, cls: '' })
  const showMeta = !small && w >= META_MIN_W && h >= META_MIN_H && metaItems.length > 0
  const metaTop = h - 8 - META_H

  const geomOf = (level: 'High' | 'Medium', n: number): HeatmapSectionGeom => {
    const total = c.high + c.medium, before = level === 'Medium' ? c.high : 0
    const iw = w - 4, ih = h - 4
    const rect = tall
      ? { x: 2, y: 2 + (ih * before) / total, w: iw, h: (ih * n) / total }
      : { x: 2 + (iw * before) / total, y: 2, w: (iw * n) / total, h: ih }
    const last = level === 'Medium' || c.medium === 0
    return {
      ...rect, gaugeLeft: sw > 0 ? w - sw : w, shift: sw > 0 && (tall || last) ? sw / 2 : 0, nSize,
      badge: showBadge ? { right: badgeWidth(w, h, tkLen) + (bp?.width ?? 0), bottom: badgeBottom(w, h) + newRow } : null,
    }
  }
  // Sections are fitted clear of the meta pill (the coloured area itself keeps its full size).
  const clip = (g: HeatmapSectionGeom): HeatmapSectionGeom =>
    (showMeta && g.y + g.h > metaTop - 2 ? { ...g, h: Math.max(0, metaTop - 2 - g.y) } : g)
  const secs = {
    ...(c.high > 0 ? { High: clip(geomOf('High', c.high)) } : {}),
    ...(c.medium > 0 ? { Medium: clip(geomOf('Medium', c.medium)) } : {}),
  }
  const plan = planBox({ boxW: w, boxH: h, tickerLen: tkLen, pct: null, reserve: sw, secs, price: m.price })

  const section = (cls: string, n: number, level: 'High' | 'Medium') => {
    if (n <= 0) return false
    const stories = storiesOfLevel(c, level)
    const text = stories[0] ? tip.headlineOf(stories[0]) : ''
    const fit = !small && text ? fitHeadline(secs[level]!) : null
    return (
      <div className={`viz-sec ${cls}`} style={{ flex: `${n} 1 0` }} title={[tip.sectionTip(level, stories), m.tip].filter(Boolean).join('\n')}>
        {!small && <>{plan.level === level && plan.layout && <PriceSlot price={m.price} layout={plan.layout} />}{fit && (
          <span className="viz-hl" style={{ fontSize: fit.fontSize, maxWidth: fit.maxWidth, WebkitLineClamp: fit.lines }}>{text}</span>
        )}</>}
      </div>
    )
  }

  const style: CSSProperties = { left: x, top: y, width: w, height: h }
  if (sw > 0) (style as Record<string, string | number>)['--stripe-w'] = `${sw}px`
  return (
    <button className={`viz-box${sel ? ' sel' : ''}${flash ? ' hm3-flash' : ''}${sw > 0 ? (tall ? ' has-stripe stripe-col' : ' has-stripe') : ''}`}
      style={style} aria-label={tileLabel(m, c, displayTicker, also)} aria-pressed={sel} onClick={() => onSelect(c.ticker)}>
      <div className="viz-secs" style={{ flexDirection: tall ? 'column' : 'row' }}>
        {section('hm3-high', c.high, 'High')}
        {section('hm3-mid', c.medium, 'Medium')}
      </div>
      {showBadge && <span className="viz-box-tk" style={{ fontSize: tkSize }}>{tk}{bp && (
        <span className={`viz-badge-pct hm3-${dayChangeDir(m.pct!)}`} style={{ fontSize: bp.font }}>{bp.text}</span>
      )}</span>}
      {newRow > 0 && <span className="hm3-new hm3-newbox" style={{ top: badgeBottom(w, h) + 2 }} aria-hidden="true">{newText}</span>}
      {showMeta && (
        <span className="hm3-meta" style={{ maxWidth: Math.max(0, w - 16 - sw) }} aria-hidden="true">
          {metaItems.map((it, i) => <span key={i}>{i > 0 && ' · '}<span className={it.cls || undefined}>{it.text}</span></span>)}
        </span>
      )}
      {sw > 0 && <VolumeStripe info={gaugeTip(m.info, m)} geom={gaugeGeom(w, h, tkLen, bp?.width ?? 0)} />}
    </button>
  )
}

/**
 * The price in a section, in the count's slot: regular weight for a previous close or a delayed feed, with "prev
 * close"; a pre-market trade in bold with "pre-mkt 7:34". The full wording is the tooltip (and the aria-label).
 */
function PriceSlot({ price, layout: l }: { price: BoxPrice; layout: PriceLayout }) {
  const kind = l.text === price.text ? price.kind : 'none'
  return (
    <span className={`vbp vbp-${kind}`} style={{ fontSize: l.font, lineHeight: `${l.slot}px` }} title={priceTitle(price)}>
      {l.text}{l.label && <span className="vbp-lbl">{priceLabel(price)}</span>}
    </span>
  )
}
