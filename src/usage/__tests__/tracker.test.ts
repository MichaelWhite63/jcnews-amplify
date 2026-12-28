import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HEARTBEAT_MS, MAX_BUFFER, MAX_RETRIES, UsageTracker, type UsageEvent } from '../tracker'
import { usageScreenOf } from '../screens'

function harness(opts: { visible?: boolean; failTimes?: number } = {}) {
  let now = 1_000_000
  let visible = opts.visible ?? true
  let fails = opts.failTimes ?? 0
  const sent: UsageEvent[] = []
  const timers: { fn: () => void; ms: number }[] = []
  const tracker = new UsageTracker({
    now: () => now,
    visible: () => visible,
    send: async (e) => {
      if (fails > 0) { fails -= 1; throw new Error('network') }
      sent.push(e)
    },
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearInterval: () => { timers.length = 0 },
    randomId: (() => { let n = 0; return () => `evt-${String(++n).padStart(4, '0')}` })(),
  })
  return {
    tracker, sent, timers,
    advance: (ms: number) => { now += ms },
    setVisible: (v: boolean) => { visible = v; tracker.onVisibilityChange() },
    tickHeartbeat: () => { for (const t of timers) t.fn() },
  }
}

async function flush() {
  await new Promise(r => setTimeout(r, 0))
  await new Promise(r => setTimeout(r, 0))
}

test('opening a screen records one open; switching records the new screen', async () => {
  const h = harness()
  h.tracker.start('equity_news')
  await flush()
  assert.deepEqual(h.sent.map(e => [e.kind, e.screen]), [['open', 'equity_news']])
  h.tracker.setScreen('timeline')
  await flush()
  assert.deepEqual(h.sent.map(e => [e.kind, e.screen]), [['open', 'equity_news'], ['open', 'timeline']])
})

test('re-renders and Strict Mode start() do not duplicate the open event', async () => {
  const h = harness()
  h.tracker.start('equity_news')
  h.tracker.start('equity_news')
  h.tracker.setScreen('equity_news')
  h.tracker.stop()
  h.tracker.start('equity_news')
  await flush()
  assert.equal(h.sent.filter(e => e.kind === 'open').length, 1)
})

test('direct-link and handoff screens map from NavView ids', () => {
  assert.equal(usageScreenOf('db'), 'equity_news')
  assert.equal(usageScreenOf('watchlist_timeline'), 'timeline')
  assert.equal(usageScreenOf('volume'), 'volume')
  assert.equal(usageScreenOf('sector_map'), 'sector_map')
  assert.equal(usageScreenOf('interest_list'), 'watchlist')
  assert.equal(usageScreenOf('watchlist_heatmap3'), 'heatmap')
})

test('heartbeat every 60s only while the tab is visible', async () => {
  const h = harness()
  h.tracker.start('volume')
  await flush()
  assert.equal(h.timers[0]?.ms, HEARTBEAT_MS)
  h.advance(60_000)
  h.tickHeartbeat()
  await flush()
  const times = h.sent.filter(e => e.kind === 'time')
  assert.equal(times.length, 1)
  assert.equal(times[0].visibleMs, 60_000)
  assert.equal(times[0].screen, 'volume')
})

test('hidden tab sends no heartbeat and flushes remaining visible time', async () => {
  const h = harness()
  h.tracker.start('watchlist')
  await flush()
  h.advance(15_000)
  h.setVisible(false)
  await flush()
  const times = h.sent.filter(e => e.kind === 'time')
  assert.equal(times.length, 1)
  assert.equal(times[0].visibleMs, 15_000)
  assert.equal(h.timers.length, 0, 'no timer while hidden')
  h.advance(60_000)
  h.tickHeartbeat()
  await flush()
  assert.equal(h.sent.filter(e => e.kind === 'time').length, 1)
})

test('screen change flushes time for the previous screen', async () => {
  const h = harness()
  h.tracker.start('heatmap')
  await flush()
  h.advance(12_000)
  h.tracker.setScreen('sector_map')
  await flush()
  const time = h.sent.find(e => e.kind === 'time')
  assert.equal(time?.screen, 'heatmap')
  assert.equal(time?.visibleMs, 12_000)
  assert.equal(h.sent.filter(e => e.kind === 'open').map(e => e.screen).join(','), 'heatmap,sector_map')
})

test('send failures never throw; retries and buffer are bounded', async () => {
  const h = harness({ failTimes: 100 })
  h.tracker.start('equity_news')
  await flush()
  await flush()
  assert.ok(h.tracker.pendingCount() <= MAX_BUFFER)
  for (let i = 0; i < MAX_BUFFER + 5; i++) h.tracker.setScreen(i % 2 ? 'timeline' : 'volume')
  await flush()
  assert.ok(h.tracker.pendingCount() <= MAX_BUFFER)
  assert.ok(MAX_RETRIES >= 1)
})
