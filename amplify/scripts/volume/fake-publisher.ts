/**
 * LOCAL ONLY: replays a simulated detector day into the volume dev server, one batch per simulated 15 s poll.
 * See docs/volume/LOCAL_RUN.md.
 *
 *   (cd amplify && npx tsx scripts/volume/fake-publisher.ts --scenario normal --speed 10)
 *
 * Options:
 *   --scenario normal|busy|stale|closed|preopen   (default normal)
 *   --speed N        simulated seconds per real second (default 10; 1 = real time)
 *   --date YYYY-MM-DD  session date (default: today in ET)
 *   --start HH:MM|now  simulated ET start (default 09:44; preopen 09:20; closed 16:05; "now" = current ET time)
 *   --end HH:MM      stop after this ET time (default 16:00)
 *   --stale-after N  stale scenario: stop sending after N simulated minutes (default 5)
 *   --size N         universe size (default 2800)
 *   --watchlist F    file of "XXX US" lines, re-read every poll (default scripts/volume/watchlist.local.txt if it
 *                    exists, else scripts/volume/watchlist.example.txt). Stands in for the future SQS queue.
 *   --spikes csv|generated|none  spike5m source (default csv when an alert CSV exists, else generated)
 *   --csv FILE       alert CSV to replay (default: newest ~/Documents/newsTrades/live/alerts/*.csv, read-only)
 *   --url URL        dev server (default http://127.0.0.1:8790)
 *   --once           send one batch and exit;  --dry-run  print batches instead of sending
 *   --seed N         random seed (default 7)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { CLOSE_MIN, etParts, etToUtcMs } from '../../functions/volume-ingest/volumeCore'
import type { VolumeAlert, VolumeBatch } from '../../functions/volume-ingest/types'
import {
  buildUniverse, csvRowToSpike, DetectorSim, generateSpikes, parseCsv, parseHhmm, parseWatchlist, SCENARIOS,
  type Scenario,
} from './fakeModel'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ALERTS_DIR = join(homedir(), 'Documents/newsTrades/live/alerts')

const { values: o } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'normal' },
    speed: { type: 'string', default: '10' },
    date: { type: 'string' },
    start: { type: 'string' },
    end: { type: 'string', default: '16:00' },
    'stale-after': { type: 'string', default: '5' },
    size: { type: 'string', default: '2800' },
    watchlist: { type: 'string' },
    spikes: { type: 'string' },
    csv: { type: 'string' },
    url: { type: 'string', default: 'http://127.0.0.1:8790' },
    once: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    seed: { type: 'string', default: '7' },
  },
})

const scenario = o.scenario as Scenario
if (!SCENARIOS.includes(scenario)) throw new Error(`--scenario must be one of ${SCENARIOS.join(', ')}`)
const speed = Math.max(0.1, Number(o.speed))
const date = o.date ?? etParts(Date.now()).date
const seed = Number(o.seed)
const url = o.url!.replace(/\/$/, '')
const host = new URL(url).hostname
if (host !== '127.0.0.1' && host !== 'localhost') throw new Error('--url must be the local dev server (127.0.0.1 / localhost)')

const defaultStart: Record<Scenario, string> = { normal: '09:44', busy: '09:44', stale: '09:44', preopen: '09:20', closed: '16:05' }
const startMin = o.start === 'now' ? etParts(Date.now()).minute : parseHhmm(o.start ?? defaultStart[scenario])
const endMin = Math.max(startMin, parseHhmm(o.end!))

const watchFile = o.watchlist
  ? resolve(o.watchlist)
  : existsSync(join(HERE, 'watchlist.local.txt')) ? join(HERE, 'watchlist.local.txt') : join(HERE, 'watchlist.example.txt')
const readWatchlist = () => {
  try { return parseWatchlist(readFileSync(watchFile, 'utf8')) } catch { return new Set<string>() }
}

function newestCsv(): string | null {
  try {
    const files = readdirSync(ALERTS_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f)).sort()
    return files.length ? join(ALERTS_DIR, files[files.length - 1]) : null
  } catch { return null }
}

const watch0 = readWatchlist()
const csvFile = o.csv ? resolve(o.csv) : newestCsv()
const spikeMode = o.spikes ?? (csvFile ? 'csv' : 'generated')
let csvTickers: string[] = []
let spikes: VolumeAlert[] = []
if (spikeMode === 'csv') {
  if (!csvFile) throw new Error('--spikes csv: no alert CSV found (use --csv FILE or --spikes generated)')
  // Read-only. Rows are moved onto the simulated session date so an older file replays "today".
  spikes = parseCsv(readFileSync(csvFile, 'utf8')).map(r => csvRowToSpike(r, watch0, date)).filter((a): a is VolumeAlert => !!a)
  csvTickers = [...new Set(spikes.map(s => s.ticker))]
}

const universe = buildUniverse({ size: Number(o.size), seed, scenario, include: [...watch0, ...csvTickers] })
if (spikeMode === 'generated') spikes = generateSpikes(date, universe, 400, seed)
const sim = new DetectorSim({ date, scenario, universe, seed, spikes })
const sh = sim.crossShares()
console.log(`[fake-pub] ${scenario} day ${date}, ${sim.size} names (cross at some point: 1.2x ${(sh['1.2'] * 100).toFixed(0)}%, ` +
  `1.5x ${(sh['1.5'] * 100).toFixed(0)}%, 2.0x ${(sh['2.0'] * 100).toFixed(0)}%), speed x${speed}`)
console.log(`[fake-pub] watchlist ${watchFile} (${watch0.size} names); spikes: ${spikeMode}` +
  `${spikeMode === 'csv' ? ` from ${csvFile} (${spikes.length})` : spikeMode === 'generated' ? ` (${spikes.length})` : ''}`)

const fmt = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false })

async function send(b: VolumeBatch): Promise<void> {
  const counts: Record<string, number> = {}
  for (const a of b.alerts) { const k = a.alertKind === 'spike5m' ? 'spike' : a.eventType; counts[k] = (counts[k] ?? 0) + 1 }
  const line = `${fmt(Date.parse(b.status.asOf))} ET ${b.status.session} alerts=${b.alerts.length} ` +
    Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(' ')
  if (o['dry-run']) { console.log(`[fake-pub] (dry run) ${line}`); return }
  try {
    const r = await fetch(`${url}/publishVolumeBatch`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b),
      signal: AbortSignal.timeout(10000),
    })
    const body = await r.json().catch(() => ({})) as { errors?: string[]; clients?: number }
    if (!r.ok) console.error(`[fake-pub] ${line} -> HTTP ${r.status}: ${(body.errors ?? []).slice(0, 3).join('; ')}`)
    else console.log(`[fake-pub] ${line} -> ok (${body.clients ?? 0} UI client(s))`)
  } catch (e) {
    // Like the real publisher: drop the batch and carry on; never block the detector.
    console.error(`[fake-pub] ${line} -> dropped (${e instanceof Error ? e.message : e})`)
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const POLL_MS = 15000

if (scenario === 'closed') {
  await send(sim.closingBatch(etToUtcMs(date, Math.max(startMin, CLOSE_MIN)), readWatchlist()))
  console.log('[fake-pub] closed: sent the final batch; the detector would now be idle.')
  process.exit(0)
}

let simMs = etToUtcMs(date, startMin)
const endMs = etToUtcMs(date, endMin)
const staleAtMs = simMs + Number(o['stale-after']) * 60000
while (simMs <= endMs) {
  const t0 = Date.now()
  if (scenario === 'stale' && simMs >= staleAtMs) {
    console.log(`[fake-pub] stale: stopped sending at ${fmt(simMs)} ET (simulated). The UI should show "Volume feed delayed" after 90 s. Ctrl-C to quit.`)
    await new Promise(() => {})
  }
  await send(sim.poll(simMs, readWatchlist()))
  if (o.once) break
  simMs += POLL_MS
  await sleep(Math.max(0, POLL_MS / speed - (Date.now() - t0)))
}
console.log('[fake-pub] done.')
