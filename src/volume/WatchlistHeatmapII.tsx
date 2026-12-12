import { useMemo } from 'react'
import type { ComponentType } from 'react'
import type { HeatmapStripe, WatchlistHeatmapProps } from '../WatchlistHeatmap'
import type { WatchlistVizProps } from '../WatchlistTimeline'
import type { VolumeFeed } from './useVolumeFeed'
import { fmtTimeEtMs, normTicker, TIER_NAME, type FeedState } from './volumeModel'
import { VolumeSparkline } from './volumeParts'
import { VolumeStripe } from './VolumeStripe'
import { feedStatusLine, stripeFill, stripeInfo, stripeTicks, stripeWidth, type StripeInfo } from './stripeModel'

export interface WatchlistHeatmapIIProps extends WatchlistVizProps {
  volumeFeed: VolumeFeed
  /**
   * The app's WatchlistHeatmap, passed in rather than imported: a static import from this lazy chunk makes the
   * bundler move the shared watchlist modules (and watchlistViz.css) out of the main chunk, which would change the
   * flag-off main CSS.
   */
  Heatmap: ComponentType<WatchlistHeatmapProps>
}

const SAMPLE: StripeInfo = {
  state: 'ok', fill: stripeFill(1.5), tier: 1, capped: false, ratio: 1.5, thin: false, asOfMs: null, threshold: 1.2,
  isWatch: true, firstCrossed: { at12: null, at2: null, at5: null }, ticks: stripeTicks(1.2), label: '', tooltip: '',
}

/**
 * Watchlist Heatmap II (docs/volume/HEATMAP_II_DESIGN.md): the Watchlist Heatmap, unchanged for news, with a
 * right-edge stripe per box for today's volume vs normal (half full = 1.0x). Reads the App-level volume feed:
 * no subscription or request of its own.
 */
export default function WatchlistHeatmapII({ volumeFeed, Heatmap, ...viz }: WatchlistHeatmapIIProps) {
  const { nowMs } = viz
  const { version, state, watch, phase } = volumeFeed

  const stripe = useMemo<HeatmapStripe>(() => {
    const cache = new Map<string, StripeInfo>()
    const info = (t: string) => {
      const k = normTicker(t)
      let i = cache.get(k)
      if (!i) { i = stripeInfo({ state, watch, phase }, k, nowMs); cache.set(k, i) }
      return i
    }
    return {
      width: stripeWidth,
      node: (t, w, h) => <VolumeStripe info={info(t)} width={stripeWidth(w, h)} boxH={h} />,
      label: t => info(t).label,
      side: t => <StripeSide info={info(t)} state={state} ticker={normTicker(t)} />,
    }
    // version changes on every applied flush (state is a mutable object kept in a ref).
  }, [version, state, watch, phase, nowMs])

  const status = feedStatusLine(volumeFeed, nowMs)
  const subtitle = (
    <div className="vstripe-legend">
      <span>
        <span className="vstripe-sample" aria-hidden="true"><VolumeStripe info={SAMPLE} width={8} boxH={26} /></span>
        Right-edge stripe = today's volume vs normal for this time of day. Half full = 1.0x. Each doubling adds a quarter. Full = 4x or more.
      </span>
      <span className="vstripe-status">{status}{volumeFeed.error ? ` (${volumeFeed.error})` : ''}</span>
    </div>
  )

  return <Heatmap {...viz} stripe={stripe} windowKey="watchlistHeatmap2Window" subtitle={subtitle} />
}

export function StripeSide({ info, state, ticker }: { info: StripeInfo; state: FeedState; ticker: string }) {
  const times = ([[1.2, info.firstCrossed.at12], [2, info.firstCrossed.at2], [5, info.firstCrossed.at5]] as const)
    .filter(([, ms]) => ms !== null)
  const curve = state.curves.get(ticker) ?? []
  return (
    <div className="vstripe-side">
      {info.ratio === null ? (
        <small>{info.label}</small>
      ) : (
        <>
          <span>
            Volume <b>{info.ratio.toFixed(1)}x</b> normal · {TIER_NAME[info.tier]} · flag level {info.threshold.toFixed(1)}x
            {info.state === 'closed' ? ' · final' : info.state === 'stale' ? ' · delayed' : ''}
          </span>
          {times.length > 0 && (
            <small>{times.map(([lvl, ms]) => `first ≥ ${lvl.toFixed(1)}x at ${fmtTimeEtMs(ms!)} ET`).join(' · ')}</small>
          )}
          {info.thin && <small>Thin baseline, ratio is noisy.</small>}
          {curve.length >= 2 && (
            <VolumeSparkline points={curve} spikes={state.spikes.filter(s => s.ticker === ticker)} sessionDate={state.sessionDate} ticker={ticker.replace(/ US$/, '')} />
          )}
        </>
      )}
    </div>
  )
}
