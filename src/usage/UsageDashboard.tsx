import { useMemo, useState } from 'react'
import { MAIN_USAGE_SCREENS, usageScreenLabel } from './screens'
import { defaultRange, formatDuration, formatEtDateTime } from './format'
import './usage.css'

export interface UsageScreenStat {
  screen: string
  opens: number
  visibleMs: number
  lastAt?: number | null
}

export interface UsageUserRow {
  personId: number
  email: string
  lastAt: number
  opens: number
  visibleMs: number
  screens: UsageScreenStat[]
}

export interface UsageScreenTotal {
  screen: string
  opens: number
  visibleMs: number
  users: number
}

export interface UsageDashboardData {
  from: string
  to: string
  generatedAt: number
  users: UsageUserRow[]
  screens: UsageScreenTotal[]
}

interface Props {
  data: UsageDashboardData | null
  loading: boolean
  error: string | null
  sample?: boolean
  from: string
  to: string
  onRange: (from: string, to: string) => void
  onRefresh: () => void
}

export default function UsageDashboard({ data, loading, error, sample, from, to, onRange, onRefresh }: Props) {
  const [openUser, setOpenUser] = useState<number | null>(null)
  const totals = useMemo(() => {
    const byScreen = new Map((data?.screens ?? []).map(s => [s.screen, s]))
    const main = MAIN_USAGE_SCREENS.map(screen => byScreen.get(screen) ?? { screen, opens: 0, visibleMs: 0, users: 0 })
    const extra = (data?.screens ?? []).filter(s => !(MAIN_USAGE_SCREENS as readonly string[]).includes(s.screen))
    return [...main, ...extra]
  }, [data])

  return (
    <div className="usage-page">
      {sample && (
        <div className="usage-sample-banner" role="status">
          Sample data — not live usage. This preview does not call AWS.
        </div>
      )}
      <div className="usage-head">
        <div>
          <h2>Usage</h2>
          <p className="usage-sub">Who is using the app, which screens they open, and how long those screens stay visible. Times are America/New_York.</p>
        </div>
        <form
          className="usage-filters"
          onSubmit={e => { e.preventDefault(); onRefresh() }}
        >
          <label>
            From
            <input type="date" value={from} onChange={e => onRange(e.target.value, to)} />
          </label>
          <label>
            To
            <input type="date" value={to} onChange={e => onRange(from, e.target.value)} />
          </label>
          <button type="submit" disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        </form>
      </div>

      {error && <p className="usage-error">{error}</p>}
      {!error && loading && !data && <p className="usage-empty">Loading usage…</p>}
      {!error && !loading && data && data.users.length === 0 && (
        <p className="usage-empty">No usage recorded in this date range.</p>
      )}

      {data && (
        <>
          <section>
            <h3>Totals per screen</h3>
            <table className="usage-table">
              <thead>
                <tr>
                  <th>Screen</th>
                  <th>Users</th>
                  <th>Opens</th>
                  <th>Visible time</th>
                </tr>
              </thead>
              <tbody>
                {totals.map(s => (
                  <tr key={s.screen}>
                    <td>{usageScreenLabel(s.screen)}</td>
                    <td>{s.users}</td>
                    <td>{s.opens}</td>
                    <td>{formatDuration(s.visibleMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section>
            <h3>Users</h3>
            <table className="usage-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Last activity</th>
                  <th>Screens</th>
                  <th>Opens</th>
                  <th>Visible time</th>
                </tr>
              </thead>
              <tbody>
                {data.users.map(u => (
                  <UsageUserBlock
                    key={u.personId}
                    user={u}
                    open={openUser === u.personId}
                    onToggle={() => setOpenUser(openUser === u.personId ? null : u.personId)}
                  />
                ))}
              </tbody>
            </table>
          </section>
          <p className="usage-generated">Updated {formatEtDateTime(data.generatedAt)}</p>
        </>
      )}
    </div>
  )
}

function UsageUserBlock({ user, open, onToggle }: { user: UsageUserRow; open: boolean; onToggle: () => void }) {
  const screens = user.screens.map(s => usageScreenLabel(s.screen)).join(', ')
  return (
    <>
      <tr className="usage-user-row" onClick={onToggle}>
        <td>
          <button type="button" className="usage-user-toggle" onClick={onToggle}>
            {open ? '▾' : '▸'} {user.email}
          </button>
        </td>
        <td>{formatEtDateTime(user.lastAt)}</td>
        <td>{screens || '—'}</td>
        <td>{user.opens}</td>
        <td>{formatDuration(user.visibleMs)}</td>
      </tr>
      {open && (
        <tr className="usage-user-detail">
          <td colSpan={5}>
            <table className="usage-table usage-table--nested">
              <thead>
                <tr>
                  <th>Screen</th>
                  <th>Opens</th>
                  <th>Visible time</th>
                  <th>Last used</th>
                </tr>
              </thead>
              <tbody>
                {user.screens.map(s => (
                  <tr key={s.screen}>
                    <td>{usageScreenLabel(s.screen)}</td>
                    <td>{s.opens}</td>
                    <td>{formatDuration(s.visibleMs)}</td>
                    <td>{formatEtDateTime(s.lastAt ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  )
}

export function initialUsageRange() {
  return defaultRange()
}
