/**
 * Single news tab handoff (feature flag VITE_SINGLE_TAB_HANDOFF, exact value "true").
 *
 * TraFix opens every news link as a new browser tab. With the flag on:
 *  - The first tab takes the Web Lock `jcnews-viewer-main` and holds it while it lives: it is the MAIN tab.
 *  - A later tab (NEW tab) that is signed in as the same person sends {type:'ticker', ticker, nonce} on the
 *    BroadcastChannel `jcnews-viewer`, waits up to 250 ms for an ack with that nonce, then calls window.close().
 *    If it is still open 400 ms later, the caller shows "Opened in your existing JCNews tab".
 *  - No ack: the MAIN tab is gone or not ready, so the NEW tab continues as a normal tab.
 *
 * Browser rule this depends on: a tab launched from outside the browser may call window.close() only while
 * history.length === 1. So this path only ever uses history.replaceState; never pushState, location.assign,
 * location.href or hash changes. The token is never sent over the channel (ticker and nonce only).
 *
 * Framework-free and dependency-injected so it can be unit-tested under node.
 */
import { isKnownView, knownViewInSearch, normalizeViewParam } from './urlView'
import { hasFreshSession, isSamePerson, isSamePersonWithFreshSession, parseUrl, readStored, type AccessController, type StorageLike } from '../access/accessSession'

export const LOCK_NAME = 'jcnews-viewer-main'
export const CHANNEL_NAME = 'jcnews-viewer'
export const ACK_TIMEOUT_MS = 250
export const CLOSE_CHECK_MS = 400
/** sessionStorage (per tab): set by "Use this tab instead" so the reloaded tab stays a normal tab. */
export const STANDALONE_KEY = 'jcnews.viewer.standalone'

/** Only the exact string "true" turns the feature on. */
export function isHandoffEnabled(flag: string | undefined): boolean {
  return flag === 'true'
}

// ---------------------------------------------------------------- messages

export interface TickerMessage { type: 'ticker'; ticker: string; nonce: string; view?: string }
export interface AckMessage { type: 'ack'; nonce: string }

const TICKER_RE = /^[A-Za-z0-9][A-Za-z0-9./-]{0,19}( [A-Za-z]{1,8})?$/
const NONCE_RE = /^[A-Za-z0-9-]{8,64}$/

/** "AAPL US", "7203 JP", "BRK/B US", "RDS.A US". Returns the trimmed ticker or null if malformed. */
export function normalizeTicker(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim().replace(/\s+/g, ' ')
  return TICKER_RE.test(t) ? t : null
}

function isValidNonce(n: unknown): n is string {
  return typeof n === 'string' && NONCE_RE.test(n)
}

export function randomNonce(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

// ---------------------------------------------------------------- injected browser surface

export interface ChannelLike {
  postMessage(msg: unknown): void
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void
  removeEventListener(type: 'message', fn: (e: { data: unknown }) => void): void
  close(): void
}

export interface LocksLike {
  request(name: string, opts: { ifAvailable: true }, cb: (lock: unknown) => Promise<unknown> | unknown): Promise<unknown>
}

export interface HandoffDeps {
  search: string
  /** localStorage (shared by all tabs). */
  storage: StorageLike
  /** sessionStorage (this tab only); null if unavailable. */
  tabStorage: StorageLike | null
  now: () => number
  /** Undefined when the browser has no Web Locks: the feature then stays off. */
  locks: LocksLike | undefined
  /** Undefined when the browser has no BroadcastChannel: the feature then stays off. */
  openChannel: (() => ChannelLike) | undefined
  /** Creates an AccessController and runs today's bootstrap (strips the token, exchanges if needed). */
  bootstrapAccess: () => Promise<AccessController>
  closeWindow: () => void
  /** history.replaceState only. */
  replaceUrl: (search: string) => void
  setTitle: (title: string) => void
  /** Live location.search (MAIN tab rewrites it per ticker). Defaults to `search`. */
  currentSearch?: () => string
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (h: unknown) => void
  nonce?: () => string
  timing?: { ackMs?: number; closeCheckMs?: number; flashMs?: number }
}

export type StartResult =
  /** Flag off or browser APIs missing: render exactly as today. */
  | { kind: 'disabled' }
  /** This tab holds the lock; render as today and handle incoming tickers. */
  | { kind: 'main' }
  /** NEW tab acting as a normal tab. `controller` is set when access was already bootstrapped here. */
  | { kind: 'continue'; reason: NewTabReason | 'no-ack' | 'access-not-fresh'; controller?: AccessController }
  /** window.close() was called but the tab is still open: show the "Opened in your existing tab" screen. */
  | { kind: 'handed-off'; ticker: string }

export type NewTabReason = 'standalone' | 'no-ticker' | 'no-session' | 'different-person'

// ---------------------------------------------------------------- NEW tab decision (pure)

export type NewTabPlan =
  | { kind: 'normal'; reason: NewTabReason }
  /** Same person, fresh session: no exchange, hand off. */
  | { kind: 'handoff'; ticker: string; exchange: false }
  /** Same person, stale/missing session, link present: exchange here first (as today), then hand off. */
  | { kind: 'handoff'; ticker: string; exchange: true }

export function planNewTab(search: string, stored: ReturnType<typeof readStored>, nowMs: number): NewTabPlan {
  const url = parseUrl(search)
  const ticker = normalizeTicker(url.ticker)
  if (!ticker) return { kind: 'normal', reason: 'no-ticker' }
  if (url.token) {
    // Nothing stored: no signed-in MAIN tab can exist on this browser. Today's sign-in.
    if (!stored) return { kind: 'normal', reason: 'no-session' }
    if (isSamePersonWithFreshSession(url.token, stored, nowMs)) return { kind: 'handoff', ticker, exchange: false }
    if (isSamePerson(url.token, stored)) return { kind: 'handoff', ticker, exchange: true }
    return { kind: 'normal', reason: 'different-person' }
  }
  // No token (plain ?ticker= link): the tab would use the shared stored session, i.e. the same person.
  if (stored && hasFreshSession(stored, nowMs)) return { kind: 'handoff', ticker, exchange: false }
  return { kind: 'normal', reason: 'no-session' }
}

/** After bootstrap: signed in, and the session in shared storage is this one and fresh (MAIN tab can adopt it). */
export function accessReadyForHandoff(controller: AccessController, storage: StorageLike, nowMs: number): boolean {
  const s = controller.getState()
  if (s.kind !== 'ready') return false
  const stored = readStored(storage)
  return !!stored && stored.session === s.session && hasFreshSession(stored, nowMs)
}

// ---------------------------------------------------------------- start

let mainReceiver: MainTabReceiver | null = null
/** App's handler: the ticker, plus the known view name the NEW tab asked for (undefined = Equity News). */
export type TickerHandler = (ticker: string, view?: string) => void

let pendingHandler: TickerHandler | null = null

/**
 * Called by App (MAIN tab) with the same function its Search button uses. Until a handler is registered
 * (e.g. still on the sign-in screen) tickers are not acked, so NEW tabs stay open as normal tabs.
 * No-op when the feature is off.
 */
export function registerTickerHandler(fn: TickerHandler): () => void {
  pendingHandler = fn
  mainReceiver?.setHandler(fn)
  return () => {
    if (pendingHandler === fn) pendingHandler = null
    mainReceiver?.clearHandler(fn)
  }
}

export async function startHandoff(flag: string | undefined, deps: HandoffDeps): Promise<StartResult> {
  if (!isHandoffEnabled(flag) || !deps.locks || !deps.openChannel) return { kind: 'disabled' }

  const isMain = await new Promise<boolean>((resolve) => {
    deps.locks!.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return }
      resolve(true)
      return new Promise<never>(() => {}) // hold the lock for the life of the tab
    }).catch(() => resolve(false))
  })

  if (isMain) {
    mainReceiver = new MainTabReceiver(deps.openChannel(), deps)
    if (pendingHandler) mainReceiver.setHandler(pendingHandler)
    return { kind: 'main' }
  }
  return runNewTab(deps)
}

export async function runNewTab(deps: HandoffDeps): Promise<StartResult> {
  if (deps.tabStorage?.getItem(STANDALONE_KEY) === '1') return { kind: 'continue', reason: 'standalone' }

  const plan = planNewTab(deps.search, readStored(deps.storage), deps.now())
  if (plan.kind === 'normal') return { kind: 'continue', reason: plan.reason }

  // Today's bootstrap: strips ?token= with replaceState, adopts the stored session or exchanges the link
  // and writes the new session to localStorage (the MAIN tab adopts it through its storage listener).
  const controller = await deps.bootstrapAccess()
  if (!accessReadyForHandoff(controller, deps.storage, deps.now())) {
    // Exchange failed / link invalid / silently kept an old session: no close, show today's screens.
    return { kind: 'continue', reason: 'access-not-fresh', controller }
  }

  const acked = await sendTicker(deps, plan.ticker, knownViewInSearch(deps.search))
  if (!acked) return { kind: 'continue', reason: 'no-ack', controller }

  controller.dispose() // this tab is going away: no background refresh/rotation from it
  deps.closeWindow()
  // Still here? The browser refused to close (history.length > 1, or not script-closable).
  await delay(deps, deps.timing?.closeCheckMs ?? CLOSE_CHECK_MS)
  return { kind: 'handed-off', ticker: plan.ticker }
}

function delay(deps: HandoffDeps, ms: number) {
  return new Promise<void>((r) => { deps.setTimer(r, ms) })
}

function sendTicker(deps: HandoffDeps, ticker: string, view?: string): Promise<boolean> {
  const ch = deps.openChannel!()
  const nonce = (deps.nonce ?? randomNonce)()
  return new Promise<boolean>((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      deps.clearTimer(timer)
      ch.removeEventListener('message', onMsg)
      ch.close()
      resolve(ok)
    }
    const onMsg = (e: { data: unknown }) => {
      const d = e.data as Partial<AckMessage> | null
      if (d && d.type === 'ack' && d.nonce === nonce) finish(true)
    }
    ch.addEventListener('message', onMsg)
    const timer = deps.setTimer(() => finish(false), deps.timing?.ackMs ?? ACK_TIMEOUT_MS)
    const msg: TickerMessage = { type: 'ticker', ticker, nonce, ...(view ? { view } : {}) } // never the token
    ch.postMessage(msg)
  })
}

// ---------------------------------------------------------------- MAIN tab

const MAX_SEEN_NONCES = 200
const FLASH_TOGGLES = 6

export class MainTabReceiver {
  private handler: TickerHandler | null = null
  private seen: string[] = []
  private flashTimer: unknown = null

  constructor(private ch: ChannelLike, private deps: Pick<HandoffDeps, 'replaceUrl' | 'setTitle' | 'setTimer' | 'clearTimer' | 'search' | 'currentSearch' | 'timing'>) {
    ch.addEventListener('message', this.onMessage)
  }

  setHandler(fn: TickerHandler) { this.handler = fn }
  clearHandler(fn: (ticker: string) => void) { if (this.handler === fn) this.handler = null }
  dispose() { this.ch.removeEventListener('message', this.onMessage); this.ch.close(); this.stopFlash() }

  private onMessage = (e: { data: unknown }) => {
    const d = e.data as Partial<TickerMessage> | null
    if (!d || d.type !== 'ticker' || !isValidNonce(d.nonce)) return
    const ticker = normalizeTicker(d.ticker)
    if (!ticker) return
    if (!this.handler) return // not signed in / App not mounted yet: no ack, NEW tab stays open
    if (this.seen.includes(d.nonce)) return
    this.seen.push(d.nonce)
    if (this.seen.length > MAX_SEEN_NONCES) this.seen.shift()

    // Unknown or malformed view names are ignored: the message then opens Equity News, like a link without ?view=.
    const view = isKnownView(d.view) ? normalizeViewParam(d.view) : undefined
    this.handler(ticker, view) // same path as the Search button, then the requested view
    const ack: AckMessage = { type: 'ack', nonce: d.nonce }
    this.ch.postMessage(ack)
    this.deps.replaceUrl(tickerSearch(this.deps.currentSearch?.() ?? this.deps.search, ticker, view ?? null))
    this.flash(ticker)
  }

  private stopFlash() {
    if (this.flashTimer !== null) this.deps.clearTimer(this.flashTimer)
    this.flashTimer = null
  }

  /** "● AAPL US – new" a few times, ending on App's normal "JC News - AAPL". */
  private flash(ticker: string) {
    this.stopFlash()
    const normal = `JC News - ${ticker.split(' ')[0]}`
    const alert = `● ${ticker} – new`
    const step = this.deps.timing?.flashMs ?? 600
    let i = 0
    const tick = () => {
      if (i >= FLASH_TOGGLES) { this.deps.setTitle(normal); this.flashTimer = null; return }
      this.deps.setTitle(i % 2 === 0 ? alert : normal)
      i++
      this.flashTimer = this.deps.setTimer(tick, step)
    }
    // Small delay so App's own title effect for the new ticker runs first and doesn't hide the first flash.
    this.flashTimer = this.deps.setTimer(tick, 100)
  }
}

/**
 * Current query with ticker set and token/email removed: "?ticker=AAPL+US".
 * view: a view name sets &view=; null removes any old view (a link without ?view= opens Equity News); undefined leaves it.
 */
export function tickerSearch(currentSearch: string, ticker: string, view?: string | null): string {
  const p = new URLSearchParams(parseUrl(currentSearch).cleanedSearch)
  p.set('ticker', ticker)
  if (view === null) p.delete('view')
  else if (view) p.set('view', view)
  return '?' + p.toString()
}

/** Test hook. */
export function _resetHandoffForTests() {
  mainReceiver?.dispose()
  mainReceiver = null
  pendingHandler = null
}
