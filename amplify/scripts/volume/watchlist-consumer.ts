/**
 * Watchlist consumer: ticker-of-interest messages (SQS queue on the SNS topic, a folder of message files, or a
 * read-only poll of getTickersOfInterest on AppSync) -> the managed block of a watchlist file the detector reads.
 * See docs/volume/DETECTOR_PUBLISHER_INTERFACE.md section 3 and docs/volume/LOCAL_RUN.md.
 *
 *   (cd amplify && VOLUME_WATCHLIST_EMAIL='<customer-email>' npx tsx scripts/volume/watchlist-consumer.ts --source appsync)
 *   (cd amplify && npx tsx scripts/volume/watchlist-consumer.ts --source files ./my-messages --out /tmp/x.txt)
 *   (cd amplify && VOLUME_WATCHLIST_QUEUE_URL='<queue-url>' npx tsx scripts/volume/watchlist-consumer.ts --source sqs)  # all users
 *
 * Options:
 *   --source sqs|files|appsync  required. sqs (production, every user's watchlist): queue URL from
 *                             VOLUME_WATCHLIST_QUEUE_URL (https://sqs.<region>.amazonaws.com/<account>/<name>; never logged);
 *                             files: the folder given as the next argument (every *.json = one message body; run once);
 *                             appsync: polls the read-only query getTickersOfInterest(email) with the identity pool's
 *                             guest credentials (one user only; local/sandbox only: it stops working once the
 *                             valkey-query fix that refuses guest callers is deployed)
 *   --out PATH                default local-dev/volume/watchlist/extra_symbols.txt (inside this repo). Pointing it at
 *                             the detector's data/extra_symbols.txt is a Phase B decision (docs/volume/AWS_PHASE_B_RUNBOOK.md)
 *   --state-dir DIR           default local-dev/volume/watchlist-state
 *   --profile NAME            sqs: shared-credentials profile (default jcnews-volume-watchlist) when the AWS_* env keys are unset
 *   --email-env NAME          appsync: environment variable holding the email (default VOLUME_WATCHLIST_EMAIL). The email
 *                             is never printed, logged, stored or written to any file
 *   --outputs PATH            appsync: amplify_outputs.json to read the API URL, region and identity pool from (default
 *                             <repo>/amplify_outputs.json; read at start-up, nothing from it is printed)
 *   --interval S              appsync: seconds between polls (default 60, minimum 15; back-off up to 120 s after a failure)
 *   --once                    sqs: one receive (long poll up to 20 s), appsync: one poll; then write, print counts, exit
 *   --max-symbols N           daily cap on the union (default 1500, 0 = no cap); names beyond it are dropped for the
 *                             day and counted as "capped" in the log
 *   --stop-at HH:MM           exit (code 0) at this ET time, e.g. 16:05 for a LaunchAgent started before the open
 *   --test-allow-loopback     TESTS ONLY: accept an http://127.0.0.1 data.url in --outputs (a local fake AppSync)
 * Exit codes: 0 done / stopped, 2 bad configuration, 1 unexpected error.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ConfigError, resolveCredentials } from './publisher/credentials'
import { etParts } from '../../functions/volume-ingest/volumeCore'
import { nodeFs } from './publisher/nodeFs'
import { DEFAULT_MAX_SYMBOLS, WatchlistConsumer } from './watchlist/consumer'
import { runLoop } from './watchlist/runLoop'
import { appsyncSource, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS, targetFromOutputs, type PollStats } from './watchlist/appsyncSource'
import { filesSource, sqsSource, type MessageSource } from './watchlist/sqs'

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

function setup() {
  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        source: { type: 'string' }, out: { type: 'string' }, 'state-dir': { type: 'string' },
        profile: { type: 'string', default: 'jcnews-volume-watchlist' },
        'email-env': { type: 'string', default: 'VOLUME_WATCHLIST_EMAIL' }, outputs: { type: 'string' },
        interval: { type: 'string' }, once: { type: 'boolean', default: false },
        'test-allow-loopback': { type: 'boolean', default: false }, 'stop-at': { type: 'string' },
        'max-symbols': { type: 'string' },
      },
    })
  } catch (e) { throw new ConfigError(e instanceof Error ? e.message : String(e)) }
  const o = parsed.values
  let source: MessageSource
  let once = false
  let stats: PollStats | null = null
  if (o.source === 'files') {
    const dir = parsed.positionals[0]
    if (!dir) throw new ConfigError('--source files needs a folder: --source files <dir>')
    const abs = resolve(dir)
    source = filesSource(() => readdirSync(abs).filter(n => n.endsWith('.json')).sort()
      .map(name => ({ name, body: readFileSync(join(abs, name), 'utf8') })))
    once = true
  } else if (o.source === 'sqs') {
    const url = process.env.VOLUME_WATCHLIST_QUEUE_URL
    if (!url) throw new ConfigError('VOLUME_WATCHLIST_QUEUE_URL is not set')
    const { creds, source: from } = resolveCredentials(process.env, o.profile!)
    source = sqsSource({ queueUrl: url, creds: () => creds })
    once = o.once!
    console.log(`[volume-watch] SQS source, credentials from ${from === 'env' ? 'the environment' : `profile ${o.profile}`}`)
  } else if (o.source === 'appsync') {
    const envName = o['email-env']!
    if (!/^[A-Z_][A-Z0-9_]*$/.test(envName)) throw new ConfigError('--email-env must be an environment variable name')
    const email = process.env[envName]
    if (!email) throw new ConfigError(`${envName} is not set (the email is taken from the environment only)`)
    const outputsPath = resolve(o.outputs ?? join(REPO, 'amplify_outputs.json'))
    let outputs: unknown
    try { outputs = JSON.parse(readFileSync(outputsPath, 'utf8')) } catch { throw new ConfigError('cannot read the outputs file (--outputs)') }
    const target = targetFromOutputs(outputs, o['test-allow-loopback'])
    const secs = o.interval === undefined ? DEFAULT_INTERVAL_MS / 1000 : Number(o.interval)
    if (!Number.isFinite(secs) || secs * 1000 < MIN_INTERVAL_MS) throw new ConfigError(`--interval must be at least ${MIN_INTERVAL_MS / 1000} seconds`)
    const src = appsyncSource({ target, email, intervalMs: secs * 1000 })
    source = src
    stats = src.stats
    once = o.once!
    console.log(`[volume-watch] AppSync source: getTickersOfInterest every ${secs} s with guest credentials${o['test-allow-loopback'] ? ' (TEST loopback allowed)' : ''}`)
  } else {
    throw new ConfigError('--source sqs|files|appsync is required')
  }
  let stopAtMin: number | null = null
  if (o['stop-at'] !== undefined) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(o['stop-at'])
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new ConfigError('--stop-at must be HH:MM (ET)')
    stopAtMin = Number(m[1]) * 60 + Number(m[2])
  }
  const maxSymbols = o['max-symbols'] === undefined ? DEFAULT_MAX_SYMBOLS : Number(o['max-symbols'])
  if (!/^\d+$/.test(o['max-symbols'] ?? '0') || !Number.isSafeInteger(maxSymbols)) throw new ConfigError('--max-symbols must be a whole number (0 = no cap)')
  const out = resolve(o.out ?? join(REPO, 'local-dev/volume/watchlist/extra_symbols.txt'))
  const stateDir = resolve(o['state-dir'] ?? join(REPO, 'local-dev/volume/watchlist-state'))
  return { consumer: new WatchlistConsumer({ source, fs: nodeFs, out, stateDir, maxSymbols }), once, stats, stopAtMin }
}

let s: ReturnType<typeof setup>
try { s = setup() } catch (e) {
  console.error(`[volume-watch] configuration error: ${e instanceof Error ? e.message : e}`)
  process.exit(e instanceof ConfigError ? 2 : 1)
}
const { consumer, once, stats, stopAtMin } = s!
const ac = new AbortController()
const stop = () => { console.log('[volume-watch] stopping'); ac.abort() }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
if (stopAtMin !== null) {
  const startDate = etParts(Date.now()).date
  const check = () => {
    const p = etParts(Date.now())
    if (!ac.signal.aborted && (p.date !== startDate || p.minute >= stopAtMin)) { console.log('[volume-watch] --stop-at reached'); ac.abort() }
  }
  check()
  setInterval(check, 15_000).unref()
}

try {
  consumer.start()
  const { exitCode, wroteAny } = await runLoop({ consumer, signal: ac.signal, once })
  if (exitCode !== 0) process.exit(exitCode)
  const t = consumer.totals
  if (stats) {
    console.log(`[volume-watch] appsync: ${stats.polls} poll(s), last outcome ${stats.outcome ?? 'none'}` +
      `${stats.failure ? ` (${stats.failure})` : ''}, ${stats.returned} symbol(s) returned by the last successful poll`)
  }
  console.log(`[volume-watch] stopped: ${t.messages} message(s), +${t.added} symbol(s), ${consumer.symbols.length} today, skipped symbols ${t.skippedSymbols}, ignored ${t.ignored}, malformed ${t.malformed}, stale ${t.stale}, capped ${t.capped}, managed block ${wroteAny ? 'written' : 'unchanged'}`)
  process.exit(0)
} catch (e) {
  console.error(`[volume-watch] unexpected error: ${e instanceof Error ? e.name : e}`)
  process.exit(1)
}
