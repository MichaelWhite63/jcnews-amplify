// Hand-built SVG/CSS pieces of the Volume page: sparkline, ratio-by-time heatmap, spike feed (sections 2.3, 2.10).
import { useState } from 'react'
import { CLOSE_MIN, etParts, etToUtcMs, OPEN_MIN } from '../../amplify/functions/volume-ingest/volumeCore'
import { isNewArticle } from '../newArticle'
import { timeTicks } from '../watchlistViz'
import { fmtTimeET, Segmented } from '../WatchlistTimeline'
import {
  fmtMinEt, fmtRatio, HEAT_BUCKETS, ratioBuckets, sparkGeometry, spikeLabel, SPIKE_FEED, tierOf, TIER_NAME,
  type CurvePoint, type VolRow, type VolumeAlert,
} from './volumeModel'
import type { OverlayPoint } from './volumeOverlay'

/** A benchmark overlay line on the cumulative chart (Volume page detail). */
export interface SparkOverlay { id: 'sector' | 'spy' | 'qqq'; points: OverlayPoint[]; title: string }
export interface SparkLegendItem { id: 'sector' | 'spy' | 'qqq'; label: string; muted?: boolean }

const W = 320
const H = 120

/**
 * A story flag on the sparkline (Watchlist Heatmap III): minute ET, level, the title (one "High 10:12 AM: headline" line
 * per story) and a short label for the curve's aria-label ("High 10:12 AM").
 */
export interface SparkFlag { m: number; level: 'High' | 'Medium'; title: string; label: string }
/** Optional news layer: flags, and a shaded band from the lead headline's minute to the curve's last point. */
export interface SparkNews { flags: SparkFlag[]; bandFrom: number | null }

/**
 * Cumulative volume today vs the normal (20-day) curve on a fixed 09:30-16:00 axis, with spike diamonds. `news`
 * (Watchlist Heatmap III only) adds story flags and a band; absent, the markup is exactly as before.
 */
export function VolumeSparkline({ points, spikes, sessionDate, ticker, news, startMin = null, overlays, overlayLegend }: {
  points: CurvePoint[]; spikes: VolumeAlert[]; sessionDate: string | null; ticker: string; news?: SparkNews
  /** Volume page detail: the row's effective start time (minute ET) when it is after the open. Draws a vertical
   *  start line with its time, and dims the part of the day before it. null / open: no marker. */
  startMin?: number | null
  /** Volume page detail only: benchmark overlays already scaled to this stock's normal volume. Absent: markup as before. */
  overlays?: SparkOverlay[]
  /** Volume page detail only: extra legend entries (active overlays, or a muted note when one is unavailable). */
  overlayLegend?: SparkLegendItem[]
}) {
  if (points.length < 2) return <p className="viz-sub">Not enough data yet for a volume curve.</p>
  const drawn = (overlays ?? []).filter(o => o.points.length >= 2)
  const g = sparkGeometry(points, spikes, W, H, 4, drawn.flatMap(o => o.points.map(p => p.v)))
  const ticks = sessionDate ? timeTicks(etToUtcMs(sessionDate, OPEN_MIN), etToUtcMs(sessionDate, CLOSE_MIN), 5) : []
  const newsText = news && news.flags.length ? ` News: ${news.flags.map(f => f.label).join('; ')}.` : ''
  const start = startMin !== null && startMin > OPEN_MIN && startMin < CLOSE_MIN ? startMin : null
  const startX = start !== null ? g.xOf(start) : 0
  const startText = start !== null ? fmtMinEt(start) : ''
  // Label to the right of the line, or to its left when the start is late in the day.
  const labelRight = startX < W * 0.75
  return (
    <figure className="vol-spark">
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`${ticker}: cumulative volume today against normal. ${spikes.length} spike${spikes.length === 1 ? '' : 's'} today.${start !== null ? ` Start time ${startText} ET marked.` : ''}${newsText}`}>
        {start !== null && (
          <g className="vol-spark-start">
            <rect className="vol-spark-pre" x={0} y={0} width={startX.toFixed(1)} height={H} />
            <line x1={startX.toFixed(1)} x2={startX.toFixed(1)} y1={0} y2={H} />
            <text x={(labelRight ? startX + 4 : startX - 4).toFixed(1)} y={11} textAnchor={labelRight ? 'start' : 'end'}>{startText}</text>
            <title>{`Start time ${startText} ET`}</title>
          </g>
        )}
        {news && news.bandFrom !== null && (
          <rect className="vol-spark-band" x={g.xOf(news.bandFrom).toFixed(1)} y={0}
            width={Math.max(0, g.xOf(points[points.length - 1].m) - g.xOf(news.bandFrom)).toFixed(1)} height={H} />
        )}
        {g.above.map((pts, i) => <polygon key={i} className="vol-spark-above" points={pts} />)}
        <polyline className="vol-spark-base" points={g.base} />
        {drawn.map(o => (
          <polyline key={o.id} className={`vol-spark-ovl vol-spark-ovl--${o.id}`} points={o.points.map(p => g.pt(p.m, p.v)).join(' ')}>
            <title>{o.title}</title>
          </polyline>
        ))}
        <polyline className="vol-spark-today" points={g.today} />
        {g.markers.map(m => (
          <g key={m.spike.alertId} transform={`translate(${m.x.toFixed(1)} ${m.y.toFixed(1)})`}>
            <rect className={`vol-spark-spike${m.spike.strict10 ? ' strict' : ''}`} x={-4} y={-4} width={8} height={8} transform="rotate(45)" />
            <title>{spikeLabel(m.spike)}</title>
          </g>
        ))}
        {news?.flags.map(f => {
          const x = g.xOf(f.m).toFixed(1)
          return (
            <g key={`${f.m}-${f.level}`} className={`vol-spark-flag ${f.level}`}>
              <title>{f.title}</title>
              <line x1={x} x2={x} y1={H} y2={2} />
              <path d={`M${x} 2 l7 3 l-7 3 z`} />
            </g>
          )
        })}
      </svg>
      <div className="vol-spark-axis" aria-hidden="true">
        {ticks.map(t => <span key={t} style={{ left: `${(g.xOf(etParts(t).minute) / W) * 100}%` }}>{fmtTimeET(t)}</span>)}
      </div>
      <figcaption className="vol-spark-legend">
        <span><i className="vol-key today" />today</span>
        <span><i className="vol-key base" />normal (20d)</span>
        <span><i className="vol-key above" />above normal</span>
        <span><i className="vol-diamond" />5-min spike</span>
        {news && <span><i className="vol-key flag" />news (flag = headline time)</span>}
        {overlayLegend?.map(l => (
          <span key={l.id} className={l.muted ? 'vol-ovl-na' : undefined}>
            {!l.muted && <i className={`vol-key ovl ovl-${l.id}`} />}{l.label}
          </span>
        ))}
      </figcaption>
    </figure>
  )
}

/** Rows = tickers, columns = 15-minute buckets from 09:45, cell = ratio at the bucket end (tier colors). */
export function VolumeHeatmap({ rows, curves, displayTicker, onSelect }: {
  rows: VolRow[]; curves: Map<string, CurvePoint[]>; displayTicker: (t: string) => string; onSelect: (t: string) => void
}) {
  if (!rows.length) return <p className="viz-empty">No rows to show.</p>
  const label = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
  return (
    <div className="vol-heat" role="group" aria-label="Ratio by time of day">
      <div className="vol-heat-row vol-heat-head" aria-hidden="true">
        <span />
        {HEAT_BUCKETS.map((b, i) => <span key={b}>{i % 4 === 0 ? label(b) : ''}</span>)}
      </div>
      {rows.map(r => {
        const cells = ratioBuckets(curves.get(r.ticker) ?? [])
        return (
          <div key={r.ticker} className="vol-heat-row">
            <button className="vol-heat-tk" onClick={() => onSelect(r.ticker)}>{displayTicker(r.ticker)}</button>
            {cells.map((v, i) => (
              <span key={HEAT_BUCKETS[i]} className={`vol-heat-cell${v === null ? ' empty' : ` vol-bg${tierOf(v)}`}`}
                title={v === null ? undefined : `${displayTicker(r.ticker)} ${label(HEAT_BUCKETS[i] + 15)} ET: ${fmtRatio(v)} (${TIER_NAME[tierOf(v)]})`} />
            ))}
          </div>
        )
      })}
    </div>
  )
}

type SpikeScope = 'all' | 'watch' | 'market'

/** Newest first, one line per spike; click selects the ticker. Spikes do not change any count. */
export function SpikeFeed({ spikes, watch, nowMs, displayTicker, onSelect }: {
  spikes: VolumeAlert[]; watch: Set<string>; nowMs: number; displayTicker: (t: string) => string; onSelect: (t: string) => void
}) {
  const [scope, setScope] = useState<SpikeScope>('all')
  const shown = spikes
    .filter(s => scope === 'all' || (scope === 'watch') === watch.has(s.ticker))
    .slice(0, SPIKE_FEED)
  return (
    <div className="vol-spikes">
      <Segmented label="Show" options={[['all', 'All'], ['watch', 'Watchlist'], ['market', 'Market']]} value={scope} onChange={setScope} />
      {shown.length === 0 ? <p className="viz-empty">No 5-minute spikes yet today.</p> : (
        <ul className="vol-spike-list">
          {shown.map(s => {
            const up = (s.ret5ExcessPct ?? 0) >= 0
            const isNew = isNewArticle(s.detectedAt, nowMs)
            return (
              <li key={s.alertId}>
                <button className={`vol-spike-line${isNew ? ' new' : ''}`} onClick={() => onSelect(s.ticker)} aria-label={`${displayTicker(s.ticker)}: ${spikeLabel(s)}`}>
                  <span className="vol-spike-time">{fmtTimeET(Date.parse(s.detectedAt))}</span>
                  <i className={`vol-diamond${s.strict10 ? ' strict' : ''}`} aria-hidden="true" />
                  <b>{displayTicker(s.ticker)}</b>
                  {watch.has(s.ticker) && <span className="vol-star" title="On your watchlist">★</span>}
                  <span>{s.volMult === null ? '–' : `${s.volMult.toFixed(1)}x vol`}</span>
                  <span className={up ? 'vol-up' : 'vol-down'}>{up ? '▲' : '▼'} {s.ret5ExcessPct === null ? '–' : `${Math.abs(s.ret5ExcessPct).toFixed(1)}%`} vs SPY</span>
                  <span>{s.price === null ? '' : `$${s.price.toFixed(2)}`}</span>
                  {s.strict10 && <span className="vol-tag">10x</span>}
                  {s.optFlag && <span className="vol-tag">options</span>}
                  <span className={s.newsPrior120m ? 'vol-news' : 'vol-nonews'}>{s.newsPrior120m ? 'News' : 'Unexplained spike'}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
