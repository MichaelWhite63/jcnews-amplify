// Watchlist grouping: one row per story. Pure functions, no React.
//
// Two rows are the same story when they share a Dow Jones accession number (within one product) or
// have the same headline. That folds together one story tagged to several tickers and the repeated
// takes of an updated story.

import { displayTimeOf, productOf, type DjFields } from './djStory'

type Row = DjFields & { id: number; ticker: string; headline: string; publishedDate: string; importance: string }

export interface StoryGroup<T extends Row> {
  /** Stable key: the id of the group's newest row. */
  key: number
  /** Newest row (by shown time); its headline and body are what the group shows. */
  latest: T
  /** Every row in the group, newest first. */
  rows: T[]
  /** Distinct tickers, in the order they first appear newest-first. */
  tickers: string[]
  /** Distinct shown times (ms), newest first. More than one means the story was updated. */
  times: number[]
  /** Most important level among the rows (lowest number), '' when none carries one. */
  importance: string
}

const normHeadline = (h: string) => h.trim().replace(/\s+/g, ' ').toLowerCase()
const shownMs = (r: Row) => new Date(displayTimeOf(r)).getTime()
const isLevel = (n: number) => Number.isFinite(n) && n > 0

export function groupStories<T extends Row>(rows: T[]): StoryGroup<T>[] {
  // Union-find over row indexes, joined by accession key and by headline.
  const parent = rows.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const union = (a: number, b: number) => { parent[find(a)] = find(b) }
  const firstByKey = new Map<string, number>()
  rows.forEach((r, i) => {
    const keys: string[] = []
    const h = normHeadline(r.headline || '')
    if (h) keys.push(`h:${h}`)
    if (r.djAccessionNumber) keys.push(`a:${r.djAccessionNumber}|${productOf(r)}`)
    for (const k of keys) {
      const seen = firstByKey.get(k)
      if (seen === undefined) firstByKey.set(k, i)
      else union(i, seen)
    }
  })

  const buckets = new Map<number, T[]>()
  rows.forEach((r, i) => {
    const root = find(i)
    const list = buckets.get(root)
    if (list) list.push(r)
    else buckets.set(root, [r])
  })

  const groups = [...buckets.values()].map((members): StoryGroup<T> => {
    const sorted = members.slice().sort((a, b) => shownMs(b) - shownMs(a) || b.id - a.id)
    const levels = sorted.map(r => Number(r.importance)).filter(isLevel)
    return {
      key: sorted[0].id,
      latest: sorted[0],
      rows: sorted,
      tickers: [...new Set(sorted.map(r => r.ticker))],
      times: [...new Set(sorted.map(shownMs))],
      importance: levels.length ? String(Math.min(...levels)) : '',
    }
  })
  return groups.sort((a, b) => shownMs(b.latest) - shownMs(a.latest) || b.key - a.key)
}
