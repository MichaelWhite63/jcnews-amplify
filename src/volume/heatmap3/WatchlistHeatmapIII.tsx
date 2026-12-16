import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { NewsArticle } from '../../djStory'
import type { WatchlistHeatmapProps } from '../../WatchlistHeatmap'
import { EmptyFeed, fmtTimeET, Segmented, useSavedWindow, WINDOWS, windowStartMs, type WatchlistVizProps, type Win } from '../../WatchlistTimeline'
import { heatmapCounts, levelOf, shownMs, type TickerCount } from '../../watchlistViz'
import { fmtDayChange } from '../../heatmapBadge'
import type { VolumeFeed } from '../useVolumeFeed'
import { useSavedSetting } from '../useSavedSetting'
import { titleOwner } from '../titleOwner'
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
import { DEFAULT_HALF_LIFE, HALF_LIVES, rankUrgency, STRIP_SIZE, type HalfLife, type UrgencyInput } from './urgency'
import { loadSeen, LAST_SEEN_KEY, markSeen, newLabel, pruneSeen, saveSeen, type SeenMap, type StorageLike } from './lastSeen'
import { ALL_ID, groupSections, inList, listName, LISTS_KEY, parseLists, pruneToWatchlist, serializeLists, type ListsState } from './lists'
import {
  ALERT_SPIKE_WINDOW_MS, detectEvents, emptyMemo, emptyQueue, fireAlerts, FLASH_MS, flashing, takeAnnouncement,
  type FiredAlert, type StoryEvent,
} from './alerts'
import { sparkNews } from './sparkNews'
import { ageSentence, changeLabel, fmtX, recentSentence, storiesOf, tileModel, type TileModel, type ViewCtx } from './viewModel'
import { Hm3Map } from './Hm3Map'
import type { HeadlineTip } from './headlineTip'
import { NeedsAttention } from './NeedsAttention'
import { ListMembership, ListsBar } from './ListsBar'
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

const OFF_ON = ['off', 'on'] as const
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

/** The user's lists (localStorage, followed across tabs), pruned to the watchlist. */
function useLists(watching: string[]): [ListsState, (f: (s: ListsState) => ListsState) => void] {
  const read = () => { try { return parseLists(storage()?.getItem(LISTS_KEY) ?? null) } catch { return parseLists(null) } }
  const [lists, setState] = useState<ListsState>(read)
  const update = (f: (s: ListsState) => ListsState) => setState(s => {
    const n = f(s)
    if (n !== s) { try { storage()?.setItem(LISTS_KEY, serializeLists(n)) } catch {} }
    return n
  })
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === LISTS_KEY) setState(read()) }
    window.addEventListener('storage', on)
    return () => window.removeEventListener('storage', on)
  }, [])
  const wKey = watching.map(normTicker).sort().join('|')
  useEffect(() => { update(s => pruneToWatchlist(s, watching)) }, [wKey])
  return [lists, update]
}

/**
 * Watchlist Heatmap III (docs/volume/HEATMAP_III_DESIGN.md): Heatmap II's news map and volume gauge, plus the
 * news-to-volume sequence, a held layout, NEW markers, a "Needs attention" strip, lists, visual-only alerts and
 * previous-session handling before the open, in Heatmap II's red / amber importance colours. Reads the App-level volume feed only.
 */
export default function WatchlistHeatmapIII({ volumeFeed, Heatmap: _appHeatmap, headlineTip, ...viz }: WatchlistHeatmapIIIProps) {
  const { feed, nowMs, watching, displayTicker, renderStory } = viz
  const { version, state, watch, phase } = volumeFeed
  const [win, setWin] = useSavedWindow('watchlistHeatmap3Window')
  const [sel, setSel] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<number | null>(null)
  const [lists, setLists] = useLists(watching)
  const [seen, markSeenNow] = useSeen(watching)
  const [halfLife, setHalfLife] = useSavedSetting<HalfLife>('heatmap3.halfLife', HALF_LIVES, DEFAULT_HALF_LIFE)
  const [groupSetting, setGroupSetting] = useSavedSetting('heatmap3.group', OFF_ON, 'off')
  const [alertSetting, setAlertSetting] = useSavedSetting('heatmap3.alerts', OFF_ON, 'off')
  const [muted, setMuted] = useState(false)
  const [announce, setAnnounce] = useState('')
  const [active, setActive] = useState<FiredAlert[]>([])
  const [, setTick] = useState(0)
  const belowRef = useRef<HTMLDivElement>(null)
  const grouped = groupSetting === 'on'
  const alertsOn = alertSetting === 'on' && !muted

  const basis: SessionBasis = sessionBasis({ state, phase }, nowMs)
  const ctx: ViewCtx = { state, watch, phase, nowMs, basis, seen }
  const sinceMs = windowStartMs(win, nowMs)
  const span = win === 'session' ? 'this session' : win === '30' ? 'in the last 30 min' : 'in the last hour'
  const countsAll = useMemo(() => heatmapCounts(feed, sinceMs), [feed, sinceMs])
  const sel3 = lists.selected
  const listFilter = (t: string) => sel3 === ALL_ID || inList(lists, sel3, t, watching)
  const counts = countsAll.filter(c => listFilter(c.ticker))
  const tiles = useMemo(() => new Map(counts.map(c => [c.ticker, tileModel(ctx, c.ticker, storiesOf(c, headlineTip))])),
    // version changes on every applied flush (state is a mutable object kept in a ref).
    [version, state, watch, phase, nowMs, countsAll, sel3, lists, seen, basis.prev])

  // ── Needs attention ──
  const ranked = rankUrgency(counts.flatMap((c): UrgencyInput[] => {
    const m = tiles.get(c.ticker)
    if (!m?.lead) return []
    return [{ ticker: c.ticker, level: m.lead.level, storyMs: m.lead.ms, volSince: m.volSince?.ratio ?? null, prev: m.prev }]
  }), nowMs, Number(halfLife), STRIP_SIZE)

  // ── Selection, NEW markers ──
  const select = (t: string) => {
    const opening = sel !== t
    setSel(opening ? t : null)
    setOpenKey(null)
    if (opening) {
      markSeenNow([t])
      setActive(a => a.filter(x => x.ticker !== normTicker(t)))
    }
  }
  const selTile = sel !== null ? tiles.get(sel) : undefined
  // Stories arriving while a tile is open are seen.
  useEffect(() => { if (sel !== null && selTile && selTile.newN > 0) markSeenNow([sel]) }, [sel, selTile?.newN])

  // ── Events: live region and visual-only alerts ──
  const sessionCounts = useMemo(() => heatmapCounts(feed), [feed])
  const memoRef = useRef(emptyMemo())
  const cooldownRef = useRef(new Map<string, number>())
  const queueRef = useRef(emptyQueue())
  const lastAnnRef = useRef(0)
  const livePhase = !basis.prev && (phase === 'live' || phase === 'stale')
  useEffect(() => {
    const stories: StoryEvent[] = sessionCounts.flatMap(c => c.stories.map(g => ({
      key: `${g.key}:${normTicker(c.ticker)}`, ticker: normTicker(c.ticker), level: levelOf(g.importance) as NewsLevel, ms: shownMs(g.latest),
    })))
    const ratios = new Map<string, number | null>()
    if (livePhase) for (const t of watch) ratios.set(t, usable(state.latest.get(t)?.cumRatio))
    const now = Date.now()
    const d = detectEvents(memoRef.current, stories, ratios, now)
    memoRef.current = d.memo
    const q = queueRef.current
    queueRef.current = {
      high: [...q.high, ...d.newHigh.filter(s => listFilter(s.ticker)).map(s => s.ticker)],
      crossed: [...q.crossed, ...d.crossed.filter(listFilter)],
    }
    if (!alertsOn) return
    const lastStory = new Map<string, number>()
    for (const s of stories) if (now - s.ms >= 0) lastStory.set(s.ticker, Math.max(lastStory.get(s.ticker) ?? -Infinity, s.ms))
    const r = fireAlerts(cooldownRef.current, d, {
      nowMs: now, live: livePhase, inList: listFilter,
      ratioOf: t => usable(state.latest.get(t)?.cumRatio),
      recentSpike: t => state.spikes.some(s => s.ticker === t && now - Date.parse(s.detectedAt) <= ALERT_SPIKE_WINDOW_MS),
      lastStoryMs: t => lastStory.get(t) ?? null,
    })
    cooldownRef.current = r.cooldown
    if (r.fired.length) setActive(a => [...r.fired, ...a.filter(x => !r.fired.some(f => f.ticker === x.ticker))])
  }, [version, sessionCounts, livePhase, alertsOn, sel3, lists])
  useEffect(() => {
    const id = setInterval(() => {
      const r = takeAnnouncement(queueRef.current, lastAnnRef.current, Date.now(), displayTicker)
      if (r.text) { setAnnounce(r.text); queueRef.current = r.queue; lastAnnRef.current = r.lastAt }
    }, 2000)
    return () => clearInterval(id)
  }, [displayTicker])
  // Alerts outline their tile for FLASH_MS; the title counts the alerts not yet opened (cleared on Mute / off).
  const flash = alertsOn ? flashing(active, Date.now()) : new Set<string>()
  useEffect(() => {
    if (!flash.size) return
    const id = setTimeout(() => setTick(t => t + 1), FLASH_MS)
    return () => clearTimeout(id)
  }, [active])
  useEffect(() => { if (!alertsOn) setActive([]) }, [alertsOn])
  useEffect(() => { titleOwner.setAlertPrefix(alertsOn && active.length ? `⚑${active.length}` : '') }, [alertsOn, active.length])
  useEffect(() => () => titleOwner.setAlertPrefix(''), [])

  // ── Quiet names and the "Volume, no news" row (selected list; none on previous-session values) ──
  const counted = new Set(counts.map(c => c.ticker))
  const allQuiet = [...new Set([...watching, ...feed.map(r => r.ticker)])].filter(t => !counted.has(t) && listFilter(t))
  const showing = useRef(new Map<Win, Set<string>>())
  const voTiles = basis.prev ? [] : selectVolumeOnly({ state, watch, phase }, allQuiet, watching, showing.current.get(win) ?? new Set(), nowMs)
  showing.current.set(win, new Set(voTiles.map(t => t.key)))
  const tiled = new Set(voTiles.map(t => t.ticker))
  const quiet = allQuiet.filter(t => !tiled.has(t))

  if (feed.length === 0 && voTiles.length === 0) return <EmptyFeed watching={watching} displayTicker={displayTicker} />

  const sc = sel !== null ? counts.find(c => c.ticker === sel) ?? null : null
  const rowSel = !sc && sel !== null && tiled.has(sel) ? sel : null
  const curListName = listName(lists, sel3)
  const status = (import.meta.env.DEV ? withSourceWarning(feedStatusLine) : feedStatusLine)(volumeFeed, nowMs)
  const mapProps = { tiles, displayTicker, sel, onSelect: select, flashing: flash, selHold: sel !== null, tip: headlineTip }

  // "Group by list": one titled map per list (a name in two lists is in both), then Other.
  const sections = grouped ? groupSections(lists, watching).filter(s => sel3 === ALL_ID || s.id === sel3) : []
  const listed = new Set(lists.lists.flatMap(l => l.tickers))
  const sectionCounts = (id: string, tickers: string[]) => {
    const keys = new Set(tickers)
    return counts.filter(c => (id === 'other' ? !listed.has(normTicker(c.ticker)) : keys.has(normTicker(c.ticker))))
  }
  const totalStories = Math.max(1, counts.reduce((a, c) => a + c.total, 0))

  return (
    <div className="viz hm3">
      {basis.banner && <p className="hm3-banner hm3-banner--prior" role="status"><span className="hm3-prior-icon" aria-hidden="true">⚠</span>{basis.banner}</p>}
      <ListsBar lists={lists} setLists={setLists} watching={watching} grouped={grouped}
        setGrouped={on => setGroupSetting(on ? 'on' : 'off')} displayTicker={displayTicker} />
      <div className="hm3-bar">
        <Segmented label="Alerts" options={[['off', 'Off'], ['on', 'On']]} value={alertSetting} onChange={v => { setAlertSetting(v); setMuted(false) }} />
        {alertSetting === 'on' && (
          <button className="hm3-btn" aria-pressed={muted} onClick={() => setMuted(m => !m)}>{muted ? 'Unmute alerts' : 'Mute alerts'}</button>
        )}
        <span>Visual only: outline, Needs attention entry, tab-title count. No sound.</span>
        <button className="hm3-btn" onClick={() => markSeenNow(counts.map(c => c.ticker))}>Mark all seen</button>
      </div>
      <NeedsAttention ranked={ranked} tiles={tiles} alerts={alertsOn ? active : []} halfLife={halfLife} setHalfLife={setHalfLife}
        sel={sel} onSelect={select} displayTicker={displayTicker} listName={curListName} />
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
          {!grouped ? (
            <Hm3Map {...mapProps} mapKey={`${win}|${sel3}`} counts={counts} below={belowRef}
              emptyText={`No High or Medium stories ${span}${sel3 === ALL_ID ? '' : ` in ${curListName}`}.`}
              ariaLabel={`Watchlist news heatmap III, ${curListName}`} />
          ) : sections.length === 0 ? (
            <p className="viz-empty">No lists yet: use Edit lists to make one.</p>
          ) : sections.map(s => {
            const sc2 = sectionCounts(s.id, s.tickers)
            const total = sc2.reduce((a, c) => a + c.total, 0)
            return (
              <section key={s.id} className="hm3-group" aria-label={s.name}>
                <h4>{s.name} ({s.tickers.length} {s.tickers.length === 1 ? 'name' : 'names'})</h4>
                <Hm3Map {...mapProps} mapKey={`${win}|group|${s.id}`} counts={sc2} also={s.also}
                  height={total ? Math.max(200, Math.round((560 * total) / totalStories)) : 80}
                  emptyText={`No High or Medium stories ${span}.`} ariaLabel={`${s.name} news heatmap`} />
              </section>
            )
          })}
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
                <ListMembership lists={lists} setLists={setLists} ticker={sc.ticker} watching={watching} />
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
                <ListMembership lists={lists} setLists={setLists} ticker={rowSel} watching={watching} />
                <p className="viz-sub">No High or Medium news {span}.</p>
              </>
            ) : (
              <>
                <h3>Stories</h3>
                <p className="viz-sub">Click a box or a Needs attention name to list its High and Medium stories here. Opening a box marks its stories seen.</p>
              </>
            )}
          </aside>
        </div>
      </div>
      <div ref={belowRef}>
        <div className="vstripe-legend vstripe-legend-below">
          <span>
            <span className="vstripe-sample" aria-hidden="true"><VolumeStripe info={SAMPLE} geom={SAMPLE_GEOM} /></span>
            Volume gauge (inside each box) = today's volume vs normal for this time of day. The bold line is 1x (normal). Half full = 1x, three quarters = 2x, full = 4x or more.
          </span>
          <span className="vstripe-status">{status}{basis.prev ? ` · values shown are the ${basis.closeLabel}` : ''}{volumeFeed.error ? ` (${volumeFeed.error})` : ''}</span>
        </div>
        {voTiles.length > 0 && <VolumeOnlyTiles tiles={voTiles} span={span} selected={sel} onSelect={select} displayTicker={displayTicker} />}
      </div>
      {quiet.length > 0 && (
        <p className="viz-quiet">No High or Medium news {span}: <b>{quiet.map(displayTicker).join(', ')}</b></p>
      )}
      <p className="hm3-sr" aria-live="polite">{announce}</p>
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
