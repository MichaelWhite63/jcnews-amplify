// Watchlist Heatmap III: story flags on the side panel's volume curve (HEATMAP_III_DESIGN.md, item 1c). Pure, no React.
// The newest SPARK_FLAGS High / Medium stories, one flag each at its minute; stories closer than one 5-minute curve
// step share a flag (High when any of them is). Stories before 09:30 (or on an earlier day) sit at 09:30. A band runs
// from the lead headline to the curve's last point.

import { CURVE_STEP_MIN, etParts, OPEN_MIN } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { SparkFlag, SparkNews } from '../volumeParts'
import { fmtClock, type LeadStory } from './newsVolume'

export const SPARK_FLAGS = 6

/** Minute ET of a story on the session's axis: 09:30 for earlier ones, null for a later day. */
export function storyMinute(ms: number, sessionDate: string): number | null {
  const p = etParts(ms)
  if (p.date > sessionDate) return null
  return p.date < sessionDate ? OPEN_MIN : Math.max(OPEN_MIN, p.minute)
}

export function sparkNews(stories: readonly LeadStory[], sessionDate: string | null, lead: LeadStory | null): SparkNews | undefined {
  if (!sessionDate) return undefined
  const newest = [...stories].sort((a, b) => b.ms - a.ms).slice(0, SPARK_FLAGS)
  const placed = newest.map(s => ({ s, m: storyMinute(s.ms, sessionDate) }))
    .filter((x): x is { s: LeadStory; m: number } => x.m !== null)
    .sort((a, b) => a.m - b.m || a.s.ms - b.s.ms)
  const flags: SparkFlag[] = []
  let start = -Infinity
  for (const { s, m } of placed) {
    const line = `${s.level} ${fmtClock(s.ms)}`
    const last = flags[flags.length - 1]
    if (last && m - start < CURVE_STEP_MIN) {
      if (s.level === 'High') last.level = 'High'
      last.title += `\n${line}: ${s.headline}`
      last.label += `, ${line}`
      continue
    }
    start = m
    flags.push({ m, level: s.level, title: `${line}: ${s.headline}`, label: line })
  }
  return { flags, bandFrom: lead ? storyMinute(lead.ms, sessionDate) : null }
}
