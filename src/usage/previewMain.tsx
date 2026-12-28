import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import UsageDashboard, { type UsageDashboardData } from './UsageDashboard'
import { SAMPLE_USAGE_DASHBOARD } from './sampleData'
import '../index.css'
import './usage.css'

function Preview() {
  const [from, setFrom] = useState(SAMPLE_USAGE_DASHBOARD.from)
  const [to, setTo] = useState(SAMPLE_USAGE_DASHBOARD.to)
  const data: UsageDashboardData = { ...SAMPLE_USAGE_DASHBOARD, from, to }
  return (
    <div className="usage-preview-shell">
      <UsageDashboard
        data={data}
        loading={false}
        error={null}
        sample
        from={from}
        to={to}
        onRange={(f, t) => { setFrom(f); setTo(t) }}
        onRefresh={() => {}}
      />
    </div>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Preview />
  </React.StrictMode>,
)
