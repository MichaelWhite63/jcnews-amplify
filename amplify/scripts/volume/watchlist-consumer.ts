/**
 * Watchlist consumer: ticker-of-interest messages (SQS queue on the SNS topic, or a folder of message files) ->
 * the managed block of a watchlist file the detector reads. See docs/volume/DETECTOR_PUBLISHER_INTERFACE.md.
 *
 *   (cd amplify && npx tsx scripts/volume/watchlist-consumer.ts --source files ./my-messages --out /tmp/x.txt)
 *   (cd amplify && VOLUME_WATCHLIST_QUEUE_URL=... npx tsx scripts/volume/watchlist-consumer.ts --source sqs)  # Phase B
 *
 * Options:
 *   --source sqs|files        required. sqs: queue URL from VOLUME_WATCHLIST_QUEUE_URL (never logged);
 *                             files: the folder given as the next argument (every *.json = one message body; run once)
 *   --out PATH                default local-dev/volume/watchlist/extra_symbols.txt (inside this repo). Pointing it at
 *                             the detector's data/extra_symbols.txt is a Phase B decision (docs/volume/AWS_PHASE_B_RUNBOOK.md)
 *   --state-dir DIR           default local-dev/volume/watchlist-state
 *   --profile NAME            sqs: shared-credentials profile (default jcnews-volume-watchlist) when the AWS_* env keys are unset
 * Exit codes: 0 done / stopped, 2 bad configuration, 1 unexpected error.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ConfigError, resolveCredentials } from './publisher/credentials'
import { nodeFs } from './publisher/nodeFs'
import { WatchlistConsumer } from './watchlist/consumer'
import { filesSource, sqsSource, SqsError, type MessageSource } from './watchlist/sqs'

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

function setup() {
  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        source: { type: 'string' }, out: { type: 'string' }, 'state-dir': { type: 'string' },
        profile: { type: 'string', default: 'jcnews-volume-watchlist' },
      },
    })
  } catch (e) { throw new ConfigError(e instanceof Error ? e.message : String(e)) }
  const o = parsed.values
  let source: MessageSource
  let once = false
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
    console.log(`[volume-watch] SQS source, credentials from ${from === 'env' ? 'the environment' : `profile ${o.profile}`}`)
  } else {
    throw new ConfigError('--source sqs|files is required')
  }
  const out = resolve(o.out ?? join(REPO, 'local-dev/volume/watchlist/extra_symbols.txt'))
  const stateDir = resolve(o['state-dir'] ?? join(REPO, 'local-dev/volume/watchlist-state'))
  return { consumer: new WatchlistConsumer({ source, fs: nodeFs, out, stateDir }), once }
}

let s: ReturnType<typeof setup>
try { s = setup() } catch (e) {
  console.error(`[volume-watch] configuration error: ${e instanceof Error ? e.message : e}`)
  process.exit(e instanceof ConfigError ? 2 : 1)
}
const { consumer, once } = s!
const ac = new AbortController()
const stop = () => { console.log('[volume-watch] stopping'); ac.abort() }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

try {
  consumer.start()
  let failures = 0
  while (!ac.signal.aborted) {
    try {
      await consumer.round(ac.signal)
      failures = 0
      if (once) break
    } catch (e) {
      if (ac.signal.aborted) break
      if (e instanceof SqsError && !e.retryable) { console.error(`[volume-watch] ${e.message}: stopping`); process.exit(2) }
      failures++
      const wait = Math.min(60_000, 1000 * 2 ** Math.min(failures, 6)) * (0.5 + Math.random())
      console.error(`[volume-watch] round failed (${e instanceof SqsError ? e.message : e instanceof Error ? e.name : 'error'}); retry in ${Math.round(wait / 1000)} s`)
      await new Promise(r => setTimeout(r, wait))
    }
  }
  const t = consumer.totals
  console.log(`[volume-watch] stopped: ${t.messages} message(s), +${t.added} symbol(s), ${consumer.symbols.length} today, skipped symbols ${t.skippedSymbols}, ignored ${t.ignored}, malformed ${t.malformed}, stale ${t.stale}`)
  process.exit(0)
} catch (e) {
  console.error(`[volume-watch] unexpected error: ${e instanceof Error ? e.name : e}`)
  process.exit(1)
}
