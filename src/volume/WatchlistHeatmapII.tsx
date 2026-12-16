import { useMemo, useRef } from 'react'
import type { ComponentType } from 'react'
import type { HeatmapStripe, HeatmapVolumeOnly, WatchlistHeatmapProps } from '../WatchlistHeatmap'
import type { WatchlistVizProps, Win } from '../WatchlistTimeline'
import type { VolumeFeed } from './useVolumeFeed'
import { fmtDayChange, fmtTimeEtMs, normTicker, TIER_NAME, type FeedState, type Phase } from './volumeModel'
import { changeWord, dayChangeNow, preMarketPriceFor } from './preMarketPrice'
import { VolumeSparkline } from './volumeParts'
import { VolumeStripe } from './VolumeStripe'
import { feedStatusLine, gaugeGeom, stripeFill, stripeInfo, stripeTicks, type GaugeGeom, type StripeInfo } from './stripeModel'
import { badgePct } from '../heatmapBadge'
import { selectVolumeOnly } from './volumeOnlyModel'
import { VolumeOnlyTiles } from './VolumeOnlyRow'
import { devSourceWarning } from './volumeSource'
import { dayChangeClass } from './boxDayChange'
import { boxPriceFor, planBox, priceLabel, priceTitle, priceSentence, type BoxPrice, type PriceLayout } from './boxPrice'
import './dayChange.css'
import './boxPrice.css'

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

// LOCAL TESTING ONLY (vite dev): with the access bypass and an AppSync source the status line also says why volume
// stays empty (volumeSource.ts). Used as `(import.meta.env.DEV ? withSourceWarning(f) : f)(...)`, which production
// builds fold to the plain call.
function withSourceWarning(line: typeof feedStatusLine): typeof feedStatusLine {
  const w = devSourceWarning(import.meta.env)
  return w ? (feed, nowMs) => `${line(feed, nowMs)} · ${w}` : line
}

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
    // Before the open: today's pre-market change, or none (preMarketPrice.ts), never yesterday's.
    const pct = (t: string) => dayChangeNow({ state, phase }, t, nowMs)
    const word = (t: string) => changeWord({ state, phase }, t, nowMs)
    // The last price, in place of the story count (boxPrice.ts): not tied to the ratio. Before the open: pre-market.
    const price = (t: string): BoxPrice => boxPriceFor({ state, phase }, t, nowMs)
    // Width the day change adds to the ticker badge (WatchlistHeatmap draws it when it fits left of the gauge).
    const badgeExtra = (t: string, w: number, h: number) =>
      badgePct(w, h, displayTicker(t).length, pct(t), w - gaugeGeom(w, h).reserve)?.width ?? 0
    return {
      width: (w, h) => gaugeGeom(w, h).reserve,
      // The badge length lets the gauge start below the ticker badge on boxes too narrow for both side by side.
      // The gauge's own tooltip (hover the gauge) is the volume sentence plus the day change, when there is one.
      node: (t, w, h) => (
        <VolumeStripe info={gaugeTip(info(t), pct(t), word(t))} geom={gaugeGeom(w, h, displayTicker(t).length, badgeExtra(t, w, h))} />
      ),
      label: t => [info(t).label, priceSentence(price(t))].filter(Boolean).join(' '),
      side: t => <StripeSide info={info(t)} state={state} ticker={normTicker(t)} dayChangePct={pct(t)} dayWord={word(t)}
        priceLine={preMarketLine({ state, phase }, t, nowMs)} />,
      // The day change: in the badge when it fits there (coloured), else a pill in the bottom-left corner when there
      // is room (boxDayChange.ts), else nowhere. The box's aria-label already says "Day change +2.4%.".
      // The price replaces the story counts: once per box, in its largest section (boxPrice.ts); the pill keeps
      // clear of it and of its "prev close" label.
      box: (t, w, h, secs) => {
        const p = pct(t)
        const pr = price(t)
        const { day: d, fit, level, layout } = planBox({ boxW: w, boxH: h, tickerLen: displayTicker(t).length, pct: p, reserve: gaugeGeom(w, h).reserve, secs, price: pr })
        const count = level && layout ? { [level]: <PriceSlot price={pr} layout={layout} /> } : {}
        if (d.where !== 'pill') return { node: null, fit, pctClass: p === null ? '' : dayChangeClass(p), count }
        return {
          node: <span className={`vdc-pill ${dayChangeClass(p!)}`} style={{ fontSize: d.font }} aria-hidden="true">{d.text}</span>,
          fit,
          pctClass: '',
          count,
        }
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
          dayChangePct={dayChangeNow({ state, phase }, t, nowMs)} dayWord={changeWord({ state, phase }, t, nowMs)}
          priceLine={preMarketLine({ state, phase }, t, nowMs)} />,
      }
    },
  }), [version, state, watch, phase, nowMs, displayTicker, watching])

  const status = (import.meta.env.DEV ? withSourceWarning(feedStatusLine) : feedStatusLine)(volumeFeed, nowMs)
  const legend = (
    <div className="vstripe-legend vstripe-legend-below">
      <span>
        <span className="vstripe-sample" aria-hidden="true"><VolumeStripe info={SAMPLE} geom={SAMPLE_GEOM} /></span>
        Volume gauge (inside each box) = today's volume vs normal for this time of day. The bold line is 1x (normal). Half full = 1x, three quarters = 2x, full = 4x or more.
      </span>
      <span className="vstripe-status">{status}{volumeFeed.error ? ` (${volumeFeed.error})` : ''}</span>
    </div>
  )

  const dayChange = useMemo(() => (t: string) => dayChangeNow({ state, phase }, t, nowMs), [version, state, phase, nowMs])
  const dayChangeLabel = useMemo(() => (t: string) => changeWord({ state, phase }, t, nowMs), [version, state, phase, nowMs])

  return <Heatmap {...viz} stripe={stripe} windowKey="watchlistHeatmap2Window" belowMap={legend} volumeOnly={volumeOnly}
    dayChange={dayChange} dayChangeLabel={dayChangeLabel} />
}

/**
 * The price in a section, in the count's slot (same height): dimmed for a previous close or a delayed feed; a
 * pre-market trade is shown normally with "pre-mkt 7:34". The full wording is the tooltip.
 */
function PriceSlot({ price, layout: l }: { price: BoxPrice; layout: PriceLayout }) {
  const kind = l.text === price.text ? price.kind : 'none'
  return (
    <span className={`vbp vbp-${kind}`} style={{ fontSize: l.font, lineHeight: `${l.slot}px` }} title={priceTitle(price)}>
      {l.text}{l.label && <span className="vbp-lbl">{priceLabel(price)}</span>}
    </span>
  )
}

/**
 * The side panel's price line before the open: "Pre-market $121.24 at 7:34 AM ET" / "Prev close $119.22 · no
 * pre-market trade yet" / "Prev close $119.22"; undefined after the open (the side panel is unchanged then).
 */
export function preMarketLine(feed: { state: FeedState; phase: Phase }, ticker: string, nowMs: number): string | undefined {
  const q = preMarketPriceFor(feed, ticker, nowMs)
  if (!q || q.price === null) return undefined
  const p = boxPriceFor(feed, ticker, nowMs)
  if (q.kind === 'pre') return `${q.word === 'live' ? 'Live' : 'Pre-market'} ${p.text} at ${q.long.replace(/^\S+ /, '')}`
  return `Prev close ${p.text}${q.noTradeYet ? ' · no pre-market trade yet' : ''}`
}

/**
 * The gauge's tooltip in a box: the volume sentence, plus "Day change +2.3%." when known (with a volume reading), or
 * "Pre-market change +1.7%." before the open (no volume reading yet).
 */
export function gaugeTip(info: StripeInfo, dayChangePct: number | null, word = 'Day change'): StripeInfo {
  if (dayChangePct === null || (info.ratio === null && word === 'Day change')) return info
  return { ...info, tooltip: `${info.tooltip} ${word} ${fmtDayChange(dayChangePct).num}.` }
}

/**
 * dayChangePct: adds "· Day change +2.3%" to the volume line when given (null / absent: nothing). Before the open,
 * priceLine (the pre-market price or the previous close) and the pre-market change get a line of their own.
 */
export function StripeSide({ info, state, ticker, dayChangePct = null, dayWord = 'Day change', priceLine }: {
  info: StripeInfo; state: FeedState; ticker: string; dayChangePct?: number | null; dayWord?: string; priceLine?: string
}) {
  const pre = priceLine !== undefined
  const times = ([[1.2, info.firstCrossed.at12], [2, info.firstCrossed.at2], [5, info.firstCrossed.at5]] as const)
    .filter(([, ms]) => ms !== null)
  const curve = state.curves.get(ticker) ?? []
  return (
    <div className="vstripe-side">
      {pre && (
        <span>{priceLine}{dayChangePct !== null && <> · {dayWord} {fmtDayChange(dayChangePct).arrow} {fmtDayChange(dayChangePct).num}</>}</span>
      )}
      {info.ratio === null ? (
        <small>{info.label}</small>
      ) : (
        <>
          <span>
            Volume <b>{info.ratio.toFixed(1)}x</b> normal · {TIER_NAME[info.tier]} · flag level {info.threshold.toFixed(1)}x
            {info.state === 'closed' ? ' · final' : info.state === 'stale' ? ' · delayed' : ''}
            {dayChangePct !== null && !pre && ` · ${dayWord} ${fmtDayChange(dayChangePct).num}`}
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
