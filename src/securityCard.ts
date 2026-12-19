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
}

const num = (v?: string | null): number | null => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// Most rows have no price_currency yet. A US listing ("BA US", or no exchange suffix) is then in dollars;
// any other listing stays unlabelled.
export const quoteCurrency = (s: AnalystFields): string | null => {
  if (s.priceCurrency) return s.priceCurrency
  const ticker = s.ticker?.trim()
  return ticker && (!ticker.includes(' ') || ticker.endsWith(' US')) ? 'USD' : null
}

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

// Yahoo quotes London prices in pence, but market cap and estimates in pounds.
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

// Yahoo stores 0 for a missing revenue estimate.
export const formatRevenue = (v?: string | null, currency?: string | null): string | null => {
  const n = num(v)
  return n == null || n <= 0 ? null : withCurrency(compact(n).replace('.0', ''), currency)
}

export const formatEps = (v?: string | null, currency?: string | null): string | null => {
  const n = num(v)
  if (n == null) return null
  const text = Math.abs(n).toFixed(2)
  return `${n < 0 && Number(text) !== 0 ? '-' : ''}${withCurrency(text, currency)}`
}

const analystCount = (v?: string | null): string | null => {
  const n = num(v)
  return n ? `${n} analyst${n === 1 ? '' : 's'}` : null
}

// One row for the quarters and one for the year, naming only the periods that have a value.
export const estimateRows = (s: AnalystFields): { label: string; value: string; note: string }[] => {
  const currency = quoteCurrency(s)
  const rows = (
    name: string,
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
  const eps = rows('EPS Est', formatEps, [s.epsEstimateCurrentQ, s.epsEstimateNextQ, s.epsEstimateFullYear])
  if (eps.length) eps[0].note = analystCount(s.epsEstimateAnalysts) ?? ''
  return [...eps, ...rows('Rev Est', formatRevenue, [s.revenueEstimateCurrentQ, s.revenueEstimateNextQ, s.revenueEstimateFullYear])]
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
