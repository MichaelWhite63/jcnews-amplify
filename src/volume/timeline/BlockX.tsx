import { isSplit, type BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { xSize } from './blockModel'

/** The block mark: an X coloured by side, sized by shares, dashed for a dark-pool print, with a halo in the lane colour. */
export function BlockX({ block, size = xSize(block.size), contrast = false }: {
  block: Pick<BlockTrade, 'side' | 'isDarkPool' | 'size'>; size?: number
  /** Volume page: a crisp contrast halo (dark + light outline) so the X stays legible on coloured heatmap cells. */
  contrast?: boolean
}) {
  const a = 2, b = size - 2
  const arms = [`M${a} ${a}L${b} ${b}`, `M${b} ${a}L${a} ${b}`]
  return (
    <svg className={`tlb-x tlb-${block.side}${contrast ? ' tlb-contrast' : ''}${block.isDarkPool ? ' tlb-dashed' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {contrast && <path className="tlb-halo-contrast" d={arms.join('')} />}
      <path className="tlb-halo" d={arms.join('')} />
      {/* pathLength: the dashes are percentages of an arm, so every size is dashed the same way. */}
      {arms.map(d => <path key={d} className="tlb-stroke" d={d} pathLength={100} />)}
    </svg>
  )
}

/** Split-order mark: an S coloured by side, sized by total shares, with the same halo as an X. */
export function BlockS({ block, size = xSize(block.size), contrast = false }: {
  block: Pick<BlockTrade, 'side' | 'size'>; size?: number; contrast?: boolean
}) {
  return (
    <svg className={`tlb-s tlb-${block.side}${contrast ? ' tlb-contrast' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {contrast && <text className="tlb-s-halo-contrast" x={size / 2} y={size / 2} textAnchor="middle" dominantBaseline="central" fontSize={size * 0.92} fontWeight={800}>S</text>}
      <text className="tlb-s-halo" x={size / 2} y={size / 2} textAnchor="middle" dominantBaseline="central" fontSize={size * 0.92} fontWeight={800}>S</text>
      <text className="tlb-s-fill" x={size / 2} y={size / 2} textAnchor="middle" dominantBaseline="central" fontSize={size * 0.92} fontWeight={800}>S</text>
    </svg>
  )
}

/** X for a true block, S for a split-order cluster. */
export function BlockMark({ block, size, contrast = false }: {
  block: Pick<BlockTrade, 'side' | 'isDarkPool' | 'size' | 'kind'>; size?: number; contrast?: boolean
}) {
  return isSplit(block) ? <BlockS block={block} size={size} contrast={contrast} /> : <BlockX block={block} size={size} contrast={contrast} />
}

/** The block X / S legend entries, shared by the Watchlist Timeline and the Volume page. */
export function BlockLegend() {
  return (
    <>
      <span><BlockX block={{ side: 'buy', isDarkPool: false, size: 50_000 }} />Buy, lit</span>
      <span><BlockX block={{ side: 'buy', isDarkPool: true, size: 50_000 }} />Buy, dark pool</span>
      <span><BlockX block={{ side: 'sell', isDarkPool: false, size: 50_000 }} />Sell (dashed = dark pool)</span>
      <span><BlockX block={{ side: 'unknown', isDarkPool: false, size: 50_000 }} />Midpoint / unknown side</span>
      <span>X size = shares</span>
      <span><BlockS block={{ side: 'unknown', size: 50_000 }} />S = split order (any size)</span>
    </>
  )
}
