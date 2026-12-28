import { useEffect, useState } from 'react'
import { fetchUsageAccess } from './send'

const SAMPLE = import.meta.env.DEV && import.meta.env.VITE_USAGE_SAMPLE === '1'

export interface UsageAdminState {
  /** This session is on the server admin allowlist. False until the backend says so. */
  admin: boolean
  /** The access check finished (or sample preview skipped it). */
  ready: boolean
}

/** One quiet check: is this session on the server admin allowlist? Hidden until the backend says yes. */
export function useUsageAdmin(client: any, authOpts: () => object): UsageAdminState {
  const [admin, setAdmin] = useState(SAMPLE)
  const [ready, setReady] = useState(SAMPLE)
  useEffect(() => {
    if (SAMPLE) { setAdmin(true); setReady(true); return }
    let cancelled = false
    fetchUsageAccess(client, authOpts)
      .then(ok => { if (!cancelled) { setAdmin(ok); setReady(true) } })
      .catch(() => { if (!cancelled) { setAdmin(false); setReady(true) } })
    return () => { cancelled = true }
  }, [client])
  return { admin, ready }
}
