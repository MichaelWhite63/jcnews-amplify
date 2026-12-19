// Formatting for the analyst / market rows of the security card. Every function returns null when
// there is nothing worth showing, and the card then leaves the row out.

export interface AnalystFields {
  ticker?: string | null
  marketCap?: string | null
  priceCurrency?: string | null
  shortInterestDate?: string | null
  consensusStrongBuy?: string | null
  consensusBuy?: string | null
  consensusHold?: string | null
  consensusSell?: string | null
  consensusStrongSell?: string | null
  priceTargetMean?: string | null
  priceTargetLow?: string | null
  priceTargetHigh?: string | null
  priceTargetAnalysts?: string | null
  lastRatingDate?: string | null
  lastRatingFirm?: string | null
  lastRatingAction?: string | null
  lastRatingFrom?: string | null
  lastRatingTo?: string | null
  lastRatingTarget?: string | null
  lastRatingPriorTarget?: string | null
  epsEstimateCurrentQ?: string | null
  epsEstimateNextQ?: string | null
  epsEstimateFullYear?: string | null
  epsEstimateAnalysts?: string | null
  revenueEstimateCurrentQ?: string | null
  revenueEstimateNextQ?: string | null
  revenueEstimateFullYear?: string | null
  financialCurrency?: string | null
  epsEstimateCurrency?: string | null
  country?: string | null
}

const num = (v?: string | null): number | null => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// "BA US", or no exchange suffix.
const isUsListing = (s: AnalystFields): boolean => {
  const ticker = s.ticker?.trim()
  return !!ticker && (!ticker.includes(' ') || ticker.endsWith(' US'))
}

// Trading currency, for prices and market cap. Most rows have no price_currency yet: a US listing is
// then in dollars; any other listing stays unlabelled.
export const quoteCurrency = (s: AnalystFields): string | null =>
  s.priceCurrency || (isUsListing(s) ? 'USD' : null)

// Currency the company reports in, for estimates. Often not the trading currency (TSM US: TWD), so
// when it is unknown only a US company on a US exchange is assumed to use dollars.
export const reportingCurrency = (s: AnalystFields): string | null =>
  s.financialCurrency?.trim() ||
  (isUsListing(s) && ['United States', 'USA', 'US'].includes(s.country?.trim() ?? '') ? 'USD' : null)

// Calendar dates are stored as midnight UTC; formatting them in local time shows the day before in the US.
export const formatCalendarDate = (v?: string | null): string | null => {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
}

export const formatPrice = (v?: string | null, currency?: string | null): string | null => {
  const n = num(v)
  if (n == null || n <= 0) return null
  const text = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (currency === 'USD') return `$${text}`
  if (currency === 'GBp') return `${text}p`
  return currency ? `${text} ${currency}` : text
}

// Yahoo quotes London prices in pence, but market cap in pounds.
const withCurrency = (text: string, currency?: string | null): string => {
  if (currency === 'USD') return `$${text}`
  if (currency === 'GBp') return `£${text}`
  return currency ? `${text} ${currency}` : text
}

const compact = (n: number): string => {
  const [size, unit] = n >= 1e12 ? [1e12, 'T'] : n >= 1e9 ? [1e9, 'B'] : n >= 1e6 ? [1e6, 'M'] : [1, '']
  return unit ? `${(n / size).toFixed(1)}${unit}` : n.toLocaleString('en-US')
}

export const formatMarketCap = (v?: string | null, currency?: string | null): string | null => {
  const n = num(v)
  return n == null || n <= 0 ? null : withCurrency(compact(n), currency)
}

// Estimates are in pounds even where the currency says pence (GBp).
const SYMBOLS: Record<string, string> = {
  USD: '$', EUR: '€', GBP: '£', GBp: '£', JPY: '¥', CNY: 'CN¥', RMB: 'CN¥', TWD: 'NT$',
  HKD: 'HK$', CAD: 'CA$', AUD: 'A$', KRW: '₩', INR: '₹',
}
const symbol = (currency: string): string => SYMBOLS[currency] ?? `${currency} `

// Estimates are hidden, not shown bare, when their currency is unknown.
// Yahoo stores 0 for a missing revenue estimate.
export const formatRevenue = (v?: string | null, currency?: string | null): string | null => {
  const n = num(v)
  return n == null || n <= 0 || !currency ? null : `${symbol(currency)}${compact(n).replace('.0', '')}`
}

export const formatEps = (v?: string | null, currency?: string | null): string | null => {
  const n = num(v)
  if (n == null || !currency) return null
  const text = Math.abs(n).toFixed(2)
  return `${n < 0 && Number(text) !== 0 ? '-' : ''}${symbol(currency)}${text}`
}

const analystCount = (v?: string | null): string | null => {
  const n = num(v)
  return n ? `${n} analyst${n === 1 ? '' : 's'}` : null
}

// One row for the quarters and one for the year, naming only the periods that have a value.
export const estimateRows = (s: AnalystFields): { label: string; value: string; note: string }[] => {
  const revenueCurrency = reportingCurrency(s)
  // EPS can be in another currency than revenue (TSM US: USD, revenue TWD).
  const epsCurrency = s.epsEstimateCurrency?.trim() || revenueCurrency
  const rows = (
    name: string,
    currency: string | null,
    format: typeof formatEps,
    [currentQ, nextQ, fullYear]: (string | null | undefined)[],
  ) =>
    [
      [['Cur Q', currentQ], ['Next Q', nextQ]],
      [['Full Year', fullYear]],
    ].flatMap(periods => {
      const shown = periods.flatMap(([period, v]) => {
        const value = format(v, currency)
        return value ? [{ period, value }] : []
      })
      return shown.length
        ? [{ label: `${name} (${shown.map(p => p.period).join(' / ')}):`, value: shown.map(p => p.value).join(' / '), note: '' }]
        : []
    })
  const eps = rows('EPS Est', epsCurrency, formatEps, [s.epsEstimateCurrentQ, s.epsEstimateNextQ, s.epsEstimateFullYear])
  if (eps.length) eps[0].note = analystCount(s.epsEstimateAnalysts) ?? ''
  return [...eps, ...rows('Rev Est', revenueCurrency, formatRevenue, [s.revenueEstimateCurrentQ, s.revenueEstimateNextQ, s.revenueEstimateFullYear])]
}

export const consensusSummary = (s: AnalystFields): { label: string; detail: string } | null => {
  const [strongBuy, buy, hold, sell, strongSell] =
    [s.consensusStrongBuy, s.consensusBuy, s.consensusHold, s.consensusSell, s.consensusStrongSell].map(v => num(v) ?? 0)
  const total = strongBuy + buy + hold + sell + strongSell
  if (total === 0) return null
  const score = (2 * strongBuy + buy - sell - 2 * strongSell) / total
  const label = score >= 1.5 ? 'Strong Buy' : score >= 0.5 ? 'Buy' : score > -0.5 ? 'Hold' : score > -1.5 ? 'Sell' : 'Strong Sell'
  return { label, detail: `${strongBuy + buy} buy · ${hold} hold · ${sell + strongSell} sell` }
}

export const priceTargetSummary = (s: AnalystFields): { mean: string; detail: string } | null => {
  const currency = quoteCurrency(s)
  const mean = formatPrice(s.priceTargetMean, currency)
  if (!mean) return null
  const low = formatPrice(s.priceTargetLow, currency)
  const high = formatPrice(s.priceTargetHigh, currency)
  const parts = [
    low && high ? `${low} – ${high}` : null,
    analystCount(s.priceTargetAnalysts),
  ].filter(Boolean)
  return { mean, detail: parts.join(' · ') }
}

const ACTIONS: Record<string, string> = { up: 'Upgrade', down: 'Downgrade', init: 'New coverage' }

export const ratingChangeSummary = (s: AnalystFields): { headline: string; detail: string } | null => {
  const action = ACTIONS[s.lastRatingAction ?? '']
  const date = formatCalendarDate(s.lastRatingDate)
  if (!action || !date || !s.lastRatingFirm) return null
  const grade = s.lastRatingFrom && s.lastRatingTo ? `${s.lastRatingFrom} → ${s.lastRatingTo}` : s.lastRatingTo
  const target = formatPrice(s.lastRatingTarget, quoteCurrency(s))
  const prior = formatPrice(s.lastRatingPriorTarget, quoteCurrency(s))
  const targetText = target && (prior && prior !== target ? `target ${prior} → ${target}` : `target ${target}`)
  return { headline: `${action}, ${date}`, detail: [s.lastRatingFirm, grade, targetText].filter(Boolean).join(' · ') }
}

// ── Highlights: what is close enough to draw the eye on the card ──

const HIGHLIGHT_DAYS = 5

export type HighlightTone = 'earnings' | 'exdiv' | 'upgrade' | 'downgrade' | 'rating'

export interface Highlight {
  tone: HighlightTone
  badge: string
  chipLabel: string
}

// Same calendar day as formatCalendarDate shows, as YYYY-MM-DD.
export const calendarDay = (v?: string | null): string | null => {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}

const ET_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
})

export const todayET = (now: Date = new Date()): string => ET_DAY.format(now)

// Whole calendar days from today in New York; negative once the date has passed.
export const daysUntilCalendarDate = (v?: string | null, now: Date = new Date()): number | null => {
  const day = calendarDay(v)
  return day ? Math.round((Date.parse(day) - Date.parse(todayET(now))) / 86_400_000) : null
}

const upcoming = (tone: HighlightTone, name: string, v: string | null | undefined, now: Date): Highlight | null => {
  const days = daysUntilCalendarDate(v, now)
  if (days == null || days < 0 || days > HIGHLIGHT_DAYS) return null
  const badge = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days}d`
  return { tone, badge, chipLabel: `${name} ${badge}` }
}

export const earningsHighlight = (v?: string | null, now: Date = new Date()): Highlight | null =>
  upcoming('earnings', 'Earnings', v, now)

export const exDivHighlight = (v?: string | null, now: Date = new Date()): Highlight | null =>
  upcoming('exdiv', 'Ex-Div', v, now)

export const ratingHighlight = (s: AnalystFields, now: Date = new Date()): Highlight | null => {
  if (!ratingChangeSummary(s) || daysUntilCalendarDate(s.lastRatingDate, now) !== 0) return null
  const action = s.lastRatingAction?.trim().toLowerCase() ?? ''
  const [tone, name]: [HighlightTone, string] =
    ['up', 'upgrade'].includes(action) ? ['upgrade', 'Upgrade']
      : ['down', 'downgrade'].includes(action) ? ['downgrade', 'Downgrade']
        : ['rating', 'Rating']
  return { tone, badge: 'Today', chipLabel: `${name} Today` }
}

// Active highlights in card order: earnings, ex-div, rating.
export const securityHighlights = (
  s: AnalystFields & { earningsDate?: string | null; exDivDate?: string | null },
  now: Date = new Date(),
): Highlight[] =>
  [earningsHighlight(s.earningsDate, now), exDivHighlight(s.exDivDate, now), ratingHighlight(s, now)]
    .filter((h): h is Highlight => h !== null)
