import { useCallback, useEffect, useState } from 'react'
import UsageDashboard, { initialUsageRange, type UsageDashboardData } from './UsageDashboard'
import { SAMPLE_USAGE_DASHBOARD } from './sampleData'
import { fetchUsageDashboard } from './send'

const SAMPLE = import.meta.env.DEV && import.meta.env.VITE_USAGE_SAMPLE === '1'

/** Loads dashboard data only while this screen is mounted (admin opened Usage) or when Refresh is pressed. */
export default function UsageScreen({ client, authOpts }: { client: any; authOpts: () => object }) {
  const initial = SAMPLE ? { from: SAMPLE_USAGE_DASHBOARD.from, to: SAMPLE_USAGE_DASHBOARD.to } : initialUsageRange()
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [data, setData] = useState<UsageDashboardData | null>(SAMPLE ? SAMPLE_USAGE_DASHBOARD : null)
  const [loading, setLoading] = useState(!SAMPLE)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (rangeFrom: string, rangeTo: string) => {
    if (SAMPLE) {
      setData({ ...SAMPLE_USAGE_DASHBOARD, from: rangeFrom, to: rangeTo })
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const next = await fetchUsageDashboard(client, authOpts, { from: rangeFrom, to: rangeTo })
      setData(next as UsageDashboardData)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load usage')
    } finally {
      setLoading(false)
    }
  }, [client, authOpts])

  useEffect(() => { void load(from, to) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <UsageDashboard
      data={data}
      loading={loading}
      error={error}
      sample={SAMPLE}
      from={from}
      to={to}
      onRange={(f, t) => { setFrom(f); setTo(t) }}
      onRefresh={() => { void load(from, to) }}
    />
  )
}
