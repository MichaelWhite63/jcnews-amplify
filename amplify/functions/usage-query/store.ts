import type { UsageScreen } from './screens'

export type UsageKind = 'open' | 'time'

export interface UsageWrite {
  eventId: string
  personId: number
  email: string
  screen: UsageScreen
  kind: UsageKind
  visibleMs: number
  atMs: number
}

export interface ScreenStat {
  screen: UsageScreen
  opens: number
  visibleMs: number
  lastAt: number
}

export interface UserDayRow {
  personId: number
  email: string
  date: string
  lastAt: number
  screens: ScreenStat[]
}

export interface UsageStore {
  /** Returns false when this eventId was already applied (retry / duplicate). */
  record(write: UsageWrite): Promise<boolean>
  /** Daily rows for one ET calendar date. Bounded by the store implementation. */
  listDay(date: string): Promise<UserDayRow[]>
}

export interface DashboardUser {
  personId: number
  email: string
  lastAt: number
  opens: number
  visibleMs: number
  screens: ScreenStat[]
}

export interface DashboardScreenTotal {
  screen: UsageScreen
  opens: number
  visibleMs: number
  users: number
}

export interface UsageDashboard {
  from: string
  to: string
  generatedAt: number
  users: DashboardUser[]
  screens: DashboardScreenTotal[]
}
