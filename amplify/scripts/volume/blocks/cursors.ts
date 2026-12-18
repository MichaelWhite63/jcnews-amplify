/**
 * Where each target stands, per ticker and session date: <state-dir>/<date>.<target>.json. Holds no key or URL.
 * A cursor is the last SIP time plus the tradeIds already seen at exactly that time: prints can share a timestamp, so
 * the next request includes that instant again and the ids tell which of its prints are new.
 */
import { join } from 'node:path'
import type { Tick } from './side'

export interface Cursor {
  /** ns, digits */
  ts: string
  ids: string[]
  /** Last trade, so the tick test goes on after a restart. */
  tick: Tick | null
}
export type Cursors = Map<string, Cursor>

export interface StateFs { readText(path: string): string | null; writeAtomic(path: string, text: string): void }

/** Already behind this cursor? (ns strings have the same length, so they compare as text.) */
export const isSeen = (c: Cursor, ts: string, id: string) => ts < c.ts || (ts === c.ts && c.ids.includes(id))

const file = (dir: string, date: string, target: string) => join(dir, `${date}.${target}.json`)

export function loadCursors(fs: StateFs, dir: string, date: string, target: string): Cursors {
  const out: Cursors = new Map()
  try {
    const j = JSON.parse(fs.readText(file(dir, date, target)) ?? 'null')
    if (j?.date !== date) return out
    for (const [sym, c] of Object.entries<any>(j.tickers ?? {})) {
      if (!/^\d{19}$/.test(c?.ts) || !Array.isArray(c.ids)) continue
      const tick = typeof c.tick?.price === 'number' && ['buy', 'sell', 'unknown'].includes(c.tick.side) ? c.tick : null
      out.set(sym, { ts: c.ts, ids: c.ids.map(String), tick })
    }
  } catch { /* damaged file: start of the day again, the backend dedupes */ }
  return out
}

export function saveCursors(fs: StateFs, dir: string, date: string, target: string, cursors: Cursors, now: number): void {
  fs.writeAtomic(file(dir, date, target), JSON.stringify({
    date, target, savedAt: new Date(now).toISOString(), tickers: Object.fromEntries(cursors),
  }) + '\n')
}
