import test from 'node:test'
import assert from 'node:assert/strict'
import type { NewsArticle } from '../djStory.ts'
import { mergeBackfillArticles } from '../watchlistBackfill.ts'

const art = (id: number, ticker: string, iso: string): NewsArticle => ({
  id,
  ticker,
  headline: `Story ${id}`,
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
