#!/usr/bin/env node
/**
 * LOCAL ONLY: publish hand-made volume batches to the local volume dev server, for testing Watchlist Heatmap III
 * and the Volume page without a market (weekends). docs/volume/LOCAL_RUN.md, "Watchlist Heatmap III and the Saturday test".
 *
 *   node tests/publish-volume.mjs --ticker "NVDA US" --ratio 1.5
 *   node tests/publish-volume.mjs --set "NVDA US=1.5,AAPL US=0.6,TSLA US=3,MEI US=12,AMD US=1.0"
 *   node tests/publish-volume.mjs --set "AAPL US=2.6@+3.1,MSFT US=3.4@-0.8"   (RATIO@PCT adds the day price change)
 *   node tests/publish-volume.mjs --scene spread
 *   node tests/publish-volume.mjs --scenario ramp --ticker "NVDA US" --from 0.5 --to 5 --steps 12 --every 5
 *   node tests/publish-volume.mjs --replay ~/Documents/newsTrades/live/alerts_cum/2026-12-11.jsonl --speed 30
 *
 * Plain Node 18+, built-ins only. Uses no AWS credentials and refuses any URL that is not 127.0.0.1 / localhost,
 * so it can never reach AppSync. --replay only reads the file. Output: one line per batch (counts and ratios).
 */
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { homedir } from 'node:os'
import { buildBatch, etParts, parseArgs, replayBatches, summaryLine, USAGE, warmupHint } from './publishVolumeLib.mjs'

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function send(url, batch, dryRun, printJson = true) {
  const line = summaryLine(batch)
  if (dryRun) {
    if (printJson) console.log(JSON.stringify(batch, null, 2))
    console.log(`[publish-volume] dry run, not sent: ${line}`)
    return true
  }
  let res
  try {
    res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(batch),
      signal: AbortSignal.timeout(10000), redirect: 'error',
    })
  } catch (e) {
    console.error(`[publish-volume] dev server not reachable at ${url} (${e?.cause?.code ?? e?.message ?? e}).`)
    console.error('  Start it: cd amplify && npx tsx scripts/volume/dev-server.ts')
    return false
  }
  let body = null
  try { body = await res.json() } catch {}
  if (!res.ok) {
    const errs = Array.isArray(body?.errors) ? body.errors.slice(0, 5).join('; ') : `HTTP ${res.status}`
    console.error(`[publish-volume] rejected (${res.status}): ${errs} :: ${line}`)
    return false
  }
  console.log(`[publish-volume] ${line} -> accepted ${body?.accepted ?? '?'}, ${body?.clients ?? 0} UI client(s)`)
  return true
}

async function main() {
  let plan
  try { plan = parseArgs(process.argv.slice(2)) } catch (e) {
    console.error(`[publish-volume] ${e.message}\n\n${USAGE}`)
    process.exit(2)
  }
  if (plan.mode === 'help') { console.log(USAGE); return }

  let ok = true
  if (plan.mode === 'once') {
    const batch = buildBatch(plan.pairs, plan, Date.now())
    const hint = warmupHint(batch)
    if (hint) console.log(`[publish-volume] ${hint}`)
    ok = await send(plan.url, batch, plan.dryRun)
  } else if (plan.mode === 'steps') {
    const crossed = new Set()
    for (const [i, ratio] of plan.ratios.entries()) {
      if (i > 0 && !plan.dryRun) await sleep(plan.everySec * 1000)
      const batch = buildBatch([plan.pct !== null ? [plan.ticker, ratio, plan.pct] : [plan.ticker, ratio]], plan, Date.now(), crossed)
      if (i === 0) { const hint = warmupHint(batch); if (hint) console.log(`[publish-volume] ${hint}`) }
      ok = (await send(plan.url, batch, plan.dryRun)) && ok
      if (!ok && !plan.dryRun) break
    }
  } else if (plan.mode === 'replay') {
    const file = plan.file.replace(/^~(?=\/)/, homedir())
    const buf = readFileSync(file) // read-only
    const text = (file.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8')
    const toDate = plan.date ?? etParts(Date.now()).date
    const { batches, skipped, count } = replayBatches(text, { toDate })
    console.log(`[publish-volume] replay: ${count} events in ${batches.length} detector minutes, moved onto ${toDate}${skipped ? `, ${skipped} line(s) skipped` : ''}, speed ${plan.speed}x`)
    let prevMs = null
    for (const b of batches) {
      const at = Date.parse(b.status.asOf)
      if (prevMs !== null && !plan.dryRun) await sleep(Math.max(0, Math.min(60000, (at - prevMs) / plan.speed)))
      prevMs = at
      ok = (await send(plan.url, b, plan.dryRun, false)) && ok
      if (!ok && !plan.dryRun) break
    }
  }
  if (!ok) process.exit(1)
}

main().catch((e) => {
  console.error(`[publish-volume] ${e?.message ?? e}`)
  process.exit(1)
})
