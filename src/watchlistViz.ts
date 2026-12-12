// Data for the Watchlist Timeline and Heatmap views. Pure functions, no React.

import { displayTimeOf } from './djStory'
import { groupStories, type StoryGroup } from './watchlistGroups'

type Row = Parameters<typeof groupStories>[0][number]

export type Level = 'High' | 'Medium' | 'Low'
export type LevelFilter = 'all' | 'hm' | 'high'

/** Importance 1–3 is High, 4–6 Medium, anything else (including missing) Low. Same cut as the badges. */
export function levelOf(importance: string): Level {
  const n = Number(importance)
  if (!importance || !Number.isFinite(n) || n <= 0) return 'Low'
  return n <= 3 ? 'High' : n <= 6 ? 'Medium' : 'Low'
}

const RANK: Record<Level, number> = { High: 0, Medium: 1, Low: 2 }

export const passesLevel = (level: Level, filter: LevelFilter): boolean =>
  filter === 'all' || (filter === 'hm' ? level !== 'Low' : level === 'High')

export const shownMs = (r: Row): number => new Date(displayTimeOf(r)).getTime()

// ── Timeline (one lane per ticker) ───────────────────────────────────────────

export interface LaneDot<T extends Row> {
  row: T
  ms: number
  level: Level
  /** Key of the story this row belongs to, so one story lights up in every lane it is tagged to. */
  storyKey: number
}

export interface Lane<T extends Row> {
  ticker: string
  /** Newest first. */
  dots: LaneDot<T>[]
  latest: LaneDot<T>
  /** Rank of the most important dot (0 = High). */
  bestRank: number
}

export function buildLanes<T extends Row>(
  rows: T[],
  opts: { startMs: number; filter: LevelFilter; sort: 'latest' | 'importance' },
): Lane<T>[] {
  const storyKeyOf = new Map<number, number>()
  for (const g of groupStories(rows)) for (const r of g.rows) storyKeyOf.set(r.id, g.key)

  const byTicker = new Map<string, LaneDot<T>[]>()
  for (const row of rows) {
    const ms = shownMs(row)
    const level = levelOf(row.importance)
    if (!(ms >= opts.startMs) || !passesLevel(level, opts.filter)) continue
    const dot = { row, ms, level, storyKey: storyKeyOf.get(row.id) ?? row.id }
    const list = byTicker.get(row.ticker)
    if (list) list.push(dot)
    else byTicker.set(row.ticker, [dot])
  }

  const lanes = [...byTicker.entries()].map(([ticker, dots]) => {
    dots.sort((a, b) => b.ms - a.ms)
    return { ticker, dots, latest: dots[0], bestRank: Math.min(...dots.map(d => RANK[d.level])) }
  })
  return lanes.sort((a, b) => opts.sort === 'importance'
    ? (a.bestRank - b.bestRank) || (b.latest.ms - a.latest.ms)
    : (b.latest.ms - a.latest.ms) || (a.bestRank - b.bestRank))
}

/** Evenly spaced axis ticks on whole-minute steps, at most `maxTicks` of them. */
export function timeTicks(startMs: number, endMs: number, maxTicks = 7): number[] {
  const span = endMs - startMs
  if (!(span > 0)) return []
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 240].map(m => m * 60000)
  const step = steps.find(s => span / s <= maxTicks) ?? Math.ceil(span / maxTicks / 60000) * 60000
  const out: number[] = []
  for (let t = Math.ceil(startMs / step) * step; t <= endMs; t += step) out.push(t)
  return out
}

// ── Heatmap (one box per ticker, sized by High + Medium stories) ─────────────

export interface TickerCount<T extends Row> {
  ticker: string
  high: number
  medium: number
  total: number
  lastMs: number
  /** This ticker's High and Medium stories, newest first. */
  stories: StoryGroup<T>[]
}

/**
 * Counts distinct stories (not rows): a story updated three times counts once, and a story tagged to
 * two tickers counts once for each of them.
 */
export function heatmapCounts<T extends Row>(rows: T[], sinceMs = -Infinity): TickerCount<T>[] {
  const byTicker = new Map<string, TickerCount<T>>()
  // Only updates shown at or after sinceMs count; a story's level is taken from those updates.
  for (const g of groupStories(rows.filter(r => shownMs(r) >= sinceMs))) {
    const level = levelOf(g.importance)
    if (level === 'Low') continue
    for (const ticker of g.tickers) {
      const c = byTicker.get(ticker) ?? { ticker, high: 0, medium: 0, total: 0, lastMs: 0, stories: [] }
      if (level === 'High') c.high++
      else c.medium++
      c.total++
      c.lastMs = Math.max(c.lastMs, shownMs(g.latest))
      c.stories.push(g)
      byTicker.set(ticker, c)
    }
  }
  return [...byTicker.values()].sort((a, b) =>
    (b.total - a.total) || (b.high - a.high) || (b.lastMs - a.lastMs) || a.ticker.localeCompare(b.ticker))
}

/**
 * A box's stories at one level, newest first: the same groups, in the same order, as the side panel lists
 * (after same-headline / accession merging, counted only from updates inside the window). [0] is the most recent.
 */
export const storiesOfLevel = <T extends Row>(c: TickerCount<T>, level: 'High' | 'Medium'): StoryGroup<T>[] =>
  c.stories.filter(g => levelOf(g.importance) === level)

export interface Box<T> { item: T; x: number; y: number; w: number; h: number }

/**
 * Squarified treemap: lays items out in rows that keep boxes close to square, biggest first
 * (top-left). Items must already be sorted largest first; values must be positive.
 */
export function squarify<T>(items: { item: T; value: number }[], W: number, H: number): Box<T>[] {
  const total = items.reduce((a, b) => a + b.value, 0)
  if (!(total > 0) || !(W > 0) || !(H > 0)) return []
  const nodes = items.map(it => ({ item: it.item, area: (it.value / total) * W * H }))
  const out: Box<T>[] = []
  let r = { x: 0, y: 0, w: W, h: H }
  const worst = (row: typeof nodes, len: number) => {
    const s = row.reduce((a, n) => a + n.area, 0)
    const mx = Math.max(...row.map(n => n.area))
    const mn = Math.min(...row.map(n => n.area))
    return Math.max((len * len * mx) / (s * s), (s * s) / (len * len * mn))
  }
  const place = (row: typeof nodes) => {
    const s = row.reduce((a, n) => a + n.area, 0)
    if (r.w >= r.h) {
      const cw = s / r.h
      let y = r.y
      for (const n of row) { const h = n.area / cw; out.push({ item: n.item, x: r.x, y, w: cw, h }); y += h }
      r = { x: r.x + cw, y: r.y, w: r.w - cw, h: r.h }
    } else {
      const rh = s / r.w
      let x = r.x
      for (const n of row) { const w = n.area / rh; out.push({ item: n.item, x, y: r.y, w, h: rh }); x += w }
      r = { x: r.x, y: r.y + rh, w: r.w, h: r.h - rh }
    }
  }
  let row: typeof nodes = []
  for (let i = 0; i < nodes.length;) {
    const len = Math.min(r.w, r.h)
    if (row.length === 0 || worst([...row, nodes[i]], len) <= worst(row, len)) { row.push(nodes[i]); i++ }
    else { place(row); row = [] }
  }
  if (row.length) place(row)
  return out
}
