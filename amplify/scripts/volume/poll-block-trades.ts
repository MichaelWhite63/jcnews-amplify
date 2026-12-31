/**
 * Block-trade producer for the Watchlist Timeline: polls Massive REST /v3/trades for the watchlist names and publishes
 * prints of 25,000 shares or more as BlockTrade events, plus split-order clusters (kind "split") detected from the
 * same prints. See docs/volume/BLOCK_TRADES_LOCAL_RUN.md.
 *
 * PHASE 1 (Option B, Michael, Dec 18). THE MASSIVE REST POLL MAY NEED TO BE REPLACED LATER WITH SUB-SECOND REAL-TIME
 * BLOCKS, such as TradeFlow Alert's tfa-live T.* WebSocket stream forwarded through SQS / AppSync. The BlockTrade
 * contract is source-agnostic: another producer sends the same fields with the same tradeId rule and only `source`
 * differs ("massive-rest" here), so the swap needs no backend or UI change. The backend dedupes by tradeId, so both
 * producers can run side by side during a trial. The tradeId rule is blocks/mapTrade.ts sourceTradeId.
 *
 *   (cd amplify && npx tsx scripts/volume/poll-block-trades.ts --target dev --replay ../tests/fixtures/block-trades/2026-12-17 \
 *      --date 2026-12-17 --watchlist ../tests/fixtures/block-trades/2026-12-17/watchlist.txt --state-dir /tmp/blocks --once)
 *
 * Options:
 *   --target LIST        dev, appsync or dev,appsync; required (no default, so nothing is sent by accident)
 *   --watchlist PATH     bare symbols, one per line; only ever read, again every cycle. Repeat the flag to union
 *                        several files (default local-dev/volume/watchlist/extra_symbols.txt)
 *   --include-crossed    also poll today's crossed / flagged names (see --alerts-dir / --snapshot)
 *   --alerts-dir DIR     detector alerts_cum folder; reads D.jsonl and D_spike5m.jsonl (never written)
 *   --snapshot PATH      getVolumeSnapshot JSON file, re-read on the crossed refresh
 *   --watchlist-cap N    max names after the union (default 400, 0 = no cap). Watchlist files are kept first
 *   --crossed-refresh S  seconds between crossed/flagged refreshes (default 180, min 15)
 *   --date YYYY-MM-DD    fixed session date; default today in ET
 *   --from start|saved   start = 04:00 ET again; saved (default) = the saved cursor, or 04:00 ET without one
 *   --url URL            dev target (default http://127.0.0.1:8790; this machine only)
 *   --profile NAME       appsync target: AWS profile (default jcnews-volume-publisher) unless AWS_ACCESS_KEY_ID /
 *                        AWS_SECRET_ACCESS_KEY are set. Region: AWS_REGION (us-east-2). URL: VOLUME_APPSYNC_URL
 *   --interval S         seconds between cycles (default 15, min 5)
 *   --state-dir DIR      cursors (default local-dev/volume/block-trades-state, gitignored)
 *   --once               one cycle, then exit
 *   --stop-at HH:MM      exit 0 at that ET time
 *   --replay DIR         play a recorded fixture instead of calling Massive (no key needed)
 * The Massive key comes from MASSIVE_API_KEY only and is never logged.
 * Exit codes: 0 done / stopped, 2 bad configuration, 1 unexpected error.
 */
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { etParts } from '../../functions/volume-ingest/volumeCore'
import { appsyncBlockTarget, devBlockTarget } from './blocks/blockTargets'
import { massiveClient } from './blocks/massiveClient'
import { parseOptions } from './blocks/options'
import { BlockPoller } from './blocks/poller'
import { replaySource } from './blocks/replay'
import {
  crossedFromAlerts, crossedFromSnapshot, namesToWatchlistText, unionWatchlistTexts,
} from './blocks/watchlist'
import type { WatchName } from './blocks/symbols'
import { ConfigError, resolveCredentials } from './publisher/credentials'
import { nodeFs } from './publisher/nodeFs'

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
/** launchd kills a job 20 s after SIGTERM; what is not delivered by then is read again at the next start. */
const FINISH_MS = 15_000

function readAlertTexts(dir: string, date: string): string {
  const parts: string[] = []
  for (const name of [`${date}.jsonl`, `${date}_spike5m.jsonl`]) {
    const text = nodeFs.readText(join(dir, name))
    if (text) parts.push(text)
  }
  return parts.join('\n')
}

async function snapshotFromDev(url: string, date: string): Promise<unknown> {
  const base = url.replace(/\/$/, '')
  const res = await fetch(`${base}/getVolumeSnapshot`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionDate: date, scope: null, tickers: [] }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`snapshot HTTP ${res.status}`)
  return res.json()
}

function setup() {
  const o = parseOptions(process.argv.slice(2))
  const key = process.env.MASSIVE_API_KEY?.trim()
  if (!o.replay && !key) throw new ConfigError('MASSIVE_API_KEY is not set (or use --replay)')
  const source = o.replay ? replaySource(resolve(o.replay), o.date ?? etParts(Date.now()).date) : massiveClient({ key: key! })
  const targets = o.targets.map(name => {
    if (name === 'dev') return devBlockTarget(o.url)
    const { creds, source: from } = resolveCredentials(process.env, o.profile)
    console.log(`[block-poll] appsync target, credentials from ${from === 'env' ? 'the environment' : `profile ${o.profile}`}`)
    return appsyncBlockTarget({ url: process.env.VOLUME_APPSYNC_URL, region: process.env.AWS_REGION || 'us-east-2', creds: () => creds })
  })
  const watchlists = (o.watchlists.length ? o.watchlists : [join(REPO, 'local-dev/volume/watchlist/extra_symbols.txt')]).map(p => resolve(p))
  let crossed: WatchName[] = []
  let crossedAt = 0
  const refreshCrossed = async (date: string) => {
    if (!o.includeCrossed) return
    if (crossedAt && Date.now() - crossedAt < o.crossedRefreshMs) return
    const extra: WatchName[] = []
    if (o.alertsDir) extra.push(...crossedFromAlerts(readAlertTexts(resolve(o.alertsDir), date)))
    if (o.snapshot) {
      try { extra.push(...crossedFromSnapshot(JSON.parse(nodeFs.readText(resolve(o.snapshot)) ?? 'null'))) } catch { /* missing or damaged snapshot */ }
    }
    if (o.targets.includes('dev')) {
      try { extra.push(...crossedFromSnapshot(await snapshotFromDev(o.url, date))) } catch { /* dev server snapshot optional */ }
    }
    crossed = extra
    crossedAt = Date.now()
  }
  const readWatchlist = () => {
    const texts = watchlists.map(p => {
      try { return nodeFs.readText(p) } catch { return null }
    })
    if (texts.every(t => t === null) && !crossed.length) return null
    const names = unionWatchlistTexts(texts, crossed, o.watchlistCap)
    return namesToWatchlistText(names)
  }
  const poller = new BlockPoller({
    source, targets, readWatchlist, fs: nodeFs,
    stateDir: resolve(o.stateDir ?? join(REPO, 'local-dev/volume/block-trades-state')), date: o.date, from: o.from,
    split: {
      windowMs: o.splitWindowMs, minPrints: o.splitMinPrints, minClusterShares: o.splitMinShares,
      uniformShare: o.splitUniform, minPrintSize: o.splitMinSize, maxPrintSize: o.splitMaxSize,
    },
  })
  const dateOf = () => o.date ?? etParts(Date.now()).date
  console.log(`[block-poll] target ${o.targets.join(',')}, ${o.replay ? 'replay' : 'Massive REST'}, from ${o.from}, every ${o.intervalMs / 1000} s${o.date ? `, date ${o.date}` : ''}, watchlist ${watchlists.length} file(s), cap ${o.watchlistCap || 'none'}${o.includeCrossed ? ', including crossed/flagged' : ''}`)
  if (o.includeCrossed && !o.alertsDir && !o.snapshot && !o.targets.includes('dev')) {
    console.log('[block-poll] --include-crossed needs --alerts-dir or --snapshot for the appsync target (the publisher role cannot call getVolumeSnapshot)')
  }
  return { o, poller, refreshCrossed, dateOf }
}

let s: ReturnType<typeof setup>
try { s = setup() } catch (e) {
  console.error(`[block-poll] configuration error: ${e instanceof ConfigError ? e.message : e instanceof Error ? e.name : 'error'}`)
  process.exit(e instanceof ConfigError ? 2 : 1)
}
const { o, poller, refreshCrossed, dateOf } = s!

const stop = new AbortController()
const onSignal = () => { if (!stop.signal.aborted) { console.log('[block-poll] stopping'); stop.abort() } }
process.on('SIGINT', onSignal)
process.on('SIGTERM', onSignal)
const pastStop = () => o.stopAtMin !== null && etParts(Date.now()).minute >= o.stopAtMin
const clock = o.stopAtMin === null ? null : setInterval(() => { if (pastStop()) onSignal() }, 1000)
if (pastStop()) onSignal()

try {
  while (!stop.signal.aborted) {
    const started = Date.now()
    await refreshCrossed(dateOf())
    await poller.cycle(stop.signal)
    if (o.once) break
    const wait = Math.max(0, o.intervalMs - (Date.now() - started))
    await new Promise<void>(r => {
      const done = () => { clearTimeout(t); stop.signal.removeEventListener('abort', done); r() }
      const t = setTimeout(done, wait)
      stop.signal.addEventListener('abort', done)
      if (stop.signal.aborted) done()
    })
  }
  // --once waits for its own sends (they end by themselves); a stop has to be quick.
  if (o.once && !stop.signal.aborted) await poller.settle()
  else await poller.finish(AbortSignal.timeout(FINISH_MS))
  if (clock) clearInterval(clock)
  console.log(`[block-poll] stopped: ${poller.totals.map(t => `${t.target} sent ${t.sent}, not sent ${t.queued}`).join('; ')}`)
  process.exit(0)
} catch (e) {
  console.error(`[block-poll] unexpected error: ${e instanceof Error ? e.name : 'error'}`)
  process.exit(1)
}
