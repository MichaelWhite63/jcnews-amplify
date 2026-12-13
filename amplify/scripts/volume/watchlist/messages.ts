/**
 * Ticker-of-interest messages from the SNS topic (design doc 5.1), as they arrive in the SQS queue:
 *   SNS envelope (raw message delivery off): {"Type":"Notification","Message":"<json string>","Timestamp":"..."}
 *   raw delivery:                            {"event":"initialRelevance(s)","email":"...","symbol(s)":...}
 * Only the symbols are kept. The email is never read into anything that is stored, returned or logged.
 */

export type ParsedMessage =
  | { kind: 'symbols'; tickers: string[]; skipped: number; sentAtMs: number | null }
  | { kind: 'ignored' }      // valid JSON, but not one of our two events (or another SNS message type)
  | { kind: 'malformed' }

/** "AAPL US" -> "AAPL" (the detector's watchlist holds bare US tickers). Anything else -> null. */
export function bareUsTicker(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim().toUpperCase().replace(/\s+/g, ' ')
  const m = /^([A-Z0-9][A-Z0-9.-]{0,9}) US$/.exec(t)
  return m ? m[1] : null
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseMessageBody(body: string, sentTimestampMs: number | null = null): ParsedMessage {
  let outer: unknown
  try { outer = JSON.parse(body) } catch { return { kind: 'malformed' } }
  if (!obj(outer)) return { kind: 'malformed' }
  let inner: unknown = outer
  let sentAtMs = sentTimestampMs
  if (typeof outer.Type === 'string') {
    if (outer.Type !== 'Notification') return { kind: 'ignored' } // e.g. SubscriptionConfirmation
    if (typeof outer.Message !== 'string') return { kind: 'malformed' }
    try { inner = JSON.parse(outer.Message) } catch { return { kind: 'malformed' } }
    if (typeof outer.Timestamp === 'string' && Number.isFinite(Date.parse(outer.Timestamp))) sentAtMs = Date.parse(outer.Timestamp)
  }
  if (!obj(inner)) return { kind: 'malformed' }
  let raw: unknown[]
  if (inner.event === 'initialRelevances') {
    if (!Array.isArray(inner.symbols)) return { kind: 'malformed' }
    raw = inner.symbols
  } else if (inner.event === 'initialRelevance') {
    if (typeof inner.symbol !== 'string') return { kind: 'malformed' }
    raw = [inner.symbol]
  } else {
    return { kind: 'ignored' }
  }
  const tickers: string[] = []
  let skipped = 0
  for (const s of raw) {
    const t = bareUsTicker(s)
    if (t) tickers.push(t); else skipped++
  }
  return { kind: 'symbols', tickers, skipped, sentAtMs }
}
