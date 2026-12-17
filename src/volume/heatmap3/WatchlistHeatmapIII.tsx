import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { NewsArticle } from '../../djStory'
import type { WatchlistHeatmapProps } from '../../WatchlistHeatmap'
import { EmptyFeed, fmtTimeET, Segmented, useSavedWindow, WINDOWS, windowStartMs, type WatchlistVizProps, type Win } from '../../WatchlistTimeline'
import { heatmapCounts, levelOf, shownMs, type TickerCount } from '../../watchlistViz'
import { fmtDayChange } from '../../heatmapBadge'
import type { VolumeFeed } from '../useVolumeFeed'
import { normTicker, TIER_NAME, type FeedState } from '../volumeModel'
import { VolumeSparkline } from '../volumeParts'
import { VolumeStripe } from '../VolumeStripe'
import { feedStatusLine, stripeFill, stripeTicks, type GaugeGeom, type StripeInfo } from '../stripeModel'
import { selectVolumeOnly } from '../volumeOnlyModel'
import { VolumeOnlyTiles } from '../VolumeOnlyRow'
import { dayChangeDir } from '../boxDayChange'
import { devSourceWarning } from '../volumeSource'
import { sessionBasis, type SessionBasis } from './preMarket'
import { fmtClock, type NewsLevel } from './newsVolume'
import { loadSeen, LAST_SEEN_KEY, markSeen, newLabel, pruneSeen, saveSeen, type SeenMap, type StorageLike } from './lastSeen'
import { detectEvents, emptyMemo, emptyQueue, takeAnnouncement, type StoryEvent } from './events'
import { sparkNews } from './sparkNews'
import { ageSentence, changeLabel, fmtX, recentSentence, storiesOf, tileModel, type TileModel, type ViewCtx } from './viewModel'
import { Hm3Map } from './Hm3Map'
import type { HeadlineTip } from './headlineTip'
import { latestNews, tickerItemsOf } from './tickerNews'
import { NewsTicker } from './NewsTicker'
import '../dayChange.css'
import '../boxPrice.css'
import './heatmap3.css'

export interface WatchlistHeatmapIIIProps extends WatchlistVizProps {
  volumeFeed: VolumeFeed
  /**
   * The app's WatchlistHeatmap, passed as to Heatmap II so App wires both the same way. Heatmap III draws its own map
   * (Hm3Map: held layout, NEW markers, new palette) and does not render this.
   */
  Heatmap: ComponentType<WatchlistHeatmapProps>
  /** The heatmap's headline helpers (src/heatmapHeadlineTip.ts), passed in for the same bundling reason (headlineTip.ts). */
  headlineTip: HeadlineTip
}

const SAMPLE: StripeInfo = {
  state: 'ok', fill: stripeFill(1.5), tier: 1, capped: false, ratio: 1.5, thin: false, asOfMs: null, threshold: 1.2,
  isWatch: true, firstCrossed: { at12: null, at2: null, at5: null }, ticks: stripeTicks(1.2), label: '', tooltip: '',
}
const SAMPLE_GEOM: GaugeGeom = { width: 10, right: 4, top: 1, bottom: 1, trackH: 24, labels: [], reserve: 0 }
const storage = (): StorageLike | null => (typeof localStorage === 'undefined' ? null : localStorage)
const usable = (r: number | null | undefined): number | null => (r != null && Number.isFinite(r) && r > 0 ? r : null)

// LOCAL TESTING ONLY (vite dev): the status line also says why volume stays empty (as Heatmap II).
function withSourceWarning(line: typeof feedStatusLine): typeof feedStatusLine {
  const w = devSourceWarning(import.meta.env)
  return w ? (feed, nowMs) => `${line(feed, nowMs)} · ${w}` : line
}

/** Last-seen times per ticker, kept in localStorage and followed across tabs (storage event). */
function useSeen(watching: string[]): [SeenMap, (tickers: string[]) => void] {
  const [seen, setSeen] = useState<SeenMap>(() => loadSeen(storage()))
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === LAST_SEEN_KEY) setSeen(loadSeen(storage())) }
    window.addEventListener('storage', on)
    return () => window.removeEventListener('storage', on)
  }, [])
  const wKey = watching.map(normTicker).sort().join('|')
  useEffect(() => {
    if (!watching.length) return
    setSeen(s => {
      const p = pruneSeen(s, watching)
      if (Object.keys(p).length !== Object.keys(s).length) saveSeen(storage(), p)
      return p
    })
  }, [wKey])
  const mark = (tickers: string[]) => setSeen(s => {
    const n = markSeen(s, tickers, Date.now())
    saveSeen(storage(), n)
    return n
  })
  return [seen, mark]
}

/**
 * Watchlist Heatmap III (docs/volume/HEATMAP_III_DESIGN.md): Heatmap II's news map and volume gauge, plus the
 * news-to-volume sequence, a held layout, NEW markers, a bottom news ticker and previous-session handling before the
 * open, in Heatmap II's red / amber importance colours. The whole Apollo watchlist, one map (no lists, no visual
 * alerts: Michael, Dec 17). Reads the App-level volume feed only.
 */
export default function WatchlistHeatmapIII({ volumeFeed, Heatmap: _appHeatmap, headlineTip, ...viz }: WatchlistHeatmapIIIProps) {
  const { feed, nowMs, watching, displayTicker, renderStory } = viz
  const { version, state, watch, phase } = volumeFeed
  const [win, setWin] = useSavedWindow('watchlistHeatmap3Window')
  const [sel, setSel] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<number | null>(null)
  const [seen, markSeenNow] = useSeen(watching)
  const [announce, setAnnounce] = useState('')
  const belowRef = useRef<HTMLDivElement>(null)

  const basis: SessionBasis = sessionBasis({ state, phase }, nowMs)
  const ctx: ViewCtx = { state, watch, phase, nowMs, basis, seen }
  const sinceMs = windowStartMs(win, nowMs)
  const span = win === 'session' ? 'this session' : win === '30' ? 'in the last 30 min' : 'in the last hour'
  const counts = useMemo(() => heatmapCounts(feed, sinceMs), [feed, sinceMs])
  const tiles = useMemo(() => new Map(counts.map(c => [c.ticker, tileModel(ctx, c.ticker, storiesOf(c, headlineTip))])),
    // version changes on every applied flush (state is a mutable object kept in a ref).
    [version, state, watch, phase, nowMs, counts, seen, basis.prev])

  // ── Bottom news ticker: the newest High / Medium stories in the window ──
  const news = latestNews(tickerItemsOf(counts, headlineTip), sinceMs)

  // ── Selection, NEW markers ──
  const select = (t: string) => {
    const opening = sel !== t
    setSel(opening ? t : null)
    setOpenKey(null)
    if (opening) markSeenNow([t])
  }
  const selTile = sel !== null ? tiles.get(sel) : undefined
  // Stories arriving while a tile is open are seen.
  useEffect(() => { if (sel !== null && selTile && selTile.newN > 0) markSeenNow([sel]) }, [sel, selTile?.newN])

  // ── Events for the polite live region (new High stories, new 2.0x crossings) ──
  const sessionCounts = useMemo(() => heatmapCounts(feed), [feed])
  const memoRef = useRef(emptyMemo())
  const queueRef = useRef(emptyQueue())
  const lastAnnRef = useRef(0)
  const livePhase = !basis.prev && (phase === 'live' || phase === 'stale')
  useEffect(() => {
    const stories: StoryEvent[] = sessionCounts.flatMap(c => c.stories.map(g => ({
      key: `${g.key}:${normTicker(c.ticker)}`, ticker: normTicker(c.ticker), level: levelOf(g.importance) as NewsLevel, ms: shownMs(g.latest),
    })))
    const ratios = new Map<string, number | null>()
    if (livePhase) for (const t of watch) ratios.set(t, usable(state.latest.get(t)?.cumRatio))
    const d = detectEvents(memoRef.current, stories, ratios, Date.now())
    memoRef.current = d.memo
    const q = queueRef.current
    queueRef.current = { high: [...q.high, ...d.newHigh.map(s => s.ticker)], crossed: [...q.crossed, ...d.crossed] }
  }, [version, sessionCounts, livePhase])
  useEffect(() => {
    const id = setInterval(() => {
      const r = takeAnnouncement(queueRef.current, lastAnnRef.current, Date.now(), displayTicker)
      if (r.text) { setAnnounce(r.text); queueRef.current = r.queue; lastAnnRef.current = r.lastAt }
    }, 2000)
    return () => clearInterval(id)
  }, [displayTicker])

  // ── Quiet names and the "Volume, no news" row (none on previous-session values) ──
  const counted = new Set(counts.map(c => c.ticker))
  const allQuiet = [...new Set([...watching, ...feed.map(r => r.ticker)])].filter(t => !counted.has(t))
  const showing = useRef(new Map<Win, Set<string>>())
  const voTiles = basis.prev ? [] : selectVolumeOnly({ state, watch, phase }, allQuiet, watching, showing.current.get(win) ?? new Set(), nowMs)
  showing.current.set(win, new Set(voTiles.map(t => t.key)))
  const tiled = new Set(voTiles.map(t => t.ticker))
  const quiet = allQuiet.filter(t => !tiled.has(t))

  if (feed.length === 0 && voTiles.length === 0) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const sc = sel !== null ? counts.find(c => c.ticker === sel) ?? null : null
  const rowSel = !sc && sel !== null && tiled.has(sel) ? sel : null
  const status = (import.meta.env.DEV ? withSourceWarning(feedStatusLine) : feedStatusLine)(volumeFeed, nowMs)

  return (
    <div className="viz hm3">
      {basis.banner && <p className="hm3-banner hm3-banner--prior" role="status"><span className="hm3-prior-icon" aria-hidden="true">⚠</span>{basis.banner}</p>}
      <div className="viz-legend">
        <span><i className="viz-swatch hm3-high" />High importance stories</span>
        <span><i className="viz-swatch hm3-mid" />Medium importance stories</span>
        <span>Box size = number of High + Medium stories · Low stories not shown</span>
        <span><span className="hm3-new">NEW</span> stories since you last opened the box</span>
        <span>Bottom line: lead headline age (bold under 15 min) · vol since headline vs normal for the same stretch (timing only) · 15m = last 15 min vs normal</span>
        <span>▲ ▼ day price change (colour = price move only)</span>
      </div>

      <div className="viz-heat-layout">
        <div className="hm3-maps" style={{ flex: '999 1 520px', minWidth: 0 }}>
          <Hm3Map mapKey={win} counts={counts} tiles={tiles} displayTicker={displayTicker} sel={sel} onSelect={select}
            selHold={sel !== null} tip={headlineTip} below={belowRef}
            emptyText={`No High or Medium stories ${span}.`} ariaLabel="Watchlist news heatmap III" />
        </div>

        <div className="viz-side-col">
          <div className="viz-window-box">
            <Segmented label="Window" options={WINDOWS} value={win} onChange={setWin} />
          </div>
          <aside className="viz-side">
            {sc && selTile ? (
              <>
                <h3>{displayTicker(sc.ticker)}</h3>
                <SideVolume m={selTile} state={state} basis={basis} stories={storiesOf(sc, headlineTip)} displayTicker={displayTicker} />
                <div className="viz-counts">
                  <span className="hm3-tag hm3-high">{sc.high} High</span>
                  <span className="hm3-tag hm3-mid">{sc.medium} Medium</span>
                </div>
                <StoryList c={sc} openKey={openKey} setOpenKey={setOpenKey} renderStory={renderStory} />
              </>
            ) : rowSel !== null ? (
              <>
                <h3>{displayTicker(rowSel)}</h3>
                <SideVolume m={tileModel(ctx, rowSel, [])} state={state} basis={basis} stories={[]} displayTicker={displayTicker} />
                <p className="viz-sub">No High or Medium news {span}.</p>
              </>
            ) : (
              <>
                <h3>Stories</h3>
                <p className="viz-sub">Click a box or a news ticker item to list its High and Medium stories here. Opening a box marks its stories seen.</p>
              </>
            )}
          </aside>
        </div>
      </div>
      <p className="hm3-sr" aria-live="polite">{announce}</p>
      {/* Everything under the map, the ticker included, is kept free when the map fills the window (Hm3Map `below`). */}
      <div ref={belowRef}>
        <div className="vstripe-legend vstripe-legend-below">
          <span>
            <span className="vstripe-sample" aria-hidden="true"><VolumeStripe info={SAMPLE} geom={SAMPLE_GEOM} /></span>
            Volume gauge (inside each box) = today's volume vs normal for this time of day. The bold line is 1x (normal). Half full = 1x, three quarters = 2x, full = 4x or more.
          </span>
          <span className="vstripe-status">{status}{basis.prev ? ` · values shown are the ${basis.closeLabel}` : ''}{volumeFeed.error ? ` (${volumeFeed.error})` : ''}</span>
        </div>
        {voTiles.length > 0 && <VolumeOnlyTiles tiles={voTiles} span={span} selected={sel} onSelect={select} displayTicker={displayTicker} />}
        {quiet.length > 0 && (
          <p className="viz-quiet">No High or Medium news {span}: <b>{quiet.map(displayTicker).join(', ')}</b></p>
        )}
        <NewsTicker items={news} nowMs={nowMs} tiles={tiles} sel={sel} onSelect={select} displayTicker={displayTicker} span={span} resetKey={win} />
      </div>
    </div>
  )
}

/** The side panel's volume block: every number with its time basis, and the curve with the story flags. */
export function SideVolume({ m, state, basis, stories, displayTicker }: {
  m: TileModel; state: FeedState; basis: SessionBasis; stories: ReturnType<typeof storiesOf>; displayTicker: (t: string) => string
}) {
  const info = m.info
  const times = ([[1.2, info.firstCrossed.at12], [2, info.firstCrossed.at2], [5, info.firstCrossed.at5]] as const).filter(([, ms]) => ms !== null)
  const spikes = state.spikes.filter(s => s.ticker === m.key)
  const basisWord = m.prev ? basis.closeLabel : info.state === 'closed' ? 'final' : info.state === 'stale' ? 'delayed' : 'today'
  // Before the open: "Pre-market $121.24 at 7:34 AM ET" or "Dec 15 close $119.22 · no pre-market trade yet".
  const q = m.quote
  const price = m.price.kind === 'none' ? null
    : m.price.kind === 'preMarket' && q ? `${q.word === 'live' ? 'Live' : 'Pre-market'} ${m.price.text} at ${q.long.replace(/^\S+ /, '')}`
    : m.price.kind === 'prevClose' ? `${basis.closeLabel} ${m.price.text}${m.price.noTradeYet ? ' · no pre-market trade yet' : ''}`
    : `${m.price.kind === 'stale' ? 'Price, delayed' : 'Price'} ${m.price.text}`
  const pricePrev = m.prev && m.price.kind !== 'preMarket'
  return (
    <div className="hm3-side">
      {info.ratio === null ? <small>{info.label}</small> : (
        <span className={m.prev ? 'hm3-prev' : undefined}>
          Volume <b>{fmtX(info.ratio)}</b> normal · {TIER_NAME[info.tier]} · flag level {info.threshold.toFixed(1)}x · {basisWord}
        </span>
      )}
      {(price || m.pct !== null) && (
        <span className={pricePrev ? 'hm3-prev' : undefined}>
          {price}{price && m.pct !== null ? ' · ' : ''}
          {m.pct !== null && <>{changeLabel(m)} <span className={`hm3-pct hm3-${dayChangeDir(m.pct)}`}>{`${fmtDayChange(m.pct).arrow} ${fmtDayChange(m.pct).num}`.trim()}</span></>}
        </span>
      )}
      {m.lead && <span>Lead headline: {ageSentence(m)}{m.newN > 0 && <span className="hm3-new">{newLabel(m.newN)}</span>}</span>}
      {m.volSince && <span className={m.prev ? 'hm3-prev' : undefined}>{m.volSince.label}</span>}
      <span className={m.prev ? 'hm3-prev' : undefined}>{recentSentence(m)}</span>
      {!m.prev && times.length > 0 && <small>{times.map(([lvl, ms]) => `first ≥ ${lvl.toFixed(1)}x at ${fmtClock(ms!)} ET`).join(' · ')}</small>}
      {info.thin && <small>Thin baseline, ratio is noisy.</small>}
      {m.points.length >= 2 && (
        <VolumeSparkline points={m.points} spikes={spikes} sessionDate={state.sessionDate} ticker={displayTicker(m.ticker)}
          news={m.prev ? undefined : sparkNews(stories, state.sessionDate, m.lead)} />
      )}
      {m.prev && m.points.length >= 2 && <small>Curve: the {basis.closeLabel} session.</small>}
      <small>Volume after a headline is timing only: it does not say what moved the stock.</small>
    </div>
  )
}

function StoryList({ c, openKey, setOpenKey, renderStory }: {
  c: TickerCount<NewsArticle>; openKey: number | null; setOpenKey: (f: (k: number | null) => number | null) => void
  renderStory: (a: NewsArticle) => ReactNode
}) {
  return (
    <>
      {c.stories.map(g => {
        const level = levelOf(g.importance)
        const open = openKey === g.key
        return (
          <div key={g.key} className="viz-story">
            <small><span className={`hm3-tag ${level === 'High' ? 'hm3-high' : 'hm3-mid'}`}>{level}</span> {fmtTimeET(shownMs(g.latest))}{g.times.length > 1 ? ` · updated ${g.times.length}×` : ''}</small>
            <button className="viz-story-h" aria-expanded={open} onClick={() => setOpenKey(k => (k === g.key ? null : g.key))}>
              <span className="accordion-chevron">{open ? '▾' : '▸'}</span>{g.latest.headline}
            </button>
            {open && renderStory(g.latest)}
          </div>
        )
      })}
    </>
  )
}
