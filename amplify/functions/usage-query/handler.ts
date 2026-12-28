/**
 * Usage tracking and the admin dashboard.
 *
 *   recordUsageEvent   (session): store one screen-open or visible-time event. Identity comes from the
 *                                 Lambda authorizer's resolverContext, never from client arguments.
 *   getUsageAccess     (session): { admin } so the UI can hide the dashboard from everyone else.
 *   getUsageDashboard  (session + USAGE_ADMIN_EMAILS): aggregated usage for a bounded ET date range.
 *
 * Guests and identity-pool callers are refused. Logs never include emails, tokens, or signed URLs.
 */
import { sessionIdentity } from '../access-shared/identity'
import { dynamoFromEnv } from '../volume-ingest/dynamoHttp'
import { isUsageAdmin, parseAdminEmails } from './admin'
import { buildDashboard } from './aggregate'
import { parseDateRange } from './dates'
import { DynamoUsageStore } from './dynamoStore'
import type { UsageStore } from './store'
import { validateUsageEvent } from './validate'

let store: UsageStore | null | undefined

function getStore(): UsageStore | null {
  if (store === undefined) {
    const table = process.env.USAGE_TABLE
    store = table ? new DynamoUsageStore(usageDynamo(), table) : null
  }
  return store
}

function usageDynamo() {
  const env = { ...process.env }
  if (env.USAGE_DYNAMO_ENDPOINT) env.VOLUME_DYNAMO_ENDPOINT = env.USAGE_DYNAMO_ENDPOINT
  return dynamoFromEnv(env)
}

/** Test hook. */
export function _setStoreForTests(s: UsageStore | null | undefined) { store = s }

function isPoolCaller(identity: unknown): boolean {
  const id = (identity && typeof identity === 'object' ? identity : null) as Record<string, unknown> | null
  return !!(id && typeof id.cognitoIdentityPoolId === 'string' && id.cognitoIdentityPoolId)
}

function requireSession(event: any) {
  if (isPoolCaller(event?.identity)) return null
  return sessionIdentity(event)
}

const admins = () => parseAdminEmails(process.env.USAGE_ADMIN_EMAILS)

export const handler = async (event: any) => {
  const field: string | undefined = event?.fieldName ?? event?.info?.fieldName

  switch (field) {
    case 'recordUsageEvent': {
      const session = requireSession(event)
      if (!session) {
        console.warn('[usage] record rejected: no verified session')
        throw new Error('Unauthorized')
      }
      const v = validateUsageEvent(event.arguments ?? {})
      if (!v.ok) {
        console.warn(`[usage] rejected event: ${v.error}`)
        throw new Error(`Invalid usage event: ${v.error}`)
      }
      const s = getStore()
      if (!s) return { ok: false }
      try {
        await s.record({
          eventId: v.event.eventId,
          personId: session.personId,
          email: session.email,
          screen: v.event.screen,
          kind: v.event.kind,
          visibleMs: v.event.visibleMs,
          atMs: Date.now(),
        })
        return { ok: true }
      } catch (err) {
        console.error('[usage] store write failed:', err instanceof Error ? err.message : 'error')
        return { ok: false }
      }
    }
    case 'getUsageAccess': {
      const session = requireSession(event)
      if (!session) return { admin: false }
      return { admin: isUsageAdmin(event, admins()) }
    }
    case 'getUsageDashboard': {
      const session = requireSession(event)
      if (!session || !isUsageAdmin(event, admins())) {
        console.warn('[usage] dashboard rejected: not an admin session')
        throw new Error('Unauthorized')
      }
      const range = parseDateRange(event.arguments ?? {}, Date.now())
      if ('error' in range) throw new Error(range.error)
      const s = getStore()
      if (!s) return { from: range.from, to: range.to, generatedAt: Date.now(), users: [], screens: [] }
      return buildDashboard(s, range.from, range.to, Date.now())
    }
    default:
      throw new Error(`Unknown operation: ${field}`)
  }
}
