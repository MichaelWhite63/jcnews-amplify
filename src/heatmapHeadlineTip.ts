// Watchlist Heatmap (I and II): the tooltip of a box's red High / amber Medium section is that level's most recent
// headline. Pure, no React. Text only: it goes into a native title attribute, never into HTML.

import { displayTimeOf, type NewsArticle } from './djStory'
import type { StoryGroup } from './watchlistGroups'

const fmtTimeEtMs = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })

/** A story's headline as one line of plain text (whitespace collapsed). */
export const headlineOf = (g: StoryGroup<NewsArticle>): string => (g.latest.headline ?? '').replace(/\s+/g, ' ').trim()

/**
 * Three lines at most:
 *   Apple faces EU fine
 *   10:42 AM ET · Reuters
 *   +2 more High
 * `stories` is the section's stories newest first (storiesOfLevel), so [0] is the one the side panel lists first.
 */
export function sectionTip(level: 'High' | 'Medium', stories: StoryGroup<NewsArticle>[]): string {
  const g = stories[0]
  if (!g) return ''
  const a = g.latest
  const headline = headlineOf(g)
  const ms = Date.parse(displayTimeOf(a))
  const source = (a.source ?? '').trim()
  const when = [Number.isFinite(ms) ? `${fmtTimeEtMs(ms)} ET` : '', source].filter(Boolean).join(' · ')
  const lines = [headline || '(no headline)']
  if (when) lines.push(when)
  if (stories.length > 1) lines.push(`+${stories.length - 1} more ${level}`)
  return lines.join('\n')
}
