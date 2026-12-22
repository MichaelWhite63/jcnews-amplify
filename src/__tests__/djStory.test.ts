import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prependTake, orderChain, splitBody, formatET, displayTimeOf, isSameTake } from '../djStory'

const row = (id: number, o: Record<string, unknown> = {}) => ({
  id, ticker: 'MVLY US', publishedDate: `2026-10-31T03:${String(id % 60).padStart(2, '0')}:00.000Z`, ...o,
})

test('prependTake keeps every take of a chain as its own row', () => {
  const rows = [
    row(4, { djAccessionNumber: 'A', djSeq: 2, djTakeId: '20261210:DN:2' }),
    row(3, { djAccessionNumber: 'A', djSeq: 1, djTakeId: '20261210:DN:1' }),
  ]
  const live = row(5, { djAccessionNumber: 'A', djSeq: 3, djTakeId: '20261210:DN:3' })
  assert.deepEqual(prependTake(live, rows).map(r => r.id), [5, 4, 3])
})

test('prependTake replaces a redelivered or corrected copy of the same take and ticker', () => {
  const rows = [
    row(4, { djAccessionNumber: 'A', djTakeId: '20261210:DN:2' }),
    row(3, { djAccessionNumber: 'A', djTakeId: '20261210:DN:1' }),
    row(2, { djAccessionNumber: 'A', djTakeId: '20261210:DN:1', ticker: 'BAC US' }),
    row(1, { djAccessionNumber: 'A', djTakeId: '20261210:SN:1' }),
  ]
  const corrected = row(9, { djAccessionNumber: 'A', djTakeId: '20261210:DN:1', djCorrected: true })
  assert.deepEqual(prependTake(corrected, rows).map(r => r.id), [9, 4, 2, 1])
})

test('rows with NULL dj fields pass through untouched', () => {
  const rows = [row(3), row(2, { djAccessionNumber: null }), row(1, { djAccessionNumber: undefined })]
  assert.deepEqual(prependTake(row(4), rows), [row(4), ...rows])
  assert.equal(displayTimeOf(rows[0]), rows[0].publishedDate)
})

test('orderChain: oldest first, deduped across tickers by take id', () => {
  const rows = [
    row(30, { djTakeId: 'x:DN:3', djSeq: 3 }),
    row(21, { djTakeId: 'x:DN:2', djSeq: 2, ticker: 'BAC US' }),
    row(20, { djTakeId: 'x:DN:2', djSeq: 2 }),
    row(10, { djTakeId: 'x:DN:1', djSeq: 1 }),
  ]
  assert.deepEqual(orderChain(rows).map(r => r.id), [10, 21, 30])
})

test('isSameTake matches another ticker copy by take id, else by row id', () => {
  assert.ok(isSameTake(row(1, { djTakeId: 't' }), row(2, { djTakeId: 't' })))
  assert.ok(!isSameTake(row(1, { djTakeId: 't' }), row(1, { djTakeId: 'u' })))
  assert.ok(isSameTake(row(1), row(1)))
})

test('displayTimeOf prefers dj_display_time; formatET renders Eastern', () => {
  const r = row(1, { djDisplayTime: '2026-10-31T03:52:03.501Z' })
  assert.equal(displayTimeOf(r), '2026-10-31T03:52:03.501Z')
  assert.equal(formatET('2026-10-31T03:52:03.501Z'), 'Oct 30, 11:52 PM') // EDT, UTC-4
  assert.equal(formatET('2026-11-02T03:52:00Z'), 'Nov 1, 10:52 PM')      // EST after DST ends, UTC-5
})

test('splitBody: plain text is one segment', () => {
  assert.deepEqual(splitBody('a\nb'), [{ kind: 'text', text: 'a\nb' }])
})

test('splitBody: pre dj-fixed keeps spaces and newlines exactly; neighbours trimmed of the joining newline', () => {
  const pre = '   -- 3Q net income of $1.2 million \n \n   -- 3Q NII of $8.4 million'
  const segs = splitBody(`Intro line.\n<pre class="dj-fixed">${pre}</pre>\nOutro`)
  assert.deepEqual(segs, [
    { kind: 'text', text: 'Intro line.' },
    { kind: 'pre', text: pre },
    { kind: 'text', text: 'Outro' },
  ])
})

test('splitBody: other markup is never interpreted', () => {
  const segs = splitBody('<script>alert(1)</script> <pre class="evil">x</pre> <b>y</b>')
  assert.deepEqual(segs, [{ kind: 'text', text: '<script>alert(1)</script> <pre class="evil">x</pre> <b>y</b>' }])
})

test('splitBody: empty and multiple blocks', () => {
  assert.deepEqual(splitBody(''), [])
  const segs = splitBody('<pre class="dj-fixed">a</pre><pre class="dj-fixed">b</pre>')
  assert.deepEqual(segs.map(s => s.kind), ['pre', 'pre'])
})

// The detail view chains every take of a story, oldest first.
test('detail chain keeps two takes sharing an accession number, ascending by seq', () => {
  const rows = [
    row(2, { djAccessionNumber: 'A', djSeq: 13121, djTakeId: '20261106:DN:13121' }),
    row(1, { djAccessionNumber: 'A', djSeq: 13120, djTakeId: '20261106:DN:13120' }),
  ]
  assert.deepEqual(orderChain(rows).map(r => r.id), [1, 2])
})

test('toNewsArticle fills defaults and keeps the dj fields', async () => {
  const { toNewsArticle } = await import('../djStory')
  const a = toNewsArticle({ id: 7, ticker: 'KO US', headline: 'H', publishedDate: '2026-12-22T15:00:00Z', djTakeId: 't1', importance: '3' })
  assert.equal(a.id, 7)
  assert.equal(a.summary, '')
  assert.equal(a.importance, '3')
  assert.equal(a.djTakeId, 't1')
  assert.equal(a.djSeq, null)
  const b = toNewsArticle({ headline: 'x' }, 42)
  assert.equal(b.id, 42)
  assert.ok(!Number.isNaN(Date.parse(b.publishedDate)))
})
