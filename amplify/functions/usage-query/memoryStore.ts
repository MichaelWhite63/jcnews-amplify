import type { UsageStore, UsageWrite, UserDayRow, ScreenStat } from './store'
import { etDate } from './dates'
import type { UsageScreen } from './screens'

interface DayUser {
  personId: number
  email: string
  date: string
  lastAt: number
  screens: Map<UsageScreen, ScreenStat>
}

/** In-memory store for unit tests. */
export class MemoryUsageStore implements UsageStore {
  events = new Set<string>()
  days = new Map<string, Map<number, DayUser>>()

  async record(write: UsageWrite): Promise<boolean> {
    if (this.events.has(write.eventId)) return false
    this.events.add(write.eventId)
    const date = etDate(write.atMs)
    let day = this.days.get(date)
    if (!day) { day = new Map(); this.days.set(date, day) }
    let user = day.get(write.personId)
    if (!user) {
      user = { personId: write.personId, email: write.email, date, lastAt: write.atMs, screens: new Map() }
      day.set(write.personId, user)
    }
    user.email = write.email
    user.lastAt = Math.max(user.lastAt, write.atMs)
    let stat = user.screens.get(write.screen)
    if (!stat) {
      stat = { screen: write.screen, opens: 0, visibleMs: 0, lastAt: write.atMs }
      user.screens.set(write.screen, stat)
    }
    if (write.kind === 'open') stat.opens += 1
    if (write.kind === 'time') stat.visibleMs += write.visibleMs
    stat.lastAt = Math.max(stat.lastAt, write.atMs)
    return true
  }

  async listDay(date: string): Promise<UserDayRow[]> {
    const day = this.days.get(date)
    if (!day) return []
    return [...day.values()].map(u => ({
      personId: u.personId,
      email: u.email,
      date: u.date,
      lastAt: u.lastAt,
      screens: [...u.screens.values()],
    }))
  }
}
