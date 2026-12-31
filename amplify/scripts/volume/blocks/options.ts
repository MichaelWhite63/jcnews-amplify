/** Command line of ../poll-block-trades.ts. A bad value is a ConfigError (exit code 2). */
import { parseArgs } from 'node:util'
import { isDateOnly } from '../../../functions/volume-ingest/blockTrades'
import { ConfigError } from '../publisher/credentials'
import { parseTargetList, type TargetName } from '../publisher/targetList'

export interface Options {
  targets: TargetName[]
  /** One or more watchlist files; unioned, first file wins on duplicates. */
  watchlists: string[]
  date?: string
  from: 'start' | 'saved'
  url: string
  profile: string
  intervalMs: number
  stateDir?: string
  once: boolean
  /** Minutes since 00:00 ET. */
  stopAtMin: number | null
  replay?: string
  splitWindowMs?: number
  splitMinPrints?: number
  splitMinShares?: number
  splitUniform?: number
  splitMinSize?: number
  splitMaxSize?: number
  /** Include today's crossed / flagged names from alerts and/or a snapshot. */
  includeCrossed: boolean
  alertsDir?: string
  snapshot?: string
  watchlistCap: number
  crossedRefreshMs: number
}

export function parseOptions(args: string[]): Options {
  let o
  try {
    o = parseArgs({
      args,
      options: {
        target: { type: 'string' }, watchlist: { type: 'string', multiple: true }, date: { type: 'string' }, from: { type: 'string', default: 'saved' },
        url: { type: 'string', default: 'http://127.0.0.1:8790' }, profile: { type: 'string', default: 'jcnews-volume-publisher' },
        interval: { type: 'string', default: '15' }, 'state-dir': { type: 'string' }, once: { type: 'boolean', default: false },
        'stop-at': { type: 'string' }, replay: { type: 'string' },
        'split-window': { type: 'string' }, 'split-min-prints': { type: 'string' }, 'split-min-shares': { type: 'string' },
        'split-uniform': { type: 'string' }, 'split-min-size': { type: 'string' }, 'split-max-size': { type: 'string' },
        'include-crossed': { type: 'boolean', default: false }, 'alerts-dir': { type: 'string' }, snapshot: { type: 'string' },
        'watchlist-cap': { type: 'string', default: '400' }, 'crossed-refresh': { type: 'string', default: '180' },
      },
    }).values
  } catch (e) { throw new ConfigError(e instanceof Error ? e.message : String(e)) }
  const targets = parseTargetList(o.target)
  if (o.date !== undefined && !isDateOnly(o.date)) throw new ConfigError('--date must be YYYY-MM-DD')
  if (o.from !== 'start' && o.from !== 'saved') throw new ConfigError('--from must be start or saved')
  const secs = Number(o.interval)
  if (!Number.isFinite(secs) || secs < 5) throw new ConfigError('--interval must be at least 5 seconds')
  let stopAtMin: number | null = null
  if (o['stop-at'] !== undefined) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(o['stop-at'])
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new ConfigError('--stop-at must be HH:MM (ET)')
    stopAtMin = Number(m[1]) * 60 + Number(m[2])
  }
  const num = (flag: string, raw: string | undefined, min: number) => {
    if (raw === undefined) return undefined
    const n = Number(raw)
    if (!Number.isFinite(n) || n < min) throw new ConfigError(`--${flag} must be a number >= ${min}`)
    return n
  }
  const cap = Number(o['watchlist-cap'])
  if (!Number.isFinite(cap) || cap < 0) throw new ConfigError('--watchlist-cap must be a number >= 0')
  const refresh = Number(o['crossed-refresh'])
  if (!Number.isFinite(refresh) || refresh < 15) throw new ConfigError('--crossed-refresh must be at least 15 seconds')
  const watchlists = Array.isArray(o.watchlist) ? o.watchlist : o.watchlist ? [o.watchlist] : []
  return {
    targets, watchlists, date: o.date, from: o.from, url: o.url!, profile: o.profile!, intervalMs: secs * 1000,
    stateDir: o['state-dir'], once: !!o.once, stopAtMin, replay: o.replay,
    splitWindowMs: num('split-window', o['split-window'], 1) !== undefined ? num('split-window', o['split-window'], 1)! * 1000 : undefined,
    splitMinPrints: num('split-min-prints', o['split-min-prints'], 1),
    splitMinShares: num('split-min-shares', o['split-min-shares'], 1),
    splitUniform: num('split-uniform', o['split-uniform'], 0),
    splitMinSize: num('split-min-size', o['split-min-size'], 1),
    splitMaxSize: num('split-max-size', o['split-max-size'], 1),
    includeCrossed: !!o['include-crossed'], alertsDir: o['alerts-dir'], snapshot: o.snapshot,
    watchlistCap: cap, crossedRefreshMs: refresh * 1000,
  }
}
