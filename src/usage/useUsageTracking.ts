import { useEffect, useRef } from 'react'
import { usageScreenOf } from './screens'
import { pageUsageTracker, type UsageTracker } from './tracker'
import { appsyncUsageSender } from './send'

const SAMPLE = import.meta.env.DEV && import.meta.env.VITE_USAGE_SAMPLE === '1'

let activeTracker: UsageTracker | null = null

/**
 * Attach the page-level usage tracker to the current NavView. Tracking never throws into React.
 * Sample preview does not send events.
 */
export function useUsageTracking(activeView: string, client: any, authOpts: () => object) {
  const authRef = useRef(authOpts)
  authRef.current = authOpts

  useEffect(() => {
    if (SAMPLE) return
    const screen = usageScreenOf(activeView)
    if (!screen) return
    try {
      if (!activeTracker) {
        activeTracker = pageUsageTracker({
          now: () => Date.now(),
          visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
          send: appsyncUsageSender(client, () => authRef.current()),
        })
      }
      activeTracker.start(screen)
    } catch {
      return
    }
    const tracker = activeTracker
    const onVis = () => { try { tracker.onVisibilityChange() } catch { /* tracking must not break the app */ } }
    const onHide = () => { try { tracker.stop() } catch { /* ignore */ } }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', onHide)
      try { tracker.stop() } catch { /* ignore */ }
    }
    // Start once per App mount; screen changes are handled below. Strict Mode remounts call start() again,
    // which is idempotent and does not emit a second open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  useEffect(() => {
    if (SAMPLE) return
    const screen = usageScreenOf(activeView)
    if (!screen || !activeTracker) return
    try { activeTracker.setScreen(screen) } catch { /* ignore */ }
  }, [activeView])
}
