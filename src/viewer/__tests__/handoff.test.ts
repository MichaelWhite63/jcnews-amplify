import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { AccessController, STORAGE_KEY, type ExchangeResponse, type StoredAccess } from '../../access/accessSession'
import {
  CHANNEL_NAME, LOCK_NAME, MainTabReceiver, STANDALONE_KEY, _resetHandoffForTests, isHandoffEnabled, normalizeTicker,
  planNewTab, registerTickerHandler, startHandoff, tickerSearch, type ChannelLike, type HandoffDeps, type LocksLike,
} from '../handoff'
import { applyTickerSearch } from '../tickerSearch'

// ------------------------------------------------------------ fakes

class MemStorage {
  m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, v) }
  removeItem(k: string) { this.m.delete(k) }
}

/** In-memory BroadcastChannel: delivers asynchronously to every other open channel on the bus. */
class Bus {
  chans = new Set<FakeChannel>()
  posted: unknown[] = []
  open(): ChannelLike { return new FakeChannel(this) }
}
class FakeChannel implements ChannelLike {
  private ls = new Set<(e: { data: unknown }) => void>()
  constructor(private bus: Bus) { bus.chans.add(this) }
  postMessage(msg: unknown) {
    this.bus.posted.push(msg)
    for (const c of this.bus.chans) {
      if (c === this) continue
      const data = structuredClone(msg)
      setTimeout(() => c.ls.forEach((l) => l({ data })), 1)
    }
  }
  addEventListener(_t: 'message', fn: (e: { data: unknown }) => void) { this.ls.add(fn) }
  removeEventListener(_t: 'message', fn: (e: { data: unknown }) => void) { this.ls.delete(fn) }
  close() { this.bus.chans.delete(this); this.ls.clear() }
}

/** Web Locks with ifAvailable: the first requester holds the lock until its callback's promise settles. */
class FakeLocks implements LocksLike {
  held = new Set<string>()
  requests: string[] = []
  request(name: string, _o: { ifAvailable: true }, cb: (lock: unknown) => unknown) {
    this.requests.push(name)
    if (this.held.has(name)) return Promise.resolve(cb(null))
    this.held.add(name)
    return Promise.resolve(cb({ name })).finally(() => this.held.delete(name))
  }
}

const NOW = 1_900_000_000_000
const nowSec = Math.floor(NOW / 1000)
const tok = (personId: number, day = '20300320') =>
  `${Buffer.from(`v1.k1.${personId}.${day}`).toString('base64url')}.${'s'.repeat(43)}`

function stored(personId: number, sessionLeftSec: number, session = 'sess-old'): StoredAccess {
  return {
    linkToken: tok(personId, '20300301'), linkTokenExp: nowSec + 60 * 86400,
    session, sessionExp: nowSec + sessionLeftSec,
    email: `p${personId}@example.com`, allowedSources: ['Unlicensed'], department: 'equity',
  }
}

const okExchange = (personId: number): ExchangeResponse => ({
  status: 'ok', session: 'sess-new', sessionExpiresAt: nowSec + 36000, email: `p${personId}@example.com`,
  allowedSources: ['Unlicensed'], department: 'equity', linkToken: null, linkTokenExpiresAt: nowSec + 60 * 86400,
})

interface Tab {
  deps: HandoffDeps
  events: string[]
  exchanges: string[]
  closed: () => number
}

function makeTab(opts: {
  search: string; storage: MemStorage; bus: Bus; locks?: FakeLocks; tabStorage?: MemStorage
  exchange?: (t: string) => Promise<ExchangeResponse>
}): Tab {
  const events: string[] = []
  const exchanges: string[] = []
  let closed = 0
  let search = opts.search
  const deps: HandoffDeps = {
    search: opts.search,
    currentSearch: () => search,
    storage: opts.storage,
    tabStorage: opts.tabStorage ?? new MemStorage(),
    now: () => NOW,
    locks: opts.locks,
    openChannel: () => opts.bus.open(),
    bootstrapAccess: async () => {
      events.push('bootstrap')
      const c = new AccessController({
        storage: opts.storage,
        now: () => NOW,
        replaceUrl: (s) => { search = s; events.push(`replace:${s}`) },
        exchange: async (t) => { exchanges.push(t); return (opts.exchange ?? (async () => ({ status: 'invalid' } as const)))(t) },
        setTimer: () => 0, clearTimer: () => {},
      })
      await c.bootstrap(opts.search)
      return c
    },
    closeWindow: () => { closed++; events.push('close') },
    replaceUrl: (s) => { search = s; events.push(`replace:${s}`) },
    setTitle: (t) => events.push(`title:${t}`),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    timing: { ackMs: 40, closeCheckMs: 5, flashMs: 1 },
  }
  return { deps, events, exchanges, closed: () => closed }
}

/** A MAIN tab holding the lock with a registered Search handler. */
async function startMain(bus: Bus, locks: FakeLocks, storage: MemStorage) {
  const searched: string[] = []
  const main = makeTab({ search: '?ticker=MSFT+US', storage, bus, locks })
  const r = await startHandoff('true', main.deps)
  assert.equal(r.kind, 'main')
  registerTickerHandler((t) => searched.push(t))
  return { main, searched }
}

afterEach(() => _resetHandoffForTests())

const SEARCH = (personId: number) => `?ticker=AAPL+US&token=${tok(personId)}`

// ------------------------------------------------------------ flag

test('flag: only the exact string "true" turns it on', () => {
  assert.equal(isHandoffEnabled('true'), true)
  for (const v of [undefined, '', 'false', 'TRUE', 'True', '1', 'yes', ' true']) assert.equal(isHandoffEnabled(v), false, String(v))
})

test('flag off: no lock, no channel, no bootstrap, no close (behaves as today)', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  for (const flag of [undefined, 'false', '1']) {
    const t = makeTab({ search: SEARCH(42), storage, bus, locks })
    const r = await startHandoff(flag, t.deps)
    assert.deepEqual(r, { kind: 'disabled' })
    assert.deepEqual(t.events, [])
  }
  assert.equal(locks.requests.length, 0)
  assert.equal(bus.posted.length, 0)
})

test('missing navigator.locks or BroadcastChannel: disabled (behaves as today)', async () => {
  const bus = new Bus(); const storage = new MemStorage()
  const noLocks = makeTab({ search: SEARCH(42), storage, bus })
  assert.deepEqual(await startHandoff('true', noLocks.deps), { kind: 'disabled' })
  const noChannel = makeTab({ search: SEARCH(42), storage, bus, locks: new FakeLocks() })
  noChannel.deps.openChannel = undefined
  assert.deepEqual(await startHandoff('true', noChannel.deps), { kind: 'disabled' })
})

// ------------------------------------------------------------ lock

test('several tabs at once: exactly one MAIN; after it closes the next tab to load becomes MAIN', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  // No stored session -> NEW tabs continue as normal tabs immediately (no ack wait).
  const tabs = Array.from({ length: 5 }, () => makeTab({ search: '?ticker=AAPL+US', storage, bus, locks }))
  const results = await Promise.all(tabs.map((t) => startHandoff('true', t.deps)))
  assert.equal(results.filter((r) => r.kind === 'main').length, 1)
  assert.equal(results.filter((r) => r.kind === 'continue').length, 4)
  assert.ok(locks.requests.every((n) => n === LOCK_NAME))

  // MAIN tab goes away -> lock released.
  _resetHandoffForTests()
  locks.held.delete(LOCK_NAME)
  const next = makeTab({ search: '?ticker=AAPL+US', storage, bus, locks })
  assert.equal((await startHandoff('true', next.deps)).kind, 'main')
})

// ------------------------------------------------------------ token rules (NEW tab)

test('same person, fresh session: no exchange, token stripped, ticker handed off (no token on the channel), close', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  const { searched } = await startMain(bus, locks, storage)

  const t = makeTab({ search: SEARCH(42), storage, bus, locks })
  const r = await startHandoff('true', t.deps)
  assert.deepEqual(r, { kind: 'handed-off', ticker: 'AAPL US' })
  assert.deepEqual(t.exchanges, [])
  assert.deepEqual(t.events, ['bootstrap', 'replace:?ticker=AAPL+US', 'close'])
  assert.deepEqual(searched, ['AAPL US'])
  const sent = bus.posted.find((m) => (m as { type: string }).type === 'ticker') as Record<string, unknown>
  assert.deepEqual(Object.keys(sent).sort(), ['nonce', 'ticker', 'type'])
  assert.ok(!JSON.stringify(bus.posted).includes(tok(42)))
})

test('same person, stale session: exchanges in the NEW tab first, writes the session, then hands off and closes', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 200))) // <= 300 s left
  const { searched } = await startMain(bus, locks, storage)

  const t = makeTab({ search: SEARCH(42), storage, bus, locks, exchange: async () => okExchange(42) })
  const r = await startHandoff('true', t.deps)
  assert.equal(r.kind, 'handed-off')
  assert.deepEqual(t.exchanges, [tok(42)])
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)!).session, 'sess-new') // MAIN adopts via onStorageChanged
  assert.equal(t.closed(), 1)
  assert.deepEqual(searched, ['AAPL US'])
})

test('different person: no handoff, no close, no pre-bootstrap (today\'s sign-in runs in AccessProvider)', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  const { searched } = await startMain(bus, locks, storage)

  const t = makeTab({ search: SEARCH(77), storage, bus, locks })
  const r = await startHandoff('true', t.deps)
  assert.deepEqual(r, { kind: 'continue', reason: 'different-person' })
  assert.deepEqual(t.events, [])
  assert.equal(bus.posted.length, 0)
  assert.deepEqual(searched, [])
})

test('no stored session: no handoff, no close, today\'s sign-in', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  await startMain(bus, locks, storage)
  const t = makeTab({ search: SEARCH(42), storage, bus, locks })
  assert.deepEqual(await startHandoff('true', t.deps), { kind: 'continue', reason: 'no-session' })
  assert.equal(t.closed(), 0)
  assert.equal(bus.posted.length, 0)
})

test('no MAIN tab answering: no ack within the timeout, no close, continues with the bootstrapped session', async () => {
  const bus = new Bus(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  const locks = new FakeLocks(); locks.held.add(LOCK_NAME) // a MAIN tab holds the lock but never answers
  const t = makeTab({ search: SEARCH(42), storage, bus, locks })
  const r = await startHandoff('true', t.deps)
  assert.equal(r.kind, 'continue')
  assert.equal(r.kind === 'continue' && r.reason, 'no-ack')
  assert.equal(r.kind === 'continue' && r.controller?.getState().kind, 'ready')
  assert.equal(t.closed(), 0)
})

test('MAIN tab not signed in yet (no Search handler registered): no ack, NEW tab stays open', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  const main = makeTab({ search: '', storage, bus, locks })
  assert.equal((await startHandoff('true', main.deps)).kind, 'main') // nobody calls registerTickerHandler
  const t = makeTab({ search: SEARCH(42), storage, bus, locks })
  const r = await startHandoff('true', t.deps)
  assert.equal(r.kind === 'continue' && r.reason, 'no-ack')
  assert.equal(t.closed(), 0)
})

test('token exchange fails (network): no handoff, no close, today\'s error state', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 10))) // nearly expired: today shows the error screen
  const { searched } = await startMain(bus, locks, storage)
  const t = makeTab({ search: SEARCH(42), storage, bus, locks, exchange: async () => { throw new Error('offline') } })
  const r = await startHandoff('true', t.deps)
  assert.equal(r.kind === 'continue' && r.reason, 'access-not-fresh')
  assert.equal(r.kind === 'continue' && r.controller?.getState().kind, 'error')
  assert.equal(t.closed(), 0)
  assert.equal(bus.posted.length, 0)
  assert.deepEqual(searched, [])
})

test('token exchange fails but the old session still has a few minutes: today silently keeps it; no close', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 200)))
  await startMain(bus, locks, storage)
  const t = makeTab({ search: SEARCH(42), storage, bus, locks, exchange: async () => { throw new Error('500') } })
  const r = await startHandoff('true', t.deps)
  assert.equal(r.kind === 'continue' && r.reason, 'access-not-fresh')
  assert.equal(r.kind === 'continue' && r.controller?.getState().kind, 'ready')
  assert.equal(t.closed(), 0)
})

test('link rejected as invalid: no close', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...stored(42, 200), linkTokenExp: nowSec - 1 }))
  await startMain(bus, locks, storage)
  const t = makeTab({ search: SEARCH(42), storage, bus, locks, exchange: async () => ({ status: 'invalid' }) })
  const r = await startHandoff('true', t.deps)
  assert.equal(r.kind === 'continue' && r.controller?.getState().kind, 'needs-link')
  assert.equal(t.closed(), 0)
})

test('"Use this tab instead" (standalone marker in sessionStorage): stays a normal tab', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  await startMain(bus, locks, storage)
  const tabStorage = new MemStorage(); tabStorage.setItem(STANDALONE_KEY, '1')
  const t = makeTab({ search: '?ticker=AAPL+US', storage, bus, locks, tabStorage })
  assert.deepEqual(await startHandoff('true', t.deps), { kind: 'continue', reason: 'standalone' })
  assert.equal(bus.posted.length, 0)
})

test('planNewTab: malformed or missing ticker -> normal tab', () => {
  const s = stored(42, 3600)
  assert.deepEqual(planNewTab(`?token=${tok(42)}`, s, NOW), { kind: 'normal', reason: 'no-ticker' })
  assert.deepEqual(planNewTab(`?ticker=%3Cscript%3E&token=${tok(42)}`, s, NOW), { kind: 'normal', reason: 'no-ticker' })
  assert.deepEqual(planNewTab('?ticker=AAPL+US', s, NOW), { kind: 'handoff', ticker: 'AAPL US', exchange: false })
  assert.deepEqual(planNewTab('?ticker=AAPL+US', stored(42, 200), NOW), { kind: 'normal', reason: 'no-session' })
})

// ------------------------------------------------------------ MAIN tab

function receiver(bus: Bus) {
  const events: string[] = []
  const searched: string[] = []
  let search = '?ticker=MSFT+US'
  const r = new MainTabReceiver(bus.open(), {
    search, currentSearch: () => search,
    replaceUrl: (s) => { search = s; events.push(`replace:${s}`) },
    setTitle: (t) => events.push(`title:${t}`),
    setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    timing: { flashMs: 1 },
  })
  r.setHandler((t) => searched.push(t))
  const sender = bus.open()
  const acks: string[] = []
  sender.addEventListener('message', (e) => { const d = e.data as { type: string; nonce: string }; if (d.type === 'ack') acks.push(d.nonce) })
  return { r, events, searched, sender, acks }
}
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

test('MAIN: received ticker runs the Search handler, acks, rewrites the URL with replaceState, flashes the title', async () => {
  const bus = new Bus()
  const { r, events, searched, sender, acks } = receiver(bus)
  sender.postMessage({ type: 'ticker', ticker: 'AAPL US', nonce: 'nonce-000001' })
  await tick(200)
  assert.deepEqual(searched, ['AAPL US'])
  assert.deepEqual(acks, ['nonce-000001'])
  assert.deepEqual(events.filter((e) => e.startsWith('replace:')), ['replace:?ticker=AAPL+US'])
  const titles = events.filter((e) => e.startsWith('title:'))
  assert.ok(titles.includes('title:● AAPL US – new'))
  assert.equal(titles.at(-1), 'title:JC News - AAPL')
  r.dispose()
})

test('MAIN: duplicate nonces are ignored', async () => {
  const bus = new Bus()
  const { r, searched, sender, acks } = receiver(bus)
  for (let i = 0; i < 3; i++) sender.postMessage({ type: 'ticker', ticker: 'AAPL US', nonce: 'nonce-dup-01' })
  sender.postMessage({ type: 'ticker', ticker: 'MSFT US', nonce: 'nonce-other1' })
  await tick(50)
  assert.deepEqual(searched, ['AAPL US', 'MSFT US'])
  assert.deepEqual(acks, ['nonce-dup-01', 'nonce-other1'])
  r.dispose()
})

test('MAIN: malformed tickers / messages are ignored and not acked', async () => {
  const bus = new Bus()
  const { r, searched, sender, acks } = receiver(bus)
  for (const m of [
    { type: 'ticker', ticker: '', nonce: 'nonce-bad-01' },
    { type: 'ticker', ticker: '<img src=x>', nonce: 'nonce-bad-02' },
    { type: 'ticker', ticker: 'A'.repeat(60), nonce: 'nonce-bad-03' },
    { type: 'ticker', ticker: 42, nonce: 'nonce-bad-04' },
    { type: 'ticker', ticker: 'AAPL US', nonce: 'x' },
    { type: 'ticker', ticker: 'AAPL US' },
    { type: 'other', ticker: 'AAPL US', nonce: 'nonce-bad-05' },
    null, 'AAPL US',
  ]) sender.postMessage(m)
  await tick(50)
  assert.deepEqual(searched, [])
  assert.deepEqual(acks, [])
  r.dispose()
})

test('received ticker goes through the same function as the Search button', () => {
  const calls: string[] = []
  const deps = {
    processTicker: (raw: string) => { calls.push(`process:${raw}`); return raw.includes(' ') ? raw.trim() : `${raw.trim()} US` },
    setTicker: (t: string) => calls.push(`setTicker:${t}`),
    setSearchTicker: (t: string) => calls.push(`setSearchTicker:${t}`),
    fetchTickerNews: (t: string) => calls.push(`fetch:${t}`),
  }
  // Search button with "AAPL" typed in the box:
  applyTickerSearch('AAPL', deps)
  assert.deepEqual(calls, ['process:AAPL', 'setTicker:AAPL', 'setSearchTicker:AAPL US', 'fetch:AAPL US'])
  calls.length = 0
  // Ticker from the channel:
  applyTickerSearch('7203 JP', deps)
  assert.deepEqual(calls, ['process:7203 JP', 'setTicker:7203', 'setSearchTicker:7203 JP', 'fetch:7203 JP'])
})

test('helpers: normalizeTicker / tickerSearch never keep the token', () => {
  assert.equal(normalizeTicker('  AAPL   US '), 'AAPL US')
  assert.equal(normalizeTicker('BRK/B US'), 'BRK/B US')
  assert.equal(normalizeTicker('RDS.A US'), 'RDS.A US')
  assert.equal(normalizeTicker('AAPL US EXTRA'), null)
  assert.equal(tickerSearch(`?ticker=X&token=${tok(1)}&email=a%40b`, 'AAPL US'), '?ticker=AAPL+US')
  assert.equal(CHANNEL_NAME, 'jcnews-viewer')
})

test('handoff forwards ?view=volume from the NEW tab, and the MAIN tab passes it on and puts &view=volume in the URL', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  const got: [string, string | undefined][] = []
  const main = makeTab({ search: '?ticker=MSFT+US', storage, bus, locks })
  assert.equal((await startHandoff('true', main.deps)).kind, 'main')
  registerTickerHandler((t, v) => got.push([t, v]))

  const t = makeTab({ search: `?ticker=AMZN+US&view=volume&token=${tok(42)}`, storage, bus, locks })
  const r = await startHandoff('true', t.deps)
  assert.deepEqual(r, { kind: 'handed-off', ticker: 'AMZN US' })
  const sent = bus.posted.find((m) => (m as { type: string }).type === 'ticker') as Record<string, unknown>
  assert.equal(sent.view, 'volume')
  assert.deepEqual(Object.keys(sent).sort(), ['nonce', 'ticker', 'type', 'view'])
  assert.ok(!JSON.stringify(bus.posted).includes(tok(42)))
  assert.deepEqual(got, [['AMZN US', 'volume']])
  assert.ok(main.events.includes('replace:?ticker=AMZN+US&view=volume'), main.events.join(' '))
})

test('handoff without ?view= omits view; the MAIN tab gets undefined and drops an old &view= from the URL', async () => {
  const bus = new Bus(); const locks = new FakeLocks(); const storage = new MemStorage()
  storage.setItem(STORAGE_KEY, JSON.stringify(stored(42, 3600)))
  const got: [string, string | undefined][] = []
  const main = makeTab({ search: '?ticker=AMZN+US&view=volume', storage, bus, locks })
  assert.equal((await startHandoff('true', main.deps)).kind, 'main')
  registerTickerHandler((t, v) => got.push([t, v]))

  const t = makeTab({ search: SEARCH(42), storage, bus, locks })
  assert.equal((await startHandoff('true', t.deps)).kind, 'handed-off')
  const sent = bus.posted.find((m) => (m as { type: string }).type === 'ticker') as Record<string, unknown>
  assert.deepEqual(Object.keys(sent).sort(), ['nonce', 'ticker', 'type'])
  assert.deepEqual(got, [['AAPL US', undefined]])
  assert.ok(main.events.includes('replace:?ticker=AAPL+US'), main.events.join(' '))
})

test('MAIN: unknown or malformed view on a message is ignored (treated as no view)', async () => {
  const bus = new Bus()
  const main = makeTab({ search: '?ticker=MSFT+US&view=volume', storage: new MemStorage(), bus })
  const got: [string, string | undefined][] = []
  const r = new MainTabReceiver(bus.open(), main.deps)
  r.setHandler((t, v) => got.push([t, v]))
  const sender = bus.open()
  sender.postMessage({ type: 'ticker', ticker: 'AAPL US', nonce: 'nonce-000101', view: 'bogus' })
  sender.postMessage({ type: 'ticker', ticker: 'NVDA US', nonce: 'nonce-000102', view: { x: 1 } })
  await tick(50)
  assert.deepEqual(got, [['AAPL US', undefined], ['NVDA US', undefined]])
  assert.deepEqual(main.events.filter((e) => e.startsWith('replace:')), ['replace:?ticker=AAPL+US', 'replace:?ticker=NVDA+US'])
  r.dispose()
})

test('tickerSearch: view name sets &view=, null removes it, undefined keeps it', () => {
  assert.equal(tickerSearch('?ticker=X', 'AMZN US', 'volume'), '?ticker=AMZN+US&view=volume')
  assert.equal(tickerSearch('?ticker=X&view=volume', 'AMZN US', null), '?ticker=AMZN+US')
  assert.equal(tickerSearch('?ticker=X&view=volume', 'AMZN US'), '?ticker=AMZN+US&view=volume')
})
