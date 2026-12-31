import { useMemo } from 'react'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { fmtTimeET, LEVEL_CLASS, type WatchlistVizProps } from '../../timelineParts'
import { groupStories, type StoryGroup } from '../../watchlistGroups'
import type { NewsArticle } from '../../djStory'
import { isSplit } from '../../../amplify/functions/volume-ingest/blockTrades'
import { BlockMark } from './BlockX'
import { MIN_BLOCKS, newsKey, poolWord, sharesText, sideWord, splitTip, streamOf, type MinBlock } from './blockModel'
import { BlockFacts } from './MarkDetails'

/** Story group of each news mark, by newsKey(row.id). */
export type GroupOf = Map<string, StoryGroup<NewsArticle>>

export function buildGroupOf(feed: NewsArticle[]): GroupOf {
  const m: GroupOf = new Map()
  for (const g of groupStories(feed)) for (const r of g.rows) m.set(newsKey(r.id), g)
  return m
}

/** What is open on the right: a lane (blockModel laneKey) and possibly one of its marks. */
export interface PanelState { lane: string; mark: string | null }

/**
 * The panel on the right of the lanes: the selected story or block, then the ticker's headlines and blocks in one
 * list. The list is the whole day, not only the chosen window; blocks follow the Min block setting.
 */
export function TimelinePanel({ panel, feed, blocks, minBlock, displayTicker, renderStory, onSelect, onClose, groupOf }:
  Pick<WatchlistVizProps, 'feed' | 'displayTicker' | 'renderStory'> & {
    panel: PanelState; blocks: BlockTrade[]; minBlock: MinBlock; onSelect: (mark: string) => void; onClose: () => void
    /** The timeline's cached story groups; built here when not given. */
    groupOf?: GroupOf
  }) {
  // Rebuilt only when the lane, the data or Min block changes, not on every clock tick of the page.
  const everything = useMemo(() => streamOf(panel.lane, feed, blocks, 0), [panel.lane, feed, blocks])
  const stream = useMemo(() => streamOf(panel.lane, feed, blocks, Number(minBlock)), [panel.lane, feed, blocks, minBlock])
  const groups = useMemo(() => groupOf ?? buildGroupOf(feed), [groupOf, feed])
  // Looked up in everything, so an open block stays open when Min block hides it. A cancelled block is gone.
  const selected = everything.find(m => m.key === panel.mark)
  const story = selected?.kind === 'news' ? groups.get(selected.key) : undefined
  const first = everything[0]
  const ticker = !first ? panel.lane : first.kind === 'news' ? first.row.ticker : first.block.ticker
  return (
    <aside className="viz-side tlb-panel" aria-label={`${displayTicker(ticker)} details`}>
      <div className="tlb-panel-top">
        <h3>{displayTicker(ticker)}</h3>
        <button className="viz-close" onClick={onClose}>Close</button>
      </div>
      {selected?.kind === 'news' && story && (
        <div className="tlb-open">
          <div className="viz-detail-meta">
            <span className={`importance-badge importance-${LEVEL_CLASS[selected.level]}`}>{selected.level}</span>
            <span>{fmtTimeET(selected.ms)}</span>
            {story.times.length > 1 && <span>Updated {story.times.length} times: {story.times.slice().reverse().map(fmtTimeET).join(', ')}</span>}
            <span className="viz-chips">Tagged to {story.tickers.map(t => <span key={t} className="ticker-chip">{displayTicker(t)}</span>)}</span>
          </div>
          <h3 className={`viz-detail-h lvl-${LEVEL_CLASS[selected.level]}`}>{selected.row.headline}</h3>
          {renderStory(selected.row)}
        </div>
      )}
      {selected?.kind === 'block' && (
        <div className={`tlb-open tlb-rule tlb-${selected.block.side}`}>
          <p className="tlb-tip-h"><BlockMark block={selected.block} /><b>{isSplit(selected.block) ? 'Split order' : 'Block'}</b> {fmtTimeET(selected.ms)} ET</p>
          <BlockFacts block={selected.block} feed={feed} />
        </div>
      )}
      <h4>Headlines and blocks{minBlock === '0' ? '' : ` (${MIN_BLOCKS.find(([v]) => v === minBlock)![1]})`}, newest first</h4>
      {stream.length === 0 && <p className="viz-empty">Nothing at this block size.</p>}
      <ul className="tlb-stream">
        {stream.map(m => (
          <li key={m.key}>
            <button className={`tlb-item${m.kind === 'block' ? ` tlb-rule tlb-${m.block.side}` : ''}`} aria-pressed={panel.mark === m.key} onClick={() => onSelect(m.key)}>
              <small>{fmtTimeET(m.ms)} ET</small>
              {m.kind === 'news'
                ? <span><i className={`viz-dot ${LEVEL_CLASS[m.level]}`} /><span className={`lvl-${LEVEL_CLASS[m.level]}`}>{m.row.headline}</span></span>
                : <span><BlockMark block={m.block} /><span>{isSplit(m.block) ? splitTip(m.block) : `${sideWord(m.block)}, ${sharesText(m.block.size)}, ${poolWord(m.block)}`}</span></span>}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  )
}
