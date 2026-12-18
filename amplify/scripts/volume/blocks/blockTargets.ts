/**
 * Where block trades go: the local dev server (this machine only) or AppSync (publishBlockTrades, SigV4). Neither
 * logs the URL, the credentials or a payload. Same rules as the volume publisher's targets (publisher/targets.ts).
 */
import { BLOCK_FIELDS, type BlockTrade } from '../../../functions/volume-ingest/blockTrades'
import { signPost, type Credentials } from '../../../functions/volume-ingest/dynamoHttp'
import type { TargetName } from '../publisher/targetList'
import { appsyncUrl, localPublishUrl } from '../publisher/targets'

/** retry = transient; reject = never accepted, drop it; unsupported = the backend has no publishBlockTrades yet. */
export type BlockSendResult = { kind: 'ok' } | { kind: 'retry' | 'reject' | 'unsupported'; reason: string }

export interface BlockTarget {
  kind: TargetName
  send(sessionDate: string, blocks: BlockTrade[], signal?: AbortSignal): Promise<BlockSendResult>
}

export const PUBLISH_BLOCKS_MUTATION = `mutation PublishBlockTrades($sessionDate: AWSDate!, $blocks: [BlockTradeInput]) {
  publishBlockTrades(sessionDate: $sessionDate, blocks: $blocks) {
    sessionDate
    blocks { ${BLOCK_FIELDS.join(' ')} }
  }
}`

/** What AppSync answers for an operation or input type its schema does not have. */
const NOT_DEPLOYED = /FieldUndefined|UnknownType|Cannot query field|Unknown type/i

const short = (s: unknown) => String(s).replace(/\s+/g, ' ').slice(0, 200)
const within = (ms: number, signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
const network = (e: unknown): BlockSendResult => ({ kind: 'retry', reason: `network: ${e instanceof Error ? e.name : 'error'}` })

export function devBlockTarget(url: string, fetchImpl: typeof fetch = fetch): BlockTarget {
  const u = new URL(localPublishUrl(url)) // refuses anything that is not this machine
  u.pathname = '/publishBlockTrades'
  return {
    kind: 'dev',
    async send(sessionDate, blocks, signal) {
      let res: Response
      try {
        res = await fetchImpl(u.toString(), {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionDate, blocks }), signal: within(15_000, signal),
        })
      } catch (e) { return network(e) }
      const j: any = await res.json().catch(() => null)
      if (res.ok) return { kind: 'ok' }
      if (res.status === 404) return { kind: 'unsupported', reason: 'the dev server has no /publishBlockTrades (restart it from this code)' }
      const reason = `HTTP ${res.status}${j?.errors?.[0] ? `: ${short(j.errors[0])}` : ''}`
      return { kind: res.status === 400 || res.status === 413 ? 'reject' : 'retry', reason }
    },
  }
}

export function appsyncBlockTarget(o: {
  url: string | undefined; region: string; creds: () => Credentials; fetchImpl?: typeof fetch; now?: () => Date
}): BlockTarget {
  const endpoint = appsyncUrl(o.url)
  const doFetch = o.fetchImpl ?? fetch
  return {
    kind: 'appsync',
    async send(sessionDate, blocks, signal) {
      const body = JSON.stringify({ query: PUBLISH_BLOCKS_MUTATION, operationName: 'PublishBlockTrades', variables: { sessionDate, blocks } })
      const headers = signPost({
        url: endpoint, headers: { 'content-type': 'application/json', accept: 'application/json' }, body,
        region: o.region, service: 'appsync', creds: o.creds(), now: o.now?.() ?? new Date(),
      })
      let res: Response
      try { res = await doFetch(endpoint, { method: 'POST', headers, body, signal: within(20_000, signal) }) } catch (e) { return network(e) }
      const j: any = await res.json().catch(() => null)
      const errors: string[] = (Array.isArray(j?.errors) ? j.errors : []).map((e: any) => short(e?.message ?? e?.errorType ?? 'error'))
      if (errors.some(m => NOT_DEPLOYED.test(m))) return { kind: 'unsupported', reason: 'publishBlockTrades is not in the deployed API yet' }
      if (res.ok && !errors.length) return { kind: 'ok' }
      const reason = `${res.ok ? 'GraphQL' : `HTTP ${res.status}`}${errors[0] ? `: ${errors[0]}` : ''}`
      return { kind: errors.some(m => /Invalid block batch/i.test(m)) ? 'reject' : 'retry', reason }
    },
  }
}
