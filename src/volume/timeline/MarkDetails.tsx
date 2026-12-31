import type { NewsArticle } from '../../djStory'
import { fmtTimeET, LEVEL_CLASS } from '../../timelineParts'
import { isSplit } from '../../../amplify/functions/volume-ingest/blockTrades'
import { BlockMark } from './BlockX'
import { advText, notionalText, priceText, sharesText, sideText, splitTip, timingText, venueText, type Mark } from './blockModel'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'

/** Everything known about one block, as label / value rows (spans: it is also used inside a button). */
export function BlockFacts({ block, feed }: { block: BlockTrade; feed: NewsArticle[] }) {
  if (isSplit(block)) {
    return (
      <span className="tlb-facts">
        <i>Side:</i><span>{sideText(block)}</span>
        <i>Window:</i><span>{splitTip(block)}</span>
        <i>Size:</i><span>{sharesText(block.size)} at {priceText(block.price)}</span>
        <i>Prints:</i><span>{block.printCount ?? '—'}{block.commonSize != null ? `, common ${block.commonSize}` : ''}{block.commonPct != null ? ` (${block.commonPct}% of prints)` : ''}</span>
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
