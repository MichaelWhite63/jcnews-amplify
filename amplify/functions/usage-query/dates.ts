/** Calendar dates and bounds for usage, in America/New_York so the dashboard matches displayed times. */

export const USAGE_TTL_DAYS = 90
export const MAX_RANGE_DAYS = 90
export const DEFAULT_RANGE_DAYS = 7
export const MAX_VISIBLE_MS = 120_000
export const MAX_USERS = 500
export const MAX_QUERY_PAGES = 5
export const QUERY_PAGE_SIZE = 500

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function isDateOnly(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !DATE_RE.test(raw)) return false
  const [y, m, d] = raw.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/** YYYY-MM-DD in America/New_York for an epoch-ms instant. */
export function etDate(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms))
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

export function daysInclusive(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    out.push(d)
    if (out.length > MAX_RANGE_DAYS) break
  }
  return out
}

export type DateRange = { from: string; to: string }

/** Inclusive ET date range. Missing ends default to the last DEFAULT_RANGE_DAYS days ending today. */
export function parseDateRange(args: { from?: unknown; to?: unknown }, nowMs: number): DateRange | { error: string } {
  const today = etDate(nowMs)
  const to = args.to == null || args.to === '' ? today : args.to
  const from = args.from == null || args.from === '' ? addDays(typeof to === 'string' && isDateOnly(to) ? to : today, 1 - DEFAULT_RANGE_DAYS) : args.from
  if (!isDateOnly(from) || !isDateOnly(to)) return { error: 'from/to: expected YYYY-MM-DD' }
  if (from > to) return { error: 'from must be on or before to' }
  const span = daysInclusive(from, to)
  if (span.length > MAX_RANGE_DAYS || span[span.length - 1] !== to) return { error: `range cannot exceed ${MAX_RANGE_DAYS} days` }
  return { from, to }
}

export function ttlEpochSec(nowMs: number): number {
  return Math.floor(nowMs / 1000) + USAGE_TTL_DAYS * 86400
}
