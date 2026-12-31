import { useEffect, useRef, useState, type CSSProperties, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { NewsArticle } from '../../djStory'
import { fmtTimeET, LEVEL_CLASS } from '../../timelineParts'
import { isSplit } from '../../../amplify/functions/volume-ingest/blockTrades'
import { BlockMark } from './BlockX'
import {
  advText, blockKey, blockMs, CLUSTER_MS, notionalText, priceText, sharesText, sideText, timingText, venueText, type Mark,
} from './blockModel'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'

export const TIP_W = 340
/** Long enough to move the pointer from a mark into its tooltip. */
export const TIP_CLOSE_MS = 200

export interface TipPlace { left: number; top?: number; bottom?: number; maxHeight: number }

/** Beside the mark, inside the window: below it, or above when there is more room there. */
export function tipPlace(r: DOMRect): TipPlace {
  const left = Math.max(8, Math.min(r.left + r.width / 2 - TIP_W / 2, window.innerWidth - TIP_W - 8))
  const below = window.innerHeight - r.bottom
  return below >= 300 || below >= r.top
    ? { left, top: r.bottom + 4, maxHeight: below - 12 }
    : { left, bottom: window.innerHeight - r.top + 4, maxHeight: r.top - 12 }
}

const etTime = (iso: string | null | undefined) => {
  if (!iso) return '?'
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? fmtTimeET(ms) : '?'
}

/** Everything known about one block, as label / value rows (spans: it is also used inside a button). */
export function BlockFacts({ block, feed }: { block: BlockTrade; feed: NewsArticle[] }) {
  if (isSplit(block)) {
    const pct = block.commonPct == null ? '—' : `${block.commonPct % 1 ? block.commonPct.toFixed(1) : block.commonPct.toFixed(0)}%`
    return (
      <span className="tlb-facts">
        <i>Window:</i><span>{etTime(block.windowStart)}–{etTime(block.windowEnd)} ET</span>
        <i>Prints:</i><span>{block.printCount ?? '—'}</span>
        <i>Total shares:</i><span>{sharesText(block.size)}</span>
        <i>Common size:</i><span>{block.commonSize == null ? '—' : `${block.commonSize.toLocaleString('en-US')} shares`}</span>
        <i>% at that size:</i><span>{pct}</span>
        <i>Side:</i><span>{sideText(block)}</span>
        <i>Notional:</i><span>{notionalText(block)}</span>
        <i>% of ADV:</i><span>{advText(block)}</span>
        <i>Timing:</i><span>{timingText(block, feed)}</span>
      </span>
    )
  }
  return (
    <span className="tlb-facts">
      <i>Side:</i><span>{sideText(block)}</span>
      <i>Size:</i><span>{sharesText(block.size)} at {priceText(block.price)}</span>
      <i>Notional:</i><span>{notionalText(block)}</span>
      <i>Venue:</i><span>{venueText(block)}</span>
      <i>Conditions:</i><span>{block.conditions?.length ? block.conditions.join(', ') : 'None'}</span>
      <i>% of ADV:</i><span>{advText(block)}</span>
      <i>Timing:</i><span>{timingText(block, feed)}</span>
    </span>
  )
}

/** One entry of the hover tooltip: the same details for a headline or a block. */
export function TipEntry({ mark, ticker, feed, onSelect }: { mark: Mark; ticker: string; feed: NewsArticle[]; onSelect: () => void }) {
  return (
    <button className={`tlb-tip-item${mark.kind === 'block' ? ` tlb-rule tlb-${mark.block.side}` : ''}`} onClick={onSelect}>
      {mark.kind === 'news' ? (
        <>
          <span className="tlb-tip-h">
            <i className={`viz-dot ${LEVEL_CLASS[mark.level]}`} /><b>{ticker}</b> {fmtTimeET(mark.ms)} ET · {mark.level}
          </span>
          <span>{mark.row.headline}</span>
          {mark.row.source && <small>{mark.row.source}</small>}
        </>
      ) : (
        <>
          <span className="tlb-tip-h"><BlockMark block={mark.block} /><b>{ticker}</b> {fmtTimeET(mark.ms)} ET · {isSplit(mark.block) ? 'Split order' : 'Block'}</span>
          <BlockFacts block={mark.block} feed={feed} />
        </>
      )}
    </button>
  )
}

/** The Timeline hover card: fixed to the window so a scrolling or clipped parent cannot cut it off. */
export function BlockHoverCard({ ticker, marks, feed, place, onKeep, onLeave, onSelect }: {
  ticker: string
  marks: Mark[]
  feed: NewsArticle[]
  place: TipPlace
  onKeep: () => void
  onLeave: () => void
  onSelect: (key: string) => void
}) {
  return (
    <div className="tlb-tip" role="group" aria-label={`${ticker}: events around this time`}
      style={{ left: place.left, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight, width: TIP_W }}
      onMouseEnter={onKeep} onMouseLeave={onLeave} onFocus={onKeep} onBlur={onLeave}>
      {marks.map(m => (
        <TipEntry key={m.key} mark={m} ticker={ticker} feed={feed} onSelect={() => onSelect(m.key)} />
      ))}
    </div>
  )
}

/** Hovered block first, then other blocks of the same ticker within 2.5 minutes, oldest first. */
export function nearbyBlocks(blocks: readonly BlockTrade[], tradeId: string): Mark[] {
  const all = blocks.map((block): Mark => ({ kind: 'block', key: blockKey(block.tradeId), ms: blockMs(block), block }))
    .sort((a, b) => a.ms - b.ms)
  const at = all.find(m => m.kind === 'block' && m.block.tradeId === tradeId)
  return at ? [at, ...all.filter(m => m !== at && Math.abs(m.ms - at.ms) <= CLUSTER_MS)] : []
}

/** Hover / keyboard focus for one Volume mark. The card is the same one the Timeline uses. */
export function VolumeMarkTip({ block, ticker, peers, feed, label, className, style, svg, children, onSelect }: {
  block: BlockTrade
  ticker: string
  peers: readonly BlockTrade[]
  feed: NewsArticle[]
  label: string
  className?: string
  style?: CSSProperties
  /** SVG charts cannot host a <span>: the mark stays an <svg>, the card is portalled to the body. */
  svg?: { x: number; y: number; size: number }
  children: ReactNode
  onSelect?: () => void
}) {
  const [place, setPlace] = useState<TipPlace | null>(null)
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null)
  const keep = () => { if (closing.current) clearTimeout(closing.current); closing.current = null }
  const close = () => { keep(); setPlace(null) }
  const closeSoon = () => { keep(); closing.current = setTimeout(() => setPlace(null), TIP_CLOSE_MS) }
  const open = (el: Element) => { keep(); setPlace(tipPlace(el.getBoundingClientRect())) }
  useEffect(() => () => keep(), [])
  useEffect(() => {
    if (!place) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    const onScroll = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.tlb-tip'))) close() }
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => { document.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll, true) }
  }, [place])

  const hover = {
    onMouseEnter: (e: MouseEvent<Element>) => open(e.currentTarget),
    onMouseLeave: closeSoon,
    onFocus: (e: FocusEvent<Element>) => { if (e.currentTarget.matches(':focus-visible')) open(e.currentTarget) },
    onBlur: closeSoon,
  }

  const card = place && typeof document !== 'undefined' && createPortal(
    <BlockHoverCard ticker={ticker} marks={nearbyBlocks(peers, block.tradeId)} feed={feed} place={place}
      onKeep={keep} onLeave={closeSoon} onSelect={() => { close(); onSelect?.() }} />,
    document.body,
  )

  if (svg) {
    return (
      <>
        <svg className={className} x={(svg.x - svg.size / 2).toFixed(1)} y={(svg.y - svg.size / 2).toFixed(1)}
          width={svg.size} height={svg.size} viewBox={`0 0 ${svg.size} ${svg.size}`} overflow="visible"
          role="img" tabIndex={0} aria-label={label} {...hover}
          onClick={(e) => { e.stopPropagation(); onSelect?.() }}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect?.() } }}>
          {children}
        </svg>
        {card}
      </>
    )
  }

  return (
    <span className={className} style={style} tabIndex={0} aria-label={label} {...hover}
      onClick={(e) => { e.stopPropagation(); onSelect?.() }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelect?.() } }}>
      {children}
      {card}
    </span>
  )
}
