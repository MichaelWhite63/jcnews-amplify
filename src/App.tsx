import { useState, useEffect, useMemo, useRef, lazy, Suspense, Fragment } from 'react'
import { generateClient } from 'aws-amplify/data'
import type { Schema } from '../amplify/data/resource'
import { useAccess } from './access/AccessProvider'
import { registerTickerHandler } from './viewer/handoff'
import { viewFromParam, viewFromSearch } from './viewer/urlView'
import { applyTickerSearch } from './viewer/tickerSearch'
import NavMenu, { type NavView } from './NavMenu'
import StoryDetail, { DjMarkers } from './StoryDetail'
import { type NewsArticle, displayTimeOf, formatET, prependTake, toNewsArticle } from './djStory'
import { getTickerNews, getTickerNewsOnly, getStoryTakes, onNewArticle } from './newsQueries'
import { isNewArticle, NEW_ARTICLE_TICK_MS } from './newArticle'
import { groupStories } from './watchlistGroups'
import { withSessionBar } from './sessionBar'
import { parseStaticWatchlist } from './staticWatchlist'
import { loadInterestTickers, saveInterestTickers, touchInterestTickers } from './interestTickersStorage'
import {
  BACKFILL_BATCH_SIZE,
  BACKFILL_WINDOW_MS,
  mergeBackfillArticles,
  pendingBackfillTickers,
  settleBackfillBatch,
} from './watchlistBackfill'
import { levelOf, passesLevel, type LevelFilter } from './watchlistViz'
import WatchlistTimeline, { LEVEL_CLASS, Segmented } from './WatchlistTimeline'
import { headlineOf, sectionTip } from './heatmapHeadlineTip'
import { titleOwner } from './volume/titleOwner'
import { VOLUME_DEV_API, VOLUME_PAGE_ON } from './volume/flag'
import { useBlockTrades } from './volume/timeline/useBlockTrades'
import { useVolumeFeed } from './volume/useVolumeFeed'
import { appsyncSignalLoader, devSignalLoader, useSignalTrial } from './volume/signals/useSignalTrial'
import { appsyncTransport, devTransport } from './volume/volumeTransport'
import { consensusSummary, earningsHighlight, estimateRows, exDivHighlight, formatCalendarDate, formatMarketCap, priceTargetSummary, quoteCurrency, ratingChangeSummary, ratingHighlight, securityHighlights, type AnalystFields, type Highlight } from './securityCard'
import { useUsageAdmin } from './usage/useUsageAdmin'
import { useUsageTracking } from './usage/useUsageTracking'
import './App.css'
import './access/access.css'

interface Security extends AnalystFields {
  ticker: string
  companyName: string
  sector: string
  industry: string
  exchange: string
  earningsDate: string
  exDivDate: string
  exDivAmount: string
  shortInterest: string
  shortRatio: string
  primaryExchange: string
  avgDailyVolume: string
  cusip: string
  isin: string
  indexes: string
}

function CardRow({ label, value, note, highlight }: { label: string; value: string; note?: string; highlight?: Highlight | null }) {
  return (
    <div className={highlight ? `detail-item card-highlight tone-${highlight.tone}` : 'detail-item'}>
      <strong>{label}</strong>
      <span className="detail-item-value">
        {value}
        {highlight && <> <span className="card-highlight-badge">{highlight.badge}</span></>}
        {note && <span className="detail-item-note">{note}</span>}
      </span>
    </div>
  )
}

// Chips under the company name; nothing at all when no highlight is active.
function HighlightStrip({ security }: { security: Security }) {
  const highlights = securityHighlights(security)
  if (highlights.length === 0) return null
  return (
    <div className="card-highlight-strip">
      {highlights.map(h => <span key={h.chipLabel} className={`card-highlight-chip tone-${h.tone}`}>{h.chipLabel}</span>)}
    </div>
  )
}

// Analyst rows of the security card; nothing at all when no analyst data exists.
function AnalystGroup({ security }: { security: Security }) {
  const consensus = consensusSummary(security)
  const target = priceTargetSummary(security)
  const rating = ratingChangeSummary(security)
  if (!consensus && !target && !rating) return null
  return (
    <div className="info-group">
      <h4>Analysts</h4>
      {consensus && <CardRow label="Consensus:" value={consensus.label} note={consensus.detail} />}
      {target && <CardRow label="Avg Price Target:" value={target.mean} note={target.detail} />}
      {rating && <CardRow label="Latest Rating:" value={rating.headline} note={rating.detail} highlight={ratingHighlight(security)} />}
    </div>
  )
}

function EstimatesGroup({ security }: { security: Security }) {
  const rows = estimateRows(security)
  if (rows.length === 0) return null
  return (
    <div className="info-group">
      <h4>Estimates</h4>
      {rows.map(r => <CardRow key={r.label} {...r} />)}
    </div>
  )
}

/** A macro-screen story (Oil, Rates, FX, Inflation, Employment, Trade), from getMacroNews or the live feed. */
interface DowJonesArticle {
  id: number
  headline: string
  publishedDate: string
  body: string
  industry: string
  source: 'oil_news' | 'rates_news' | 'fx_news' | 'inflation_news' | 'employment_news' | 'trade_news'
}

interface TickerNewsData {
  security: Security | null
  newsArticles: NewsArticle[]
}

interface RelatedCompany {
  ticker: string
  companyName: string
}

// Data client. Every call passes { authMode: 'lambda', authToken } (see useAccess().authOpts):
// the AppSync Lambda authorizer validates the signed session. The legacy guest-IAM mode is
// no longer used by the UI (it stays enabled on the API until phase 2).
const client = generateClient<Schema>()

// Volume page (VITE_VOLUME_PAGE, default off): page, chips and nav count load only when the flag is on.
const VolumePage = VOLUME_PAGE_ON ? lazy(() => import('./volume/VolumePage')) : null
const WatchlistHeatmapIII = VOLUME_PAGE_ON ? lazy(() => import('./volume/heatmap3/WatchlistHeatmapIII')) : null
const SectorMapPage = VOLUME_PAGE_ON ? lazy(() => import('./volume/sectorMap/SectorMapPage')) : null
const SignalTrialPage = VOLUME_PAGE_ON ? lazy(() => import('./volume/signals/SignalTrialPage')) : null
const EquityNewsTicker = lazy(() => import('./volume/heatmap3/EquityNewsTicker'))
const VolumeChip = VOLUME_PAGE_ON ? lazy(() => import('./volume/VolumeChip')) : null
const VolumeNavCount = VOLUME_PAGE_ON ? lazy(() => import('./volume/VolumeChip').then(m => ({ default: m.VolumeNavCount }))) : null
const UsageScreen = lazy(() => import('./usage/UsageScreen'))

/** Views with no title or search bar above them, only the view menu: Watchlist, Timeline, Heatmap and Volume. */
const WATCHLIST_VIEWS = new Set(['interest_list', 'watchlist_timeline', 'watchlist_heatmap3', 'volume', 'sector_map', 'signal_trial', 'usage'])

const VIEW_TO_SCREEN_KEY: Record<string, string> = {
  oil_news:        'oil',
  rates_news:      'rates',
  fx_news:         'fx',
  inflation_news:  'inflation',
  employment_news: 'employment',
  trade_news:      'trade',
}

function getPrevTradeDateCutoff(): Date {
  const now = new Date()
  const day = now.getDay() // 0=Sun,1=Mon,...,6=Sat
  const daysBack = day === 0 ? 2 : day === 1 ? 3 : 1  // Sun→Fri, Mon→Fri, else yesterday
  const prev = new Date(now)
  prev.setDate(now.getDate() - daysBack)
  prev.setHours(16, 0, 0, 0)  // 4:00 PM
  return prev
}

function importanceBadge(importance: string) {
  const n = Number(importance)
  const label = n <= 3 ? 'High' : n <= 6 ? 'Medium' : 'Low'
  const cls = n <= 3 ? 'importance-high' : n <= 6 ? 'importance-mid' : 'importance-low'
  return <span className={`importance-badge ${cls}`}>{label}</span>
}

// TODO: testing only — colors the headline to match its importance badge. Set to false (or delete this
// constant, headlineImportanceClass and the .headline-importance-* rules in App.css) to remove.
const COLOR_HEADLINE_BY_IMPORTANCE = true

function headlineImportanceClass(importance: string): string {
  if (!COLOR_HEADLINE_BY_IMPORTANCE || !importance) return ''
  const n = Number(importance)
  return n <= 3 ? ' headline-importance-high' : n <= 6 ? ' headline-importance-mid' : ' headline-importance-low'
}

// "Nov 4, 05:00 AM ET" -> date part normal weight, time part bold.
function DateTime({ text }: { text: string }) {
  const i = text.lastIndexOf(', ')
  if (i < 0) return <>{text}</>
  return <>{text.slice(0, i + 2)}<strong className="date-time">{text.slice(i + 2)}</strong></>
}

// Newest first by the time the row actually displays (dj_display_time when set, else publishedDate).
const byShownTimeDesc = (a: NewsArticle, b: NewsArticle) =>
  new Date(displayTimeOf(b)).getTime() - new Date(displayTimeOf(a)).getTime()

function App() {
  const params = new URLSearchParams(window.location.search)
  const initialTicker = params.get('ticker') || 'AAPL US'
  // Verified identity comes from the access session (never from the URL).
  const access = useAccess()
  const userEmail: string | undefined = access.email
  const authOpts = access.authOpts
  const initialCountryCode = initialTicker.includes(' ') ? initialTicker.split(' ').pop()! : 'US'
  const [defaultCountryCode, setDefaultCountryCode] = useState(initialCountryCode)
  const [data, setData] = useState<TickerNewsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [ticker, setTicker] = useState(initialTicker.split(' ')[0])
  const [searchTicker, setSearchTicker] = useState(initialTicker)
  const [relatedCompanies, setRelatedCompanies] = useState<RelatedCompany[]>([])
  const [showIndustryDropdown, setShowIndustryDropdown] = useState(false)
  const [selectedArticle, setSelectedArticle] = useState<NewsArticle | null>(null)
  const [selectedDjArticle, setSelectedDjArticle] = useState<DowJonesArticle | null>(null)
  // ?view= picks the page to open (e.g. ?ticker=AMZN+US&view=volume from a jcnews volume alert); default Equity News.
  const [activeView, setActiveView] = useState<NavView>(() => viewFromSearch(window.location.search, VOLUME_PAGE_ON))
  // Signal trial: the backend decides who may see it (SIGNAL_TRIAL_VIEWERS); for everyone else the menu has no item.
  const signalTrial = useSignalTrial(
    !VOLUME_PAGE_ON ? null : VOLUME_DEV_API ? devSignalLoader(VOLUME_DEV_API) : appsyncSignalLoader(client, authOpts),
    activeView === 'signal_trial',
  )
  // Usage dashboard: the backend decides who is an admin (USAGE_ADMIN_EMAILS). Hidden for everyone else.
  const usageAdmin = useUsageAdmin(client, authOpts)
  useUsageTracking(activeView, client, authOpts)
  useEffect(() => {
    if (activeView === 'usage' && usageAdmin.ready && !usageAdmin.admin) setActiveView('db')
  }, [activeView, usageAdmin.admin, usageAdmin.ready])
  const [interestTickers, setInterestTickers] = useState<string[]>(() => {
    const fromUrl = parseStaticWatchlist(params.get('watchlist'), initialCountryCode)
    if (fromUrl) {
      saveInterestTickers(fromUrl)
      return fromUrl
    }
    // Saved watchlist entries from the last 24 hours only
    return loadInterestTickers()
  })
  const [interestFeed, setInterestFeed] = useState<NewsArticle[]>([])
  const [selectedInterestArticle, setSelectedInterestArticle] = useState<NewsArticle | null>(null)
  // Watchlist: show only stories tagged to this ticker (null = all).
  const [interestTickerFilter, setInterestTickerFilter] = useState<string | null>(null)
  // Watchlist: All / High + Med / High.
  const [interestLevelFilter, setInterestLevelFilter] = useState<LevelFilter>('all')
  // Watchlist story groups, rebuilt only when the feed changes, not on every page re-render (the volume feed
  // re-renders App once a second in market hours).
  const interestGroups = useMemo(() => groupStories(interestFeed), [interestFeed])
  const interestGroupOfRow = useMemo(() => {
    const m = new Map<number, (typeof interestGroups)[number]>()
    for (const g of interestGroups) for (const r of g.rows) m.set(r.id, g)
    return m
  }, [interestGroups])
  const visibleInterestGroups = useMemo(() => interestGroups
    .filter(group => !interestTickerFilter || group.tickers.includes(interestTickerFilter))
    .filter(group => passesLevel(levelOf(group.importance), interestLevelFilter)),
  [interestGroups, interestTickerFilter, interestLevelFilter])
  const interestTickersRef = useRef<string[]>([])
  const backfilledTickersRef = useRef<Set<string>>(new Set())
  const backfillInFlightRef = useRef<Set<string>>(new Set())
  // Watchlist: Escape closes the open story.
  const interestStoryOpen = activeView === 'interest_list' && selectedInterestArticle !== null
  useEffect(() => {
    if (!interestStoryOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      // An open view menu takes the Escape for itself. Capture on window: this runs before the menu closes.
      if (e.key !== 'Escape' || document.querySelector('.nav-menu-trigger[aria-expanded="true"]')) return
      setSelectedInterestArticle(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [interestStoryOpen])
  const [macroArticles, setMacroArticles] = useState<DowJonesArticle[]>([])
  const [macroLoading, setMacroLoading] = useState(false)
  // Re-evaluated on a timer so the "new article" highlight clears without new data arriving.
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), NEW_ARTICLE_TICK_MS)
    return () => clearInterval(id)
  }, [])
  // Volume feed lives at App level (nav count, tab title, chips). Inert when VITE_VOLUME_PAGE is off.
  const volumeFeed = useVolumeFeed({
    enabled: VOLUME_PAGE_ON,
    watchTickers: interestTickers,
    nowMs,
    sessionKey: access.session,
    makeTransport: () => (VOLUME_DEV_API ? devTransport(VOLUME_DEV_API) : appsyncTransport(client, authOpts)),
  })
  // Block trades live at App level too, so the Timeline has its X marks at once when its tab is opened again.
  const blockTrades = useBlockTrades(interestTickers, nowMs)
  const [volumeFocus, setVolumeFocus] = useState<string | null>(() =>
    VOLUME_PAGE_ON && viewFromSearch(window.location.search, VOLUME_PAGE_ON) === 'volume' && params.get('ticker')
      ? initialTicker.trim().toUpperCase() : null)
  // Bumped per incoming ticker so VolumePage re-selects it even when it is the same ticker again.
  const [volumeFocusSeq, setVolumeFocusSeq] = useState(0)
  const [importanceFilter, setImportanceFilter] = useState<string>('All')
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0 })
  // Default-deny: sources come from the verified session; an empty list returns no articles.
  const [allowedSources, setAllowedSources] = useState<string[] | undefined>(access.allowedSources)
  const [department, setDepartment] = useState<string>(access.department)
  const [unreadScreens, setUnreadScreens] = useState<Record<string, boolean>>(() => {
    const saved = localStorage.getItem('unreadScreens')
    return saved ? JSON.parse(saved) : {}
  })
  const industryButtonRef = useRef<HTMLButtonElement>(null)
  const tableScrollRef = useRef<HTMLDivElement>(null)
  const articleWindowRef = useRef<Window | null>(null)
  const articleCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeScreenKeyRef = useRef<string>(initialTicker)

  const openArticle = (url: string) => {
    if (articleCloseTimerRef.current) {
      clearTimeout(articleCloseTimerRef.current)
    }
    articleWindowRef.current = window.open(url, 'jcnews-article')
    if (articleWindowRef.current) {
      articleCloseTimerRef.current = setTimeout(() => {
        try { articleWindowRef.current?.close() } catch { /* blocked */ }
      }, 30000)
    }
  }
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    const saved = localStorage.getItem('tickerSearchHistory')
    return saved ? JSON.parse(saved) : []
  })
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem('darkMode')
    if (saved !== null) return saved === 'true'
    return !window.matchMedia('(prefers-color-scheme: light)').matches
  })

  useEffect(() => {
    document.documentElement.classList.toggle('light', !darkMode)
    document.documentElement.classList.toggle('dark', darkMode)
    localStorage.setItem('darkMode', String(darkMode))
  }, [darkMode])

  useEffect(() => {
    localStorage.setItem('unreadScreens', JSON.stringify(unreadScreens))
  }, [unreadScreens])

  useEffect(() => {
    activeScreenKeyRef.current = activeView === 'db'
      ? searchTicker
      : (VIEW_TO_SCREEN_KEY[activeView] ?? activeView)
  }, [activeView, searchTicker])

  useEffect(() => {
    interestTickersRef.current = interestTickers
  }, [interestTickers])

  // Backfill recent (last 24h) news for every watchlist ticker so stories published before the tab
  // opened appear immediately in Watchlist, Timeline, Heatmap, Sector Map, and Volume ("News + Vol").
  // Requests run BACKFILL_BATCH_SIZE at a time. A ticker counts as backfilled only once its own
  // request succeeds. Results are applied even if the effect re-ran meanwhile (e.g. StrictMode's
  // mount/cleanup/mount, or a watchlist change), and tickers already fetching are not requested
  // twice, so nothing is dropped or duplicated. Failed tickers are retried only on a later run.
  useEffect(() => {
    if (!access.session || interestTickers.length === 0) return
    const pending = pendingBackfillTickers(
      interestTickers,
      backfilledTickersRef.current,
      backfillInFlightRef.current,
    )
    if (pending.length === 0) return
    for (const t of pending) backfillInFlightRef.current.add(t)
    ;(async () => {
      const cutoffMs = Date.now() - BACKFILL_WINDOW_MS
      for (let i = 0; i < pending.length; i += BACKFILL_BATCH_SIZE) {
        const batch = pending.slice(i, i + BACKFILL_BATCH_SIZE)
        const results = await Promise.allSettled(
          batch.map(async (t) => {
            const { data: result, errors } = await getTickerNewsOnly({
              ticker: t,
              limit: 5,
              ...(allowedSources !== undefined && { allowedSources }),
            }, authOpts())
            if (errors) throw new Error(errors[0].message)
            return ((result as TickerNewsData | null)?.newsArticles ?? []).filter(Boolean)
          })
        )
        const fetched = settleBackfillBatch(
          batch,
          results,
          backfilledTickersRef.current,
          backfillInFlightRef.current,
        )
        if (fetched.length > 0) {
          setInterestFeed(prev => mergeBackfillArticles(prev, fetched, cutoffMs))
        }
      }
    })()
  }, [interestTickers, access.session, allowedSources])

  useEffect(() => {
    if (!userEmail) return
    let sub: any
    try {
      const observable = (client as any).subscriptions?.onTickerOfInterest?.({ email: userEmail }, authOpts())
      if (!observable) {
        console.warn('[interest] onTickerOfInterest not available on client.subscriptions')
        return
      }
      sub = observable.subscribe({
        next: (raw: any) => {
          const payload = raw?.data?.onTickerOfInterest ?? raw?.onTickerOfInterest ?? raw
          // Guard: if subscription is unfiltered, check email client-side
          if (payload?.email && payload.email !== userEmail) return
          const ticker = payload?.ticker
          if (!ticker) return
          setInterestTickers(prev => {
            if (prev.includes(ticker)) return prev
            touchInterestTickers([ticker])
            return [...prev, ticker]
          })
        },
        error: (err: any) => console.error('[interest] onTickerOfInterest error:', err),
      })
    } catch (e) {
      console.error('[interest] onTickerOfInterest setup error:', e)
    }
    return () => sub?.unsubscribe?.()
  }, [userEmail, access.session])

  useEffect(() => {
    let sub: any
    try {
      const observable = onNewArticle(authOpts())
      sub = observable.subscribe({
        next: (raw: any) => {
          const article = raw?.data?.onNewArticle ?? raw?.onNewArticle ?? raw
          if (!article || typeof article !== 'object') return
          if (allowedSources !== undefined && article.source &&
              !allowedSources.includes(article.source)) return
          // One row for both the watchlist feed and the open ticker's table.
          const row = toNewsArticle(article, Date.now())
          // Interest list feed — independent of current view
          if (article.ticker && interestTickersRef.current.includes(article.ticker)) {
            setInterestFeed(prev => prependTake(row, prev))
          }

          const key: string = article.screen || article.ticker
          if (!key) return

          const macroScreens = Object.values(VIEW_TO_SCREEN_KEY)
          if (article.screen && macroScreens.includes(article.screen)) {
            if (article.screen === activeScreenKeyRef.current) {
              // Currently viewing this macro screen — prepend the article immediately
              const newId = article.id ?? Date.now()
              setMacroArticles(prev => [{
                id:            newId,
                headline:      article.headline      || '',
                publishedDate: article.publishedDate || new Date().toISOString(),
                body:          article.article       || article.report || '',
                industry:      '',
                source:        (article.screen + '_news') as DowJonesArticle['source'],
              }, ...prev])
            } else {
              setUnreadScreens(prev => ({ ...prev, [article.screen]: true }))
            }
            return
          }

          // Ticker article
          if (key === activeScreenKeyRef.current) {
            // Currently viewing this ticker — prepend to the news table
            setData(prev => prev && { ...prev, newsArticles: prependTake(row, prev.newsArticles ?? []) })
          } else {
            setUnreadScreens(prev => ({ ...prev, [key]: true }))
          }
        },
        error: (err: any) => console.error('[sub] error:', JSON.stringify(err, null, 2), err),
      })
    } catch (e) {
      console.error('[sub] setup error:', e)
    }
    return () => sub?.unsubscribe?.()
  }, [access.session])

  useEffect(() => {
    titleOwner.setBaseTitle(`JC News - ${ticker}`)
  }, [ticker])

  // Tab title "(N) JC News - TICKER": N = watchlist names flagged right now (0 = no prefix). Removed on unmount
  // (sign-out). Spikes and market names never count.
  useEffect(() => {
    if (!VOLUME_PAGE_ON) return
    titleOwner.setPrefix(volumeFeed.titleCount > 0 ? `(${volumeFeed.titleCount})` : '')
  }, [volumeFeed.titleCount])
  useEffect(() => () => { if (VOLUME_PAGE_ON) titleOwner.setPrefix('') }, [])

  // Unread dot on the Volume menu item for a new cross of a watchlist name.
  useEffect(() => {
    if (VOLUME_PAGE_ON && volumeFeed.crossSeq > 0 && activeView !== 'volume') {
      setUnreadScreens(prev => ({ ...prev, volume: true }))
    }
  }, [volumeFeed.crossSeq])

  // The news table fills the window below its top edge (24px bottom padding, at least 200px).
  const fitTableHeight = () => {
    const el = tableScrollRef.current
    if (!el) return
    el.style.maxHeight = `${Math.max(window.innerHeight - el.getBoundingClientRect().top - 24, 200)}px`
  }

  useEffect(() => {
    // Refit after new data loads, then back to the newest row at the top.
    fitTableHeight()
    if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0
  }, [data])

  useEffect(() => {
    fitTableHeight()
    window.addEventListener('resize', fitTableHeight)
    return () => window.removeEventListener('resize', fitTableHeight)
  }, [])

  useEffect(() => {
    const loadPermissionsAndNews = async () => {
      // Permissions come from the verified session (server also enforces them per request).
      const sources: string[] = access.allowedSources
      setAllowedSources(sources)
      setDepartment(access.department)
      if (userEmail) {
        // Pre-populate interestTickers from Valkey (covers tickers sent before this tab opened)
        try {
          const { data: valkeyTickers } = await client.queries.getTickersOfInterest({ email: userEmail }, authOpts())
          const fromValkey = (valkeyTickers ?? []).filter(Boolean) as string[]
          if (fromValkey.length > 0) {
            setInterestTickers(prev => {
              const merged = [...new Set([...prev, ...fromValkey])]
              // Refresh saved entries for Valkey tickers so their 24h window is current
              touchInterestTickers(fromValkey)
              return merged
            })
          }
        } catch (err) {
          console.error('[interest] getTickersOfInterest error:', err)
        }
      }
      fetchTickerNews(undefined, sources, true)
    }
    loadPermissionsAndNews()
  }, [])

  const processTicker = (tickerValue: string): string => {
    const trimmed = tickerValue.trim()
    if (trimmed.includes(' ')) {
      const code = trimmed.split(' ').pop()!
      setDefaultCountryCode(code)
      return trimmed
    }
    return `${trimmed} ${defaultCountryCode}`
  }

  const clearUnread = (key: string) => {
    setUnreadScreens(prev => prev[key] ? { ...prev, [key]: false } : prev)
  }

  const screenFromView = (view: string) => view.replace('_news', '')

  const fetchMacroNews = async (view: string) => {
    const screen = screenFromView(view)
    setMacroLoading(true)
    setSelectedDjArticle(null)
    try {
      const { data: result, errors } = await client.queries.getMacroNews({
        screen,
        limit: 50,
        ...(allowedSources !== undefined && { allowedSources }),
      }, authOpts())
      if (errors) throw new Error(errors[0].message)
      const articles: DowJonesArticle[] = (result ?? []).map((a: any) => ({
        id:            a.id,
        headline:      a.headline    || '',
        publishedDate: a.publishedAt || new Date().toISOString(),
        body:          a.report      || '',
        industry:      '',
        source:        view as DowJonesArticle['source'],
      }))
      setMacroArticles(articles)
    } catch (err) {
      console.error('Error fetching macro news:', err)
      setMacroArticles([])
    } finally {
      setMacroLoading(false)
    }
  }

  const addToSearchHistory = (tickerValue: string) => {
    const newHistory = [tickerValue, ...searchHistory.filter(t => t !== tickerValue)].slice(0, 12)
    setSearchHistory(newHistory)
    localStorage.setItem('tickerSearchHistory', JSON.stringify(newHistory))
  }

  // The Search button / Enter key path. The single-tab handoff (flag on) feeds tickers from other tabs through it too.
  const runSearch = (rawTicker: string) =>
    applyTickerSearch(rawTicker, { processTicker, setTicker, setSearchTicker, fetchTickerNews })
  const runSearchRef = useRef(runSearch)
  runSearchRef.current = runSearch
  // Single-tab handoff: the ticker goes through the Search path (which switches to Equity News), then the view the
  // NEW tab asked for is applied; no view (a normal TraFix news click) stays on Equity News.
  const handoffViewRef = useRef<(ticker: string, view?: string) => void>(() => {})
  handoffViewRef.current = (t, view) => {
    const full = runSearchRef.current(t)
    const target = viewFromParam(view, VOLUME_PAGE_ON)
    if (target === 'volume') {
      setVolumeFocus((full || t).trim().toUpperCase())
      setVolumeFocusSeq(n => n + 1)
      clearUnread('volume')
    }
    if (target !== 'db') setActiveView(target)
  }
  useEffect(() => registerTickerHandler((t, view) => handoffViewRef.current(t, view)), [])

  const fetchTickerNews = async (tickerToFetch?: string, sourcesOverride?: string[], keepView = false) => {
    const tickerValue = tickerToFetch || searchTicker
    const sources = sourcesOverride !== undefined ? sourcesOverride : allowedSources
    setLoading(true)
    setError(null)
    setShowIndustryDropdown(false)
    setSelectedArticle(null)
    // The initial load keeps the page chosen by ?view= (e.g. ?view=volume); searches and clicks go to Equity News.
    if (!keepView) setActiveView('db')
    setImportanceFilter('All')
    clearUnread(tickerValue)
    if (userEmail) {
      // Best effort: a missing or failing method must never block the ticker load.
      try {
        client.mutations?.notifyTickerOfInterest?.({ email: userEmail, ticker: tickerValue }, authOpts())
          ?.catch(err => console.warn('[interest] notifyTickerOfInterest error:', err))
      } catch (err) {
        console.warn('[interest] notifyTickerOfInterest unavailable:', err)
      }
    }
    try {
      const { data: result, errors } = await getTickerNews({
        ticker: tickerValue,
        limit: 10,
        ...(sources !== undefined && { allowedSources: sources }),
      }, authOpts())

      if (errors) {
        throw new Error(errors[0].message)
      }

      const tickerData = result as TickerNewsData
      setData(tickerData && { ...tickerData, newsArticles: tickerData.newsArticles ?? [] })

      // Add to search history
      addToSearchHistory(tickerValue)

      // Fetch related companies if we have industry info
      if (result?.security?.industry) {
        fetchRelatedCompanies(result.security.industry)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch data')
      console.error('Error fetching ticker news:', err)
    } finally {
      setLoading(false)
    }
  }

  const fetchRelatedCompanies = async (industry: string) => {
    try {
      const { data: companies, errors } = await client.queries.getCompaniesByIndustry({
        industry: industry
      }, authOpts())

      if (errors) {
        console.error('Error fetching related companies:', errors)
        return
      }

      setRelatedCompanies((companies || []) as RelatedCompany[])
    } catch (err) {
      console.error('Error fetching related companies:', err)
    }
  }

  const selectCompany = (companyTicker: string) => {
    setTicker(companyTicker.split(' ')[0])
    setSearchTicker(companyTicker)
    setShowIndustryDropdown(false)
    // Trigger fetch with the new ticker
    fetchTickerNews(companyTicker)
  }

  const selectFromHistory = (historicalTicker: string) => {
    setTicker(historicalTicker.split(' ')[0])
    setSearchTicker(historicalTicker)
    clearUnread(historicalTicker)
    fetchTickerNews(historicalTicker)
  }

  useEffect(() => {
    if (activeView !== 'db' && activeView !== 'interest_list' && activeView !== 'watchlist_timeline' && activeView !== 'watchlist_heatmap3' && activeView !== 'volume' && activeView !== 'sector_map' && activeView !== 'signal_trial' && activeView !== 'usage') {
      // Wait for permissions to resolve before fetching when a userEmail is present
      if (!userEmail || allowedSources !== undefined) {
        fetchMacroNews(activeView)
      }
    }
  }, [activeView, allowedSources])

  const toggleIndustryDropdown = () => {
    if (!showIndustryDropdown && industryButtonRef.current) {
      const rect = industryButtonRef.current.getBoundingClientRect()
      setDropdownPosition({
        top: rect.bottom + 5,
        left: rect.left - 160 // Position relative to where the button is
      })
    }
    setShowIndustryDropdown(!showIndustryDropdown)
  }

  const loadChain = async (accessionNumber: string, takeId?: string | null): Promise<NewsArticle[]> => {
    const { data: rows, errors } = await getStoryTakes({
      accessionNumber,
      ...(takeId ? { takeId } : {}),
      ...(allowedSources !== undefined && { allowedSources }),
    }, authOpts())
    if (errors) throw new Error(errors[0].message)
    return (rows ?? []).filter(Boolean).map((r: any) => toNewsArticle(r))
  }

  // Dow Jones rows show ET from dj_display_time (createdAt when null); other rows are unchanged.
  const rowTime = (a: NewsArticle, plain: (d: string) => string) =>
    a.djAccessionNumber ? formatET(displayTimeOf(a)) : plain(a.publishedDate)

  const VIEW_TITLES: Record<string, string> = {
    oil_news: 'Oil',
    rates_news: 'Rates',
    fx_news: 'FX',
    inflation_news: 'Inflation',
    employment_news: 'Employment',
    trade_news: 'Trade',
    interest_list: 'Watchlist',
    watchlist_timeline: 'Timeline',
    watchlist_heatmap3: 'Heatmap',
    volume: 'Volume',
    sector_map: 'Sector Map',
  }
  const viewTitle = (view: string) =>
    VIEW_TITLES[view] ??
    view.replace(/_news$/, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())

  const displayTicker = (t: string) => t.replace(/ US$/, '')

  const fetchSecurityMeta = async (tickers: string[]) => {
    if (!tickers.length) return []
    try {
      const fn = (client.queries as Record<string, any>).getSecurityMeta
      if (typeof fn !== 'function') return []
      const { data: rows, errors } = await fn({ tickers }, authOpts())
      if (errors || !Array.isArray(rows)) return []
      return rows.filter(Boolean)
    } catch {
      return []
    }
  }

  // Volume page helpers (only used when VITE_VOLUME_PAGE is on).
  const openVolume = (t: string) => {
    setVolumeFocus(t.trim().toUpperCase())
    clearUnread('volume')
    setActiveView('volume')
  }
  const loadTickerNewsForVolume = async (t: string): Promise<NewsArticle[]> => {
    const { data: result, errors } = await getTickerNewsOnly({
      ticker: t,
      limit: 10,
      ...(allowedSources !== undefined && { allowedSources }),
    }, authOpts())
    if (errors) throw new Error(errors[0].message)
    return ((result as TickerNewsData | null)?.newsArticles ?? []).filter(Boolean)
  }

  // The expanded story (actions + StoryDetail), shared by the Watchlist table, Timeline and Heatmap.
  const renderInterestStory = (article: NewsArticle) => (
    <div className="accordion-detail">
      <div className="accordion-detail-header">
        <span className="article-summary-meta">
          {article.source} · {rowTime(article, formatDateNoYear)}
        </span>
        <div className="accordion-detail-buttons">
          <button
            className="article-summary-link"
            onClick={(e) => {
              e.stopPropagation()
              const subject = encodeURIComponent(article.headline || 'News Article')
              const bodyParts = [`${article.headline}\n\n${article.article || article.summary || ''}`]
              if (article.url) bodyParts.push(`Read more: ${article.url}`)
              const body = encodeURIComponent(bodyParts.join('\n\n'))
              window.location.href = `mailto:?subject=${subject}&body=${body}`
            }}
          >
            Send Email
          </button>
          <button
            className="article-summary-link"
            onClick={(e) => {
              e.stopPropagation()
              const text = [article.headline, article.article || article.summary || ''].filter(Boolean).join('\n\n')
              navigator.clipboard.writeText(text)
            }}
          >
            Copy
          </button>
          {article.url && (
            <button
              className="article-summary-link"
              onClick={(e) => { e.stopPropagation(); openArticle(article.url) }}
            >
              Full Story
            </button>
          )}
        </div>
      </div>
      <StoryDetail article={article} loadChain={loadChain} />
    </div>
  )

  // The open Watchlist story, on the right of the table. It stays open when a filter hides its row.
  const renderInterestPanel = (article: NewsArticle) => {
    const group = interestGroupOfRow.get(article.id)
    if (!group) return null
    const level = levelOf(group.importance)
    return (
      <aside key={article.id} className="viz-side watchlist-panel" aria-label="Story details">
        <div className="viz-detail-meta">
          <span className={`importance-badge importance-${LEVEL_CLASS[level]}`}>{level}</span>
          <span>{formatET(displayTimeOf(article))} ET</span>
          <span className="viz-chips">{group.tickers.map(t => <span key={t} className="ticker-chip">{displayTicker(t)}</span>)}</span>
          {group.times.length > 1 && <span>Updated {group.times.length} times</span>}
          <button className="viz-close" onClick={() => setSelectedInterestArticle(null)}>Close</button>
        </div>
        <h3 className={`viz-detail-h lvl-${LEVEL_CLASS[level]}`}>{article.headline}</h3>
        {renderInterestStory(article)}
      </aside>
    )
  }

  const formatDateNoYear = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  if (loading) {
    return (
      <div className="container">
        <div className="loading">Loading ticker data...</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="container">
        <div className="error">
          <h2>Error</h2>
          <p>{error}</p>
          <button onClick={() => fetchTickerNews()}>Retry</button>
        </div>
      </div>
    )
  }

  // The view menu, at the top right of every view.
  const topActions = (
    <div className="top-actions">
      <NavMenu
        activeView={activeView}
        setActiveView={setActiveView}
        unreadScreens={unreadScreens}
        clearUnread={clearUnread}
        volumeOn={VOLUME_PAGE_ON}
        signalTrialOn={signalTrial.allowed}
        usageOn={usageAdmin.admin}
        volumeCount={VolumeNavCount && (
          <Suspense fallback={null}><VolumeNavCount count={volumeFeed.flaggedWatchCount} /></Suspense>
        )}
      />
    </div>
  )

  return (
    <div className="container">
      {activeView === 'db' ? (
        <div className="ticker-selector">
          <input
            type="text"
            value={ticker}
            onChange={(e) => setTicker(e.target.value.toUpperCase())}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runSearch(ticker)
            }}
            placeholder="Enter ticker (e.g., AAPL)"
          />
          <button onClick={() => runSearch(ticker)}>Search</button>
          {VolumeChip && (
            <Suspense fallback={null}>
              <VolumeChip feed={volumeFeed} ticker={searchTicker} onOpen={openVolume} />
            </Suspense>
          )}
          <button className="theme-toggle" onClick={() => setDarkMode(d => !d)} title="Toggle dark mode">
            {darkMode ? '☀' : '☾'}
          </button>
          {searchHistory.length > 0 && searchHistory.map((historyTicker, index) => (
            <span
              key={index}
              className={`history-item ${historyTicker === searchTicker ? 'active' : ''} ${unreadScreens[historyTicker] ? 'unread' : ''}`}
              onClick={() => selectFromHistory(historyTicker)}
            >
              {displayTicker(historyTicker)}
              {unreadScreens[historyTicker] && <span className="unread-dot" />}
            </span>
          ))}
          {topActions}
        </div>
      ) : WATCHLIST_VIEWS.has(activeView) ? topActions : (
        <div className="dj-table-header">
          <h2 className="dj-table-title">
            {viewTitle(activeView)}
          </h2>
          {topActions}
        </div>
      )}

      <div className="split-container">
        {/* Left Side - News Table */}
        <section className="news-table-section">
          {activeView === 'volume' && VolumePage ? (
            <Suspense fallback={<p className="viz-empty">Loading…</p>}>
              <VolumePage
                feed={volumeFeed}
                nowMs={nowMs}
                displayTicker={displayTicker}
                interestFeed={interestFeed}
                renderStory={renderInterestStory}
                loadTickerNews={loadTickerNewsForVolume}
                onOpenNews={(t) => runSearch(t)}
                focusTicker={volumeFocus}
                blocks={blockTrades}
                focusSeq={volumeFocusSeq}
                onFocusHandled={() => setVolumeFocus(null)}
                fetchSecurityMeta={fetchSecurityMeta}
              />
            </Suspense>
          ) : activeView === 'sector_map' && SectorMapPage ? (
            <Suspense fallback={<p className="viz-empty">Loading…</p>}>
              <SectorMapPage
                volumeFeed={volumeFeed}
                interestFeed={interestFeed}
                watching={interestTickers}
                nowMs={nowMs}
                displayTicker={displayTicker}
                onSelectTicker={(t) => runSearch(t)}
                fetchSecurityMeta={fetchSecurityMeta}
              />
            </Suspense>
          ) : activeView === 'signal_trial' && SignalTrialPage ? (
            <Suspense fallback={<p className="viz-empty">Loading…</p>}>
              <SignalTrialPage trial={signalTrial} onSelectTicker={(t) => runSearch(t)} />
            </Suspense>
          ) : activeView === 'usage' && usageAdmin.admin ? (
            <Suspense fallback={<p className="viz-empty">Loading…</p>}>
              <UsageScreen client={client} authOpts={authOpts} />
            </Suspense>
          ) : activeView === 'usage' ? (
            <p className="viz-empty">Loading…</p>
          ) : activeView === 'watchlist_heatmap3' && WatchlistHeatmapIII ? (
            <Suspense fallback={<p className="viz-empty">Loading…</p>}>
              <WatchlistHeatmapIII
                feed={interestFeed}
                nowMs={nowMs}
                watching={interestTickers}
                displayTicker={displayTicker}
                renderStory={renderInterestStory}
                volumeFeed={volumeFeed}
                headlineTip={{ headlineOf, sectionTip }}
              />
            </Suspense>
          ) : activeView === 'watchlist_timeline' ? (
            <WatchlistTimeline
              feed={interestFeed}
              nowMs={nowMs}
              watching={interestTickers}
              displayTicker={displayTicker}
              renderStory={renderInterestStory}
              blocks={blockTrades}
              volumeFeed={volumeFeed}
            />
          ) : activeView === 'interest_list' ? (
            <>
            <div className="watchlist-toolbar">
              <Segmented
                label="Show"
                options={[['all', 'All'], ['hm', 'High + Med'], ['high', 'High']]}
                value={interestLevelFilter}
                onChange={setInterestLevelFilter}
              />
            </div>
            <div className="watchlist-layout">
            <div className="news-table-scroll">
              <div className="news-table interest-table">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Tickers</th>
                      <th>
                        Headline
                        {interestTickerFilter && (
                          <button className="watchlist-filter-clear" onClick={() => setInterestTickerFilter(null)}>
                            Showing {displayTicker(interestTickerFilter)} only · Show all
                          </button>
                        )}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {interestFeed.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                          No activity yet this session.
                          {interestTickers.length === 0
                            ? ' Waiting for ticker-of-interest events…'
                            : ` Watching: ${interestTickers.map(displayTicker).join(', ')}`}
                        </td>
                      </tr>
                    ) : visibleInterestGroups.map((group) => {
                      // A group is one story: the newest take shows; every ticker it is tagged to gets a chip.
                      const article = group.latest
                      const isExpanded = !!selectedInterestArticle && interestGroupOfRow.get(selectedInterestArticle.id) === group
                      const articleText = article.article || article.summary || ''
                      const hasDetail = articleText.length > 0
                      const updates = group.times.length
                      return (
                        <tr
                          key={group.key}
                          className={`article-row${isExpanded ? ' expanded' : ''}${isNewArticle(displayTimeOf(article), nowMs) ? ' article-row--new' : ''}`}
                          onClick={() => hasDetail && setSelectedInterestArticle(isExpanded ? null : article)}
                          style={{ cursor: hasDetail ? 'pointer' : 'default' }}
                        >
                          <td className="date-cell"><DateTime text={rowTime(article, formatDateNoYear)} /></td>
                          <td className="ticker-cell">
                            <div className="ticker-chips">
                              {group.tickers.map(t => (
                                <Fragment key={t}>
                                <button
                                  className="ticker-chip"
                                  aria-pressed={interestTickerFilter === t}
                                  title={interestTickerFilter === t ? 'Show all tickers' : `Show only ${displayTicker(t)}`}
                                  onClick={(e) => { e.stopPropagation(); setInterestTickerFilter(prev => prev === t ? null : t) }}
                                >
                                  {displayTicker(t)}
                                </button>
                                {VolumeChip && (
                                  <Suspense fallback={null}>
                                    <VolumeChip feed={volumeFeed} ticker={t} onOpen={openVolume} />
                                  </Suspense>
                                )}
                                </Fragment>
                              ))}
                            </div>
                          </td>
                          <td className={`headline-cell${headlineImportanceClass(group.importance)}`}>
                            {article.headline}
                            {updates > 1 && (
                              <span className="updated-pill" title={`Updated at ${group.times.slice().reverse().map(ms => formatET(new Date(ms).toISOString())).join(', ')}`}>
                                Updated {updates}×
                              </span>
                            )}
                            <DjMarkers a={article} />
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            {selectedInterestArticle && renderInterestPanel(selectedInterestArticle)}
            </div>
            </>
          ) : activeView !== 'db' ? (
            <>
            <div className="news-table-scroll">
            <div className="news-table">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Headline</th>
                  </tr>
                </thead>
                <tbody>
                  {macroLoading ? (
                    <tr><td colSpan={2}style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)' }}>Loading...</td></tr>
                  ) : null}
                  {!macroLoading && macroArticles.map((article: DowJonesArticle) => {
                    const isExpanded = selectedDjArticle?.id === article.id && selectedDjArticle?.source === article.source
                    const isNew = isNewArticle(article.publishedDate, nowMs)
                    return [
                      <tr
                        key={article.id}
                        className={`article-row${isExpanded ? ' expanded' : ''}${isNew ? ' article-row--new' : ''}`}
                        onClick={() => setSelectedDjArticle(prev =>
                          prev?.id === article.id && prev?.source === article.source ? null : article
                        )}
                        style={{ cursor: 'pointer' }}
                      >
                        <td className="date-cell"><DateTime text={formatDateNoYear(article.publishedDate)} /></td>
                        <td className="headline-cell">
                          <span className="accordion-chevron">{isExpanded ? '▾' : '▸'}</span>
                          {article.headline}
                        </td>
                      </tr>,
                      isExpanded && (
                        <tr key={`${article.id}-detail`} className="accordion-detail-row">
                          <td colSpan={2}>
                            <div className="accordion-detail">
                              <div className="accordion-detail-header">
                                <span className="article-summary-meta">
                                  Dow Jones · {formatDateNoYear(article.publishedDate)}
                                </span>
                                <div className="accordion-detail-buttons">
                                  <button
                                    className="article-summary-link"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      const subject = encodeURIComponent(article.headline || 'News Article')
                                      const body = encodeURIComponent(
                                        `${article.headline}\n\n${article.body}`
                                      )
                                      window.location.href = `mailto:?subject=${subject}&body=${body}`
                                    }}
                                  >
                                    Send Email
                                  </button>
                                  <button
                                    className="article-summary-link"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      const text = [article.headline, article.body].filter(Boolean).join('\n\n')
                                      navigator.clipboard.writeText(text)
                                    }}
                                  >
                                    Copy
                                  </button>
                                </div>
                              </div>
                              <div className="accordion-detail-text">
                                {article.body
                                  .replace(/\r\n|\r/g, '\n')
                                  .split('\n')
                                  .map((line, i) => (
                                    <span key={i}>{line || ' '}<br /></span>
                                  ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ),
                    ]
                  })}
                </tbody>
              </table>
            </div>
            </div>
            </>
          ) : data ? (
            <div className="news-table-scroll" ref={tableScrollRef}>
            <div className="news-table">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Headline</th>
                    <th>
                      <div className="th-filter">
                          <>
                            <span>Importance</span>
                            <select
                              value={importanceFilter}
                              onChange={e => setImportanceFilter(e.target.value)}
                              onClick={e => e.stopPropagation()}
                            >
                              <option value="All">All</option>
                              <option value="High">High</option>
                              <option value="Medium">Medium</option>
                              <option value="Low">Low</option>
                            </select>
                          </>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const cutoff = getPrevTradeDateCutoff()
                    const sorted = [...(data.newsArticles ?? [])]
                      .sort(byShownTimeDesc)
                      .filter(article => {
                        if (importanceFilter !== 'All') {
                          if (!article.importance) return false
                          const n = Number(article.importance)
                          const label = n <= 3 ? 'High' : n <= 6 ? 'Medium' : 'Low'
                          if (label !== importanceFilter) return false
                        }
                        return true
                      })
                    // The 4PM bar is always drawn, so readers can see nothing before the close is missing.
                    const items = withSessionBar(sorted, cutoff.getTime(), a => new Date(a.publishedDate).getTime())
                    const emptyRow = sorted.length === 0 && (
                      <tr key="empty">
                        <td colSpan={3} className="no-news">No news articles found for this ticker.</td>
                      </tr>
                    )
                    return [emptyRow, ...items.flatMap((item) => {
                      if (item.kind === 'bar') {
                        return [
                          <tr key="separator" className="trade-date-separator">
                            <td colSpan={3}>
                              <span>Before 4PM {cutoff.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                            </td>
                          </tr>
                        ]
                      }
                      const article = item.article
                      const rows = []
                      const isExpanded = selectedArticle?.id === article.id
                      const articleText = article.article || article.summary || ''
                      const charCount = articleText.length
                      const hasDetail = charCount > 0
                      const isNew = isNewArticle(displayTimeOf(article), nowMs)
                      rows.push(
                        <tr
                          key={article.id}
                          className={`article-row${isExpanded ? ' expanded' : ''}${isNew ? ' article-row--new' : ''}`}
                          onClick={() => hasDetail && setSelectedArticle(prev => prev?.id === article.id ? null : article)}
                          style={{ cursor: hasDetail ? 'pointer' : 'default' }}
                        >
                          <td className="date-cell"><DateTime text={rowTime(article, formatDateNoYear)} /></td>
                          <td className={`headline-cell${headlineImportanceClass(article.importance)}`}>
                            {hasDetail && <span className="accordion-chevron">{isExpanded ? '▾' : '▸'}</span>}
                            {article.headline}
                            <DjMarkers a={article} />
                          </td>
                          <td className="importance-cell">
                            {article.importance ? importanceBadge(article.importance) : '-'}
                          </td>
                        </tr>
                      )
                      if (isExpanded) {
                        rows.push(
                          <tr key={`${article.id}-detail`} className="accordion-detail-row">
                            <td colSpan={3}>
                              <div className="accordion-detail">
                                <div className="accordion-detail-header">
                                  <span className="article-summary-meta">
                                    {article.source} · {rowTime(article, formatDateNoYear)}
                                  </span>
                                  <div className="accordion-detail-buttons">
                                    <button
                                      className="article-summary-link"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        const subject = encodeURIComponent(article.headline || 'News Article')
                                        const bodyParts = [`${article.headline}\n\n${article.article || article.summary || ''}`]
                                        if (article.url) bodyParts.push(`Read more: ${article.url}`)
                                        const body = encodeURIComponent(bodyParts.join('\n\n'))
                                        window.location.href = `mailto:?subject=${subject}&body=${body}`
                                      }}
                                    >
                                      Send Email
                                    </button>
                                    <button
                                      className="article-summary-link"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        const text = [article.headline, article.article || article.summary || ''].filter(Boolean).join('\n\n')
                                        navigator.clipboard.writeText(text)
                                      }}
                                    >
                                      Copy
                                    </button>
                                    {article.url && (
                                      <button
                                        className="article-summary-link"
                                        onClick={(e) => { e.stopPropagation(); openArticle(article.url) }}
                                      >
                                        Full Story
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <StoryDetail article={article} loadChain={loadChain} />
                              </div>
                            </td>
                          </tr>
                        )
                      }
                      return rows
                    })]
                  })()}
                </tbody>
              </table>
            </div>
            </div>
          ) : (
            <p className="no-news">No news articles found for this ticker.</p>
          )}

        </section>

        {/* Right Side - Security Panel (Equity News only; every other view uses the full width) */}
        {activeView === 'db' && (
        <div className="right-column">
        <aside className="security-panel">
          {department === 'options' && (
            <div className="options-panel-placeholder">
              <h2>Options</h2>
              <p>Options market data panel coming soon.</p>
            </div>
          )}
          {department !== 'options' && data?.security ? (
            <>
              <h2>{data.security.companyName}</h2>
              <HighlightStrip security={data.security} />
              <div className="security-info-grid">
                <div className="info-group">
                    <>
                      <h4>Trading Info</h4>
                      <div className="detail-item">
                        <strong>Avg Daily Volume:</strong>
                        <span className="detail-item-value">{data.security.avgDailyVolume ? parseInt(data.security.avgDailyVolume).toLocaleString() : 'N/A'}</span>
                      </div>
                      <CardRow
                        label="Earnings Date:"
                        value={formatCalendarDate(data.security.earningsDate) ?? 'N/A'}
                        highlight={earningsHighlight(data.security.earningsDate)}
                      />
                      <CardRow
                        label="Ex-Div Date:"
                        value={formatCalendarDate(data.security.exDivDate) ?? 'N/A'}
                        highlight={exDivHighlight(data.security.exDivDate)}
                      />
                      {data.security.exDivAmount && (
                        <div className="detail-item">
                          <strong>Div Amount:</strong>
                          <span className="detail-item-value">${parseFloat(data.security.exDivAmount).toFixed(2)}</span>
                        </div>
                      )}
                      {formatMarketCap(data.security.marketCap, quoteCurrency(data.security)) && (
                        <div className="detail-item">
                          <strong>Market Cap:</strong>
                          <span className="detail-item-value">{formatMarketCap(data.security.marketCap, quoteCurrency(data.security))}</span>
                        </div>
                      )}
                      {data.security.shortInterest && (
                        <div className="detail-item">
                          <strong>Short Interest:</strong>
                          <span className="detail-item-value">
                            {parseInt(data.security.shortInterest).toLocaleString()}
                            {formatCalendarDate(data.security.shortInterestDate) && (
                              <span className="detail-item-note">as of {formatCalendarDate(data.security.shortInterestDate)}</span>
                            )}
                          </span>
                        </div>
                      )}
                      {data.security.shortRatio && (
                        <div className="detail-item">
                          <strong>Short Ratio:</strong>
                          <span className="detail-item-value">{parseFloat(data.security.shortRatio).toFixed(2)} days</span>
                        </div>
                      )}
                    </>
                </div>

                <AnalystGroup security={data.security} />
                <EstimatesGroup security={data.security} />

                <div className="info-group">
                    <>
                      <h4>Company Info</h4>
                      <div className="detail-item">
                        <strong>Sector:</strong>
                        <span className="detail-item-value">{data.security.sector || 'N/A'}</span>
                      </div>
                      <div className="industry-selector">
                        <strong>Industry:</strong>
                        <span className="industry-value">
                          <span className="detail-item-value">{data.security.industry || 'N/A'}</span>
                          {relatedCompanies.length > 0 && (
                            <button
                              ref={industryButtonRef}
                              className="industry-dropdown-btn"
                              onClick={toggleIndustryDropdown}
                              title="View related companies"
                            >
                              ▼
                            </button>
                          )}
                        </span>
                        {showIndustryDropdown && relatedCompanies.length > 0 && (
                          <div
                            className="industry-dropdown"
                            style={{
                              top: `${dropdownPosition.top}px`,
                              left: `${dropdownPosition.left}px`
                            }}
                          >
                            <div className="industry-dropdown-header">
                              Related Companies ({relatedCompanies.length})
                            </div>
                            <div className="industry-dropdown-list">
                              {relatedCompanies.map((company) => (
                                <div
                                  key={company.ticker}
                                  className="industry-dropdown-item"
                                  onClick={() => selectCompany(company.ticker)}
                                >
                                  <span className="dropdown-name">{company.companyName}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      {data.security.primaryExchange && (
                        <div className="detail-item">
                          <strong>Primary Exchange:</strong>
                          <span className="detail-item-value">{data.security.primaryExchange}</span>
                        </div>
                      )}
                    </>
                </div>

              </div>
            </>
          ) : (
            <p>No security information available</p>
          )}
        </aside>
        </div>
        )}
      </div>

      {(activeView === 'db' || activeView === 'volume') && (
        <div className={`equity-news-ticker${activeView === 'volume' ? ' equity-news-ticker--fixed' : ''}`}>
          <Suspense fallback={null}>
            <EquityNewsTicker feed={interestFeed} nowMs={nowMs} sel={activeView === 'db' ? searchTicker : (volumeFocus ?? '')} onSelect={selectCompany}
              displayTicker={displayTicker} headlineOf={headlineOf} />
          </Suspense>
        </div>
      )}
    </div>
  )
}

export default App
