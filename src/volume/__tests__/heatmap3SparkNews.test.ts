// Story flags on the side panel's volume curve (HEATMAP_III_DESIGN.md, item 1c).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import { sparkNews, SPARK_FLAGS, storyMinute } from '../heatmap3/sparkNews'

const D = '2026-12-15'
const s = (level: 'High' | 'Medium', h: number, m: number, headline = `${level} ${h}:${m}`) => ({ level, ms: etToUtcMs(D, h * 60 + m), headline })

test('newest 6 stories, clustered within one 5-minute step (High wins), band from the lead', () => {
  const stories = [s('Medium', 10, 0), s('High', 10, 3), s('Medium', 10, 20), s('Medium', 11, 0), s('High', 12, 0),
    s('Medium', 13, 0), s('Medium', 14, 0), s('High', 7, 0)]
  const n = sparkNews(stories, D, stories[4])!
  assert.equal(SPARK_FLAGS, 6)
  assert.deepEqual(n.flags.map(f => [f.m, f.level]), [[603, 'High'], [620, 'Medium'], [660, 'Medium'], [720, 'High'], [780, 'Medium'], [840, 'Medium']])
  assert.equal(n.bandFrom, 720)
  const two = sparkNews([s('Medium', 10, 0), s('High', 10, 3)], D, null)!
  assert.deepEqual(two.flags.map(f => [f.m, f.level, f.label]), [[600, 'High', 'Medium 10:00 AM, High 10:03 AM']])
  assert.equal(two.flags[0].title, 'Medium 10:00 AM: Medium 10:0\nHigh 10:03 AM: High 10:3')
  assert.equal(two.bandFrom, null)
})

test('pre-open and earlier-day stories sit at 09:30; a later day is not drawn; no session = no layer', () => {
  assert.equal(storyMinute(etToUtcMs(D, 7 * 60), D), 570)
  assert.equal(storyMinute(etToUtcMs('2026-12-14', 15 * 60), D), 570)
  assert.equal(storyMinute(etToUtcMs('2026-12-16', 10 * 60), D), null)
  assert.equal(sparkNews([s('High', 10, 0)], null, null), undefined)
})
