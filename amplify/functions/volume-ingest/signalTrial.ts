/**
 * Signal trial: one JSON document per session (alerts labelled company / sector / market, and the news that followed),
 * written by the Mac (newsTrades live/bin/lv_signal_trial.py) and read by the trial's viewers only.
 *
 * The trial must not reach traders, so reads fail closed: only a browser session whose verified email is listed in
 * SIGNAL_TRIAL_VIEWERS (comma separated) gets data. Everyone else gets `allowed: false` and the UI shows nothing.
 * Pure apart from the store it is given.
 */
import { sessionIdentity } from '../access-shared/identity'
import { isDateOnly } from './blockTrades'

export interface SignalTrialStore {
  putSignalDoc(sessionDate: string, doc: string): Promise<void>
  getSignalDoc(sessionDate: string): Promise<string | null>
  latestSignalDate(): Promise<string | null>
}

/** Under DynamoDB's 400 KB item limit. The largest of 78 replayed sessions was 135 KB. */
export const MAX_SIGNAL_DOC_BYTES = 300_000
export const SIGNAL_TTL_DAYS = 60

export type SignalPublish = { ok: true; sessionDate: string; doc: string } | { ok: false; error: string }

/** `doc` is AWSJSON: AppSync hands it over parsed or as a string, depending on how it was sent. */
export function validateSignalPublish(input: unknown): SignalPublish {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  if (!isDateOnly(i.sessionDate)) return { ok: false, error: 'sessionDate: expected YYYY-MM-DD' }
  let d: any = i.doc
  for (let n = 0; n < 2 && typeof d === 'string'; n++) {
    try { d = JSON.parse(d) } catch { return { ok: false, error: 'doc: not JSON' } }
  }
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return { ok: false, error: 'doc: expected an object' }
  if (d.v !== 1) return { ok: false, error: 'doc: unknown version' }
  if (d.sessionDate !== i.sessionDate) return { ok: false, error: 'doc: another session date' }
  for (const k of ['alerts', 'groups', 'market', 'days']) if (!Array.isArray(d[k])) return { ok: false, error: `doc.${k}: expected an array` }
  const doc = JSON.stringify(d)
  if (new TextEncoder().encode(doc).length > MAX_SIGNAL_DOC_BYTES) return { ok: false, error: 'doc: too large' }
  return { ok: true, sessionDate: i.sessionDate, doc }
}

export const parseViewers = (raw: string | undefined): string[] =>
  (raw ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)

/** Only the session the Lambda authorizer verified counts; an email passed as an argument is never looked at. */
export function isSignalViewer(event: unknown, viewers: readonly string[]): boolean {
  const s = sessionIdentity(event)
  return !!s && viewers.includes(s.email.trim().toLowerCase())
}

export interface SignalTrialRead { allowed: boolean; sessionDate: string | null; doc: string | null }
export const NOT_A_VIEWER: SignalTrialRead = { allowed: false, sessionDate: null, doc: null }

export async function readSignals(store: SignalTrialStore, args: { sessionDate?: unknown }): Promise<SignalTrialRead> {
  const date = isDateOnly(args.sessionDate) ? args.sessionDate : await store.latestSignalDate()
  return { allowed: true, sessionDate: date, doc: date ? await store.getSignalDoc(date) : null }
}
