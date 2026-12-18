/**
 * Market data the poller needs, live (massiveClient.ts) or from a recorded fixture (replay.ts).
 *
 * SIP times are nanoseconds since 1970: 19 digits, more than a JavaScript number holds exactly. A rounded cursor would
 * skip or repeat prints, so they are kept as strings of digits everywhere (parseExact).
 */
export interface RawTrade {
  id?: string
  sequence_number?: number
  exchange?: number
  price: number
  size: number
  /** ns, digits */
  sip_timestamp: string
  trf_id?: number
  conditions?: number[]
  correction?: number
}

export interface RawQuote { bid_price?: number; ask_price?: number; /** ns, digits */ sip_timestamp: string }

export interface MarketSource {
  /** Prints with afterNs < SIP time < beforeNs, oldest first, page by page. */
  trades(symbol: string, afterNs: string, beforeNs: string, signal?: AbortSignal): AsyncIterable<RawTrade[]>
  /** The latest quote at or before atNs, or null. */
  quote(symbol: string, atNs: string, signal?: AbortSignal): Promise<RawQuote | null>
  /** Average daily volume of the 20 sessions before `date`, or null. */
  adv(symbol: string, date: string, signal?: AbortSignal): Promise<number | null>
}

/** JSON.parse with the *_timestamp fields read as strings, so no digit is lost. */
export function parseExact(text: string): any {
  return JSON.parse(text.replace(/("(?:sip|participant|trf)_timestamp"\s*:\s*)(\d+)/g, '$1"$2"'))
}

export const msToNs = (ms: number) => `${Math.trunc(ms)}000000`
export const nsToMs = (ns: string) => Number(ns.slice(0, -6))
export const addNs = (ns: string, delta: bigint) => String(BigInt(ns) + delta)
