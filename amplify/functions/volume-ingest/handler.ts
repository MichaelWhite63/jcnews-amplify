/**
 * AppSync handler for the Volume page operations (docs/volume/VOLUME_PAGE_DESIGN.md section 4.4):
 *   publishVolumeBatch (IAM only): validate, store, return the batch (AppSync then pushes it to onVolumeBatch)
 *   onVolumeBatch      (session):  subscription event, returns null like onNewArticle
 *   getVolumeSnapshot  (session):  latest state per ticker + curves + today's spikes
 *
 * The table name comes from VOLUME_TABLE; without it the handler stores nothing and the snapshot is empty. The
 * table, its IAM grant, VOLUME_TABLE and VOLUME_PUBLISHER_ARNS are wired in amplify/volume/volumeResources.ts.
 *
 * Who may publish: Gen 2 `allow.guest()` also admits the identity pool's unauthenticated role (anyone holding the
 * public amplify_outputs.json can get those credentials). publishVolumeBatch therefore also checks the caller's
 * IAM ARN against VOLUME_PUBLISHER_ARNS (authorizePublisher). Fail closed: unset or empty rejects every publish.
 * VOLUME_ALLOW_ANY_PUBLISHER=true is a LOCAL/TEST switch only; backend.ts never sets it.
 */
import { DynamoVolumeStore } from './dynamoStore'
import { dynamoFromEnv } from './dynamoHttp'
import { ingestBatch, readSnapshot } from './service'
import type { VolumeStore } from './store'
import type { VolumeBatch, VolumeSnapshot, VolumeStatus } from './types'
import { EMPTY_SNAPSHOT, validateBatch } from './volumeCore'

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

export type PublisherCheck = { ok: true } | { ok: false; reason: string }

/** VOLUME_PUBLISHER_ARNS: comma separated IAM user or assumed-role ARNs. */
export function parseAllowedArns(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

/**
 * Accepts a publish only from an IAM identity whose userArn exactly matches one allowed ARN. Rejects Cognito
 * (identity pool, guest or signed-in) identities always, and everything when the allow-list is empty, unless
 * `allowAny` (local/test switch). The reason never contains the ARN or any other part of the identity.
 */
export function authorizePublisher(identity: unknown, allowedArns: readonly string[], allowAny = false): PublisherCheck {
  const id = (identity && typeof identity === 'object' ? identity : null) as Record<string, unknown> | null
  if (id && typeof id.cognitoIdentityPoolId === 'string' && id.cognitoIdentityPoolId) {
    return { ok: false, reason: 'identity pool (Cognito) callers may not publish' }
  }
  if (allowAny) return { ok: true }
  if (!allowedArns.length) return { ok: false, reason: 'no publisher configured (VOLUME_PUBLISHER_ARNS is empty)' }
  if (!id) return { ok: false, reason: 'no IAM identity' }
  const arn = typeof id.userArn === 'string' ? id.userArn : ''
  if (!arn) return { ok: false, reason: 'no IAM user ARN' }
  return allowedArns.includes(arn) ? { ok: true } : { ok: false, reason: 'caller is not an allowed publisher' }
}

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
  if (event?.typeName === 'Subscription' || field === 'onVolumeBatch') {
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
    default:
      throw new Error(`Unknown operation: ${field}`)
  }
}
