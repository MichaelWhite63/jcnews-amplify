import { useMemo, useRef } from 'react'
import type { ComponentType } from 'react'
import type { HeatmapStripe, HeatmapVolumeOnly, WatchlistHeatmapProps } from '../WatchlistHeatmap'
import type { WatchlistVizProps, Win } from '../WatchlistTimeline'
import type { VolumeFeed } from './useVolumeFeed'
import { dayChangeOf, fmtDayChange, fmtTimeEtMs, normTicker, TIER_NAME, type FeedState } from './volumeModel'
import { VolumeSparkline } from './volumeParts'
import { VolumeStripe } from './VolumeStripe'
import {
  badgePctFont, badgePctWidth, badgeWidth, feedStatusLine, gaugeGeom, stripeFill, stripeInfo, stripeTicks, type GaugeGeom, type StripeInfo,
} from './stripeModel'
import { selectVolumeOnly } from './volumeOnlyModel'
import { headlineOf, sectionTip } from './headlineTip'
import { fitHeadline } from './headlineFit'
import { VolumeOnlyTiles } from './VolumeOnlyRow'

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
/** The legend sample: a 10 px gauge in an 18 x 26 px slot (room for the 1x line on both sides). */
const SAMPLE_GEOM: GaugeGeom = { width: 10, right: 4, top: 1, bottom: 1, trackH: 24, labels: [], reserve: 0 }

/**
 * Watchlist Heatmap II (docs/volume/HEATMAP_II_DESIGN.md): the Watchlist Heatmap, unchanged for news, with a
 * volume gauge inside each box for today's volume vs normal (half full = 1.0x). Reads the App-level volume feed:
 * no subscription or request of its own.
 */
export default function WatchlistHeatmapII({ volumeFeed, Heatmap, ...viz }: WatchlistHeatmapIIProps) {
  const { nowMs, displayTicker, watching } = viz
  const { version, state, watch, phase } = volumeFeed

  const stripe = useMemo<HeatmapStripe>(() => {
    const cache = new Map<string, StripeInfo>()
    const info = (t: string) => {
      const k = normTicker(t)
      let i = cache.get(k)
      if (!i) { i = stripeInfo({ state, watch, phase }, k, nowMs); cache.set(k, i) }
      return i
    }
    // The day change goes with the volume reading: none while the name has no usable ratio (no data, warm-up, offline).
    const pct = (t: string) => (info(t).ratio === null ? null : dayChangeOf(state, normTicker(t)))
    // The day change after the ticker in the badge ("AMD ▲ +2.4%"), when known and when the wider badge still fits
    // left of the gauge; otherwise it is only in the gauge tooltip, the aria-label and the side panel.
    const badge = (t: string, w: number, h: number) => {
      const p = pct(t)
      if (p === null) return null
      const { arrow, num } = fmtDayChange(p)
      const text = arrow ? `${arrow} ${num}` : num
      const width = badgePctWidth(w, h, text)
      if (badgeWidth(w, h, displayTicker(t).length) + width + 4 > w - gaugeGeom(w, h).reserve) return null
      return { text, width, font: badgePctFont(w, h) }
    }
    return {
      width: (w, h) => gaugeGeom(w, h).reserve,
      // The badge length lets the gauge start below the ticker badge on boxes too narrow for both side by side.
      // The gauge's own tooltip (hover the gauge) is the volume sentence plus the day change, when there is one.
      node: (t, w, h) => (
        <VolumeStripe info={gaugeTip(info(t), pct(t))} geom={gaugeGeom(w, h, displayTicker(t).length, badge(t, w, h)?.width ?? 0)} />
      ),
      label: t => { const p = pct(t); return p === null ? info(t).label : `${info(t).label} Day change ${fmtDayChange(p).num}.` },
      side: t => <StripeSide info={info(t)} state={state} ticker={normTicker(t)} dayChangePct={pct(t)} />,
      badgeExtra: (t, w, h) => {
        const b = badge(t, w, h)
        return b && { width: b.width, node: <span className="vbadge-pct" style={{ fontSize: b.font }}>{b.text}</span> }
      },
    }
    // version changes on every applied flush (state is a mutable object kept in a ref).
  }, [version, state, watch, phase, nowMs, displayTicker])

  // Hysteresis memory for the "Volume, no news" row: the tiles shown last time, per window (lost on reload / remount,
  // so a name at 1.9x then shows only once it is back at 2.0x).
  const showing = useRef(new Map<Win, Set<string>>())
  const volumeOnly = useMemo<HeatmapVolumeOnly>(() => ({
    render: ({ quiet, span, win, selected, select }) => {
      const tiles = selectVolumeOnly({ state, watch, phase }, quiet, watching, showing.current.get(win) ?? new Set(), nowMs)
      showing.current.set(win, new Set(tiles.map(t => t.key)))
      if (tiles.length === 0) return null
      return {
        tiled: new Set(tiles.map(t => t.ticker)),
        node: <VolumeOnlyTiles tiles={tiles} span={span} selected={selected} onSelect={select} displayTicker={displayTicker} />,
        side: t => <StripeSide info={stripeInfo({ state, watch, phase }, t, nowMs)} state={state} ticker={normTicker(t)}
          dayChangePct={dayChangeOf(state, normTicker(t))} />,
      }
    },
  }), [version, state, watch, phase, nowMs, displayTicker, watching])

  const status = feedStatusLine(volumeFeed, nowMs)
  const subtitle = (
    <div className="vstripe-legend">
      <span>
        <span className="vstripe-sample" aria-hidden="true"><VolumeStripe info={SAMPLE} geom={SAMPLE_GEOM} /></span>
        Volume gauge (inside each box) = today's volume vs normal for this time of day. The bold line is 1x (normal). Half full = 1x, three quarters = 2x, full = 4x or more.
      </span>
      <span className="vstripe-status">{status}{volumeFeed.error ? ` (${volumeFeed.error})` : ''}</span>
    </div>
  )

  return <Heatmap {...viz} stripe={stripe} windowKey="watchlistHeatmap2Window" subtitle={subtitle} volumeOnly={volumeOnly}
    sectionTitle={sectionTitle} sectionLabel={sectionLabel} />
}

/** dayChangePct: given (volume-only tiles), adds "· Day change +2.3%" to the volume line; absent (map boxes), unchanged. */
/** Section tooltips: the most recent High / Medium headline (box aria-label keeps the count + volume sentence). */
const sectionTitle = (_ticker: string, level: 'High' | 'Medium', stories: Parameters<typeof sectionTip>[1]) => sectionTip(level, stories)

/**
 * The newest headline under the count, in place of "High" / "Medium" (colour already says which), clamped to the
 * lines that fit; null (count only) when it does not fit. Plain text: React escapes it.
 */
const sectionLabel: NonNullable<WatchlistHeatmapProps['sectionLabel']> = (_ticker, _level, stories, geom) => {
  const text = stories[0] ? headlineOf(stories[0]) : ''
  const fit = text ? fitHeadline(geom) : null
  if (!fit) return null
  return (
    <span className="vhl" style={{ fontSize: fit.fontSize, maxWidth: fit.maxWidth, WebkitLineClamp: fit.lines }}>{text}</span>
  )
}

/** The gauge's tooltip in a box: the volume sentence, plus "Day change +2.3%." when known. */
export function gaugeTip(info: StripeInfo, dayChangePct: number | null): StripeInfo {
  if (dayChangePct === null || info.ratio === null) return info
  return { ...info, tooltip: `${info.tooltip} Day change ${fmtDayChange(dayChangePct).num}.` }
}

export function StripeSide({ info, state, ticker, dayChangePct = null }: {
  info: StripeInfo; state: FeedState; ticker: string; dayChangePct?: number | null
}) {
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
            {dayChangePct !== null && ` · Day change ${fmtDayChange(dayChangePct).num}`}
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
