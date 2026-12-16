// Watchlist Heatmap III: everything one tile shows, from the news and the volume feed. Pure, no React.
// Reuses Heatmap II's models (stripeModel, boxPrice, volumeModel); nothing here is forked.

import type { NewsArticle } from '../../djStory'
import type { HeadlineTip } from './headlineTip'
import { levelOf, shownMs, type TickerCount } from '../../watchlistViz'
import { etParts, CLOSE_MIN } from '../../../amplify/functions/volume-ingest/volumeCore'
import { boxPriceFor, priceSentence, type BoxPrice } from '../boxPrice'
import { preMarketPriceFor, type PreQuote } from '../preMarketPrice'
import { stripeInfo, type StripeInfo } from '../stripeModel'
import {
  dayChangeFor, fmtDayChange, fmtRatio, normTicker, type CurvePoint, type FeedState, type Phase,
} from '../volumeModel'
import { fmtAge, fmtClock, FRESH_MS, leadStory, volSinceHeadline, type LeadStory, type NewsLevel, type NewsVolume } from './newsVolume'
import { recentRatio, recentTag, type RecentRatio } from './recentRatio'
import type { SessionBasis } from './preMarket'
import { newCount, type SeenMap } from './lastSeen'

export interface ViewCtx {
  state: FeedState
  watch: Set<string>
  phase: Phase
  nowMs: number
  basis: SessionBasis
  seen: SeenMap
}

export interface TileModel {
  /** As the feed spells it (the map's key). */
  ticker: string
  key: string
  prev: boolean
  info: StripeInfo
  cumRatio: number | null
  /** Day change in percent; before the open today's pre-market change (or null), never the previous session's. */
  pct: number | null
  /** Before the open: the pre-market price rule's result (preMarketPrice.ts); null after the open. */
  quote: PreQuote | null
  price: BoxPrice
  points: CurvePoint[]
  lead: LeadStory | null
  /** "12m" / "1h 05m", null without a lead story. */
  age: string | null
  /** The lead headline is under 15 minutes old (bold age). */
  fresh: boolean
  volSince: NewsVolume | null
  recent: RecentRatio
  /** "15m 6.1x" on the tile (null: not shown). */
  tag15: string | null
  /** Stories in the window shown after the ticker was last opened. */
  newN: number
  /** One line for the tooltips: lead time, vol since, last 15 min, day change. */
  tip: string
}

export const storiesOf = (c: TickerCount<NewsArticle> | undefined, tip: Pick<HeadlineTip, 'headlineOf'>): LeadStory[] =>
  (c?.stories ?? []).map(g => ({ level: levelOf(g.importance) as NewsLevel, ms: shownMs(g.latest), headline: tip.headlineOf(g) }))

const usable = (r: number | null | undefined): number | null => (r != null && Number.isFinite(r) && r > 0 ? r : null)

/** The volume gauge's reading; before the open the previous session's, labelled as such (never as live). */
export function stripeFor(ctx: ViewCtx, ticker: string): StripeInfo {
  const feed = { state: ctx.state, watch: ctx.watch, phase: ctx.phase }
  if (!ctx.basis.prev) return stripeInfo(feed, ticker, ctx.nowMs)
  const i = stripeInfo({ ...feed, phase: 'closed' }, ticker, ctx.nowMs)
  if (i.ratio === null) {
    const label = 'Volume is scored from 9:45 AM ET.'
    return { ...i, state: 'warmup', fill: null, label, tooltip: label }
  }
  const label = `Prev close (${ctx.basis.closeLabel}): volume ${i.ratio.toFixed(1)}x normal.${i.thin ? ' Thin baseline, ratio is noisy.' : ''}`
  return { ...i, state: 'closed', label, tooltip: label }
}

/**
 * The day change: today's while there is a usable ratio (Heatmap II's rule); before the open today's pre-market
 * change, or none without a pre-market trade (Michael, Dec 16: never yesterday's change).
 */
export function pctFor(ctx: ViewCtx, ticker: string): number | null {
  const feed = { state: ctx.state, phase: ctx.phase }
  const q = preMarketPriceFor(feed, ticker, ctx.nowMs)
  return q ? q.pct : dayChangeFor(feed, ticker)
}

/** Minutes since 00:00 ET "now" on the stored session's day (16:00 once that day is over). */
export function sessionMinute(ctx: Pick<ViewCtx, 'state' | 'nowMs'>): number {
  const now = etParts(ctx.nowMs)
  const sd = ctx.state.sessionDate
  return sd !== null && now.date > sd ? CLOSE_MIN : now.minute
}

export function tileModel(ctx: ViewCtx, ticker: string, stories: readonly LeadStory[]): TileModel {
  const key = normTicker(ticker)
  const prev = ctx.basis.prev
  const info = stripeFor(ctx, key)
  const cumRatio = usable(ctx.state.latest.get(key)?.cumRatio)
  const quote = preMarketPriceFor({ state: ctx.state, phase: ctx.phase }, key, ctx.nowMs)
  const pct = pctFor(ctx, key)
  const price = boxPriceFor({ state: ctx.state, phase: ctx.phase }, key, ctx.nowMs)
  const points = ctx.state.curves.get(key) ?? []
  const lead = leadStory(stories)
  const volSince = lead ? volSinceHeadline({ points, storyMs: lead.ms, sessionDate: ctx.state.sessionDate, cumRatio, prev }) : null
  const recent = recentRatio(points, sessionMinute(ctx), prev)
  const m: TileModel = {
    ticker, key, prev, info, cumRatio, pct, quote, price, points, lead,
    age: lead ? fmtAge(ctx.nowMs - lead.ms) : null,
    fresh: lead !== null && ctx.nowMs - lead.ms < FRESH_MS,
    volSince, recent, tag15: recentTag(recent, cumRatio),
    newN: newCount(stories.map(s => s.ms), ctx.seen[key]),
    tip: '',
  }
  m.tip = tipLine(m)
  return m
}

/** "Day change +2.3%" / "Pre-market change +1.7%" (before the open) / ''. */
export const daySentence = (m: Pick<TileModel, 'pct' | 'quote'>) =>
  (m.pct === null ? '' : `${changeLabel(m)} ${fmtDayChange(m.pct).num}`)

/** "Pre-market change" while the change is the pre-market one, else "Day change". */
export const changeLabel = (m: Pick<TileModel, 'quote'>) => (m.quote?.kind === 'pre' ? 'Pre-market change' : 'Day change')

/** The short marker after a pre-market change ("pre-mkt", or "live" from 09:30 to 09:44); '' after the open. */
export const preMark = (m: Pick<TileModel, 'quote'>) => (m.quote?.kind === 'pre' ? m.quote.word ?? '' : '')

/** "High headline 12m ago (10:12 AM)" / ''. */
export const ageSentence = (m: Pick<TileModel, 'lead' | 'age'>) =>
  (m.lead ? `${m.lead.level} headline ${m.age} ago (${fmtClock(m.lead.ms)})` : '')

/** Last 15 min with its basis ("Last 15 min n/a (before the open)"). */
export function recentSentence(m: Pick<TileModel, 'recent'>): string {
  const r = m.recent
  if (r.ratio !== null) return r.label
  const why = r.reason === 'prevSession' ? 'before the open' : r.reason === 'early' ? 'from 10:00 AM ET'
    : r.reason === 'thin' ? 'thin' : 'not enough data'
  return `${r.label} (${why})`
}

function tipLine(m: TileModel): string {
  return [ageSentence(m), m.volSince?.label ?? '', recentSentence(m), daySentence(m)].filter(Boolean).join(' · ')
}

/** The tile's aria-label. */
export function tileLabel(m: TileModel, c: { high: number; medium: number }, displayTicker: (t: string) => string, also: readonly string[] = []): string {
  const parts = [`${displayTicker(m.ticker)}: ${c.high} High, ${c.medium} Medium.`]
  if (m.newN > 0) parts.push(`${m.newN} new since you last opened it.`)
  if (also.length) parts.push(`Also in ${also.join(', ')}.`)
  const age = ageSentence(m)
  if (age) parts.push(`${age}.`)
  if (m.volSince) parts.push(`${m.volSince.label}.`)
  parts.push(`${recentSentence(m)}.`)
  if (m.info.label) parts.push(m.info.label)
  const ps = priceSentence(m.price)
  if (ps) parts.push(ps)
  const day = daySentence(m)
  if (day) parts.push(`${day}.`)
  return parts.join(' ')
}

/** The ratio as the strip and the side panel write it: "2.4x". */
export const fmtX = (r: number | null) => (r === null ? '–' : fmtRatio(r))
