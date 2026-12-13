/**
 * Where batches go:
 *   dev:     POST {status, alerts} to the local dev server (127.0.0.1 / localhost only).
 *   appsync: SigV4 (service "appsync") POST of the publishVolumeBatch mutation to VOLUME_APPSYNC_URL (https only).
 * Neither ever logs the URL, the credentials or a payload.
 */
import type { Credentials } from '../../../functions/volume-ingest/dynamoHttp'
import { signPost } from '../../../functions/volume-ingest/dynamoHttp'
import type { VolumeBatch } from '../../../functions/volume-ingest/types'
import { ConfigError } from './credentials'
import { publishBody } from './graphqlDoc'

/** ok; retry = transient (network, 5xx, 429, throttling); reject = this chunk will never be accepted (drop it). */
export type SendResult = { kind: 'ok' } | { kind: 'retry'; reason: string } | { kind: 'reject'; reason: string }

export interface Target {
  kind: 'dev' | 'appsync'
  send(chunk: VolumeBatch): Promise<SendResult>
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/** The dev server's publish URL, refused unless it is on this machine. */
export function localPublishUrl(raw: string): string {
  let u: URL
  try { u = new URL(raw) } catch { throw new ConfigError('--url: not a URL') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ConfigError('--url: only http(s) on this machine')
  if (!LOCAL_HOSTS.has(u.hostname)) throw new ConfigError('--url: refused, only 127.0.0.1 / localhost (the dev target never leaves this machine)')
  if (u.username || u.password) throw new ConfigError('--url: credentials in the URL are not allowed')
  if (u.pathname === '/' || u.pathname === '') u.pathname = '/publishVolumeBatch'
  return u.toString()
}

/** VOLUME_APPSYNC_URL must be an https GraphQL endpoint. The error never repeats the value. */
export function appsyncUrl(raw: string | undefined): string {
  if (!raw) throw new ConfigError('VOLUME_APPSYNC_URL is not set')
  let u: URL
  try { u = new URL(raw) } catch { throw new ConfigError('VOLUME_APPSYNC_URL is not a URL') }
  if (u.protocol !== 'https:') throw new ConfigError('VOLUME_APPSYNC_URL must use https')
  if (u.username || u.password) throw new ConfigError('VOLUME_APPSYNC_URL must not contain credentials')
  return u.toString()
}

const short = (s: string) => s.replace(/\s+/g, ' ').slice(0, 200)

export function devTarget(url: string, fetchImpl: typeof fetch = fetch): Target {
  const endpoint = localPublishUrl(url)
  return {
    kind: 'dev',
    async send(chunk) {
      let res: Response
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(chunk),
          signal: AbortSignal.timeout(15_000),
        })
      } catch (e) {
        return { kind: 'retry', reason: `network: ${e instanceof Error ? e.name : 'error'}` }
      }
      if (res.ok) { await res.arrayBuffer().catch(() => {}); return { kind: 'ok' } }
      let reason = `HTTP ${res.status}`
      try { const j = await res.json() as any; if (Array.isArray(j?.errors) && j.errors[0]) reason += `: ${short(String(j.errors[0]))}` } catch { /* no body */ }
      if (res.status === 400 || res.status === 413) return { kind: 'reject', reason }
      return { kind: 'retry', reason }
    },
  }
}

export function appsyncTarget(opts: {
  url: string
  region: string
  creds: () => Credentials
  fetchImpl?: typeof fetch
  now?: () => Date
}): Target {
  const endpoint = appsyncUrl(opts.url)
  const doFetch = opts.fetchImpl ?? fetch
  const now = opts.now ?? (() => new Date())
  return {
    kind: 'appsync',
    async send(chunk) {
      const body = publishBody(chunk)
      const headers = signPost({
        url: endpoint, headers: { 'content-type': 'application/json', accept: 'application/json' },
        body, region: opts.region, service: 'appsync', creds: opts.creds(), now: now(),
      })
      let res: Response
      try {
        res = await doFetch(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(20_000) })
      } catch (e) {
        return { kind: 'retry', reason: `network: ${e instanceof Error ? e.name : 'error'}` }
      }
      let j: any = null
      try { j = await res.json() } catch { /* not JSON */ }
      const errors: string[] = Array.isArray(j?.errors) ? j.errors.map((e: any) => short(String(e?.message ?? e?.errorType ?? 'error'))) : []
      if (res.status === 429 || res.status >= 500) return { kind: 'retry', reason: `HTTP ${res.status}${errors[0] ? `: ${errors[0]}` : ''}` }
      if (!res.ok) {
        // 401/403: wrong key, clock skew or missing grant. Keep the alerts queued (the queue is bounded).
        return { kind: 'retry', reason: `HTTP ${res.status}${errors[0] ? `: ${errors[0]}` : ''}` }
      }
      if (errors.length) {
        const msg = errors[0]
        if (/Invalid volume batch/i.test(msg)) return { kind: 'reject', reason: `GraphQL: ${msg}` }
        if (/throttl|timeout|timed out|rate exceeded|Lambda:.*(Unhandled|Throttled)/i.test(msg)) return { kind: 'retry', reason: `GraphQL: ${msg}` }
        return { kind: 'retry', reason: `GraphQL: ${msg}` }
      }
      return { kind: 'ok' }
    },
  }
}
