// Watchlist Heatmap III: the "Needs attention" ranking (HEATMAP_III_DESIGN.md, item 3). Pure, no React.
//
//   score = importance weight (High 3, Medium 1; of the lead story)
//         x recency (0.5 ^ (age minutes / half-life))
//         x volume factor (clamp(vol since headline / 1.2, 1, 3); 1 with no ratio or before the open)
//
// Ties: higher importance, then the newer story, then A-Z.

import type { NewsLevel } from './newsVolume'

export const HALF_LIVES = ['30', '60', '90', '120'] as const
export type HalfLife = typeof HALF_LIVES[number]
/** Decided Dec 15 (Michael): about right. */
export const DEFAULT_HALF_LIFE: HalfLife = '90'
export const STRIP_SIZE = 6
export const WEIGHT: Record<NewsLevel, number> = { High: 3, Medium: 1 }
/** The volume factor is vol-since / VOL_PIVOT, clamped to [1, VOL_CAP]. */
export const VOL_PIVOT = 1.2
export const VOL_CAP = 3

export interface UrgencyInput {
  ticker: string
  /** The lead story (newest High, else newest Medium) in the window. */
  level: NewsLevel
  storyMs: number
  /** Vol since the lead headline (null: no ratio). */
  volSince: number | null
  /** Previous-session values (before the open): the volume factor is 1. */
  prev: boolean
}

export interface Urgency extends UrgencyInput {
  ageMin: number
  weight: number
  recency: number
  volFactor: number
  score: number
}

export const volFactorOf = (volSince: number | null, prev: boolean): number =>
  prev || volSince === null || !Number.isFinite(volSince) ? 1 : Math.min(VOL_CAP, Math.max(1, volSince / VOL_PIVOT))

export function urgencyOf(i: UrgencyInput, nowMs: number, halfLifeMin: number): Urgency {
  const ageMin = Math.max(0, (nowMs - i.storyMs) / 60000)
  const weight = WEIGHT[i.level]
  const recency = Math.pow(0.5, ageMin / halfLifeMin)
  const volFactor = volFactorOf(i.volSince, i.prev)
  return { ...i, ageMin, weight, recency, volFactor, score: weight * recency * volFactor }
}

export function compareUrgency(a: Urgency, b: Urgency): number {
  return (b.score - a.score) || (b.weight - a.weight) || (b.storyMs - a.storyMs) || a.ticker.localeCompare(b.ticker)
}

/** The top `n` names by score (names with no High/Medium lead story are simply not passed in). */
export function rankUrgency(inputs: readonly UrgencyInput[], nowMs: number, halfLifeMin: number, n = STRIP_SIZE): Urgency[] {
  return inputs.map(i => urgencyOf(i, nowMs, halfLifeMin)).sort(compareUrgency).slice(0, n)
}

/** The formula as the "How is this ranked?" disclosure prints it. */
export const FORMULA = 'score = importance (High 3, Medium 1) × recency (0.5 ^ (age in minutes ÷ half-life)) × volume (vol since headline ÷ 1.2, kept between 1 and 3; 1 when there is no ratio or before the open). Ties: High first, then the newer story, then A-Z.'
