import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { _setStoreForTests, handler } from '../handler'
import { MemoryUsageStore } from '../memoryStore'
import { parseAdminEmails, isUsageAdmin } from '../admin'
import { parseDateRange, etDate } from '../dates'
import { validateUsageEvent } from '../validate'
import { buildDashboard } from '../aggregate'

const session = (email: string, personId = 7) => ({
  resolverContext: { email, allowedSources: '[]', personId: String(personId), department: 'equity' },
})

const record = (identity: unknown, args: unknown) =>
  handler({ typeName: 'Mutation', fieldName: 'recordUsageEvent', identity, arguments: args }) as Promise<any>
const access = (identity: unknown, args: unknown = {}) =>
  handler({ typeName: 'Query', fieldName: 'getUsageAccess', identity, arguments: args }) as Promise<any>
const dashboard = (identity: unknown, args: unknown = {}) =>
  handler({ typeName: 'Query', fieldName: 'getUsageDashboard', identity, arguments: args }) as Promise<any>

afterEach(() => {
  _setStoreForTests(undefined)
  delete process.env.USAGE_ADMIN_EMAILS
})

test('recordUsageEvent stores identity from the verified session and ignores a client email', async () => {
  const store = new MemoryUsageStore()
  _setStoreForTests(store)
  const r = await record(session('trader@example.com', 42), {
    eventId: 'evt-open-01',
    screen: 'equity_news',
    kind: 'open',
    email: 'admin@example.com',
    personId: 1,
  })
  assert.deepEqual(r, { ok: true })
  const day = etDate(Date.now())
  const rows = await store.listDay(day)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].personId, 42)
  assert.equal(rows[0].email, 'trader@example.com')
  assert.equal(rows[0].screens[0].screen, 'equity_news')
  assert.equal(rows[0].screens[0].opens, 1)
})

test('recordUsageEvent refuses guests, identity-pool callers, and missing sessions', async () => {
  _setStoreForTests(new MemoryUsageStore())
  const args = { eventId: 'evt-open-02', screen: 'timeline', kind: 'open' }
  await assert.rejects(record(null, args), /Unauthorized/)
  await assert.rejects(record({ userArn: 'arn:aws:iam::1:user/x' }, args), /Unauthorized/)
  await assert.rejects(record({ ...session('trader@example.com'), cognitoIdentityPoolId: 'pool' }, args), /Unauthorized/)
})

test('duplicate eventId is applied once', async () => {
  const store = new MemoryUsageStore()
  _setStoreForTests(store)
  const args = { eventId: 'evt-dup-0001', screen: 'watchlist', kind: 'open' }
  await record(session('trader@example.com'), args)
  await record(session('trader@example.com'), args)
  const rows = await store.listDay(etDate(Date.now()))
  assert.equal(rows[0].screens[0].opens, 1)
})

test('visible time is added; invalid screens and kinds are rejected', async () => {
  const store = new MemoryUsageStore()
  _setStoreForTests(store)
  await record(session('trader@example.com'), { eventId: 'evt-time-0001', screen: 'volume', kind: 'time', visibleMs: 60_000 })
  const rows = await store.listDay(etDate(Date.now()))
  assert.equal(rows[0].screens[0].visibleMs, 60_000)
  await assert.rejects(record(session('trader@example.com'), { eventId: 'evt-bad-0001', screen: 'article-body', kind: 'open' }), /Invalid/)
  await assert.rejects(record(session('trader@example.com'), { eventId: 'evt-bad-0002', screen: 'volume', kind: 'click' }), /Invalid/)
})

test('admin allowlist: empty denies everyone; listed session email is admin; client email is ignored', async () => {
  _setStoreForTests(new MemoryUsageStore())
  assert.deepEqual(await access(session('admin@example.com')), { admin: false })
  process.env.USAGE_ADMIN_EMAILS = ' Admin@Example.com , other@example.com '
  assert.deepEqual(await access(session('admin@example.com')), { admin: true })
  assert.deepEqual(await access(session('trader@example.com')), { admin: false })
  assert.deepEqual(await access(session('trader@example.com'), { email: 'admin@example.com' }), { admin: false })
  assert.deepEqual(await access(null), { admin: false })
  assert.equal(isUsageAdmin({ identity: session('admin@example.com'), arguments: { email: 'nope@example.com' } }, parseAdminEmails(process.env.USAGE_ADMIN_EMAILS)), true)
  assert.equal(isUsageAdmin({ identity: session('trader@example.com'), arguments: { email: 'admin@example.com' } }, parseAdminEmails(process.env.USAGE_ADMIN_EMAILS)), false)
})

test('dashboard is admin-only and aggregates users and screens', async () => {
  const store = new MemoryUsageStore()
  _setStoreForTests(store)
  process.env.USAGE_ADMIN_EMAILS = 'admin@example.com'
  await record(session('a@example.com', 1), { eventId: 'evt-a-open-01', screen: 'db', kind: 'open' })
  await record(session('a@example.com', 1), { eventId: 'evt-a-time-01', screen: 'equity_news', kind: 'time', visibleMs: 30_000 })
  await record(session('b@example.com', 2), { eventId: 'evt-b-open-01', screen: 'heatmap', kind: 'open' })
  await assert.rejects(dashboard(session('a@example.com')), /Unauthorized/)
  await assert.rejects(dashboard(null), /Unauthorized/)
  const today = etDate(Date.now())
  const dash = await dashboard(session('admin@example.com'), { from: today, to: today })
  assert.equal(dash.users.length, 2)
  assert.equal(dash.users.find((u: any) => u.personId === 1).visibleMs, 30_000)
  const news = dash.screens.find((s: any) => s.screen === 'equity_news')
  assert.equal(news.opens, 1)
  assert.equal(news.users, 1)
  const heat = dash.screens.find((s: any) => s.screen === 'heatmap')
  assert.equal(heat.opens, 1)
})

test('dashboard range is bounded and defaults to a short window', () => {
  const now = Date.parse('2026-12-28T17:00:00Z')
  const def = parseDateRange({}, now)
  assert.ok(!('error' in def))
  if (!('error' in def)) {
    assert.equal(def.to, '2026-12-28')
    assert.equal(def.from, '2026-12-22')
  }
  assert.ok('error' in parseDateRange({ from: '2026-01-01', to: '2026-12-28' }, now))
  assert.ok('error' in parseDateRange({ from: '2026-12-28', to: '2026-12-01' }, now))
  assert.ok('error' in parseDateRange({ from: 'nope', to: '2026-12-28' }, now))
})

test('validateUsageEvent caps visibleMs and accepts NavView names', () => {
  const ok = validateUsageEvent({ eventId: 'abcd1234', screen: 'watchlist_timeline', kind: 'open' })
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.event.screen, 'timeline')
  const capped = validateUsageEvent({ eventId: 'abcd1234', screen: 'volume', kind: 'time', visibleMs: 999_999 })
  assert.equal(capped.ok, true)
  if (capped.ok) assert.equal(capped.event.visibleMs, 120_000)
})

test('buildDashboard sums days and keeps last activity', async () => {
  const store = new MemoryUsageStore()
  await store.record({
    eventId: 'e1-aaaaaa', personId: 1, email: 'a@example.com', screen: 'equity_news', kind: 'open', visibleMs: 0,
    atMs: Date.parse('2026-12-27T15:00:00Z'),
  })
  await store.record({
    eventId: 'e2-bbbbbb', personId: 1, email: 'a@example.com', screen: 'equity_news', kind: 'time', visibleMs: 10_000,
    atMs: Date.parse('2026-12-28T15:00:00Z'),
  })
  const dash = await buildDashboard(store, '2026-12-27', '2026-12-28', Date.parse('2026-12-28T16:00:00Z'))
  assert.equal(dash.users[0].opens, 1)
  assert.equal(dash.users[0].visibleMs, 10_000)
  assert.equal(dash.users[0].lastAt, Date.parse('2026-12-28T15:00:00Z'))
})
