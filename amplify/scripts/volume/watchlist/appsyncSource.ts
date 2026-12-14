/**
 * The customer's product watchlist from the existing AppSync read (no new AWS infrastructure): every `intervalMs`
 * one read-only query getTickersOfInterest(email) -- the same call the UI makes on load -- signed with the identity
 * pool's GUEST (unauthenticated) credentials. The result becomes ONE synthetic message
 *   {"event":"initialRelevances","symbols":[...]}
 * so the consumer's parser, day-set union, state file and managed block are reused unchanged.
 *
 * LOCAL/SANDBOX ONLY, ENDING: the valkey-query fix refuses guest callers of getTickersOfInterest (the email comes only
 * from a verified browser session), so against an API with that fix every poll fails with "guest calls to
 * getTickersOfInterest are refused". The production feed is --source sqs (every user's watchlist).
 *
 * Read-only: TICKERS_QUERY is the only GraphQL document this module can send (no mutation, no subscription).
 * Never logged, stored, returned or put in an error: the email, the AppSync URL, the identity-pool id, the identity
 * id, credentials and response bodies. Logs and errors carry an outcome class, an HTTP status or an error type only.
 */
import type { Credentials } from '../../../functions/volume-ingest/dynamoHttp'
import { signPost } from '../../../functions/volume-ingest/dynamoHttp'
import { ConfigError } from '../publisher/credentials'
import type { MessageSource, QueueMessage } from './sqs'

/** The only operation this source can send. */
export const TICKERS_QUERY = 'query GetTickersOfInterest($email: String!) { getTickersOfInterest(email: $email) }'

export const DEFAULT_INTERVAL_MS = 60_000
export const MIN_INTERVAL_MS = 15_000
export const BACKOFF_MAX_MS = 120_000
/** Guest credentials are refreshed this long before they expire. */
export const CRED_REFRESH_MS = 5 * 60_000
const CALL_TIMEOUT_MS = 20_000

/** kind of the error when the API refuses the guest call (the valkey-query fix: the email comes only from a session). */
export const GUEST_REFUSED = 'guest-refused'

/** An error that is safe to log: it names an outcome only. */
export class AppsyncPollError extends Error {
  constructor(public step: 'credentials' | 'query', public kind: string, public status: number | null = null) {
    super(kind === GUEST_REFUSED
      ? 'guest calls to getTickersOfInterest are refused (use --source sqs)'
      : `${step === 'credentials' ? 'guest credentials' : 'getTickersOfInterest'} failed (${status !== null ? `HTTP ${status}` : kind})`)
    this.name = 'AppsyncPollError'
  }
}

/**
 * True for the answer AppSync gives once guests are refused: the Lambda's Error('Unauthorized') (errorType
 * Lambda:Unhandled, message Unauthorized) or AppSync's own auth refusal (errorType Unauthorized). Only compared with
 * fixed strings; the message is never logged or kept.
 */
export function isGuestRefusal(err: unknown): boolean {
  const e = (err ?? {}) as { errorType?: unknown; message?: unknown }
  return e.errorType === 'Unauthorized' || (e.errorType === 'Lambda:Unhandled' && e.message === 'Unauthorized')
}

export interface AppsyncTarget {
  /** GraphQL endpoint (data.url of amplify_outputs.json). */
  url: string
  /** Region of the API (data.aws_region) and of the identity pool (auth.aws_region). */
  region: string
  identityRegion: string
  identityPoolId: string
  /** Cognito Identity endpoint; only the loopback test mode changes it. */
  cognitoEndpoint: string
}

const isLoopback = (h: string) => h === '127.0.0.1' || h === 'localhost' || h === '[::1]'

/**
 * Reads the API target from a parsed amplify_outputs.json. Error messages name the missing key, never a value.
 * `allowLoopbackForTests` lets an http://127.0.0.1 URL through (and sends the Cognito calls to the same local
 * server); without it the URL must be an https AppSync endpoint, so a production run cannot be redirected.
 */
export function targetFromOutputs(outputs: unknown, allowLoopbackForTests = false): AppsyncTarget {
  const o = (outputs ?? {}) as any
  const url = o?.data?.url
  const identityRegion = o?.auth?.aws_region
  const region = o?.data?.aws_region ?? identityRegion
  const identityPoolId = o?.auth?.identity_pool_id
  if (typeof url !== 'string' || !url) throw new ConfigError('the outputs file has no data.url')
  if (typeof identityRegion !== 'string' || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(identityRegion)) throw new ConfigError('the outputs file has no valid auth.aws_region')
  if (typeof region !== 'string' || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new ConfigError('the outputs file has no valid data.aws_region')
  if (typeof identityPoolId !== 'string' || !identityPoolId.startsWith(`${identityRegion}:`)) throw new ConfigError('the outputs file has no valid auth.identity_pool_id')
  let u: URL
  try { u = new URL(url) } catch { throw new ConfigError('data.url in the outputs file is not a URL') }
  if (allowLoopbackForTests && u.protocol === 'http:' && isLoopback(u.hostname)) {
    return { url, region, identityRegion, identityPoolId, cognitoEndpoint: `${u.origin}/` }
  }
  if (u.protocol !== 'https:' || !/\.appsync-api\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)) {
    throw new ConfigError('data.url in the outputs file must be an https AppSync endpoint')
  }
  return { url, region, identityRegion, identityPoolId, cognitoEndpoint: `https://cognito-identity.${identityRegion}.amazonaws.com/` }
}

export interface GuestCredentials extends Credentials { expiresAtMs: number }

/**
 * Guest credentials from the identity pool: GetId, then GetCredentialsForIdentity (Cognito Identity JSON 1.1
 * protocol; both are unsigned calls for an unauthenticated identity). The identity id is reused while the process
 * runs; the credentials are refreshed CRED_REFRESH_MS before they expire.
 */
export function guestCredentials(target: AppsyncTarget, opts: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
  const doFetch = opts.fetchImpl ?? fetch
  const now = opts.now ?? Date.now
  let identityId: string | null = null
  let cached: GuestCredentials | null = null

  async function call(op: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
    let res: Response
    try {
      res = await doFetch(target.cognitoEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityService.${op}` },
        body: JSON.stringify(input),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]) : AbortSignal.timeout(CALL_TIMEOUT_MS),
      })
    } catch (e) {
      throw new AppsyncPollError('credentials', e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network')
    }
    const text = await res.text().catch(() => '')
    if (!res.ok) {
      let type = 'Error'
      try { type = String(JSON.parse(text).__type ?? type).split('#').pop() ?? type } catch { /* not JSON */ }
      if (type === 'ResourceNotFoundException' || type === 'NotAuthorizedException') identityId = null
      throw new AppsyncPollError('credentials', type, res.status)
    }
    try { return JSON.parse(text) } catch { throw new AppsyncPollError('credentials', 'bad response') }
  }

  return async function get(signal?: AbortSignal): Promise<GuestCredentials> {
    if (cached && cached.expiresAtMs - CRED_REFRESH_MS > now()) return cached
    if (!identityId) {
      const r = await call('GetId', { IdentityPoolId: target.identityPoolId }, signal)
      if (typeof r?.IdentityId !== 'string') throw new AppsyncPollError('credentials', 'bad response')
      identityId = r.IdentityId
    }
    const r = await call('GetCredentialsForIdentity', { IdentityId: identityId }, signal)
    const c = r?.Credentials
    if (!c || typeof c.AccessKeyId !== 'string' || typeof c.SecretKey !== 'string') throw new AppsyncPollError('credentials', 'bad response')
    // Expiration is epoch seconds in the JSON protocol; one hour if it is missing.
    const exp = typeof c.Expiration === 'number' ? c.Expiration * 1000 : now() + 3_600_000
    cached = { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretKey, sessionToken: c.SessionToken, expiresAtMs: exp }
    return cached
  }
}

/** The request body: always TICKERS_QUERY. Throws if anything else could be sent. */
export function tickersRequestBody(email: string): string {
  if (!/^\s*query\s+GetTickersOfInterest\b/.test(TICKERS_QUERY) || /\b(mutation|subscription)\b/i.test(TICKERS_QUERY)) {
    throw new Error('read-only guard: only the getTickersOfInterest query may be sent')
  }
  return JSON.stringify({ query: TICKERS_QUERY, variables: { email } })
}

/** Abortable wait; resolves early (never rejects) when the signal fires. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve() }
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** What the last poll did (counts and an outcome class only). */
export interface PollStats {
  polls: number
  outcome: 'ok' | 'empty' | 'error' | null
  /** HTTP status or error type of the last failure. */
  failure: string | null
  returned: number
  failures: number
}

export interface AppsyncSourceOptions {
  target: AppsyncTarget
  /** Read once by the caller from the environment; held only in this closure. */
  email: string
  intervalMs?: number
  fetchImpl?: typeof fetch
  credentials?: (signal?: AbortSignal) => Promise<Credentials>
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  log?: (line: string) => void
}

/** A MessageSource that polls getTickersOfInterest. The first receive() queries at once; later ones wait first. */
export function appsyncSource(opts: AppsyncSourceOptions): MessageSource & { stats: PollStats } {
  const email = opts.email
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) throw new ConfigError('the watchlist email is not set or is not an email address')
  const interval = Math.max(MIN_INTERVAL_MS, opts.intervalMs ?? DEFAULT_INTERVAL_MS)
  const doFetch = opts.fetchImpl ?? fetch
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? abortableSleep
  const log = opts.log ?? ((l: string) => console.log(l))
  const creds = opts.credentials ?? guestCredentials(opts.target, { fetchImpl: doFetch, now })
  const stats: PollStats = { polls: 0, outcome: null, failure: null, returned: 0, failures: 0 }
  let first = true
  let seq = 0

  async function query(signal?: AbortSignal): Promise<string[]> {
    const c = await creds(signal)
    const body = tickersRequestBody(email.trim())
    const headers = signPost({
      url: opts.target.url, headers: { 'content-type': 'application/json' }, body,
      region: opts.target.region, service: 'appsync', creds: c, now: new Date(now()),
    })
    let res: Response
    try {
      res = await doFetch(opts.target.url, {
        method: 'POST', headers, body,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]) : AbortSignal.timeout(CALL_TIMEOUT_MS),
      })
    } catch (e) {
      throw new AppsyncPollError('query', e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network')
    }
    if (!res.ok) { await res.text().catch(() => ''); throw new AppsyncPollError('query', 'http', res.status) }
    let j: any
    try { j = await res.json() } catch { throw new AppsyncPollError('query', 'bad response') }
    if (Array.isArray(j?.errors) && j.errors.length) {
      if (isGuestRefusal(j.errors[0])) throw new AppsyncPollError('query', GUEST_REFUSED)
      const t = j.errors[0]?.errorType
      throw new AppsyncPollError('query', typeof t === 'string' && /^[A-Za-z:._-]{1,60}$/.test(t) ? t : 'GraphQLError')
    }
    const list = j?.data?.getTickersOfInterest
    if (list === null || list === undefined) return []
    if (!Array.isArray(list)) throw new AppsyncPollError('query', 'bad response')
    return list.filter((s: unknown): s is string => typeof s === 'string')
  }

  return {
    stats,
    async receive(signal) {
      const wait = first ? 0 : stats.failures ? Math.min(BACKOFF_MAX_MS, interval * 2 ** stats.failures) : interval
      first = false
      if (wait) await sleep(wait, signal)
      if (signal?.aborted) return []
      const sentAt = now()
      stats.polls++
      let symbols: string[]
      try {
        symbols = await query(signal)
      } catch (e) {
        if (signal?.aborted) return []
        stats.failures++
        stats.outcome = 'error'
        stats.failure = e instanceof AppsyncPollError ? (e.status !== null ? `HTTP ${e.status}` : e.kind) : 'error'
        const next = Math.min(BACKOFF_MAX_MS, interval * 2 ** stats.failures)
        log(`[volume-watch] appsync poll failed: ${e instanceof AppsyncPollError ? e.message : 'unexpected error'}; next try in ${Math.round(next / 1000)} s`)
        return []
      }
      if (stats.failures) log(`[volume-watch] appsync poll recovered after ${stats.failures} failure(s)`)
      stats.failures = 0
      stats.failure = null
      stats.returned = symbols.length
      stats.outcome = symbols.length ? 'ok' : 'empty'
      if (!symbols.length) return []
      const msg: QueueMessage = {
        id: `appsync-${++seq}`, receiptHandle: `appsync-${seq}`,
        body: JSON.stringify({ event: 'initialRelevances', symbols }),
        // The time the query was sent: an answer that arrives after midnight ET counts as yesterday's (stale).
        sentTimestampMs: sentAt,
      }
      return [msg]
    },
    async delete() { return 0 },
  }
}
