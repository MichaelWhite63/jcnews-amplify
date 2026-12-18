import { useEffect, useRef, useState } from 'react'
import { generateClient } from 'aws-amplify/data'
import type { BlockTrade } from '../../../amplify/functions/volume-ingest/blockTrades'
import { etParts } from '../../../amplify/functions/volume-ingest/volumeCore'
import { useAccess } from '../../access/AccessProvider'
import { VOLUME_DEV_API } from '../flag'
import { appsyncBlockTransport, devBlockTransport, startBlockFeed } from './blockTradesFeed'

/** On unless turned off at build time: without the backend operations it finds nothing and changes nothing. */
export const BLOCK_TRADES_ON: boolean = import.meta.env.VITE_BLOCK_TRADES !== 'false'

/** Back on the tab after this long: load again (a sleeping tab may have missed live blocks). */
const HIDDEN_RELOAD_MS = 60_000

/** Today's block trades of the watchlist, or null while there is no block data (then the Timeline is news only). */
export function useBlockTrades(watching: string[], nowMs: number): BlockTrade[] | null {
  const { session, authOpts } = useAccess()
  const auth = useRef(authOpts)
  auth.current = authOpts
  const [blocks, setBlocks] = useState<BlockTrade[] | null>(null)
  const sessionDate = etParts(nowMs).date
  const tickers = [...new Set(watching)].sort().join('|')

  // Another day: yesterday's blocks go away. A longer watchlist keeps what is shown until the new answer is there.
  useEffect(() => { setBlocks(null) }, [sessionDate])
  useEffect(() => {
    if (!BLOCK_TRADES_ON || !tickers) { setBlocks(null); return }
    const transport = VOLUME_DEV_API ? devBlockTransport(VOLUME_DEV_API) : appsyncBlockTransport(generateClient(), () => auth.current())
    const feed = startBlockFeed({ transport, sessionDate, tickers: tickers.split('|'), onChange: setBlocks })
    let hiddenAt: number | null = null
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now()
      else if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_RELOAD_MS) feed.reload()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { feed.stop(); document.removeEventListener('visibilitychange', onVisibility) }
  }, [tickers, sessionDate, session])
  return blocks
}
