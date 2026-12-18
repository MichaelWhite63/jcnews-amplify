import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { AccessController, STORAGE_KEY, type Env } from './accessSession'
import { exchangeViaAppSync } from './exchangeClient'
import AccessScreens from './AccessScreens'

export interface AccessContextValue {
  email: string
  session: string
  allowedSources: string[]
  department: string
  signOut: () => void
  /** Per-request options for the Amplify data client: { authMode: 'lambda', authToken } */
  authOpts: () => { authMode: 'lambda'; authToken: string } | { authMode: 'iam' }
}

// LOCAL TESTING ONLY: under `vite dev` with VITE_ACCESS_DATA_AUTH=iam, data calls use the legacy
// guest mode (for testing against the local dev-server, whose JWTs the deployed authorizer rejects).
const DEV_DATA_IAM = import.meta.env.DEV && import.meta.env.VITE_ACCESS_DATA_AUTH === 'iam'

// LOCAL REVIEW ONLY: `VITE_ACCESS_DEV_BYPASS=1 npm run dev` skips the link/exchange flow and renders with a fake
// session read through the legacy guest mode. Needs vite dev (import.meta.env.DEV, folded to `false` and
// tree-shaken in production builds) AND a localhost/127.0.0.1 host. No token or secret is involved.
const DEV_BYPASS =
  import.meta.env.DEV &&
  import.meta.env.VITE_ACCESS_DEV_BYPASS === '1' &&
  typeof window !== 'undefined' && // render tests import this module in Node
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
const DEV_BYPASS_VALUE: AccessContextValue | null = DEV_BYPASS
  ? {
      email: import.meta.env.VITE_ACCESS_DEV_BYPASS_EMAIL || 'dev-review@localhost',
      session: 'dev-bypass',
      allowedSources: (import.meta.env.VITE_ACCESS_DEV_BYPASS_SOURCES || 'Unlicensed,DowJones,Dow Jones').split(','),
      department: '',
      signOut: () => {},
      authOpts: () => ({ authMode: 'iam' as const }),
    }
  : null

const AccessContext = createContext<AccessContextValue | null>(null)

/** Components under <AccessProvider> only render once a verified session exists. */
export function useAccess(): AccessContextValue {
  const v = useContext(AccessContext)
  if (!v) throw new Error('useAccess must be used inside a ready <AccessProvider>')
  return v
}

export function browserEnv(): Env {
  return {
    storage: window.localStorage,
    exchange: exchangeViaAppSync,
    now: () => Date.now(),
    // Keep ticker (and any other params); token & legacy email are removed. No new history entry.
    replaceUrl: (search) => window.history.replaceState(null, '', `${window.location.pathname}${search}${window.location.hash}`),
    // Serialise exchanges across tabs so only one rotates the link token at a time.
    withLock: <T,>(fn: () => Promise<T>): Promise<T> =>
      navigator.locks ? (navigator.locks.request('jcnews-access-exchange', fn) as Promise<T>) : fn(),
  }
}

/**
 * `bootstrapped` is only passed when VITE_SINGLE_TAB_HANDOFF is on: an AccessController whose bootstrap()
 * already ran (a NEW tab that ended up staying open). Omitted = create one here and bootstrap it on mount.
 */
export function AccessProvider({ children, bootstrapped }: { children: ReactNode; bootstrapped?: AccessController }) {
  if (DEV_BYPASS_VALUE) return <AccessContext.Provider value={DEV_BYPASS_VALUE}>{children}</AccessContext.Provider>
  const controller = useMemo(() => bootstrapped ?? new AccessController(browserEnv()), [bootstrapped])
  const state = useSyncExternalStore(controller.subscribe.bind(controller), controller.getState)
  // Bootstrap exactly once per controller (StrictMode runs mount effects twice in dev; refs survive that).
  const bootstrappedRef = useRef<AccessController | null>(bootstrapped ?? null)

  useEffect(() => {
    if (bootstrappedRef.current === controller) return
    bootstrappedRef.current = controller
    void controller.bootstrap(window.location.search)
  }, [controller])

  // Kept separate from the bootstrap so the listeners stay attached for the life of the provider.
  // (They used to share an effect keyed on a `started` flag, whose re-run removed them right after mount.)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY || e.key === null) controller.onStorageChanged() }
    const onVisible = () => { if (document.visibilityState === 'visible') void controller.refresh() }
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [controller])

  // Context value is rebuilt only when the session changes (every ~10h), so App re-subscribes then.
  const value = useMemo<AccessContextValue | null>(() => {
    if (state.kind !== 'ready') return null
    return {
      email: state.email,
      session: state.session,
      allowedSources: state.allowedSources,
      department: state.department,
      signOut: () => controller.signOut(),
      authOpts: () => (DEV_DATA_IAM ? { authMode: 'iam' as const } : controller.authOpts()),
    }
  }, [state, controller])

  if (!value) return <AccessScreens controller={controller} state={state} />
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>
}
