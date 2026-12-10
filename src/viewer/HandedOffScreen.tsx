import '../access/access.css'
import { STANDALONE_KEY } from './handoff'

/**
 * Shown in a NEW tab whose ticker was handed to the main tab but which the browser would not close.
 * "Use this tab instead" marks this tab standalone (sessionStorage, this tab only) and reloads it.
 * The token was already stripped from the address bar, so the reload signs in from the stored session
 * (which was checked fresh just before the handoff); the token is never reused. reload() adds no history entry.
 */
export default function HandedOffScreen({ ticker }: { ticker: string }) {
  const useThisTab = () => {
    try { sessionStorage.setItem(STANDALONE_KEY, '1') } catch { /* private mode: reload still works, may hand off again */ }
    window.location.reload()
  }
  return (
    <div className="access-screen">
      <div className="access-card">
        <h1>Opened in your existing JCNews tab — you can close this tab.</h1>
        <p>{ticker} is now showing in your main JC News tab.</p>
        <button type="button" className="access-primary" onClick={useThisTab}>Use this tab instead</button>
      </div>
    </div>
  )
}
