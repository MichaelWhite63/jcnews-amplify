/**
 * Fire-and-forget usage writes. Failures stay inside this module; the rest of the app never awaits them
 * on the render path. Never sends identity: the Lambda reads the verified session.
 */
import type { UsageEvent } from './tracker'

export type UsageSender = (event: UsageEvent) => Promise<void>

export function appsyncUsageSender(client: any, authOpts: () => object): UsageSender {
  return async (event) => {
    const call = client?.mutations?.recordUsageEvent
    if (typeof call !== 'function') throw new Error('recordUsageEvent unavailable')
    const { errors } = await call({
      eventId: event.eventId,
      screen: event.screen,
      kind: event.kind,
      visibleMs: event.kind === 'time' ? event.visibleMs : undefined,
    }, authOpts())
    if (errors?.length) throw new Error(errors[0]?.message ?? 'recordUsageEvent failed')
  }
}

export async function fetchUsageAccess(client: any, authOpts: () => object): Promise<boolean> {
  const call = client?.queries?.getUsageAccess
  if (typeof call !== 'function') return false
  const { data, errors } = await call(authOpts())
  if (errors?.length) return false
  return !!data?.admin
}

export async function fetchUsageDashboard(
  client: any,
  authOpts: () => object,
  range: { from: string; to: string },
): Promise<any> {
  const call = client?.queries?.getUsageDashboard
  if (typeof call !== 'function') throw new Error('getUsageDashboard unavailable')
  const { data, errors } = await call({ from: range.from, to: range.to }, authOpts())
  if (errors?.length) throw new Error(errors[0]?.message ?? 'dashboard failed')
  return data
}
