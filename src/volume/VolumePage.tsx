import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { NewsArticle } from '../djStory'
import { isNewArticle } from '../newArticle'
import { levelOf, shownMs } from '../watchlistViz'
import { fmtTimeET, Segmented } from '../WatchlistTimeline'
import type { VolumeFeed } from './useVolumeFeed'
import { useSavedSetting } from './useSavedSetting'
import {
  barFillClass, barFraction, BAR_CAP, buildRow, effectiveSinceMin, fmtMinEt, latestDataMin, normTicker, fmtClockEt, fmtRatio, fmtVol, MARKET_KEEP, MARKET_PAGE,
  filterSpikes, loadTickerSince, RESORT_MS, resolveTickerSince, saveTickerSince, selectHeatmapRows, selectRows, SINCE_CHOICES, sinceChoiceText, sinceLabel,
  spikeLabel, spikesByTicker, stableOrder, TIER_NAME, volumeSinceBadge, withTickerSince,
  type FeedState, type NewsFilter, type Phase, type RowQuery, type Scope, type SortKey, type TickerSinceMap,
  type VolRow, type VolumeSince,
} from './volumeModel'
import { NewsBadges, SpikeFeed, VolumeHeatmap, VolumeSparkline, type SparkLegendItem, type SparkOverlay, type SplitOverlay } from './volumeParts'
import { periodRatioCurve, rightOverlayPoints, sectorPeerPeriodMedianCurve, splitCurveAtStart } from './volumeSplit'
import {
  benchmarkRatioCurve, isBenchmarkTicker, loadOverlayToggles, loadSectors, MIN_SECTOR_PEERS, saveOverlayToggles, scaleOverlayToStockNormal,
  sectorOfTicker, sectorMapSnapshot, sectorPeerMedianCurve, type FetchSecurityMeta, type OverlayKey, type OverlayToggles,
} from './volumeOverlay'
import { devSourceWarning } from './volumeSource'
import { recentStories, sessionStories, volSinceHeadline } from './heatmap3/newsVolume'
import { fmtSessionDay, isPrevSession } from './heatmap3/preMarket'
import { dayChangeNow, preMarketPriceFor, preMarketRunning } from './preMarketPrice'
import { TREND_ARROW, TREND_NAME, trendMinute, volumeTrend, type VolumeTrend } from './volumeTrend'
import '../watchlistViz.css'
import './volume.css'
import type { BlockTrade } from '../../amplify/functions/volume-ingest/blockTrades'
import { BlockLegend, BlockMark } from './timeline/BlockX'
import { DEFAULT_MIN_BLOCK, laneKey, MIN_BLOCKS, poolWord, priceText, sharesText, sideWord, type MinBlock } from './timeline/blockModel'
import { BLOCKS_FROM_MIN, blockDetailLabel, blocksByTicker, tickerBlocks, volumePageBlocks } from './volumeBlocks'
import { etParts } from '../../amplify/functions/volume-ingest/volumeCore'

export interface VolumePageProps {
  feed: VolumeFeed
  nowMs: number
  displayTicker: (t: string) => string
  /** Session watchlist news (High/Medium stories are listed in the detail pane). */
  interestFeed: NewsArticle[]
  renderStory: (a: NewsArticle) => ReactNode
  /** Fallback after a reload (interestFeed is empty): getTickerNews for the selected ticker. */
  loadTickerNews: (ticker: string) => Promise<NewsArticle[]>
  /** "Open news for X": same path as the Search button. */
  onOpenNews: (ticker: string) => void
  /** Ticker to select when the page opens from a chip. */
  focusTicker: string | null
  /** Changes when the same focusTicker is requested again (single-tab handoff), so it is re-selected. */
  focusSeq?: number
  onFocusHandled: () => void
  /** getSecurityMeta (same helper Sector Map uses): ticker -> sector for the detail chart's sector overlay. */
  fetchSecurityMeta?: FetchSecurityMeta
  /** Today's block trades of the watchlist (App: useBlockTrades(interestTickers)); null while there is no block data. */
  blocks?: BlockTrade[] | null
}

const SCOPES: [Scope, string][] = [['watchlist', 'Watchlist'], ['market', 'Market']]
const NEWS: [NewsFilter, string][] = [['any', 'Any'], ['with', 'With news'], ['without', 'No news']]
const SORTS: [SortKey, string][] = [['ratio', 'Ratio'], ['crossed', 'Crossed'], ['dollar', '$ Vol'], ['pct', '% Chg'], ['az', 'A-Z'], ['news', 'News first']]
const ids = <T extends string>(o: [T, string][]) => o.map(([v]) => v)

/** SINCE presets: Open (09:30), fixed starts, and the rolling last hour. Any other 5-minute start comes from the select. */
const SINCE_PRESETS: [string, string][] = [['open', 'Open'], ['600', '10:00'], ['660', '11:00'], ['720', '12:00'], ['780', '1:00'], ['last1h', 'Last 1h']]
const sinceFromKey = (k: string): VolumeSince => (k === 'open' || k === 'last1h' ? k : Number(k))

/**
 * SINCE control: preset buttons plus a compact select with every 5-minute start from 09:35 to 15:55 ET.
 * With onDefault (detail pane, per-ticker start time) a Default button comes first and is pressed while the ticker
 * follows the toolbar SINCE (value null).
 */
export function SinceControl({ value, onChange, label = 'Since', ariaLabel, onDefault }: {
  value: VolumeSince | null; onChange: (v: VolumeSince) => void; label?: string; ariaLabel?: string; onDefault?: () => void
}) {
  const key = value === null ? 'default' : String(value)
  return (
    <div className="viz-ctl vol-since" role="group" aria-label={ariaLabel ?? label}>
      <span className="viz-ctl-label">{label}</span>
      <div className="viz-seg">
        {onDefault && <button type="button" aria-pressed={key === 'default'} onClick={onDefault}
          title="Follow the toolbar SINCE">Default</button>}
        {SINCE_PRESETS.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={key === v} onClick={() => onChange(sinceFromKey(v))}
            title={v === 'open' ? 'Volume since the 09:30 ET open' : v === 'last1h' ? 'Volume over the last hour' : 'Volume since ' + label + ' ET'}>{label}</button>
        ))}
      </div>
      <select className="vol-since-select" aria-label={onDefault ? label + ' time (ET)' : 'Since time (ET)'} title="Start time (ET), 5-minute steps"
        value={typeof value === 'number' ? String(value) : ''}
        onChange={(e) => { if (e.target.value) onChange(Number(e.target.value)) }}>
        <option value="" disabled>{value === 'last1h' ? 'Last 1h' : 'Time…'}</option>
        {SINCE_CHOICES.map(m => <option key={m} value={m}>{fmtMinEt(m)}</option>)}
      </select>
    </div>
  )
}

const fmtAge = (ms: number) => (ms < 60000 ? `${Math.round(ms / 1000)}s ago` : `${Math.round(ms / 60000)}m ago`)

/**
 * The previous session's values are on screen: before the open (except the detector's own 'pre' session, which is
 * today's pre-market ticks) and when there is no data for today but an earlier status is kept.
 */
export const showsPriorSession = (phase: Phase, st: FeedState['status']): boolean =>
  !!st && ((phase === 'premarket' && st.session !== 'pre') || phase === 'offline')

/** Solid amber banner: impossible to read yesterday's ratios as today's. Static (no animation), sticky at the top. */
function PriorBanner({ sessionDate, detail }: { sessionDate: string; detail: string }) {
  return (
    <div className="vol-banner vol-banner--prior" role="status">
      <svg className="vol-prior-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
        <path d="M12 2 1 21h22L12 2Z" fill="currentColor" />
        <path d="M11 9h2v6h-2zM11 17h2v2h-2z" fill="#f59e0b" />
      </svg>
      <div>
        <p className="vol-prior-title">PRIOR SESSION — {fmtSessionDay(sessionDate)} closing volume</p>
        <p className="vol-prior-detail">{detail}</p>
      </div>
    </div>
  )
}

/** Status banner above the rows (exported for the tests). */
export function Banner({ phase, feed, nowMs = Date.now() }: { phase: Phase; feed: VolumeFeed; nowMs?: number }) {
  if (import.meta.env.DEV) {
    const warned = sourceWarnedBanner(phase, feed)
    if (warned) return warned
  }
  const st = feed.state.status
  const asOf = st ? fmtClockEt(st.asOf) : ''
  if (st && showsPriorSession(phase, st)) {
    // Today's pre-market ticks are arriving: the volume is still the prior session's, the prices are live.
    const live = preMarketRunning(feed.state, nowMs)
    const blocksNote = etParts(nowMs).minute >= BLOCKS_FROM_MIN ? " Today's block trades from 9:00 AM ET are shown." : ''
    return <PriorBanner sessionDate={st.sessionDate}
      detail={(live ? `Prices are live pre-market, with the change vs ${fmtSessionDay(st.sessionDate)} close. Today's volume starts after 09:35 ET.`
        : phase === 'offline' ? 'No volume data for today.' : "Market not open. Today's volume starts after 09:35 ET.") + blocksNote} />
  }
  switch (phase) {
    case 'loading': return null
    case 'offline': return <p className="vol-banner">No volume data for today.</p>
    case 'premarket': return <p className="vol-banner">Market not open. Volume starts after 09:35 ET.</p>
    case 'warmup': return <p className="vol-banner">Warming up: the first 5 minutes are not scored.</p>
    case 'stale': return <p className="vol-banner vol-banner--stale" role="status">Volume feed delayed, last update {asOf} ET.</p>
    case 'closed': return <p className="vol-banner">Closed. Final ratios as of {asOf} ET, {st?.sessionDate}.</p>
    default: return null
  }
}

// LOCAL TESTING ONLY (vite dev): with the access bypass and an AppSync source the banner area first says why volume
// stays empty (volumeSource.ts). Production builds drop this (the check in Banner folds away, so these are unused).
let inSourceWarned = false
function sourceWarnedBanner(phase: Phase, feed: VolumeFeed): ReactNode {
  const w = devSourceWarning(import.meta.env)
  if (!w || inSourceWarned) return null
  inSourceWarned = true
  try {
    // Banner uses no hooks, so calling it directly is safe; the guard stops it from adding the warning twice.
    return <><p className="vol-banner vol-banner--stale" role="status">{w}</p>{Banner({ phase, feed, nowMs: Date.now() })}</>
  } finally {
    inSourceWarned = false
  }
}

/**
 * Day price change shown in the row's Chg column, next to the ratio: the same value the detail header shows
 * (before the open today's pre-market change, preMarketPrice.dayChangeNow) with the detail header's format
 * ("+0.1%" / "-1.4%") and colors (vol-up / vol-down). null: no change known, shown as an em dash.
 */
export function RowPriceChange({ pct }: { pct: number | null }) {
  if (pct === null || !Number.isFinite(pct)) {
    return <span className="vol-chg vol-chg--none" aria-label="Price change not available">—</span>
  }
  const text = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`
  return <span className={`vol-chg ${pct >= 0 ? 'vol-up' : 'vol-down'}`} aria-label={`Price change ${text}`}>{text}</span>
}

function Bar({ row, pctChange }: { row: VolRow; pctChange: number | null }) {
  const pct = (r: number) => `${(barFraction(r) * 100).toFixed(1)}%`
  const fillClass = barFillClass(row.flagged, pctChange)
  return (
    <span className="vol-bar" aria-hidden="true">
      {row.ratio !== null && <span className={`vol-fill ${fillClass}`} style={{ width: pct(row.ratio) }} />}
      <i className="vol-mark one" style={{ left: pct(1) }} title="1.0x normal" />
      <i className="vol-mark thr" style={{ left: pct(row.threshold) }} title={`${row.threshold.toFixed(1)}x threshold`} />
      {row.ratio !== null && row.ratio > BAR_CAP && <span className="vol-cap">6x+</span>}
    </span>
  )
}

/**
 * "News + Vol" from the stories this page already holds (the watchlist feed): a flagged name with a High or Medium
 * story shown in the last 120 minutes. Replaces the detector's flag, which is never set on cumulative-volume events.
 * The title is the volume since that headline (timing only). null: no label.
 */
export interface NewsVolSignal { level: 'High' | 'Medium'; ms: number; title: string }
type NewsByTicker = ReturnType<typeof recentStories>

/** Recent volume pace vs normal for a row (volumeTrend.ts): the arrow in the row and the detail box. */
function trendOf(r: VolRow, feed: VolumeFeed, nowMs: number): VolumeTrend {
  return volumeTrend(feed.state.curves.get(r.ticker) ?? [], trendMinute(feed.state.sessionDate, nowMs), isPrevSession(feed, nowMs), r.ratio)
}

/** ↑ ↗ → ↘ ↓ with the explanation as its tooltip; `named` adds the word (detail header). Nothing when n/a in a row. */
export function TrendArrow({ trend, named }: { trend: VolumeTrend; named?: boolean }) {
  if (!trend.trend) return named ? <span className="vol-trend trend-na" title={trend.text}>Trend n/a</span> : null
  return (
    <span className={`vol-trend trend-${trend.trend}`} title={trend.text} aria-label={trend.text}>
      <span aria-hidden="true">{TREND_ARROW[trend.trend]}</span>{named && <> {TREND_NAME[trend.trend]}</>}
    </span>
  )
}

function newsVolSignal(r: VolRow, news: NewsByTicker, feed: VolumeFeed, nowMs: number): NewsVolSignal | null {
  const n = news.get(r.ticker)
  if (!r.flagged || !n) return null
  const v = volSinceHeadline({
    points: feed.state.curves.get(r.ticker) ?? [], storyMs: n.ms, sessionDate: feed.state.sessionDate, cumRatio: r.ratio,
    prev: isPrevSession(feed, nowMs),
  })
  return { level: n.level, ms: n.ms, title: `${n.level} story at ${fmtTimeET(n.ms)} ET. ${v.label}.` }
}

/** Today's session story for a row (any row, flagged or not): level, time, headline and volume since the headline. */
function sessionNewsSignal(ticker: string, news: ReadonlyMap<string, { level: 'High' | 'Medium'; ms: number; headline: string }>, feed: VolumeFeed, nowMs: number, ratio: number | null) {
  const n = news.get(ticker)
  if (!n) return null
  const v = volSinceHeadline({
    points: feed.state.curves.get(ticker) ?? [], storyMs: n.ms, sessionDate: feed.state.sessionDate, cumRatio: ratio,
    prev: isPrevSession(feed, nowMs),
  })
  return { level: n.level, title: n.level + ' news at ' + fmtTimeET(n.ms) + ' ET' + (n.headline ? ': ' + n.headline : '') + '. ' + v.label + '.' }
}

function rowLabel(r: VolRow, displayTicker: (t: string) => string, sig: NewsVolSignal | null = null, rowChg: number | null = null): string {
  const parts = [displayTicker(r.ticker)]
  if (r.isWatch) parts.push('on your watchlist')
  if (rowChg !== null && Number.isFinite(rowChg)) parts.push(`price ${rowChg >= 0 ? '+' : ''}${rowChg.toFixed(1)}%`)
  if (r.noData) parts.push('no volume data')
  else parts.push(`${fmtRatio(r.ratio)} normal, ${TIER_NAME[r.tier]}`, r.flagged ? `flagged at ${r.threshold.toFixed(1)}x` : `below ${r.threshold.toFixed(1)}x`)
  if (r.crossedAtMs !== null) parts.push(`crossed ${r.threshold.toFixed(1)}x at ${fmtTimeET(r.crossedAtMs)}`)
  if (r.spikes.length) parts.push(`${r.spikes.length} five-minute spike${r.spikes.length > 1 ? 's' : ''}`)
  if (r.thin) parts.push('thin volume')
  if (r.sinceOverridden && r.sinceSpec !== undefined) parts.push('custom start ' + sinceChoiceText(r.sinceSpec))
  parts.push(sig ? `${sig.level} story at ${fmtTimeET(sig.ms)}` : r.news ? 'news in the prior 2 hours' : 'no news')
  return parts.join(', ')
}

export default function VolumePage(p: VolumePageProps) {
  const { feed, nowMs, displayTicker } = p
  const [scope, setScope] = useSavedSetting<Scope>('volume.scope', ids(SCOPES), 'watchlist')
  // Same saved setting as the Watchlist Timeline's Min block, so both screens agree.
  const [minBlock, setMinBlock] = useSavedSetting<MinBlock>('watchlistTimelineMinBlock', MIN_BLOCKS.map(([v]) => v), DEFAULT_MIN_BLOCK)
  const priorVolume = showsPriorSession(feed.phase, feed.state.status) || isPrevSession(feed, nowMs)
  // Same App-level list the Timeline uses (useBlockTrades → getBlockTrades / onBlockTrades).
  const shownBlocks = useMemo(() => volumePageBlocks(p.blocks, { nowMs, priorSession: priorVolume }), [p.blocks, nowMs, priorVolume])
  const blocksByKey = useMemo(() => blocksByTicker(shownBlocks, feed.watch, Number(minBlock)), [shownBlocks, feed.watch, minBlock])
  const blocksWatch = useMemo(() => new Set([...feed.watch].map(laneKey)), [feed.watch])
  const [news, setNews] = useSavedSetting<NewsFilter>('volume.news', ids(NEWS), 'any')
  const [sort, setSort] = useSavedSetting<SortKey>('volume.sort', ids(SORTS), 'ratio')
  const [search, setSearch] = useState('')
  const [since, setSince] = useState<VolumeSince>('open')
  // Per-ticker start times, saved for one trading day (volumeModel.loadTickerSince).
  const sessionDate = feed.state.sessionDate
  const [tsStore, setTsStore] = useState<{ date: string | null; overrides: TickerSinceMap }>(() => ({ date: sessionDate, overrides: loadTickerSince(sessionDate) }))
  let tsActive = tsStore
  if (sessionDate && tsStore.date !== sessionDate) {
    // New trading day (or first data): load that day's saved overrides, dropping another day's.
    tsActive = { date: sessionDate, overrides: loadTickerSince(sessionDate) }
    setTsStore(tsActive)
  }
  const tickerSince = tsActive.overrides
  const setTickerOverride = useCallback((ticker: string, value: VolumeSince | null) => {
    setTsStore(prev => {
      const base = sessionDate && prev.date !== sessionDate ? loadTickerSince(sessionDate) : prev.overrides
      const overrides = withTickerSince(base, ticker, value)
      saveTickerSince(sessionDate ?? prev.date, overrides)
      return { date: sessionDate ?? prev.date, overrides }
    })
  }, [sessionDate])
  const resetTickerOverrides = useCallback(() => {
    saveTickerSince(sessionDate, {})
    setTsStore(prev => ({ date: sessionDate ?? prev.date, overrides: {} }))
  }, [sessionDate])
  const customCount = Object.keys(tickerSince).length
  const [marketLimit, setMarketLimit] = useState(MARKET_PAGE)
  // Opened from a link / chip for a ticker: its detail shows from the first render.
  const [selected, setSelected] = useState<string | null>(p.focusTicker ?? null)
  const [hovering, setHovering] = useState(false)
  const [resortTick, setResortTick] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const [ovlToggles, setOvlToggles] = useState<OverlayToggles>(() => loadOverlayToggles())
  const toggleOverlay = useCallback((k: OverlayKey) => {
    setOvlToggles(prev => { const next = { ...prev, [k]: !prev[k] }; saveOverlayToggles(next); return next })
  }, [])

  // "% Chg": before the open today's pre-market change (or none), never yesterday's (preMarketPrice.ts).
  // High / Medium stories from today's ET session (kept all trading day), lead story per ticker.
  const sessionNews = useMemo(() => sessionStories(p.interestFeed.map(a => ({ ticker: normTicker(a.ticker), level: levelOf(a.importance), ms: shownMs(a), headline: a.headline })), nowMs),
    [p.interestFeed, nowMs])
  const sessionNewsTickers = useMemo(() => new Set(sessionNews.keys()), [sessionNews])
  const query: RowQuery = { scope, show: 'all', spikes: 'on', news, sort, search, marketLimit, sessionNews: sessionNewsTickers, pctOf: t => dayChangeNow(feed, t, nowMs), since, tickerSince }
  const sinceMin = effectiveSinceMin(since, latestDataMin(feed.state))
  const sinceText = sinceLabel(since, sinceMin)
  // A Set serializes as {}, so the session-news tickers are listed explicitly in the key.
  const queryKey = JSON.stringify(query) + '|' + [...sessionNewsTickers].sort().join(',')
  const sel = useMemo(() => selectRows(feed.state, feed.watch, query), [feed.version, feed.watch, queryKey])
  // The Spike feed has no controls of its own: it follows the top SCOPE, NEWS and FIND controls.
  const filteredSpikes = useMemo(() => filterSpikes(feed.state.spikes, feed.watch, { scope, news, search, sessionNews: sessionNewsTickers }),
    [feed.version, feed.state.spikes, feed.watch, scope, news, search, sessionNewsTickers])

  // Re-sort at most every 5 s, never while hovering or with a row selected ("Apply sort" forces it).
  const paused = hovering || selected !== null
  useEffect(() => {
    if (paused) return
    const id = setInterval(() => setResortTick(t => t + 1), RESORT_MS)
    return () => clearInterval(id)
  }, [paused])
  const orderRef = useRef<{ tick: number; key: string; order: string[] }>({ tick: -1, key: '', order: [] })
  if (orderRef.current.key !== queryKey || orderRef.current.tick !== resortTick) {
    orderRef.current = { tick: resortTick, key: queryKey, order: sel.rows.map(r => r.ticker) }
  }
  const rows = stableOrder(orderRef.current.order, sel.rows, false)
  // Primary Ratio by time of day table: every ticker with any abnormal volume (no top-25 cap).
  const heatRows = selectHeatmapRows(rows, sel.quiet, feed.state.curves)
  // From 09:00, while the prior session is on screen, a watchlist name with a qualifying today block still gets a
  // heatmap row (prior-session ratio if we have one, else '—') even when it was not abnormal yesterday.
  const heatWithBlocks = useMemo(() => {
    if (!priorVolume || !shownBlocks?.length) return heatRows
    const have = new Set(heatRows.map(r => laneKey(r.ticker)))
    const spikeMap = spikesByTicker(feed.state.spikes)
    const extra: VolRow[] = []
    for (const t of feed.watch) {
      const k = laneKey(t)
      if (have.has(k) || !(blocksByKey.get(k)?.length)) continue
      const row = buildRow(feed.state, t, feed.watch, spikeMap, sinceMin)
      if (news === 'with' && !(row.news || sessionNewsTickers.has(row.ticker))) continue
      if (news === 'without' && (row.news || sessionNewsTickers.has(row.ticker))) continue
      if (search && !row.ticker.replace(/ US$/, '').includes(search.trim().toUpperCase())) continue
      extra.push(row)
    }
    extra.sort((a, b) => a.ticker.localeCompare(b.ticker))
    return extra.length ? [...heatRows, ...extra] : heatRows
  }, [heatRows, priorVolume, shownBlocks, blocksByKey, feed.watch, feed.state, feed.version, sinceMin, news, search, sessionNewsTickers])
  const outOfOrder = rows.some((r, i) => r.ticker !== sel.rows[i]?.ticker)

  // Opened from a chip: select that ticker, in the scope where it has a row.
  useEffect(() => {
    if (!p.focusTicker) return
    setSelected(p.focusTicker)
    setScope(feed.watch.has(p.focusTicker) ? 'watchlist' : 'market')
    p.onFocusHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.focusTicker, p.focusSeq])

  // Announce only new crosses of watchlist names (not every update).
  const [announce, setAnnounce] = useState('')
  useEffect(() => {
    if (feed.crossSeq > 0 && feed.lastCrossed.length) {
      setAnnounce(`Volume above 1.2x normal: ${feed.lastCrossed.map(displayTicker).join(', ')}`)
    }
  }, [feed.crossSeq])

  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button.vol-row') ?? [])
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) { e.preventDefault(); next.focus() }
  }

  const phase = feed.phase
  const st = feed.state.status
  const dim = phase === 'stale' || phase === 'premarket' || phase === 'offline'
  const count20 = st?.countAtOrAbove?.['2.0'] ?? null
  const select = (t: string) => setSelected(prev => (prev === t ? null : t))
  const sectors = useSectorMap(p.fetchSecurityMeta, feed.watch, selected)
  const recentNews = useMemo(() => recentStories(p.interestFeed.map(a => ({ ticker: normTicker(a.ticker), level: levelOf(a.importance), ms: shownMs(a) })), nowMs),
    [p.interestFeed, nowMs])

  const renderRow = (r: VolRow) => {
    const sig = newsVolSignal(r, recentNews, feed, nowMs)
    const ses = sessionNewsSignal(r.ticker, sessionNews, feed, nowMs, r.ratio)
    const trend = r.noData ? null : trendOf(r, feed, nowMs)
    const isNew = r.flagged && r.crossedAtMs !== null && isNewArticle(new Date(r.crossedAtMs).toISOString(), nowMs)
    const age = phase === 'stale' && r.alert ? fmtAge(nowMs - Date.parse(r.alert.detectedAt)) : null
    return (
      <li key={r.ticker}>
        <button
          className={`vol-row${r.flagged ? ' flagged' : ' quiet'}${selected === r.ticker ? ' sel' : ''}${isNew ? ' new' : ''}`}
          aria-pressed={selected === r.ticker}
          aria-label={rowLabel(r, displayTicker, sig, dayChangeNow(feed, r.ticker, nowMs)) + (trend?.trend ? '. ' + trend.text : '')}
          onClick={() => select(r.ticker)}
        >
          <span className="vol-tk">{displayTicker(r.ticker)}{r.isWatch && scope === 'market' && <span className="vol-star" aria-hidden="true">★</span>}
            {r.sinceOverridden && r.sinceSpec !== undefined && <span className="vol-since-pill"
              title={'Custom start time for ' + displayTicker(r.ticker) + ': ' + sinceChoiceText(r.sinceSpec) + ' (toolbar SINCE is ' + sinceChoiceText(since) + ')'}>{volumeSinceBadge(r.sinceSpec)}</span>}</span>
          <span className={`vol-ratio vol-t${r.flagged ? r.tier : 0}`}>
            {r.noData ? <span className="vol-nodata">no volume data</span> : <>
              {fmtRatio(r.ratio)}
              {trend && <TrendArrow trend={trend} />}
              {r.spikes.length > 0 && <span className="vol-spike-mark" title={r.spikes.map(spikeLabel).join('\n')}>
                <i className={`vol-diamond${r.spikes.some(s => s.strict10) ? ' strict' : ''}`} />{r.spikes.length > 1 ? r.spikes.length : ''}
              </span>}
              {r.relative !== null && <span className="vol-rel">{r.relative.toFixed(1)} rel</span>}
            </>}
          </span>
          <RowPriceChange pct={dayChangeNow(feed, r.ticker, nowMs)} />
          <Bar row={r} pctChange={dayChangeNow(feed, r.ticker, nowMs)} />
          <span className="vol-crossed">{r.crossedAtMs !== null ? fmtTimeET(r.crossedAtMs) : '--'}{age && <small> · {age}</small>}</span>
          <span className="vol-newscol" title={r.alert?.newsHeadline ?? undefined}>
            {r.thin && <span className="vol-tag">thin</span>}
            {/* No "Unexplained vol": the detector never sets the news flag on cumulative-volume events (only spikes
                carry it), so every flagged row would read "unexplained" even with a High story. Hidden (Dec 15). */}
            <NewsBadges thin={false} level={ses?.level} levelTitle={ses?.title} solid={!!sig || r.signal === 'newsvol'} solidTitle={sig?.title} news={r.news} />
          </span>
        </button>
      </li>
    )
  }

  const noWatchlist = scope === 'watchlist' && feed.watch.size === 0
  const anyFlagged = scope === 'watchlist' ? sel.rows.some(r => r.flagged) : sel.rows.some(r => r.flagged)

  return (
    <div className={`viz vol${dim ? ' vol--dim' : ''}`}>
      <div className="viz-controls">
        <Segmented label="Scope" options={SCOPES} value={scope} onChange={(v) => { setScope(v); setMarketLimit(MARKET_PAGE) }} />
        <Segmented label="News" options={NEWS} value={news} onChange={setNews} />
        <Segmented label="Sort" options={SORTS} value={sort} onChange={setSort} />
        <SinceControl value={since} onChange={setSince} />
        <Segmented label="Blocks" options={MIN_BLOCKS} value={minBlock} onChange={setMinBlock} />
        <label className="viz-ctl">
          <span className="viz-ctl-label">Find</span>
          <input className="vol-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Ticker" aria-label="Find ticker" />
        </label>
        {outOfOrder && <button className="viz-close" onClick={() => setResortTick(t => t + 1)}>Apply sort</button>}
      </div>
      <div className="viz-legend">
        <span><i className="vol-mark-key one" />1.0x normal</span>
        <span><i className="vol-mark-key thr" />threshold (1.2x watchlist / 2.0x others)</span>
        <span><i className="vol-swatch vol-bar-up" />price up</span>
        <span><i className="vol-swatch vol-bar-down" />price down</span>
        <span><i className="vol-swatch vol-bg0" />below threshold</span>
        <span><i className="vol-diamond" />5-min spike</span>
      </div>

      <Banner phase={phase} feed={feed} nowMs={nowMs} />
      {since !== 'open' && (
        <p className="vol-since-note">
          {sinceMin !== null
            ? 'Ratios, flags, crossing times and spikes measured since ' + sinceText + ' ET, not the 09:30 open.'
            : 'Last 1h starts at the open this early in the session: showing volume since the 09:30 open.'}
        </p>
      )}
      {customCount > 0 && (
        <p className="vol-since-note vol-custom-since">
          {customCount} custom start time{customCount === 1 ? '' : 's'} (set per ticker in its details).{' '}
          <button type="button" className="viz-close vol-reset-all" onClick={resetTickerOverrides}>Reset all</button>
        </p>
      )}
      <p className="vol-sr" aria-live="polite">{announce}</p>

      <div className="vol-layout">
        <div className="vol-main">
          {/* Ratio by time of day is the primary table: always shown, no open/close box. */}
          {phase !== 'loading' && !noWatchlist && (
            <section className="vol-heat-primary" aria-label="Ratio by time of day">
              <h3 className="vol-heat-title">Ratio by time of day ({heatWithBlocks.length})</h3>
              <VolumeHeatmap rows={heatWithBlocks} curves={feed.state.curves} displayTicker={displayTicker} onSelect={select} selected={selected}
              pctOf={(t) => dayChangeNow(feed, t, nowMs)} trendOf={(r) => trendOf(r, feed, nowMs)}
              newsOf={(r) => {
                const sig = newsVolSignal(r, recentNews, feed, nowMs)
                const ses = sessionNewsSignal(r.ticker, sessionNews, feed, nowMs, r.ratio)
                return { thin: r.thin, solid: !!sig || r.signal === 'newsvol', solidTitle: sig?.title, news: r.news, headline: r.alert?.newsHeadline ?? undefined, level: ses?.level ?? null, levelTitle: ses?.title }
              }} blocksByKey={p.blocks ? blocksByKey : undefined} blocksWatch={blocksWatch} blockFeed={p.interestFeed} />
              {p.blocks && (
                <div className="viz-legend vol-block-legend tlb" aria-label="Block trade marks">
                  <BlockLegend />
                </div>
              )}
            </section>
          )}
          {scope === 'market' && (
            <p className="viz-sub">Top {Math.min(marketLimit, sel.rows.length)} by ratio{count20 !== null ? `; ${count20.toLocaleString()} names at or above 2.0x` : ''}. Watchlist names (★) are flagged at 1.2x.</p>
          )}
          {phase === 'loading' ? (
            <div className="vol-skeleton" aria-busy="true" aria-label="Loading volume data">{[0, 1, 2, 3].map(i => <span key={i} />)}</div>
          ) : noWatchlist ? (
            <p className="viz-empty">No watchlist yet. Waiting for ticker-of-interest events…</p>
          ) : (
            <>
              <details className="vol-panel vol-bars-panel">
                <summary>Volume bars ({rows.length})</summary>
                {!anyFlagged && <p className="viz-empty">Nothing above {scope === 'watchlist' ? '1.2x' : '2.0x'} right now.</p>}
                <div className="vol-list-head" aria-hidden="true">
                  <span>Ticker</span><span>Ratio</span><span className="vol-chg">Chg</span><span>0x · 1x · T · 6x</span><span>Crossed</span><span>News</span>
                </div>
                <ul className="vol-list" ref={listRef} onKeyDown={onListKey}
                  onMouseEnter={() => setHovering(true)} onMouseLeave={() => setHovering(false)}>
                  {rows.map(renderRow)}
                </ul>
                {scope === 'market' && sel.marketTotal > marketLimit && marketLimit < MARKET_KEEP && (
                  <button className="viz-close vol-more" onClick={() => setMarketLimit(l => Math.min(MARKET_KEEP, l + MARKET_PAGE))}>Show more</button>
                )}
              </details>
              {sel.quiet.length > 0 && (
                <details className="vol-quiet">
                  <summary>Quiet ({sel.quiet.length})</summary>
                  <ul className="vol-list" onKeyDown={onListKey}>{sel.quiet.map(renderRow)}</ul>
                </details>
              )}
            </>
          )}
        </div>

        <aside className="viz-side vol-side">
          {selected ? <Detail key={selected} ticker={selected} {...p} onClose={() => setSelected(null)} spikesOn={true} recentNews={recentNews} since={since} blocks={shownBlocks} minBlock={minBlock}
            tickerSince={tickerSince} onTickerSince={setTickerOverride}
            overlays={{ sectors, toggles: ovlToggles, onToggle: toggleOverlay, metaEnabled: !!p.fetchSecurityMeta }} />
            : <><h3>Details</h3><p className="viz-sub">Select a row for its volume curve, crossing times and news. Use the arrow keys to move between rows.</p></>}
        </aside>

        {/* Below the main rows but still in the left column, so the sticky detail panel keeps floating beside them. */}
        <div className="vol-below">
          <details className="vol-panel" open>
            <summary>Spike feed ({filteredSpikes.length} today)</summary>
            <SpikeFeed spikes={filteredSpikes} totalToday={feed.state.spikes.length} watch={feed.watch} nowMs={nowMs} displayTicker={displayTicker} onSelect={(t) => setSelected(t)} />
          </details>
        </div>
      </div>
    </div>
  )
}

const OVERLAY_LABEL: Record<OverlayKey, string> = { sector: 'Sector', spy: 'SPY', qqq: 'QQQ' }
const OVERLAY_ORDER: OverlayKey[] = ['sector', 'spy', 'qqq']

/** Loads sectors (getSecurityMeta) for the watchlist and the selected ticker; cached for the session, silent on failure. */
function useSectorMap(fetchMeta: FetchSecurityMeta | undefined, watch: Set<string>, selected: string | null): ReadonlyMap<string, string> {
  const [map, setMap] = useState<ReadonlyMap<string, string>>(() => sectorMapSnapshot())
  const watchKey = [...watch].sort().join('|')
  useEffect(() => {
    if (!fetchMeta) return
    let alive = true
    const tickers = [...(watchKey ? watchKey.split('|') : []), ...(selected ? [selected] : [])]
    loadSectors(fetchMeta, tickers).then(added => { if (alive && added) setMap(sectorMapSnapshot()) }).catch(() => {})
    return () => { alive = false }
  }, [fetchMeta, watchKey, selected])
  return map
}

/**
 * Overlay lines, legend entries for the detail chart of `ticker`. With `startMin` after the open (the split chart),
 * also the right-section lines: each benchmark's ratio since the start x the stock's normal since the start, from 0.
 * The legend then shows the ratio since the start; the left section keeps the full-day lines.
 */
export function buildDetailOverlays(
  ticker: string, feed: VolumeFeed, sectors: ReadonlyMap<string, string>, toggles: OverlayToggles, metaEnabled: boolean,
  startMin: number | null = null,
): { lines: SparkOverlay[]; legend: SparkLegendItem[]; splitLines: SplitOverlay[] } {
  const stock = feed.state.curves.get(ticker) ?? []
  const lines: SparkOverlay[] = []
  const legend: SparkLegendItem[] = []
  const splitLines: SplitOverlay[] = []
  const split = splitCurveAtStart(stock, startMin)
  const since = split ? ` since ${fmtMinEt(split.start)}` : ''
  const x = (r: number | null) => (r === null ? '–' : fmtRatio(r))
  if (toggles.sector) {
    const sector = isBenchmarkTicker(ticker) ? null : sectorOfTicker(sectors, ticker)
    const med = metaEnabled && sector ? sectorPeerMedianCurve(ticker, sector, feed.state.curves, sectors) : null
    const scaled = med ? scaleOverlayToStockNormal(stock, med.points) : []
    const per = split && metaEnabled && sector ? sectorPeerPeriodMedianCurve(ticker, sector, feed.state.curves, sectors, split.start) : null
    const right = split && per ? rightOverlayPoints(split.right, per.points, split.start) : []
    if (med && scaled.length >= 2) lines.push({ id: 'sector', points: scaled, title: `${med.sector} peer median (${med.peerCount} peers): ${x(med.latestRatio)} normal. Stock line above it = stronger than its sector.` })
    if (right.length >= 2 && per) {
      const last = per.points[per.points.length - 1].ratio
      splitLines.push({ id: 'sector', points: right, title: `${sector} peer median (${per.peerCount} peers): ${x(last)} normal${since}. Stock line above it = stronger than its sector.` })
      legend.push({ id: 'sector', label: `Sector ${x(last)}${since} (${per.peerCount})` })
    } else if (med && scaled.length >= 2) {
      legend.push({ id: 'sector', label: `Sector ${x(med.latestRatio)} (${med.peerCount})` })
    } else {
      legend.push({ id: 'sector', muted: true, label: med && sector ? `Sector: <${MIN_SECTOR_PEERS} peers` : 'Sector: n/a' })
    }
  }
  for (const k of ['spy', 'qqq'] as const) {
    if (!toggles[k]) continue
    const bt = k.toUpperCase() + ' US'
    const bcurve = feed.state.curves.get(bt)
    const rc = benchmarkRatioCurve(bcurve)
    const scaled = scaleOverlayToStockNormal(stock, rc)
    const per = split ? periodRatioCurve(bcurve, split.start) : []
    const right = split ? rightOverlayPoints(split.right, per, split.start) : []
    if (scaled.length >= 2) lines.push({ id: k, points: scaled, title: `${OVERLAY_LABEL[k]} volume ${x(rc[rc.length - 1].ratio)} normal, scaled to this stock's normal volume. Stock line above it = stronger than ${OVERLAY_LABEL[k]}.` })
    if (right.length >= 2) {
      const last = per[per.length - 1].ratio
      splitLines.push({ id: k, points: right, title: `${OVERLAY_LABEL[k]} volume ${x(last)} normal${since}, scaled to this stock's normal volume since then. Stock line above it = stronger than ${OVERLAY_LABEL[k]}.` })
      legend.push({ id: k, label: `${OVERLAY_LABEL[k]} ${x(last)}${since}` })
    } else if (scaled.length >= 2) {
      legend.push({ id: k, label: `${OVERLAY_LABEL[k]} ${x(rc[rc.length - 1].ratio)}` })
    } else {
      legend.push({ id: k, muted: true, label: `${OVERLAY_LABEL[k]}: n/a` })
    }
  }
  return { lines, legend, splitLines }
}

function OverlayChips({ toggles, onToggle }: { toggles: OverlayToggles; onToggle: (k: OverlayKey) => void }) {
  return (
    <div className="vol-ovl-chips" role="group" aria-label="Chart overlays">
      <span className="vol-ovl-label">Overlay</span>
      {OVERLAY_ORDER.map(k => (
        <button key={k} type="button" className={`vol-ovl-chip ovl-${k}`} aria-pressed={toggles[k]} onClick={() => onToggle(k)}
          title={k === 'sector' ? 'Median volume ratio of other watchlist names in the same sector' : `${OVERLAY_LABEL[k]} volume ratio, scaled to this stock's normal volume`}>
          <i className={`vol-key ovl ovl-${k}`} aria-hidden="true" />{OVERLAY_LABEL[k]}
        </button>
      ))}
    </div>
  )
}

/** Detail pane for one ticker (exported for the render test). */
export function Detail({ ticker, feed, nowMs, displayTicker, interestFeed, renderStory, loadTickerNews, onOpenNews, onClose, spikesOn, recentNews, since: sinceProp, tickerSince, onTickerSince, overlays, blocks, minBlock = DEFAULT_MIN_BLOCK }: VolumePageProps & {
  ticker: string; onClose: () => void; spikesOn: boolean; recentNews?: NewsByTicker; since?: VolumeSince
  /** Per-ticker start times and the setter (null: back to Default). Without the setter no Start time control is shown. */
  tickerSince?: TickerSinceMap; onTickerSince?: (ticker: string, value: VolumeSince | null) => void
  /** Benchmark overlays (Volume page only; absent = chart as before). */
  overlays?: { sectors: ReadonlyMap<string, string>; toggles: OverlayToggles; onToggle: (k: OverlayKey) => void; metaEnabled: boolean }
  blocks?: BlockTrade[] | null; minBlock?: MinBlock
}) {
  const globalSince = sinceProp ?? 'open'
  const resolved = resolveTickerSince(ticker, globalSince, tickerSince)
  const since = resolved.value
  const override = resolved.overridden ? resolved.value : undefined
  const sinceMin = effectiveSinceMin(since, latestDataMin(feed.state))
  const sinceText = sinceLabel(since, sinceMin)
  const row = buildRow(feed.state, ticker, feed.watch, spikesOn ? spikesByTicker(feed.state.spikes) : new Map(), sinceMin)
  const curve = feed.state.curves.get(ticker) ?? []
  // Block trades: watchlist tickers only, at or above the Blocks threshold. Same time window as the heatmap
  // (from 09:00 while the prior session is on screen; pre-market prints drop once today's first ratio arrives).
  const priorVolume = showsPriorSession(feed.phase, feed.state.status) || isPrevSession(feed, nowMs)
  const shown = volumePageBlocks(blocks, { nowMs, priorSession: priorVolume })
  const myBlocks = shown && feed.watch.has(ticker) ? tickerBlocks(shown, ticker, feed.watch, Number(minBlock)) : []
  const blocksApply = shown != null && feed.watch.has(ticker)
  // The chart always draws the full day (09:30 on); a start after the open is shown as a vertical line on it.
  // The numbers below stay measured from the effective start time.
  const sig = recentNews ? newsVolSignal(row, recentNews, feed, nowMs) : null
  const trend = row.noData ? null : trendOf(row, feed, nowMs)
  const a = row.alert
  // Before the open: today's pre-market price and change, or the previous close with no change (preMarketPrice.ts).
  const q = preMarketPriceFor(feed, ticker, nowMs)
  const stories = interestFeed.filter(s => normTicker(s.ticker) === normTicker(ticker) && levelOf(s.importance) !== 'Low')
  const [fetched, setFetched] = useState<NewsArticle[] | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  useEffect(() => {
    if (stories.length) return
    let alive = true
    loadTickerNews(ticker).then(r => { if (alive) setFetched(r) }).catch(() => { if (alive) setFetched([]) })
    return () => { alive = false }
  }, [ticker])
  const list = stories.length ? stories : (fetched ?? []).slice().sort((x, y) =>
    (levelOf(x.importance) === 'Low' ? 1 : 0) - (levelOf(y.importance) === 'Low' ? 1 : 0)).slice(0, 10)
  const crossed = ([[a?.firstCrossedAt12, '1.2x'], [a?.firstCrossedAt2, '2x'], [a?.firstCrossedAt5, '5x']] as const)
    .filter(([t]) => !!t).map(([t, l]) => `${l} at ${fmtTimeET(Date.parse(t!))}`)

  return (
    <div className="vol-detail">
      <div className="viz-detail-meta">
        <h3>{displayTicker(ticker)}</h3>
        <span className={`vol-ratio vol-t${row.flagged ? row.tier : 0}`}>{row.noData ? 'no volume data' : fmtRatio(row.ratio)}</span>
        {trend && <TrendArrow trend={trend} named />}
        {q ? <>
          {q.price !== null && <span title={q.long}>${q.price.toFixed(2)} <small>{q.short}{q.noTradeYet ? ' · no pre-market trade yet' : ''}</small></span>}
          {q.pct !== null && <span className={q.pct >= 0 ? 'vol-up' : 'vol-down'} aria-label={`Pre-market change ${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(1)}%`}>{q.pct >= 0 ? '+' : ''}{q.pct.toFixed(1)}%</span>}
        </> : <>
          {a?.price != null && <span>${a.price.toFixed(2)}</span>}
          {a?.pctChange != null && <span className={a.pctChange >= 0 ? 'vol-up' : 'vol-down'}>{a.pctChange >= 0 ? '+' : ''}{a.pctChange.toFixed(1)}%</span>}
        </>}
        <button className="viz-close" onClick={onClose}>Close</button>
      </div>
      <p className="viz-sub">
        {row.isWatch ? 'On your watchlist: flagged at 1.2x.' : 'Not on your watchlist: flagged at 2.0x.'}
        {(sig || row.signal === 'newsvol') && <> <span className="vol-signal solid" title={sig?.title}>News</span></>}
        {sig && <> {sig.title}</>}
        {row.thin && <> <span className="vol-tag">thin</span> small baseline, ratio is noisy.</>}
      </p>
      {onTickerSince && (
        <div className="vol-ticker-since">
          <SinceControl label="Start time" ariaLabel={'Start time for ' + displayTicker(ticker)} value={override ?? null}
            onChange={(v) => onTickerSince(ticker, v)} onDefault={() => onTickerSince(ticker, null)} />
          {override !== undefined && (
            <p className="vol-since-note">Custom start: {sinceChoiceText(override)}{typeof override === 'number' ? ' ET' : ''} (global is {sinceChoiceText(globalSince)}).</p>
          )}
        </div>
      )}
      <h4>{sinceMin !== null ? 'Cumulative volume vs normal (full day · start ' + sinceText + ')' : 'Cumulative volume vs normal (today)'}</h4>
      {overlays && (() => {
        const ov = buildDetailOverlays(ticker, feed, overlays.sectors, overlays.toggles, overlays.metaEnabled, sinceMin)
        return <>
          <VolumeSparkline points={curve} spikes={row.spikes} sessionDate={feed.state.sessionDate} ticker={displayTicker(ticker)} startMin={sinceMin}
            overlays={ov.lines} overlayLegend={ov.legend} split splitOverlays={ov.splitLines} blocks={myBlocks} blockTicker={displayTicker(ticker)} blockFeed={interestFeed} />
          <OverlayChips toggles={overlays.toggles} onToggle={overlays.onToggle} />
        </>
      })()}
      {!overlays && <VolumeSparkline points={curve} spikes={row.spikes} sessionDate={feed.state.sessionDate} ticker={displayTicker(ticker)} startMin={sinceMin} blocks={myBlocks} blockTicker={displayTicker(ticker)} blockFeed={interestFeed} />}
      {blocksApply && (
        <div className="vol-blocks-today tlb">
          <h4>Blocks today{myBlocks.length ? ' (' + myBlocks.length + ')' : ''}</h4>
          {myBlocks.length === 0 ? (
            <p className="viz-sub">No block trades{Number(minBlock) > 0 ? ' of ' + MIN_BLOCKS.find(([v]) => v === minBlock)![1].replace('≥ ', '') + ' or more' : ''} today.</p>
          ) : (
            <ul className="vol-blocks-list">
              {myBlocks.map(b => (
                <li key={b.tradeId} title={blockDetailLabel(b, displayTicker(ticker))}>
                  <BlockMark block={b} contrast />
                  <span>{fmtTimeET(Date.parse(b.timestamp))} ET</span>
                  <span>{sharesText(b.size)}</span>
                  <span>{priceText(b.price)}</span>
                  <span>{sideWord(b)}</span>
                  <span>{poolWord(b)}</span>
                  <span>{b.pctAdv == null ? '' : (b.pctAdv < 0.1 ? b.pctAdv.toFixed(3) : b.pctAdv.toFixed(1)) + '% ADV'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="viz-sub">
        {sinceMin === null ? <>
          {crossed.length ? `Crossed ${crossed.join(', ')} ET.` : 'Has not crossed 1.2x today.'}
          {a && <> Volume {fmtVol(a.cumVol)} vs normal {fmtVol(a.baseCumVol)} by {fmtTimeET(Date.parse(a.detectedAt))}.</>}
        </> : row.noData ? 'No volume data since ' + sinceText + '.' : <>
          {row.crossedAtMs !== null
            ? 'Crossed ' + row.threshold.toFixed(1) + 'x at ' + fmtTimeET(row.crossedAtMs) + ' ET.'
            : 'Has not crossed ' + row.threshold.toFixed(1) + 'x since ' + sinceText + '.'}
          {' Volume ' + fmtVol(row.windowCumVol ?? null) + ' vs normal ' + fmtVol(row.windowBaseCumVol ?? null) + ' since ' + sinceText}
          {a ? ' (by ' + fmtTimeET(Date.parse(a.detectedAt)) + ').' : '.'}
        </>}
      </p>
      {overlays && (() => {
        const sp = splitCurveAtStart(curve, sinceMin)
        if (!sp || !(sp.atStart.base > 0 || sp.atStart.cum > 0)) return null
        const r = sp.atStart.base > 0 ? ' (' + fmtRatio(sp.atStart.cum / sp.atStart.base) + ')' : ''
        return <p className="viz-sub vol-split-before">Before {fmtMinEt(sp.start)}: {fmtVol(sp.atStart.cum)} vs normal {fmtVol(sp.atStart.base)}{r}.</p>
      })()}
      {trend && <p className="viz-sub vol-trend-line">{trend.trend && <TrendArrow trend={trend} />} {trend.text}</p>}
      {row.spikes.length > 0 && (
        <ul className="vol-detail-spikes">
          {row.spikes.map(s => <li key={s.alertId}><i className={`vol-diamond${s.strict10 ? ' strict' : ''}`} /> Spike {s.volMult?.toFixed(1)}x vol, {(s.ret5ExcessPct ?? 0) >= 0 ? '+' : ''}{s.ret5ExcessPct?.toFixed(1)}% vs SPY, {fmtTimeET(Date.parse(s.detectedAt))}{s.newsPrior120m ? '' : ' (unexplained)'}</li>)}
        </ul>
      )}
      <h4>News in the prior 120 min</h4>
      {a?.newsPrior120m ? (
        <p className="viz-sub">{a.newsAt ? `${fmtTimeET(Date.parse(a.newsAt))} ET: ` : ''}{a.newsHeadline ?? 'News reported by the detector.'}</p>
      ) : <p className="viz-sub">None reported by the detector.</p>}
      {list.map(s => (
        <div key={s.id} className="viz-story">
          <small>{levelOf(s.importance)} · {fmtTimeET(Date.parse(s.publishedDate))}</small>
          <button className={`viz-story-h lvl-${levelOf(s.importance) === 'High' ? 'high' : levelOf(s.importance) === 'Medium' ? 'mid' : 'low'}`}
            aria-expanded={openId === s.id} onClick={() => setOpenId(id => (id === s.id ? null : s.id))}>
            <span className="accordion-chevron">{openId === s.id ? '▾' : '▸'}</span>{s.headline}
          </button>
          {openId === s.id && renderStory(s)}
        </div>
      ))}
      <button className="viz-close vol-open-news" onClick={() => onOpenNews(ticker)}>Open news for {ticker}</button>
    </div>
  )
}
