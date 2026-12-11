/**
 * AppSync handler for the Volume page operations (docs/volume/VOLUME_PAGE_DESIGN.md section 4.4):
 *   publishVolumeBatch (IAM only): validate, store, return the batch (AppSync then pushes it to onVolumeBatch)
 *   onVolumeBatch      (session):  subscription event, returns null like onNewArticle
 *   getVolumeSnapshot  (session):  latest state per ticker + curves + today's spikes
 *
 * Phase 1: NOT deployed. The table name comes from VOLUME_TABLE; without it the handler stores nothing and the
 * snapshot is empty. The table, its IAM grant and VOLUME_TABLE are added in the sandbox phase (backend.ts).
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

export const handler = async (event: any) => {
  const field: string | undefined = event?.fieldName ?? event?.info?.fieldName
  if (event?.typeName === 'Subscription' || field === 'onVolumeBatch') return null

  switch (field) {
    case 'publishVolumeBatch': {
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
      const s = getStore()
      if (!s) return toGraphqlSnapshot(EMPTY_SNAPSHOT)
      return toGraphqlSnapshot(await readSnapshot(s, event.arguments ?? {}))
    }
    default:
      throw new Error(`Unknown operation: ${field}`)
  }
}
