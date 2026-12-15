/** feedSupervisor: resubscribe after an error, a silent stretch or a sleep; reload only once the stream is back. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  inMarketWindow, superviseFeed, QUIET_MAX_MS, RELOAD_GAP_MS, type SupervisorClock,
} from '../feedSupervisor'
import type { TransportHandlers, VolumeTransport } from '../volumeTransport'
import type { VolumeBatch } from '../../../amplify/functions/volume-ingest/types'

// Tuesday 2026-12-15; ET is UTC-5 in December.
const et = (hhmm: string, day = '2026-12-15') => Date.parse(`${day}T${hhmm}:00-05:00`)
const MIN = 60_000

/** A clock whose timers run only when the test advances time; sleep() moves time without running them. */
function fakeClock(start: number) {
  let t = start
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>()
  const clock: SupervisorClock = {
    now: () => t,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id },
    clearTimeout: (id) => { timers.delete(id as number) },
    setInterval: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn, every: ms }); return id },
    clearInterval: (id) => { timers.delete(id as number) },
  }
  const runDue = (until: number) => {
    for (;;) {
      let next: [number, { at: number; fn: () => void; every?: number }] | null = null
      for (const e of timers) if (e[1].at <= until && (!next || e[1].at < next[1].at)) next = e
      if (!next) return
      const [id, tm] = next
      t = Math.max(t, tm.at)
      if (tm.every) tm.at = t + tm.every
      else timers.delete(id)
      tm.fn()
    }
  }
  return {
    clock,
    now: () => t,
    /** Advance, running timers; `each` runs every `step` ms (the publisher). */
    advance(ms: number, each?: () => void, step = 15_000) {
      const end = t + ms
      while (t < end) {
        const to = Math.min(end, t + step)
        runDue(to)
        t = to
        each?.()
      }
    },
    /** The machine sleeps: time passes, no timer runs; overdue timers run once on wake (like a browser). */
    sleep(ms: number) { t += ms },
  }
}

const batch = (): VolumeBatch => ({ status: { asOf: '2026-12-15T14:45:00Z' } as any, alerts: [] })

/** A transport whose subscriptions can go dead (no delivery) like a socket lost in a sleep. */
function fakeTransport() {
  const subs: { h: TransportHandlers; alive: boolean; open: boolean }[] = []
  const t: VolumeTransport = {
    kind: 'appsync',
    subscribe(h) {
      const s = { h, alive: true, open: true }
      subs.push(s)
      return () => { s.open = false }
    },
    snapshot: async () => { throw new Error('unused') },
  }
  return {
    t,
    subs,
    connects: () => subs.length,
    open: () => subs.filter(s => s.open),
    /** The publisher sends a batch: only open, alive subscriptions get it. */
    publish() { for (const s of subs) if (s.open && s.alive) s.h.onBatch(batch()) },
    killAll() { for (const s of subs) s.alive = false },
    fail(i = subs.length - 1) { subs[i].alive = false; subs[i].h.onError('Volume subscription error'); subs[i].h.onClosed?.() },
  }
}

function setup(start: number, visible = () => true) {
  const c = fakeClock(start)
  const tr = fakeTransport()
  const got = { batches: 0, reloads: 0, errors: [] as string[] }
  const sup = superviseFeed({
    transport: tr.t, clock: c.clock, visible,
    onBatch: () => { got.batches++ }, reload: () => { got.reloads++ }, onError: (m) => got.errors.push(m),
  })
  return { c, tr, got, sup }
}

test('market window: weekdays 09:25 to 16:05 ET only', () => {
  assert.equal(inMarketWindow(et('09:24')), false)
  assert.equal(inMarketWindow(et('09:25')), true)
  assert.equal(inMarketWindow(et('16:04')), true)
  assert.equal(inMarketWindow(et('16:05')), false)
  assert.equal(inMarketWindow(et('11:00', '2026-12-19')), false, 'Saturday')
})

test('healthy session: one subscription all day, no reload, nothing sent', () => {
  const { c, tr, got } = setup(et('09:30'))
  c.advance(6 * 60 * MIN, () => tr.publish())
  assert.equal(tr.connects(), 1)
  assert.equal(got.reloads, 0)
  assert.ok(got.batches > 1000)
})

test('page opened 07:30, machine sleeps 07:56:39 for 71 s: resubscribes on wake, gets volume at 09:45 without a reload of the page', () => {
  const { c, tr, got } = setup(et('07:30'))
  c.advance(26 * MIN + 39_000)
  c.sleep(71_000)
  tr.killAll() // the socket did not survive the sleep
  c.advance(5_000)
  assert.equal(tr.connects(), 2, 'resubscribed at wake')
  c.advance(et('09:45') - c.now())
  const before = got.reloads
  c.advance(60_000, () => tr.publish())
  assert.ok(got.batches > 0, 'volume arrives after 09:45')
  assert.equal(got.reloads - before, 1, 'one snapshot reload once the stream is back')
  assert.equal(got.reloads, 1, 'no reload before a batch proved the stream back')
})

test('dead stream with no wake signal (hidden tab during the sleep): the watchdog recovers it before 09:45', () => {
  let vis = false
  const { c, tr, got } = setup(et('07:30'), () => vis)
  c.advance(26 * MIN)
  c.sleep(71_000)
  tr.killAll()
  vis = true
  c.advance(et('09:45') - c.now())
  assert.ok(tr.connects() >= 2, 'watchdog resubscribed from 09:25')
  assert.equal(tr.connects(), 4, '09:25, then 4 and 8 min later')
  c.advance(60_000, () => tr.publish())
  assert.ok(got.batches > 0)
  assert.equal(got.reloads, 1)
})

test('subscription error: retries at 5, 10, 20, 40, 60, 60 s in market hours; reload only after the first batch', () => {
  const { c, tr, got } = setup(et('10:00'))
  const at: number[] = []
  const start = c.now()
  tr.fail()
  for (let i = 0; i < 6; i++) {
    const n = tr.connects()
    while (tr.connects() === n) c.advance(1_000, undefined, 1_000)
    at.push(Math.round((c.now() - start) / 1000))
    tr.fail()
  }
  assert.deepEqual(at, [5, 15, 35, 75, 135, 195])
  assert.equal(got.reloads, 0)
  assert.ok(got.errors.every(e => e === 'Volume subscription error'))
  // The next attempt works.
  c.advance(61_000, undefined, 1_000)
  c.advance(30_000, () => tr.publish())
  assert.equal(got.reloads, 1)
  assert.equal(tr.open().length, 1, 'exactly one live subscription')
})

test('errors outside market hours back off to 15 minutes', () => {
  const { c, tr } = setup(et('20:00'))
  for (let i = 0; i < 12; i++) {
    const n = tr.connects()
    tr.fail()
    while (tr.connects() === n) c.advance(1_000, undefined, 1_000)
  }
  const n = tr.connects()
  tr.fail()
  c.advance(QUIET_MAX_MS - 2_000, undefined, 1_000)
  assert.equal(tr.connects(), n, 'still waiting near 15 min')
  c.advance(3_000, undefined, 1_000)
  assert.equal(tr.connects(), n + 1)
})

test('holiday or stopped publisher: a silent weekday costs about 30 small reconnects and no snapshot', () => {
  const { c, tr, got } = setup(et('07:00'))
  c.advance(et('17:00') - c.now())
  assert.ok(tr.connects() <= 32, `connects ${tr.connects()}`)
  assert.ok(tr.connects() >= 20)
  assert.equal(got.reloads, 0)
  assert.equal(tr.open().length, 1)
})

test('a gap in the publisher mid-session: resubscribe after 2 min, one reload when batches resume', () => {
  const { c, tr, got } = setup(et('11:00'))
  c.advance(10 * MIN, () => tr.publish())
  c.advance(3 * MIN)
  assert.equal(tr.connects(), 2)
  c.advance(MIN, () => tr.publish())
  assert.equal(got.reloads, 1)
  c.advance(30 * MIN, () => tr.publish())
  assert.equal(tr.connects(), 2, 'watchdog quiet again while batches flow')
  assert.equal(got.reloads, 1)
})

test('reconnect signal: reloads at once; a second within a minute waits for the next batch after the gap', () => {
  const { c, tr, got } = setup(et('11:00'))
  tr.subs[0].h.onReconnect()
  assert.equal(got.reloads, 1)
  c.advance(10_000)
  tr.subs[0].h.onReconnect()
  assert.equal(got.reloads, 1)
  c.advance(RELOAD_GAP_MS, () => tr.publish())
  assert.equal(got.reloads, 2)
})

test('a late timer on a hidden page is throttling, not a sleep', () => {
  const { c, tr } = setup(et('20:00'), () => false)
  c.sleep(60_000)
  c.advance(5_000)
  assert.equal(tr.connects(), 1)
})

test('an old subscription is ignored after a resubscribe; stop() closes everything', () => {
  const { c, tr, got, sup } = setup(et('07:30'))
  c.sleep(40_000)
  c.advance(5_000)
  assert.equal(tr.connects(), 2)
  tr.subs[0].h.onBatch(batch())
  tr.subs[0].h.onClosed?.()
  assert.equal(got.batches, 0)
  c.advance(10 * MIN)
  assert.equal(tr.connects(), 2, 'no retry from the old subscription')
  sup.stop()
  assert.equal(tr.open().length, 0)
  c.advance(et('10:30') - c.now())
  assert.equal(tr.connects(), 2, 'nothing after stop')
})
