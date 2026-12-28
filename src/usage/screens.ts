/** Map App NavView ids to the screen ids stored by the usage Lambda. */
import type { NavView } from '../NavMenu'

export const NAV_TO_USAGE_SCREEN: Record<NavView, string> = {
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

export const USAGE_SCREEN_LABELS: Record<string, string> = {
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

export const MAIN_USAGE_SCREENS = ['equity_news', 'timeline', 'volume', 'sector_map', 'watchlist', 'heatmap'] as const

export function usageScreenOf(view: string): string | null {
  return (NAV_TO_USAGE_SCREEN as Record<string, string>)[view] ?? null
}

export function usageScreenLabel(screen: string): string {
  return USAGE_SCREEN_LABELS[screen] ?? screen
}
