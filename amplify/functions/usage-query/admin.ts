/**
 * Admin access for the usage dashboard. There is no existing admin role in this app, so access is a
 * server-side allowlist: USAGE_ADMIN_EMAILS, comma-separated. Unset or empty denies everyone.
 * The email always comes from the verified session, never from a client argument.
 */
import { sessionIdentity } from '../access-shared/identity'

export const parseAdminEmails = (raw: string | undefined): string[] =>
  (raw ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)

export function isUsageAdmin(event: unknown, admins: readonly string[]): boolean {
  if (admins.length === 0) return false
  const s = sessionIdentity(event)
  return !!s && admins.includes(s.email.trim().toLowerCase())
}
