/** The signal trial document (written by newsTrades live/bin/lv_signal_trial.py) and what the page shows. Pure. */
export type Rule = 'now' | 'list'
export type Category = 'company' | 'sector' | 'market'
export type NewsKind = 'important' | 'important2' | 'earnings' | 'company' | 'media' | 'broker'

export interface RelatedHeadline { at: string; t: string | null; h: string; after: boolean }
export interface NewsAfter { at: string; kind: NewsKind; h: string; mins: number; byNextClose: boolean }
export interface RelatedStock { t: string; pct: number | null; volX: number | null }
export interface SignalAlert {
  id: string; rule: Rule; ticker: string; e: number; time: string; category: Category; dir: number
  price: number | null; movePct: number | null; moveDays: number | null; dayPct: number | null; volX: number | null; marketVolX: number | null
  etf: string; etfPct: number | null; etfDays: number | null; etfSame: boolean | null; etfFit: number | null
  relatedMoving: number; relatedVolX: number | null; related: RelatedStock[]
  before1015: boolean; group: string | null; headlines: RelatedHeadline[]; news: NewsAfter[]
}
export interface SignalGroup {
  id: string; rule: Rule; name: string; dir: number; count: number; tickers: string[]; others: RelatedStock[]; time: string; e: number
  etf: string; etfPct: number | null; etfDays: number | null; etfSame: boolean | null; etfFit: number | null; headlines: RelatedHeadline[]
}
export interface RuleCount { n: number; important: number; anyNews: number; after1015: number; importantAfter1015: number }
export interface SignalDay { date: string; complete: boolean; messages: number; rules: Record<string, RuleCount> }
export interface SignalDoc {
  v: 1; sessionDate: string; asOf: string; phase: string
  /** False when the Dow Jones stories could not be read: alerts may then include stocks that had news. */
  newsOk?: boolean
  alerts: SignalAlert[]; groups: SignalGroup[]; market: { from: string; to: string; peak: number }[]; days: SignalDay[]
}

/** AWSJSON can arrive as a string, a string in a string, or parsed. Null for anything that is not a trial document. */
export function parseDoc(raw: unknown): SignalDoc | null {
  let d: any = raw
  for (let i = 0; i < 2 && typeof d === 'string'; i++) { try { d = JSON.parse(d) } catch { return null } }
  return d && d.v === 1 && [d.alerts, d.groups, d.market, d.days].every(Array.isArray) ? d as SignalDoc : null
}

/** One line on the page: a company alert, or a whole sector group. */
export type SignalRow = { key: string; e: number; time: string } & (
  | { kind: 'company'; alert: SignalAlert }
  | { kind: 'sector'; group: SignalGroup; alerts: SignalAlert[] }
)

/** Company alerts one by one, sector alerts as one line per group; market-wide alerts are left out. Newest first. */
export function rowsFor(doc: SignalDoc, rule: Rule): SignalRow[] {
  const rows: SignalRow[] = []
  for (const a of doc.alerts) {
    if (a.rule === rule && a.category === 'company') rows.push({ kind: 'company', key: a.id, e: a.e, time: a.time, alert: a })
  }
  for (const g of doc.groups) {
    if (g.rule !== rule) continue
    rows.push({ kind: 'sector', key: g.id, e: g.e, time: g.time, group: g, alerts: doc.alerts.filter(a => a.group === g.id) })
  }
  return rows.sort((a, b) => b.e - a.e || a.key.localeCompare(b.key))
}

export const marketAlerts = (doc: SignalDoc) => doc.alerts.filter(a => a.category === 'market')

export interface Tally { alerts: number; important: number }
/** Finished days only: a day counts once the next session has closed. */
export function tally(days: SignalDay[], rule: Rule): { days: number; company: Tally; sector: Tally; companyAfter1015: Tally } {
  const done = days.filter(d => d.complete)
  const sum = (key: string, n: keyof RuleCount, hit: keyof RuleCount): Tally =>
    done.reduce((s, d) => ({ alerts: s.alerts + (d.rules[key]?.[n] ?? 0), important: s.important + (d.rules[key]?.[hit] ?? 0) }), { alerts: 0, important: 0 })
  return {
    days: done.length,
    company: sum(`${rule}.company`, 'n', 'important'),
    sector: sum(`${rule}.sector`, 'n', 'important'),
    companyAfter1015: sum(`${rule}.company`, 'after1015', 'importantAfter1015'),
  }
}

export const pct = (v: number | null | undefined, digits = 1) =>
  v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}%`

/**
 * "Sector ETF: XBI −2.8%, moving the same way". Under a quarter of the ETF's normal day counts as hardly moving; under
 * 0.5 correlation no ETF tracks the stock, so none is shown as its sector.
 */
export function etfText(x: { etf: string; etfPct: number | null; etfDays: number | null; etfSame: boolean | null; etfFit: number | null }): string {
  if ((x.etfFit ?? 0) < 0.5) return 'No sector ETF tracks this closely'
  if (x.etfPct == null || x.etfDays == null) return `Closest ETF: ${x.etf}, no data`
  const how = Math.abs(x.etfDays) < 0.25 ? 'hardly moving' : x.etfSame ? 'moving the same way' : 'moving the other way'
  return `Closest ETF: ${x.etf} ${pct(x.etfPct)}, ${how}`
}

export const NEWS_LABEL: Record<NewsKind, string> = {
  important: 'Important news', important2: 'Important news', earnings: 'Earnings', company: 'Company news', media: 'Media report', broker: 'Broker note',
}
export function afterText(mins: number): string {
  if (mins < 60) return `${mins} min later`
  const h = Math.round(mins / 60)
  return h < 48 ? `${h} hour${h === 1 ? '' : 's'} later` : `${Math.round(h / 24)} days later`
}
