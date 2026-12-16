// Watchlist Heatmap III: lists of watchlist names (HEATMAP_III_DESIGN.md, item 6). Pure, no React.
//
// Coverage is organised by list (Michael, Dec 15), but no list exists anywhere today: the client has one flat
// watchlist (interestTickers) and the Apollo / AppSync messages carry symbols only. So lists are kept in this browser
// (localStorage, one key) until a server-side source exists. A list only ever narrows the watchlist: a ticker that
// leaves the watchlist drops out of every list, and a list never adds a ticker to the watchlist (nothing here writes
// interestTickers or sends tickers anywhere).

import { normTicker } from '../volumeModel'

export const LISTS_KEY = 'heatmap3.lists'
export const ALL_ID = 'all'
export const ALL_NAME = 'All watchlist'
export const OTHER_NAME = 'Other'
export const MAX_NAME = 40

export interface UserList { id: string; name: string; tickers: string[] }
export interface ListsState { lists: UserList[]; selected: string }

export const emptyLists = (): ListsState => ({ lists: [], selected: ALL_ID })

const cleanName = (n: string) => n.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME)
const uniq = (ts: Iterable<string>) => [...new Set([...ts].map(normTicker).filter(Boolean))]

export function parseLists(raw: string | null): ListsState {
  if (!raw) return emptyLists()
  try {
    const o = JSON.parse(raw)
    const lists: UserList[] = (Array.isArray(o?.lists) ? o.lists : [])
      .filter((l: any) => l && typeof l.id === 'string' && l.id && l.id !== ALL_ID && typeof l.name === 'string' && Array.isArray(l.tickers))
      .map((l: any) => ({ id: l.id, name: cleanName(l.name) || 'List', tickers: uniq(l.tickers.filter((t: unknown) => typeof t === 'string')) }))
    const selected = typeof o?.selected === 'string' && lists.some(l => l.id === o.selected) ? o.selected : ALL_ID
    return { lists, selected }
  } catch { return emptyLists() }
}

export const serializeLists = (s: ListsState) => JSON.stringify(s)

export function createList(s: ListsState, name: string, id: string): ListsState {
  const n = cleanName(name)
  if (!n || id === ALL_ID || s.lists.some(l => l.id === id)) return s
  return { lists: [...s.lists, { id, name: n, tickers: [] }], selected: id }
}

export function renameList(s: ListsState, id: string, name: string): ListsState {
  const n = cleanName(name)
  if (!n) return s
  return { ...s, lists: s.lists.map(l => (l.id === id ? { ...l, name: n } : l)) }
}

export function deleteList(s: ListsState, id: string): ListsState {
  return { lists: s.lists.filter(l => l.id !== id), selected: s.selected === id ? ALL_ID : s.selected }
}

export const selectList = (s: ListsState, id: string): ListsState =>
  (id === ALL_ID || s.lists.some(l => l.id === id) ? { ...s, selected: id } : s)

/** Adds a watchlist ticker to a list (a ticker not on the watchlist is refused: lists never extend the watchlist). */
export function addTicker(s: ListsState, id: string, ticker: string, watchlist: readonly string[]): ListsState {
  const k = normTicker(ticker)
  if (!watchlist.some(w => normTicker(w) === k)) return s
  return { ...s, lists: s.lists.map(l => (l.id === id && !l.tickers.includes(k) ? { ...l, tickers: [...l.tickers, k] } : l)) }
}

export function removeTicker(s: ListsState, id: string, ticker: string): ListsState {
  const k = normTicker(ticker)
  return { ...s, lists: s.lists.map(l => (l.id === id ? { ...l, tickers: l.tickers.filter(t => t !== k) } : l)) }
}

/** Drops tickers that left the watchlist (skipped for an empty watchlist, e.g. before it has loaded). */
export function pruneToWatchlist(s: ListsState, watchlist: readonly string[]): ListsState {
  if (!watchlist.length) return s
  const w = new Set(watchlist.map(normTicker))
  let changed = false
  const lists = s.lists.map(l => {
    const t = l.tickers.filter(x => w.has(x))
    if (t.length !== l.tickers.length) changed = true
    return t.length === l.tickers.length ? l : { ...l, tickers: t }
  })
  return changed ? { ...s, lists } : s
}

/** The choices for the selector, the built-in "All watchlist" first. */
export const listOptions = (s: ListsState): { id: string; name: string }[] =>
  [{ id: ALL_ID, name: ALL_NAME }, ...s.lists.map(l => ({ id: l.id, name: l.name }))]

export const listName = (s: ListsState, id: string) => (id === ALL_ID ? ALL_NAME : s.lists.find(l => l.id === id)?.name ?? ALL_NAME)

/** The lists a ticker is in (names). */
export const listsOf = (s: ListsState, ticker: string): UserList[] => s.lists.filter(l => l.tickers.includes(normTicker(ticker)))

/**
 * Whether a ticker (as the feed or watchlist spells it) belongs to the list: "All watchlist" is the whole watchlist;
 * a list is its tickers that are still on the watchlist.
 */
export function inList(s: ListsState, id: string, ticker: string, watchlist: readonly string[]): boolean {
  const k = normTicker(ticker)
  if (!watchlist.some(w => normTicker(w) === k)) return false
  if (id === ALL_ID) return true
  return s.lists.find(l => l.id === id)?.tickers.includes(k) ?? false
}

export interface ListSection {
  id: string
  name: string
  /** Watchlist tickers (normalised) in this section. */
  tickers: string[]
  /** Per ticker: the other lists it is also in ("also in Banks"). */
  also: Map<string, string[]>
}

/**
 * "Group by list": one section per list (a name in two lists appears in both), then "Other" for watchlist names in
 * no list. Empty lists are left out; "Other" too when empty.
 */
export function groupSections(s: ListsState, watchlist: readonly string[]): ListSection[] {
  const w = uniq(watchlist)
  const onW = new Set(w)
  const out: ListSection[] = []
  for (const l of s.lists) {
    const tickers = l.tickers.filter(t => onW.has(t))
    if (!tickers.length) continue
    const also = new Map<string, string[]>()
    for (const t of tickers) {
      const others = s.lists.filter(o => o.id !== l.id && o.tickers.includes(t)).map(o => o.name)
      if (others.length) also.set(t, others)
    }
    out.push({ id: l.id, name: l.name, tickers, also })
  }
  const listed = new Set(s.lists.flatMap(l => l.tickers))
  const other = w.filter(t => !listed.has(t))
  if (other.length) out.push({ id: 'other', name: OTHER_NAME, tickers: other, also: new Map() })
  return out
}
