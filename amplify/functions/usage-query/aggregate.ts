import { daysInclusive, MAX_USERS } from './dates'
import { USAGE_SCREENS, type UsageScreen } from './screens'
import type { DashboardScreenTotal, DashboardUser, ScreenStat, UsageDashboard, UsageStore, UserDayRow } from './store'

function emptyScreens(): Map<UsageScreen, ScreenStat> {
  return new Map()
}

function addStat(map: Map<UsageScreen, ScreenStat>, s: ScreenStat) {
  const cur = map.get(s.screen)
  if (!cur) {
    map.set(s.screen, { ...s })
    return
  }
  cur.opens += s.opens
  cur.visibleMs += s.visibleMs
  cur.lastAt = Math.max(cur.lastAt, s.lastAt)
}

export async function buildDashboard(store: UsageStore, from: string, to: string, nowMs: number): Promise<UsageDashboard> {
  const users = new Map<number, { personId: number; email: string; lastAt: number; screens: Map<UsageScreen, ScreenStat> }>()
  for (const date of daysInclusive(from, to)) {
    const rows: UserDayRow[] = await store.listDay(date)
    for (const row of rows) {
      let u = users.get(row.personId)
      if (!u) {
        if (users.size >= MAX_USERS) continue
        u = { personId: row.personId, email: row.email, lastAt: row.lastAt, screens: emptyScreens() }
        users.set(row.personId, u)
      }
      u.email = row.email
      u.lastAt = Math.max(u.lastAt, row.lastAt)
      for (const s of row.screens) addStat(u.screens, s)
    }
  }

  const dashUsers: DashboardUser[] = [...users.values()]
    .map(u => {
      const screens = [...u.screens.values()].sort((a, b) => b.visibleMs - a.visibleMs || b.opens - a.opens)
      return {
        personId: u.personId,
        email: u.email,
        lastAt: u.lastAt,
        opens: screens.reduce((n, s) => n + s.opens, 0),
        visibleMs: screens.reduce((n, s) => n + s.visibleMs, 0),
        screens,
      }
    })
    .sort((a, b) => b.lastAt - a.lastAt)

  const screenUsers = new Map<UsageScreen, Set<number>>()
  const screenTotals = new Map<UsageScreen, DashboardScreenTotal>()
  for (const screen of USAGE_SCREENS) {
    screenTotals.set(screen, { screen, opens: 0, visibleMs: 0, users: 0 })
    screenUsers.set(screen, new Set())
  }
  for (const u of dashUsers) {
    for (const s of u.screens) {
      const t = screenTotals.get(s.screen)!
      t.opens += s.opens
      t.visibleMs += s.visibleMs
      screenUsers.get(s.screen)!.add(u.personId)
    }
  }
  const screens = USAGE_SCREENS.map(screen => {
    const t = screenTotals.get(screen)!
    return { ...t, users: screenUsers.get(screen)!.size }
  }).filter(t => t.opens || t.visibleMs || t.users)

  return { from, to, generatedAt: nowMs, users: dashUsers, screens }
}
