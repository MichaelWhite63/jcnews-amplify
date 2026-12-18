/**
 * A recorded fixture as a MarketSource (--replay): no key, no network. The folder holds
 *   trades.jsonl   Massive /v3/trades records plus "ticker", oldest first per ticker
 *   quotes.jsonl   Massive /v3/quotes records plus "ticker"
 *   adv.json       { "NVDA": 200000000 } (optional)
 * Played on another --date than it was recorded on, every time is moved to that date (same ET time of day), so the
 * fixture can be looked at on today's Timeline.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { etParts, etToUtcMs } from '../../../functions/volume-ingest/volumeCore'
import { ConfigError } from '../publisher/credentials'
import { addNs, nsToMs, parseExact, type MarketSource, type RawQuote, type RawTrade } from './source'

type Rec<T> = T & { ticker: string }

export function replaySource(dir: string, date: string, pageSize = 50_000): MarketSource {
  const lines = (name: string) => {
    let text: string
    try { text = readFileSync(join(dir, name), 'utf8') } catch { throw new ConfigError(`--replay: cannot read ${name} in that folder`) }
    return text.split('\n').filter(l => l.trim()).map(l => {
      try { return parseExact(l) } catch { throw new ConfigError(`--replay: ${name} has a line that is not JSON`) }
    })
  }
  const trades = lines('trades.jsonl') as Rec<RawTrade>[]
  const quotes = lines('quotes.jsonl') as Rec<RawQuote>[]
  let adv: Record<string, number> = {}
  try { adv = JSON.parse(readFileSync(join(dir, 'adv.json'), 'utf8')) } catch { /* optional */ }
  if (trades.length) {
    const recorded = etParts(nsToMs(trades[0].sip_timestamp)).date
    const shift = BigInt(etToUtcMs(date, 0) - etToUtcMs(recorded, 0)) * 1_000_000n
    if (shift) for (const r of [...trades, ...quotes]) r.sip_timestamp = addNs(r.sip_timestamp, shift)
  }
  return {
    async *trades(symbol, afterNs, beforeNs) {
      const mine = trades.filter(t => t.ticker === symbol && t.sip_timestamp > afterNs && t.sip_timestamp < beforeNs)
      for (let i = 0; i < mine.length; i += pageSize) yield mine.slice(i, i + pageSize)
    },
    async quote(symbol, atNs) {
      return quotes.filter(q => q.ticker === symbol && q.sip_timestamp <= atNs)
        .sort((a, b) => (a.sip_timestamp < b.sip_timestamp ? 1 : -1))[0] ?? null
    },
    async adv(symbol) { return adv[symbol] ?? null },
  }
}
