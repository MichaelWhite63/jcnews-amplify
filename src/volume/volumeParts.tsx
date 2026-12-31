// Hand-built SVG/CSS pieces of the Volume page: sparkline, ratio-by-time heatmap, spike feed (sections 2.3, 2.10).
import type { CSSProperties } from 'react'
import type { BlockTrade } from '../../amplify/functions/volume-ingest/blockTrades'
import type { NewsArticle } from '../djStory'
import { BlockMark } from './timeline/BlockX'
import { blockMs, laneKey, xSize } from './timeline/blockModel'
import { VolumeMarkTip } from './timeline/MarkDetails'
import { blockDetailLabel, blockMinute, blocksBySlice, sliceOffsetPct } from './volumeBlocks'
import './timeline/timelineBlocks.css'
import { CLOSE_MIN, etParts, etToUtcMs, OPEN_MIN } from '../../amplify/functions/volume-ingest/volumeCore'
import { isNewArticle } from '../newArticle'
import { timeTicks } from '../watchlistViz'
import { fmtTimeET } from '../WatchlistTimeline'
import {
  cumAt, fmtMinEt, fmtRatio, heatBucketLabel, heatBucketLabelShort, heatCellClass, HEAT_COMPACT_AFTER, HEAT_STEP, latestCurveMin, ratioBuckets, visibleHeatBuckets, sparkGeometry, SPARK_PAD_TOP, spikeLabel, SPIKE_FEED, tierOf, TIER_NAME,
  type CurvePoint, type VolRow, type VolumeAlert,
} from './volumeModel'
import type { OverlayPoint } from './volumeOverlay'
import { TREND_ARROW, type VolumeTrend } from './volumeTrend'
import { canSplitChart, curveAt, leftOverlayPoints, splitCurveAtStart } from './volumeSplit'

/** A benchmark overlay line on the cumulative chart (Volume page detail). */
export interface SparkOverlay { id: 'sector' | 'spy' | 'qqq'; points: OverlayPoint[]; title: string }
/** A right-section overlay on the split detail chart (period ratio since the start x normal since the start). */
export interface SplitOverlay { id: 'sector' | 'spy' | 'qqq'; points: OverlayPoint[]; title: string }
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
 * Split detail chart (Volume page only): left of the start line, volume traded before the start (dimmed); right of it,
 * volume traded after the start, both curves restarting at 0. One shared Y scale.
 */
function SplitSpark({ points, spikes, sessionDate, ticker, start, overlays, overlayLegend, splitOverlays, blocks, blockTicker, blockFeed }: {
  points: CurvePoint[]; spikes: VolumeAlert[]; sessionDate: string | null; ticker: string; start: number
  overlays?: SparkOverlay[]; overlayLegend?: SparkLegendItem[]; splitOverlays?: SplitOverlay[]
  blocks?: readonly BlockTrade[]; blockTicker?: string; blockFeed?: NewsArticle[]
}) {
  const split = splitCurveAtStart(points, start)!
  const drawn = (overlays ?? []).filter(o => o.points.length >= 2)
  const leftOvl = drawn.map(o => ({ ...o, points: leftOverlayPoints(o.points, start) })).filter(o => o.points.length >= 2)
  const rightOvl = (splitOverlays ?? []).filter(o => o.points.length >= 2)
  const vals = [
    ...split.left.flatMap(p => [p.cum, p.base]), ...split.right.flatMap(p => [p.cum, p.base]),
    ...leftOvl.flatMap(o => o.points.map(p => p.v)), ...rightOvl.flatMap(o => o.points.map(p => p.v)),
  ]
  const maxY = Math.max(1, ...vals.filter(v => Number.isFinite(v)))
  const pad = 4
  const xOf = (m: number) => pad + ((Math.min(CLOSE_MIN, Math.max(OPEN_MIN, m)) - OPEN_MIN) / (CLOSE_MIN - OPEN_MIN)) * (W - 2 * pad)
  const yOf = (v: number) => H - pad - (Math.max(0, v) / maxY) * (H - pad - SPARK_PAD_TOP)
  const pt = (m: number, v: number) => `${xOf(m).toFixed(1)},${yOf(v).toFixed(1)}`
  const line = (ps: CurvePoint[], k: 'cum' | 'base') => ps.map(p => pt(p.m, p[k])).join(' ')
  const ovl = (ps: OverlayPoint[]) => ps.map(p => pt(p.m, p.v)).join(' ')
  const aboveOf = (ps: CurvePoint[]) => {
    const out: string[] = []
    let run: CurvePoint[] = []
    const close = () => {
      if (run.length > 1) out.push([...run.map(p => pt(p.m, p.cum)), ...run.slice().reverse().map(p => pt(p.m, p.base))].join(' '))
      run = []
    }
    for (const p of ps) { if (p.cum > p.base) run.push(p); else close() }
    close()
    return out
  }
  const interp = (ps: CurvePoint[], m: number) => curveAt(ps, m)?.cum ?? 0
  const markers = spikes.filter(s => s.minuteEt !== null).map(s => {
    const m = s.minuteEt!
    const left = m < start
    const y = left ? interp(split.left, Math.max(m, split.left[0].m)) : interp(split.right, m)
    return { x: xOf(m), y: yOf(y), spike: s, side: left ? 'left' : 'right' }
  })
  const ticks = sessionDate ? timeTicks(etToUtcMs(sessionDate, OPEN_MIN), etToUtcMs(sessionDate, CLOSE_MIN), 5) : []
  const startX = xOf(start)
  const startText = fmtMinEt(start)
  const y0 = yOf(0)
  const leftW = startX - pad
  const rightW = W - pad - startX
  const labelRight = startX < W * 0.75
  // Section captions: full text when the section is wide enough, otherwise a shorter one (SVG units, ~3.4 per char).
  const beforeText = leftW >= 62 ? `BEFORE ${startText.toUpperCase()}` : leftW >= 30 ? 'BEFORE' : ''
  const afterText = rightW >= 150 ? 'RESTARTS AT 0 · VOLUME AFTER START TIME' : rightW >= 62 ? 'RESTARTS AT 0' : ''
  const timeX = labelRight ? startX + 4 : startX - 4
  const timeAnchor = labelRight ? 'start' : 'end'
  const afterX = labelRight ? startX + 8 + startText.length * 6.2 : W - pad - 2
  const callout = rightW >= 50 && split.right.length >= 2
  return (
    <figure className="vol-spark vol-spark--split">
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`${ticker}: cumulative volume against normal, split at the start time. Before ${startText} ET: volume traded before the start. From ${startText} ET: volume traded after the start, restarting at 0. ${spikes.length} spike${spikes.length === 1 ? '' : 's'}.`}>
        <rect className="vol-spark-split-bg" x={0} y={0} width={startX.toFixed(1)} height={H} />
        <line className="vol-spark-zero" x1={0} x2={W} y1={y0.toFixed(1)} y2={y0.toFixed(1)} />
        <g className="vol-spark-start">
          <line x1={startX.toFixed(1)} x2={startX.toFixed(1)} y1={0} y2={H} />
          <text x={timeX.toFixed(1)} y={11} textAnchor={timeAnchor}>{startText}</text>
          <title>{`Start time ${startText} ET`}</title>
        </g>
        <g className="vol-spark-split-labels" aria-hidden="true">
          {beforeText && <text className="before" x={Math.max(2, startX - 4).toFixed(1)} y={9} textAnchor="end">{beforeText}</text>}
          {beforeText && leftW >= 62 && <text className="before sub" x={Math.max(2, startX - 4).toFixed(1)} y={17} textAnchor="end">Starts at 0</text>}
          {afterText && <text className="after" x={afterX.toFixed(1)} y={9} textAnchor={labelRight ? 'start' : 'end'}>{afterText}</text>}
        </g>
        <g className="vol-spark-sec vol-spark-sec--left" data-section="before">
          {aboveOf(split.left).map((pts, i) => <polygon key={i} className="vol-spark-above" points={pts} />)}
          <polyline className="vol-spark-base" points={line(split.left, 'base')} />
          {leftOvl.map(o => (
            <polyline key={o.id} className={`vol-spark-ovl vol-spark-ovl--${o.id}`} points={ovl(o.points)}>
              <title>{o.title}</title>
            </polyline>
          ))}
          <polyline className="vol-spark-today" points={line(split.left, 'cum')} />
        </g>
        <g className="vol-spark-sec vol-spark-sec--right" data-section="after">
          {aboveOf(split.right).map((pts, i) => <polygon key={i} className="vol-spark-above" points={pts} />)}
          <polyline className="vol-spark-base" points={line(split.right, 'base')} />
          {rightOvl.map(o => (
            <polyline key={o.id} className={`vol-spark-ovl vol-spark-ovl--${o.id}`} points={ovl(o.points)}>
              <title>{o.title}</title>
            </polyline>
          ))}
          <polyline className="vol-spark-today" points={line(split.right, 'cum')} />
          <circle className="vol-spark-restart-dot" cx={startX.toFixed(1)} cy={y0.toFixed(1)} r={2.2} />
        </g>
        {markers.map(m => (
          <g key={m.spike.alertId} className={`vol-spark-marker vol-spark-marker--${m.side}`} transform={`translate(${m.x.toFixed(1)} ${m.y.toFixed(1)})`}>
            <rect className={`vol-spark-spike${m.spike.strict10 ? ' strict' : ''}`} x={-4} y={-4} width={8} height={8} transform="rotate(45)" />
            <title>{spikeLabel(m.spike)}</title>
          </g>
        ))}
        <SparkBlocks marks={[...(blocks ?? [])].sort(byTime).flatMap(b => {
          const m = blockMinute(b)
          if (m < OPEN_MIN || m > CLOSE_MIN) return []
          const y = m < start ? interp(split.left, Math.max(m, split.left[0]?.m ?? m)) : interp(split.right, m)
          return [{ b, x: xOf(m), y: yOf(y), label: blockDetailLabel(b, blockTicker ?? ticker) }]
        })} peers={blocks ?? []} ticker={blockTicker ?? ticker} feed={blockFeed ?? []} />
        {leftW >= 16 && <text className="vol-spark-zero-label" x={2} y={(y0 - 2.5).toFixed(1)}>0</text>}
        {callout && (
          <g className="vol-spark-callout" aria-hidden="true">
            <line x1={(startX + 2).toFixed(1)} y1={(y0 - 2).toFixed(1)} x2={(startX + 9).toFixed(1)} y2={(y0 - 15).toFixed(1)} />
            <text x={(startX + 10).toFixed(1)} y={(y0 - 16).toFixed(1)}>restarts at 0</text>
          </g>
        )}
      </svg>
      <div className="vol-spark-axis" aria-hidden="true">
        {ticks.map(t => <span key={t} style={{ left: `${(xOf(etParts(t).minute) / W) * 100}%` }}>{fmtTimeET(t)}</span>)}
      </div>
      <figcaption className="vol-spark-legend">
        <span><i className="vol-key today" />today</span>
        <span><i className="vol-key base" />normal (20d)</span>
        <span><i className="vol-key above" />above normal</span>
        <span><i className="vol-diamond" />5-min spike</span>
        {overlayLegend?.map(l => (
          <span key={l.id} className={l.muted ? 'vol-ovl-na' : undefined}>
            {!l.muted && <i className={`vol-key ovl ovl-${l.id}`} />}{l.label}
          </span>
        ))}
      </figcaption>
    </figure>
  )
}

/**
 * Cumulative volume today vs the normal (20-day) curve on a fixed 09:30-16:00 axis, with spike diamonds. `news`
 * (Watchlist Heatmap III only) adds story flags and a band; absent, the markup is exactly as before. `split` (Volume
 * page detail only) splits the chart at a start after the open into before-start and after-start (restarting at 0).
 */
const byTime = (a: BlockTrade, b: BlockTrade) => blockMs(a) - blockMs(b) || (a.tradeId < b.tradeId ? -1 : a.tradeId > b.tradeId ? 1 : 0)

/** Marks for blocks printed between 09:30 and 16:00 ET, on the cumulative curve at the print minute. */
function sparkBlockMarks(blocks: readonly BlockTrade[] | undefined, ticker: string, points: CurvePoint[], xOf: (m: number) => number, yOf: (v: number) => number) {
  // Oldest first, so newer prints are drawn after (on top of) older ones.
  return [...(blocks ?? [])].sort(byTime).flatMap(b => {
    const m = blockMinute(b)
    if (m < OPEN_MIN || m > CLOSE_MIN) return []
    return [{ b, x: xOf(m), y: yOf(cumAt(points, m) ?? 0), label: blockDetailLabel(b, ticker) }]
  })
}

/** Block trade marks on the detail chart: nested <svg> centred on (x, y), with the Timeline hover card. */
function SparkBlocks({ marks, peers, ticker, feed }: {
  marks: { b: BlockTrade; x: number; y: number; label: string }[]
  peers: readonly BlockTrade[]; ticker: string; feed: NewsArticle[]
}) {
  return <>
    {marks.map(({ b, x, y, label }) => {
      const size = xSize(b.size)
      return (
        <VolumeMarkTip key={b.tradeId} block={b} ticker={ticker} peers={peers} feed={feed} label={label}
          className="vol-spark-block" svg={{ x, y, size }}>
          <BlockMark block={b} size={size} contrast />
        </VolumeMarkTip>
      )
    })}
  </>
}

export function VolumeSparkline({ points, spikes, sessionDate, ticker, news, startMin = null, overlays, overlayLegend, split = false, splitOverlays, blocks, blockTicker, blockFeed }: {
  points: CurvePoint[]; spikes: VolumeAlert[]; sessionDate: string | null; ticker: string; news?: SparkNews
  /** Volume page detail: the row's effective start time (minute ET) when it is after the open. Draws a vertical
   *  start line with its time, and dims the part of the day before it. null / open: no marker. */
  startMin?: number | null
  /** Volume page detail only: benchmark overlays already scaled to this stock's normal volume. Absent: markup as before. */
  overlays?: SparkOverlay[]
  /** Volume page detail only: extra legend entries (active overlays, or a muted note when one is unavailable). */
  overlayLegend?: SparkLegendItem[]
  /** Volume page detail only: split at the start time (see SplitSpark). Absent / false: markup as before. */
  split?: boolean
  /** Volume page detail only, with split: right-section overlays (period ratio x normal since the start). */
  splitOverlays?: SplitOverlay[]
  /** Block trades of this ticker (already filtered by the Blocks threshold), plotted at their print time. */
  blocks?: readonly BlockTrade[]
  blockTicker?: string
  /** Headlines used for the hover card's Timing row, same as the Watchlist Timeline. */
  blockFeed?: NewsArticle[]
}) {
  if (points.length < 2) return <p className="viz-sub">Not enough data yet for a volume curve.</p>
  const start0 = startMin !== null && startMin > OPEN_MIN && startMin < CLOSE_MIN ? startMin : null
  if (split && start0 !== null && canSplitChart(points, start0)) {
    return <SplitSpark points={points} spikes={spikes} sessionDate={sessionDate} ticker={ticker} start={start0}
      overlays={overlays} overlayLegend={overlayLegend} splitOverlays={splitOverlays} blocks={blocks} blockTicker={blockTicker} blockFeed={blockFeed} />
  }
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
        <SparkBlocks marks={sparkBlockMarks(blocks, blockTicker ?? ticker, points, m => g.xOf(m), v => g.yOf(v))}
          peers={blocks ?? []} ticker={blockTicker ?? ticker} feed={blockFeed ?? []} />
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

/** What the top rows show in their NEWS column for a row (same badges, same order). */
export interface HeatNews {
  thin: boolean; solid: boolean; solidTitle?: string; news: boolean; headline?: string
  /** Lead High / Medium story from today's ET session: shown as a High or Med badge on any row. */
  level?: 'High' | 'Medium' | null
  levelTitle?: string
}

/** NEWS column badges, shared by Ratio by time of day and the Volume bars rows: thin, then High / Med for today's
 *  session story, else the earlier News badge (recent-story signal or the detector's news flag). */
export function NewsBadges({ thin, level, levelTitle, solid, solidTitle, news }: Omit<HeatNews, 'headline'>) {
  return (
    <>
      {thin && <span className="vol-tag">thin</span>}
      {level ? <span className={'vol-lvl ' + (level === 'High' ? 'vol-lvl-high' : 'vol-lvl-med')} title={levelTitle}>{level === 'High' ? 'High' : 'Med'}</span>
        : solid ? <span className="vol-signal solid" title={solidTitle}>News</span>
        : news ? <span className="vol-news">News</span> : null}
    </>
  )
}

/** Rows = tickers, columns = 15-minute slices from 09:30, cell = standalone ratio of volume traded in that slice.
 *  Columns: TICKER, RATIO and CHG (same values, format and colors as the rows at the top of the page), the slices up to
 *  30 minutes after the current bucket (visibleHeatBuckets), then NEWS on the right (same badges as the top rows).
 *  Spike cells (>= 1.2x) are green / red by the stock's day change (CHG), lighter for smaller spikes, darker for larger. */
export function VolumeHeatmap({ rows, curves, displayTicker, onSelect, selected, pctOf, trendOf, newsOf, blocksByKey, blocksWatch, blockFeed }: {
  /** Block trades (watchlist tickers only) by laneKey, oldest first: a slice with blocks gets an X for its largest print. */
  blocksByKey?: ReadonlyMap<string, BlockTrade[]>
  /** Watchlist tickers (laneKey): only these rows get block marks. */
  blocksWatch?: ReadonlySet<string>
  rows: VolRow[]; curves: Map<string, CurvePoint[]>; displayTicker: (t: string) => string; onSelect: (t: string) => void
  /** Ticker shown in the detail panel: its row gets the same selected highlight as the bullet-bar rows. */
  selected?: string | null
  /** Day price change for the CHG column and the cell colors (VolumePage: dayChangeNow). Absent: CHG shows an em dash. */
  pctOf?: (ticker: string) => number | null
  /** Recent volume pace trend, the arrow after RATIO as in the top rows. */
  trendOf?: (r: VolRow) => VolumeTrend | null
  /** NEWS column content, as the top rows. Absent: the NEWS column stays empty. */
  newsOf?: (r: VolRow) => HeatNews
  /** Headlines for the block hover card Timing row. */
  blockFeed?: NewsArticle[]
}) {
  if (!rows.length) return <p className="viz-empty">Nothing with abnormal volume right now.</p>
  const label = heatBucketLabel
  const buckets = visibleHeatBuckets(latestCurveMin(curves, rows.map(r => r.ticker)))
  const cols = { ['--heat-cols' as string]: String(buckets.length) } as CSSProperties
  return (
    <div className={'vol-heat' + (buckets.length > HEAT_COMPACT_AFTER ? ' vol-heat-compact' : '')} role="group" aria-label="Ratio by time of day" style={cols}>
      <div className="vol-heat-row vol-heat-head" aria-hidden="true">
        <span>Ticker</span>
        <span>Ratio</span>
        <span className="vol-heat-chg">Chg</span>
        {buckets.map(b => (
          <span key={b} className="vol-heat-lbl" title={label(b)}>
            <span className="vol-heat-lbl-full">{label(b)}</span>
            <span className="vol-heat-lbl-short">{heatBucketLabelShort(b)}</span>
          </span>
        ))}
        <span className="vol-heat-news">News</span>
      </div>
      {rows.map(r => {
        const cells = ratioBuckets(curves.get(r.ticker) ?? [], buckets)
        const pct = pctOf ? pctOf(r.ticker) : null
        const trend = trendOf ? trendOf(r) : null
        const n = newsOf ? newsOf(r) : null
        const chgKnown = pct !== null && Number.isFinite(pct)
        const chgText = chgKnown ? (pct! >= 0 ? '+' : '') + pct!.toFixed(1) + '%' : '\u2014'
        return (
          <div key={r.ticker} className={'vol-heat-row vol-heat-pick' + (selected === r.ticker ? ' sel' : '')}
            role="button" tabIndex={0} aria-pressed={selected === r.ticker}
            aria-label={'Show details for ' + displayTicker(r.ticker)}
            onClick={() => onSelect(r.ticker)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r.ticker) } }}>
            <span className="vol-heat-tk">{displayTicker(r.ticker)}</span>
            <span className={'vol-heat-ratio vol-ratio vol-t' + (r.flagged ? r.tier : 0)}>
              {r.ratio === null ? '—' : fmtRatio(r.ratio)}
              {trend?.trend && (
                <span className={'vol-trend trend-' + trend.trend} title={trend.text} aria-label={trend.text}>
                  <span aria-hidden="true">{TREND_ARROW[trend.trend]}</span>
                </span>
              )}
            </span>
            <span className={'vol-heat-chg vol-chg ' + (chgKnown ? (pct! >= 0 ? 'vol-up' : 'vol-down') : 'vol-chg--none')}
              aria-label={chgKnown ? 'Price change ' + chgText : 'Price change not available'}>{chgText}</span>
            {cells.map((v, i) => {
              const base = v === null ? undefined : displayTicker(r.ticker) + ' ' + label(buckets[i]) + '\u2013' + label(buckets[i] + HEAT_STEP) + ' ET: ' + fmtRatio(v) + ' (' + TIER_NAME[tierOf(v)] + ')'
              const k = laneKey(r.ticker)
              const mine = blocksByKey && (!blocksWatch || blocksWatch.has(k)) ? blocksByKey.get(k) : undefined
              const inSlice = mine ? blocksBySlice(mine, buckets).get(buckets[i]) : undefined
              if (!inSlice || !inSlice.length) return <span key={buckets[i]} className={'vol-heat-cell ' + heatCellClass(v, pct)} title={base} />
              // Every print in the slice, oldest first, each placed at its own time within the 15 minutes.
              return (
                <span key={buckets[i]} className={'vol-heat-cell vol-heat-block ' + heatCellClass(v, pct)} title={base}>
                  {inSlice.map(b => (
                    <VolumeMarkTip key={b.tradeId} block={b} ticker={displayTicker(r.ticker)} peers={mine ?? inSlice}
                      feed={blockFeed ?? []} label={blockDetailLabel(b, displayTicker(r.ticker))}
                      className="vol-heat-x" style={{ left: sliceOffsetPct(b, buckets[i]) + '%' }}
                      onSelect={() => onSelect(r.ticker)}>
                      <BlockMark block={b} contrast />
                    </VolumeMarkTip>
                  ))}
                </span>
              )
            })}
            <span className="vol-heat-news vol-newscol" title={n?.headline}>
              {n && <NewsBadges thin={n.thin} level={n.level} levelTitle={n.levelTitle} solid={n.solid} solidTitle={n.solidTitle} news={n.news} />}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Newest first, one line per spike; click selects the ticker. Spikes do not change any count.
 * No controls of its own: the page passes the spikes already filtered by the top SCOPE, NEWS and FIND controls.
 * totalToday: spikes today before that filtering, so an empty list can say whether the filters hid them.
 */
export function SpikeFeed({ spikes, totalToday = spikes.length, watch, nowMs, displayTicker, onSelect }: {
  spikes: VolumeAlert[]; totalToday?: number; watch: Set<string>; nowMs: number; displayTicker: (t: string) => string; onSelect: (t: string) => void
}) {
  const shown = spikes.slice(0, SPIKE_FEED)
  return (
    <div className="vol-spikes">
      {shown.length === 0 ? <p className="viz-empty">{totalToday > 0 ? 'No 5-minute spikes match the current filters.' : 'No 5-minute spikes yet today.'}</p> : (
        <ul className="vol-spike-list">
          {shown.map(s => {
            const up = (s.ret5ExcessPct ?? 0) >= 0
            const isNew = isNewArticle(s.detectedAt, nowMs)
            return (
              <li key={s.alertId}>
                <button className={`vol-spike-line${isNew ? ' new' : ''}`} onClick={() => onSelect(s.ticker)} aria-label={`${displayTicker(s.ticker)}: ${spikeLabel(s)}`}>
                  <span className="vol-spike-time">{fmtTimeET(Date.parse(s.detectedAt))}</span>
                  <i className={`vol-diamond${s.strict10 ? ' strict' : ''}`} aria-hidden="true" />
                  <span className="vol-spike-ticker"><b>{displayTicker(s.ticker)}</b>{watch.has(s.ticker) && <span className="vol-star" title="On your watchlist">★</span>}</span>
                  <span className="vol-spike-mult">{s.volMult === null ? '–' : `${s.volMult.toFixed(1)}x vol`}</span>
                  <span className={`vol-spike-move ${up ? 'vol-up' : 'vol-down'}`}>{up ? '▲' : '▼'} {s.ret5ExcessPct === null ? '–' : `${Math.abs(s.ret5ExcessPct).toFixed(1)}%`} vs SPY</span>
                  <span className="vol-spike-price">{s.price === null ? '' : `$${s.price.toFixed(2)}`}</span>
                  {/* News / Unexplained spike first, so it starts at the same x on every row; optional 10x / options follow. */}
                  <span className="vol-spike-tags">
                    <span className={s.newsPrior120m ? 'vol-news' : 'vol-nonews'}>{s.newsPrior120m ? 'News' : 'Unexplained spike'}</span>
                    {s.strict10 && <span className="vol-tag">10x</span>}
                    {s.optFlag && <span className="vol-tag">options</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
