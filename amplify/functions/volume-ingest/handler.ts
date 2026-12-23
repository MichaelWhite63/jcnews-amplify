/**
 * AppSync handler for the Volume page operations (docs/volume/VOLUME_PAGE_DESIGN.md section 4.4):
 *   publishVolumeBatch (IAM only): validate, store, return the batch (AppSync then pushes it to onVolumeBatch)
 *   onVolumeBatch      (session):  subscription event, returns null like onNewArticle
 *   getVolumeSnapshot  (session):  latest state per ticker + curves + today's spikes
 * and the Watchlist Timeline's block trades, with the same publisher and reader checks:
 *   publishBlockTrades (IAM only): validate, store by tradeId, return the new / corrected blocks (-> onBlockTrades)
 *   onBlockTrades      (session):  subscription event, returns null
 *   getBlockTrades     (session):  the session's stored blocks of the requested tickers
 * and the signal trial (signalTrial.ts), with the same publisher check and its own viewer list:
 *   publishSignalTrial (IAM only): validate, store the session's document
 *   getSignalTrial     (session):  the document, only for the emails in SIGNAL_TRIAL_VIEWERS
 *
 * The table name comes from VOLUME_TABLE; without it the handler stores nothing and the snapshot is empty. The
 * table, its IAM grant, VOLUME_TABLE and VOLUME_PUBLISHER_ARNS are wired in amplify/volume/volumeResources.ts.
 *
 * Who may publish: Gen 2 `allow.guest()` also admits the identity pool's unauthenticated role (anyone holding the
 * public amplify_outputs.json can get those credentials). publishVolumeBatch therefore also checks the caller's
 * IAM ARN against VOLUME_PUBLISHER_ARNS (authorizePublisher). Fail closed: unset or empty rejects every publish.
 * VOLUME_ALLOW_ANY_PUBLISHER=true is a LOCAL/TEST switch only; backend.ts never sets it.
 */
import { ingestBlocks, readBlocks } from './blockService'
import { validateBlockBatch } from './blockTrades'
import { DynamoVolumeStore } from './dynamoStore'
import { dynamoFromEnv } from './dynamoHttp'
import { ingestBatch, readSnapshot } from './service'
import { isSignalViewer, NOT_A_VIEWER, parseViewers, readSignals, validateSignalPublish } from './signalTrial'
import type { VolumeStore } from './store'
import type { VolumeBatch, VolumeSnapshot, VolumeStatus } from './types'
import { EMPTY_SNAPSHOT, validateBatch } from './volumeCore'
import { authorizePublisher, parseAllowedArns, type PublisherCheck } from '../access-shared/publisherAuth'

let store: VolumeStore | null | undefined

function getStore(): VolumeStore | null {
  if (store === undefined) {
    const table = process.env.VOLUME_TABLE
    store = table ? new DynamoVolumeStore(dynamoFromEnv(), table) : null
  }
  return store
}

/** Test hook. */
export function _setStoreForTests(s: VolumeStore | null | undefined) { store = s }

/** AWSJSON goes back to AppSync as a JSON string. */
const gqlStatus = (s: VolumeStatus | null) =>
  s && { ...s, countAtOrAbove: s.countAtOrAbove ? JSON.stringify(s.countAtOrAbove) : null }

export const toGraphqlBatch = (b: VolumeBatch) => ({ ...b, status: gqlStatus(b.status) })
export const toGraphqlSnapshot = (s: VolumeSnapshot) => ({ ...s, status: gqlStatus(s.status) })

export { authorizePublisher, parseAllowedArns, type PublisherCheck }

/**
 * Reads are meant for browser sessions (Lambda authorizer). The generated AppSync schema still puts @aws_iam on
 * getVolumeSnapshot and onVolumeBatch (Gen 2 adds it to every field when IAM mode is on), so this rejects callers
 * from the Cognito identity pool (guest or signed-in role) here as well. Session callers carry no identity-pool id.
 * IAM principals outside the pool (account users/roles with an explicit appsync:GraphQL grant) are not blocked.
 */
export function authorizeReader(identity: unknown): PublisherCheck {
  const id = (identity && typeof identity === 'object' ? identity : null) as Record<string, unknown> | null
  if (id && typeof id.cognitoIdentityPoolId === 'string' && id.cognitoIdentityPoolId) {
    return { ok: false, reason: 'identity pool (Cognito) callers may not read volume data' }
  }
  return { ok: true }
}

const publisherCheck = (event: any): PublisherCheck => authorizePublisher(
  event?.identity,
  parseAllowedArns(process.env.VOLUME_PUBLISHER_ARNS),
  process.env.VOLUME_ALLOW_ANY_PUBLISHER === 'true',
)

export const handler = async (event: any) => {
  const field: string | undefined = event?.fieldName ?? event?.info?.fieldName
  if (event?.typeName === 'Subscription' || field === 'onVolumeBatch' || field === 'onBlockTrades') {
    const r = authorizeReader(event?.identity)
    if (!r.ok) { console.warn(`[volume] subscribe rejected: ${r.reason}`); throw new Error('Unauthorized') }
    return null
  }

  switch (field) {
    case 'publishVolumeBatch': {
      const auth = publisherCheck(event)
      if (!auth.ok) {
        console.warn(`[volume] publish rejected: ${auth.reason}`)
        throw new Error('Unauthorized')
      }
      const v = validateBatch(event.arguments ?? {})
      // Batch-level summary only: never log alert payloads (thousands per poll).
      if (!v.ok) {
        console.warn(`[volume] rejected batch: ${v.errors.length} error(s), first: ${v.errors[0]}`)
        throw new Error(`Invalid volume batch: ${v.errors.slice(0, 5).join('; ')}`)
      }
      const s = getStore()
      if (s) {
        try {
          await ingestBatch(s, v.batch)
        } catch (err) {
          // Storage problems must not stop live delivery: the batch still goes to subscribers.
          console.error('[volume] store write failed:', err instanceof Error ? err.message : err)
        }
      }
      return toGraphqlBatch(v.batch)
    }
    case 'getVolumeSnapshot': {
      const r = authorizeReader(event?.identity)
      if (!r.ok) { console.warn(`[volume] snapshot rejected: ${r.reason}`); throw new Error('Unauthorized') }
      const s = getStore()
      if (!s) return toGraphqlSnapshot(EMPTY_SNAPSHOT)
      return toGraphqlSnapshot(await readSnapshot(s, event.arguments ?? {}))
    }
    case 'publishBlockTrades': {
      const auth = publisherCheck(event)
      if (!auth.ok) {
        console.warn(`[blocks] publish rejected: ${auth.reason}`)
        throw new Error('Unauthorized')
      }
      const v = validateBlockBatch(event.arguments)
      if (!v.ok) {
        console.warn(`[blocks] rejected batch: ${v.errors[0]}`)
        throw new Error(`Invalid block batch: ${v.errors.join('; ')}`)
      }
      if (v.droppedCount) console.warn(`[blocks] dropped ${v.droppedCount} block(s): ${JSON.stringify(v.dropped)}`)
      const s = getStore()
      // Unlike a volume batch, a failed write fails the publish: nothing repeats a block later, so the producer must
      // send it again (safe, the store dedupes by tradeId).
      return s ? ingestBlocks(s, v.sessionDate, v.blocks) : { sessionDate: v.sessionDate, blocks: v.blocks }
    }
    case 'getBlockTrades': {
      const r = authorizeReader(event?.identity)
      if (!r.ok) { console.warn(`[blocks] read rejected: ${r.reason}`); throw new Error('Unauthorized') }
      const s = getStore()
      return s ? readBlocks(s, event.arguments ?? {}) : { sessionDate: null, blocks: [] }
    }
    case 'publishSignalTrial': {
      const auth = publisherCheck(event)
      if (!auth.ok) {
        console.warn(`[signals] publish rejected: ${auth.reason}`)
        throw new Error('Unauthorized')
      }
      const v = validateSignalPublish(event.arguments)
      if (!v.ok) {
        console.warn(`[signals] rejected document: ${v.error}`)
        throw new Error(`Invalid signal document: ${v.error}`)
      }
      const s = getStore()
      if (s) await s.putSignalDoc(v.sessionDate, v.doc)
      return { sessionDate: v.sessionDate, stored: !!s }
    }
    case 'getSignalTrial': {
      const r = authorizeReader(event?.identity)
      if (!r.ok || !isSignalViewer(event, parseViewers(process.env.SIGNAL_TRIAL_VIEWERS))) return NOT_A_VIEWER
      const s = getStore()
      return s ? readSignals(s, event.arguments ?? {}) : { allowed: true, sessionDate: null, doc: null }
    }
    default:
      throw new Error(`Unknown operation: ${field}`)
  }
}
