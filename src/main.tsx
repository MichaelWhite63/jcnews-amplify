import './amplifyConfig'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import { AccessProvider, browserEnv } from './access/AccessProvider'
import { AccessController } from './access/accessSession'
import './index.css'
import StoryFontPicker from './StoryFontPicker'
import { isHandoffEnabled, startHandoff, type ChannelLike, type LocksLike } from './viewer/handoff'
import HandedOffScreen from './viewer/HandedOffScreen'
import { titleOwner } from './volume/titleOwner'

const root = ReactDOM.createRoot(document.getElementById('root')!)

function renderApp(access?: { bootstrapped?: AccessController }) {
  root.render(
    <React.StrictMode>
      <AccessProvider {...access}>
        <App />
        {import.meta.env.DEV && new URLSearchParams(window.location.search).has('storyfont') && <StoryFontPicker />}
      </AccessProvider>
    </React.StrictMode>,
  )
}

const SINGLE_TAB_FLAG = import.meta.env.VITE_SINGLE_TAB_HANDOFF

if (!isHandoffEnabled(SINGLE_TAB_FLAG)) {
  renderApp() // flag off: exactly as before
} else {
  // Single news tab handoff: decide MAIN vs NEW tab before AccessProvider bootstraps.
  let tabStorage: Storage | null = null
  try { tabStorage = window.sessionStorage } catch { /* unavailable */ }
  void startHandoff(SINGLE_TAB_FLAG, {
    search: window.location.search,
    currentSearch: () => window.location.search,
    storage: window.localStorage,
    tabStorage,
    now: () => Date.now(),
    locks: typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks as unknown as LocksLike) : undefined,
    openChannel: typeof BroadcastChannel !== 'undefined'
      ? () => new BroadcastChannel('jcnews-viewer') as unknown as ChannelLike
      : undefined,
    bootstrapAccess: async () => {
      const c = new AccessController(browserEnv())
      await c.bootstrap(window.location.search)
      return c
    },
    closeWindow: () => window.close(),
    // replaceState only: any new history entry would stop window.close() from working.
    replaceUrl: (search) => window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`),
    // One title owner (src/volume/titleOwner.ts): the flash ends on the base title, which restores any volume prefix.
    setTitle: (t) => titleOwner.show(t),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (h) => window.clearTimeout(h as number),
  })
    .then((r) => {
      if (r.kind === 'handed-off') root.render(<HandedOffScreen ticker={r.ticker} />)
      else if (r.kind === 'continue') renderApp({ bootstrapped: r.controller })
      else renderApp() // MAIN tab, or browser lacks Web Locks / BroadcastChannel
    })
    .catch((e) => {
      console.error('[handoff] failed, continuing as a normal tab:', e)
      renderApp()
    })
}
