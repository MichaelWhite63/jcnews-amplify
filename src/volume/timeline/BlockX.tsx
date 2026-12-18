import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { xSize } from './blockModel'

/** The block mark: an X coloured by side, sized by shares, dashed for a dark-pool print, with a halo in the lane colour. */
export function BlockX({ block, size = xSize(block.size) }: { block: Pick<BlockTrade, 'side' | 'isDarkPool' | 'size'>; size?: number }) {
  const a = 2, b = size - 2
  const arms = [`M${a} ${a}L${b} ${b}`, `M${b} ${a}L${a} ${b}`]
  return (
    <svg className={`tlb-x tlb-${block.side}${block.isDarkPool ? ' tlb-dashed' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <path className="tlb-halo" d={arms.join('')} />
      {/* pathLength: the dashes are percentages of an arm, so every size is dashed the same way. */}
      {arms.map(d => <path key={d} className="tlb-stroke" d={d} pathLength={100} />)}
    </svg>
  )
}
