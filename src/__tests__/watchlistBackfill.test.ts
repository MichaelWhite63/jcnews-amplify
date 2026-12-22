import test from 'node:test'
import assert from 'node:assert/strict'
import type { NewsArticle } from '../djStory.ts'
import * as backfill from '../watchlistBackfill.ts'
import {
  BACKFILL_BATCH_SIZE,
  mergeBackfillArticles,
  pendingBackfillTickers,
  settleBackfillBatch,
} from '../watchlistBackfill.ts'

const art = (id: number, ticker: string, iso: string): NewsArticle => ({
  id,
  ticker,
  headline: 'Story ' + id,
  summary: '',
  article: '',
  publishedDate: iso,
  source: 'Dow Jones',
  url: '',
  importance: 'High',
  category: '',
})

test('mergeBackfillArticles keeps recent articles, drops stale ones, dedupes, and sorts newest first', () => {
  const now = Date.parse('2026-12-21T12:30:00Z')
  const cutoff = now - 24 * 60 * 60 * 1000
  const existing = [art(2, 'DRI US', '2026-12-21T11:14:00Z')]
  const incoming = [
    art(1, 'DRI US', '2026-12-21T10:10:00Z'),
    art(2, 'DRI US', '2026-12-21T11:14:00Z'), // duplicate
    art(3, 'DRI US', '2026-12-21T12:00:00Z'), // newer
    art(4, 'DRI US', '2026-12-19T12:00:00Z'), // older than 24h
  ]
  const out = mergeBackfillArticles(existing, incoming, cutoff)
  assert.deepEqual(out.map(a => a.id), [3, 2, 1])
})

test('mergeBackfillArticles returns the same array when nothing recent arrives', () => {
  const existing = [art(1, 'KO US', '2026-12-21T10:10:00Z')]
  const cutoff = Date.parse('2026-12-21T00:00:00Z')
  assert.equal(mergeBackfillArticles(existing, [art(2, 'KO US', '2026-12-01T10:10:00Z')], cutoff), existing)
})

test('there is no 40-ticker backfill cap', () => {
  assert.equal('BACKFILL_MAX_TICKERS' in backfill, false)
  assert.equal(BACKFILL_BATCH_SIZE, 5)
})

test('pendingBackfillTickers returns every watchlist ticker past the old 40 cap', () => {
  const watchlist = Array.from({ length: 366 }, (_, i) => 'T' + i + ' US')
  const pending = pendingBackfillTickers(watchlist, new Set(), new Set())
  assert.equal(pending.length, 366)
  assert.deepEqual(pending, watchlist)
  assert.ok(pending.includes('T323 US')) // KO-like position, #324
})

test('pendingBackfillTickers skips done and in-flight tickers and duplicates', () => {
  const watchlist = ['AMZN US', 'KO US', 'BA US', 'KO US', 'CB US', '']
  const pending = pendingBackfillTickers(watchlist, new Set(['AMZN US']), new Set(['BA US']))
  assert.deepEqual(pending, ['KO US', 'CB US'])
})

test('settleBackfillBatch marks only successful tickers done and releases the whole batch', async () => {
  const done = new Set<string>()
  const batch = ['KO US', 'BA US', 'CB US']
  const inFlight = new Set(batch)
  const results = await Promise.allSettled<NewsArticle[]>([
    Promise.resolve([art(1, 'KO US', '2026-12-22T14:06:55Z')]),
    Promise.reject(new Error('Lambda error')),
    Promise.resolve([]), // success with no news still counts as backfilled
  ])
  const fetched = settleBackfillBatch(batch, results, done, inFlight)
  assert.deepEqual(fetched.map(a => a.id), [1])
  assert.deepEqual([...done].sort(), ['CB US', 'KO US'])
  assert.equal(inFlight.size, 0)
  // The failed ticker is pending again for a later run; the successful ones are not.
  assert.deepEqual(pendingBackfillTickers(batch, done, inFlight), ['BA US'])
})

test('backfill of a large watchlist survives StrictMode remount and a mid-run watchlist change', async () => {
  // Simulates the App effect: pick pending tickers, mark them in flight, fetch in batches of 5,
  // settle each batch, and keep going even if the effect re-ran meanwhile.
  const done = new Set<string>()
  const inFlight = new Set<string>()
  const calls = new Map<string, number>()
  let feed: NewsArticle[] = []
  const cutoff = Date.parse('2026-12-21T12:00:00Z')
  let nextId = 1
  const resolvers: (() => void)[] = []
  const fetchTicker = (t: string) => {
    calls.set(t, (calls.get(t) ?? 0) + 1)
    return new Promise<NewsArticle[]>((resolve, reject) => {
      resolvers.push(() => (t === 'T7 US' ? reject(new Error('transient')) : resolve([art(nextId++, t, '2026-12-22T10:00:00Z')])))
    })
  }
  const runEffect = (watchlist: string[]) => {
    const pending = pendingBackfillTickers(watchlist, done, inFlight)
    for (const t of pending) inFlight.add(t)
    return (async () => {
      for (let i = 0; i < pending.length; i += BACKFILL_BATCH_SIZE) {
        const batch = pending.slice(i, i + BACKFILL_BATCH_SIZE)
        const results = await Promise.allSettled(batch.map(fetchTicker))
        const fetched = settleBackfillBatch(batch, results, done, inFlight)
        if (fetched.length > 0) feed = mergeBackfillArticles(feed, fetched, cutoff)
      }
    })()
  }
  const flush = async () => {
    while (resolvers.length > 0) {
      resolvers.shift()!()
      await new Promise(r => setTimeout(r, 0))
    }
  }

  const watchlist = Array.from({ length: 120 }, (_, i) => 'T' + i + ' US')
  const first = runEffect(watchlist) // mount
  // StrictMode cleanup + remount while the first batch is in flight: nothing new to start.
  assert.deepEqual(pendingBackfillTickers(watchlist, done, inFlight), [])
  const second = runEffect(watchlist)
  // Watchlist grows mid-run: only the new ticker is started by the next run.
  const grown = [...watchlist, 'NEW US']
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(pendingBackfillTickers(grown, done, inFlight), ['NEW US'])
  const third = runEffect(grown)

  while (done.size + (calls.get('T7 US') ?? 0) < 121 || resolvers.length > 0) {
    await flush()
    if (resolvers.length === 0) break
  }
  await Promise.all([first, second, third])

  assert.equal(done.size, 120) // 121 tickers minus the one that failed
  assert.equal(done.has('T7 US'), false)
  assert.equal(done.has('T119 US'), true)
  assert.equal(done.has('NEW US'), true)
  assert.equal(inFlight.size, 0)
  assert.ok([...calls.values()].every(n => n === 1), 'no ticker requested twice')
  assert.equal(feed.length, 120)
  // Later run retries only the failed ticker.
  assert.deepEqual(pendingBackfillTickers(grown, done, inFlight), ['T7 US'])
})
