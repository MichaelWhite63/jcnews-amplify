/**
 * Clearly labeled sample dashboard. Used only by the local preview; never mixed with live data.
 * Emails are example.com addresses, not real users.
 */
import type { UsageDashboardData } from './UsageDashboard'

const at = (iso: string) => Date.parse(iso)

export const SAMPLE_USAGE_DASHBOARD: UsageDashboardData = {
  from: '2026-12-22',
  to: '2026-12-28',
  generatedAt: at('2026-12-28T18:00:00Z'),
  screens: [
    { screen: 'equity_news', opens: 48, visibleMs: 9_420_000, users: 3 },
    { screen: 'timeline', opens: 21, visibleMs: 4_180_000, users: 3 },
    { screen: 'volume', opens: 17, visibleMs: 3_050_000, users: 2 },
    { screen: 'watchlist', opens: 14, visibleMs: 2_640_000, users: 2 },
    { screen: 'heatmap', opens: 9, visibleMs: 1_520_000, users: 2 },
    { screen: 'sector_map', opens: 6, visibleMs: 880_000, users: 1 },
  ],
  users: [
    {
      personId: 101,
      email: 'alex.sample@example.com',
      lastAt: at('2026-12-28T17:42:00Z'),
      opens: 39,
      visibleMs: 8_110_000,
      screens: [
        { screen: 'equity_news', opens: 18, visibleMs: 3_600_000, lastAt: at('2026-12-28T17:42:00Z') },
        { screen: 'timeline', opens: 9, visibleMs: 1_980_000, lastAt: at('2026-12-28T16:10:00Z') },
        { screen: 'volume', opens: 7, visibleMs: 1_540_000, lastAt: at('2026-12-28T15:02:00Z') },
        { screen: 'watchlist', opens: 5, visibleMs: 990_000, lastAt: at('2026-12-27T20:15:00Z') },
      ],
    },
    {
      personId: 102,
      email: 'blair.sample@example.com',
      lastAt: at('2026-12-28T16:05:00Z'),
      opens: 44,
      visibleMs: 7_420_000,
      screens: [
        { screen: 'equity_news', opens: 16, visibleMs: 3_120_000, lastAt: at('2026-12-28T16:05:00Z') },
        { screen: 'heatmap', opens: 6, visibleMs: 1_020_000, lastAt: at('2026-12-28T14:40:00Z') },
        { screen: 'volume', opens: 10, visibleMs: 1_510_000, lastAt: at('2026-12-28T13:18:00Z') },
        { screen: 'watchlist', opens: 9, visibleMs: 1_650_000, lastAt: at('2026-12-27T19:00:00Z') },
        { screen: 'timeline', opens: 3, visibleMs: 120_000, lastAt: at('2026-12-26T18:22:00Z') },
      ],
    },
    {
      personId: 103,
      email: 'casey.sample@example.com',
      lastAt: at('2026-12-27T21:30:00Z'),
      opens: 32,
      visibleMs: 6_160_000,
      screens: [
        { screen: 'equity_news', opens: 14, visibleMs: 2_700_000, lastAt: at('2026-12-27T21:30:00Z') },
        { screen: 'timeline', opens: 9, visibleMs: 2_080_000, lastAt: at('2026-12-27T20:44:00Z') },
        { screen: 'sector_map', opens: 6, visibleMs: 880_000, lastAt: at('2026-12-27T19:12:00Z') },
        { screen: 'heatmap', opens: 3, visibleMs: 500_000, lastAt: at('2026-12-26T15:00:00Z') },
      ],
    },
  ],
}
