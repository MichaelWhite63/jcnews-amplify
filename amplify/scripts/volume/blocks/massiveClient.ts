/**
 * Massive REST, read-only: /v3/trades, /v3/quotes and daily bars for the average volume.
 * The key goes out as an Authorization header only. Errors carry a status or an error name, never a URL or the key.
 */
import type { MarketSource, RawQuote, RawTrade } from './source'
import { parseExact } from './source'

export const MASSIVE_BASE = 'https://api.massive.com'
const TIMEOUT_MS = 20_000
const RETRIES = 3

export class MassiveError extends Error {}

/** Removes the key from a paging link and refuses to follow one to another host. */
export function safeNextUrl(next: unknown): string | null {
  if (typeof next !== 'string' || !next) return null
  let u: URL
  try { u = new URL(next) } catch { throw new MassiveError('bad next_url') }
  if (u.origin !== MASSIVE_BASE) throw new MassiveError('next_url points to another host')
  for (const k of [...u.searchParams.keys()]) if (k.toLowerCase() === 'apikey') u.searchParams.delete(k)
  return u.toString()
}

export function massiveClient(o: {
  key: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}): MarketSource {
  const doFetch = o.fetchImpl ?? fetch
  const sleep = o.sleep ?? ((ms) => new Promise<void>(r => { setTimeout(r, ms) }))
  const random = o.random ?? Math.random

  async function get(url: string, signal?: AbortSignal): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      let reason: string
      let wait = 1000 * 2 ** attempt * (0.5 + random())
      signal?.throwIfAborted()
      try {
        const timeout = AbortSignal.timeout(TIMEOUT_MS)
        const res = await doFetch(url, {
          headers: { authorization: `Bearer ${o.key}`, accept: 'application/json' },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        if (res.ok) return parseExact(await res.text())
        reason = `HTTP ${res.status}`
        if (res.status !== 429 && res.status < 500) throw new MassiveError(reason)
        const after = Number(res.headers.get('retry-after'))
        if (after > 0) wait = Math.min(30, after) * 1000
      } catch (e) {
        if (e instanceof MassiveError) throw e
        signal?.throwIfAborted()
        reason = e instanceof Error ? e.name : 'error'
      }
      if (attempt >= RETRIES) throw new MassiveError(reason)
      // A stop must not wait for a long Retry-After.
      await Promise.race([sleep(wait), new Promise<void>(r => { signal?.addEventListener('abort', () => r(), { once: true }) })])
    }
  }

  const url = (path: string, params: Record<string, string>) => `${MASSIVE_BASE}${path}?${new URLSearchParams(params)}`
  const sym = encodeURIComponent

  return {
    async *trades(symbol, afterNs, beforeNs, signal) {
      let next: string | null = url(`/v3/trades/${sym(symbol)}`, {
        'timestamp.gt': afterNs, 'timestamp.lt': beforeNs, order: 'asc', sort: 'timestamp', limit: '50000',
      })
      while (next) {
        const j: any = await get(next, signal)
        yield (Array.isArray(j?.results) ? j.results : []) as RawTrade[]
        next = safeNextUrl(j?.next_url)
      }
    },
    async quote(symbol, atNs, signal) {
      const j = await get(url(`/v3/quotes/${sym(symbol)}`, { 'timestamp.lte': atNs, order: 'desc', sort: 'timestamp', limit: '1' }), signal)
      return (j?.results?.[0] as RawQuote | undefined) ?? null
    },
    async adv(symbol, date, signal) {
      const day = (back: number) => new Date(Date.parse(date) - back * 86400_000).toISOString().slice(0, 10)
      const j = await get(url(`/v2/aggs/ticker/${sym(symbol)}/range/1/day/${day(45)}/${day(1)}`, { adjusted: 'true', sort: 'desc', limit: '20' }), signal)
      return averageVolume((j?.results ?? []).map((b: any) => b?.v))
    },
  }
}

/** Mean of up to 20 daily volumes; null with fewer than 20 (a new listing has no 20-day baseline). */
export function averageVolume(volumes: unknown[]): number | null {
  const v = volumes.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0).slice(0, 20)
  return v.length === 20 ? v.reduce((a, b) => a + b, 0) / 20 : null
}
