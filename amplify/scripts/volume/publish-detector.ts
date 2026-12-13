/**
 * Detector -> Volume page publisher (docs/volume/DETECTOR_PUBLISHER_INTERFACE.md, AWS_PHASE_B_RUNBOOK.md).
 * Tails the detector's JSONL files (read-only) and sends one batch every 15 s to the local dev server or AppSync.
 * It is a separate process: it can never block or crash the detector.
 *
 *   (cd amplify && npx tsx scripts/volume/publish-detector.ts --target dev)
 *   (cd amplify && VOLUME_APPSYNC_URL=... npx tsx scripts/volume/publish-detector.ts --target appsync)   # Phase B only
 *
 * Options:
 *   --target dev|appsync      required (no default, so nothing is sent by accident)
 *   --dir DIR                 detector output folder (default ~/Documents/newsTrades/live/alerts_cum)
 *   --date YYYY-MM-DD         fixed session date (replays); default today in ET, switching at midnight ET
 *   --from end|start|saved    where to start reading (default saved, falling back to end)
 *   --name-cum T --name-spike T --name-status T   file name templates ({date}); defaults {date}.jsonl,
 *                             {date}_spike5m.jsonl, {date}_status.jsonl
 *   --url URL                 dev target (default http://127.0.0.1:8790; 127.0.0.1 / localhost only)
 *   --profile NAME            appsync target: shared-credentials profile (default jcnews-volume-publisher) when
 *                             AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are not set. Region: AWS_REGION (us-east-2)
 *   --interval S              seconds between cycles (default 15, min 5)
 *   --state-dir DIR           cursor folder (default local-dev/volume/publisher-state, gitignored)
 *   --always-heartbeat        testing: heartbeats outside Mon-Fri 09:00-16:30 ET
 *   --once                    one cycle, then exit
 * Exit codes: 0 done / stopped, 2 bad configuration, 1 unexpected error.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ConfigError, resolveCredentials } from './publisher/credentials'
import { nodeFs } from './publisher/nodeFs'
import { DEFAULT_NAMES, DetectorPublisher, type FromMode } from './publisher/publisher'
import { appsyncTarget, devTarget, type Target } from './publisher/targets'

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

function main(): { pub: DetectorPublisher; intervalMs: number; once: boolean } {
  let o
  try {
    o = parseArgs({
      options: {
        target: { type: 'string' }, dir: { type: 'string' }, date: { type: 'string' }, from: { type: 'string', default: 'saved' },
        'name-cum': { type: 'string' }, 'name-spike': { type: 'string' }, 'name-status': { type: 'string' },
        url: { type: 'string', default: 'http://127.0.0.1:8790' }, profile: { type: 'string', default: 'jcnews-volume-publisher' },
        interval: { type: 'string', default: '15' }, 'state-dir': { type: 'string' },
        'always-heartbeat': { type: 'boolean', default: false }, once: { type: 'boolean', default: false },
      },
    }).values
  } catch (e) { throw new ConfigError(e instanceof Error ? e.message : String(e)) }

  if (o.target !== 'dev' && o.target !== 'appsync') throw new ConfigError('--target dev|appsync is required')
  if (!['end', 'start', 'saved'].includes(o.from!)) throw new ConfigError('--from must be end, start or saved')
  if (o.date && !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) throw new ConfigError('--date must be YYYY-MM-DD')
  const interval = Number(o.interval)
  if (!Number.isFinite(interval) || interval < 5) throw new ConfigError('--interval must be at least 5 seconds')
  const names = {
    cum: o['name-cum'] ?? DEFAULT_NAMES.cum, spike: o['name-spike'] ?? DEFAULT_NAMES.spike, status: o['name-status'] ?? DEFAULT_NAMES.status,
  }
  for (const n of Object.values(names)) if (!n.includes('{date}') || n.includes('/')) throw new ConfigError('file name templates must contain {date} and no "/"')

  let target: Target
  if (o.target === 'dev') {
    target = devTarget(o.url!)
  } else {
    const { creds, source } = resolveCredentials(process.env, o.profile!)
    target = appsyncTarget({ url: process.env.VOLUME_APPSYNC_URL ?? '', region: process.env.AWS_REGION || 'us-east-2', creds: () => creds })
    console.log(`[volume-pub] appsync target, credentials from ${source === 'env' ? 'the environment' : `profile ${o.profile}`}`)
  }
  const dir = resolve(o.dir ?? join(homedir(), 'Documents/newsTrades/live/alerts_cum'))
  const pub = new DetectorPublisher({
    dir, names, date: o.date, from: o.from as FromMode,
    stateDir: resolve(o['state-dir'] ?? join(REPO, 'local-dev/volume/publisher-state')),
    target, fs: nodeFs, alwaysHeartbeat: o['always-heartbeat'],
  })
  console.log(`[volume-pub] target ${target.kind}, from ${o.from}, every ${interval} s${o.date ? `, date ${o.date}` : ''}`)
  return { pub, intervalMs: interval * 1000, once: !!o.once }
}

let setup: ReturnType<typeof main>
try {
  setup = main()
} catch (e) {
  console.error(`[volume-pub] configuration error: ${e instanceof Error ? e.message : e}`)
  process.exit(e instanceof ConfigError ? 2 : 1)
}

const { pub, intervalMs, once } = setup!
let stopping = false
let wake: (() => void) | null = null
const stop = () => { if (!stopping) { stopping = true; console.log('[volume-pub] stopping: one last send'); wake?.() } }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

try {
  for (;;) {
    const started = Date.now()
    await pub.cycle()
    if (once || stopping) break
    await new Promise<void>(r => { wake = r; setTimeout(r, Math.max(0, intervalMs - (Date.now() - started))) })
    wake = null
    if (stopping) { await pub.cycle(); break }
  }
  const t = pub.totals
  console.log(`[volume-pub] stopped: read ${t.read}, sent ${t.sent}, invalid ${t.invalid}, duplicates ${t.duplicates}, rejected ${t.rejected}, still queued ${pub.queued}`)
  process.exit(0)
} catch (e) {
  console.error(`[volume-pub] unexpected error: ${e instanceof Error ? e.message : e}`)
  process.exit(1)
}
