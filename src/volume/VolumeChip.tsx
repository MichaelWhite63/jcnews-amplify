import type { VolumeFeed } from './useVolumeFeed'
import { chipFor } from './volumeModel'
import './volume.css'

/** "Vol 1.4x" beside a ticker (design doc 3.2). Hidden below the threshold that applies to that ticker. */
export default function VolumeChip({ feed, ticker, onOpen }: { feed: VolumeFeed; ticker: string; onOpen: (ticker: string) => void }) {
  if (!feed.enabled) return null
  const chip = chipFor(feed.state, ticker, feed.watch)
  if (!chip) return null
  return (
    <button
      type="button"
      className={`vol-chip vol-t${chip.tier}`}
      title={chip.title}
      aria-label={`${chip.title}. Open the Volume page`}
      onClick={(e) => { e.stopPropagation(); onOpen(ticker) }}
    >
      {chip.text}
    </button>
  )
}

/** Count on the VOLUME nav button: watchlist names flagged at >= 1.2x (never market names, never spikes). */
export function VolumeNavCount({ count }: { count: number }) {
  if (count <= 0) return null
  return <span className="vol-nav-count" aria-label={`${count} watchlist name${count === 1 ? '' : 's'} with abnormal volume`}>{count}</span>
}
