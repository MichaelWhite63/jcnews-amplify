/**
 * Screens the usage tracker may record. NavView ids from the UI, plus stable aliases.
 * Unknown values are rejected so a client cannot write arbitrary keys.
 */
export const USAGE_SCREENS = [
  'equity_news',
  'timeline',
  'volume',
  'sector_map',
  'watchlist',
  'heatmap',
  'volume_alerts',
  'oil',
  'rates',
  'fx',
  'inflation',
  'employment',
  'trade',
  'usage',
] as const

export type UsageScreen = (typeof USAGE_SCREENS)[number]

const SCREEN_SET = new Set<string>(USAGE_SCREENS)

/** NavView (App.tsx) -> stored screen id. */
export const NAV_TO_SCREEN: Record<string, UsageScreen> = {
  db: 'equity_news',
  watchlist_timeline: 'timeline',
  volume: 'volume',
  sector_map: 'sector_map',
  interest_list: 'watchlist',
  watchlist_heatmap3: 'heatmap',
  signal_trial: 'volume_alerts',
  oil_news: 'oil',
  rates_news: 'rates',
  fx_news: 'fx',
  inflation_news: 'inflation',
  employment_news: 'employment',
  trade_news: 'trade',
  usage: 'usage',
}

export const SCREEN_LABELS: Record<UsageScreen, string> = {
  equity_news: 'Equity News',
  timeline: 'Timeline',
  volume: 'Volume',
  sector_map: 'Sector Map',
  watchlist: 'Watchlist',
  heatmap: 'Heatmap',
  volume_alerts: 'Volume Alerts',
  oil: 'Oil',
  rates: 'Rates',
  fx: 'FX',
  inflation: 'Inflation',
  employment: 'Employment',
  trade: 'Trade',
  usage: 'Usage',
}

export function isUsageScreen(raw: unknown): raw is UsageScreen {
  return typeof raw === 'string' && SCREEN_SET.has(raw)
}

/** Accept a stored screen id or a NavView name. */
export function normalizeScreen(raw: unknown): UsageScreen | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim()
  if (SCREEN_SET.has(v)) return v as UsageScreen
  return NAV_TO_SCREEN[v] ?? null
}
