/**
 * The consumer's main loop, kept out of the CLI so it can be tested with a fake consumer, sleep and random:
 *   - a round that succeeds resets the failure count; with `once` the loop ends after the first successful round,
 *   - a failed round waits min(60 s, 1 s * 2^min(failures, 6)) * (0.5 + random()) and tries again,
 *   - a non-retryable SqsError (AccessDenied, QueueDoesNotExist, ...) stops the loop with exit code 2,
 *   - an abort (SIGINT, SIGTERM, --stop-at) ends it with exit code 0, also in the middle of a wait.
 * Log lines name an error type only (never a message, a URL or a body).
 */
import { abortableSleep } from './appsyncSource'
import type { RoundReport } from './consumer'
import { SqsError } from './sqs'

export const BACKOFF_BASE_MS = 1000
export const BACKOFF_CAP_MS = 60_000

export interface LoopOptions {
  consumer: { round(signal?: AbortSignal): Promise<Pick<RoundReport, 'wrote'>> }
  signal: AbortSignal
  once?: boolean
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  random?: () => number
  logError?: (line: string) => void
}

export interface LoopResult { exitCode: 0 | 2; wroteAny: boolean; rounds: number; failures: number }

/** The wait after the n-th failure in a row (n >= 1), before the jitter factor. */
export function backoffMs(failures: number): number {
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures, 6))
}

export async function runLoop(o: LoopOptions): Promise<LoopResult> {
  const sleep = o.sleep ?? abortableSleep
  const random = o.random ?? Math.random
  const logError = o.logError ?? ((l: string) => console.error(l))
  let failures = 0
  let totalFailures = 0
  let rounds = 0
  let wroteAny = false
  while (!o.signal.aborted) {
    try {
      rounds++
      if ((await o.consumer.round(o.signal)).wrote) wroteAny = true
      failures = 0
      if (o.once) break
    } catch (e) {
      if (o.signal.aborted) break
      if (e instanceof SqsError && !e.retryable) {
        logError(`[volume-watch] ${e.message}: stopping`)
        return { exitCode: 2, wroteAny, rounds, failures: totalFailures + 1 }
      }
      failures++
      totalFailures++
      const wait = backoffMs(failures) * (0.5 + random())
      logError(`[volume-watch] round failed (${e instanceof SqsError ? e.message : e instanceof Error ? e.name : 'error'}); retry in ${Math.round(wait / 1000)} s`)
      await sleep(wait, o.signal)
    }
  }
  return { exitCode: 0, wroteAny, rounds, failures: totalFailures }
}
