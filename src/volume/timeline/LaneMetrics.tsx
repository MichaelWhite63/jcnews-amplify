import type { VolumeFeed } from '../useVolumeFeed'
import '../volume.css'
import { laneMetrics } from './metricsModel'

/**
 * "3.2x +2.4%" beside a lane's ticker; nothing without data for it. Worked out on every render, not memoized: the
 * feed's state is one object updated in place.
 */
export function LaneMetrics({ feed, ticker, nowMs, hidePrevVol }: { feed?: VolumeFeed; ticker: string; nowMs: number; hidePrevVol?: boolean }) {
  const m = laneMetrics(feed, ticker, nowMs, { hidePrevVol })
  if (!m) return null
  return (
    <span className="viz-metrics" role="img" title={m.title} aria-label={m.title}>
      {m.vol !== null && <span className={`viz-vol vol-t${m.volTier}${m.volDim ? ' dim' : ''}`}>{m.vol}</span>}
      {m.pct !== null && <span className={`viz-pct viz-${m.dir}`}>{m.pct}</span>}
    </span>
  )
}
