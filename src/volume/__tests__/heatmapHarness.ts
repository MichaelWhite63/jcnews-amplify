// Test-only harness for rendering WatchlistHeatmap with renderToStaticMarkup.
//
// The heatmap measures its own size in a layout effect, which never runs on the server, so a plain server render
// has a 0 x 0 map and draws no boxes. loadHeatmap() seeds that measured size instead: it wraps React's useState
// (through require, before the component module first imports React) so the component's initial `{ w: 0, h: 0 }`
// state starts at the size the test chose. Nothing else about the component changes, and no prop is added for it.
//
// Import this module first and call loadHeatmap() before importing anything that imports the heatmap.
import { createRequire } from 'node:module'
import type { NewsArticle } from '../../djStory'

const require = createRequire(import.meta.url)
const React = require('react')

let seeded: { w: number; h: number } | null = null
let patched = false

function patchReact() {
  if (patched) return
  patched = true
  const realUseState = React.useState
  React.useState = (init: unknown) => {
    if (seeded && init && typeof init === 'object' && (init as any).w === 0 && (init as any).h === 0 &&
      Object.keys(init).length === 2) {
      return realUseState({ ...seeded })
    }
    return realUseState(init)
  }
  // Layout effects never run on the server; useEffect behaves the same there and does not log a warning.
  React.useLayoutEffect = React.useEffect
}

/** Map size used by the next render (null = the real 0 x 0 start). */
export const seedSize = (s: { w: number; h: number } | null) => { seeded = s }

export async function loadHeatmap() {
  patchReact()
  const heat = await import('../../WatchlistHeatmap')
  const server = await import('react-dom/server')
  return { WatchlistHeatmap: heat.default, renderToStaticMarkup: server.renderToStaticMarkup, createElement: React.createElement as typeof import('react').createElement }
}

export async function loadHeatmapII() {
  const base = await loadHeatmap()
  const ii = await import('../WatchlistHeatmapII')
  return { ...base, WatchlistHeatmapII: ii.default }
}

// ── Fixed feed (never change it: the committed markup fixture was captured from it) ──

/** 2026-12-11 10:40:00 ET. */
export const NOW_MS = Date.parse('2026-12-11T15:40:00Z')
const at = (minAgo: number) => new Date(NOW_MS - minAgo * 60000).toISOString()

const row = (id: number, ticker: string, importance: string, minAgo: number, headline: string): NewsArticle => ({
  id, ticker, headline, summary: '', article: '', publishedDate: at(minAgo), source: 'Dow Jones', url: '',
  importance, category: 'MKTS',
  djAccessionNumber: null, djSeq: null, djTakeId: null, djHot: null, djCorrected: null, djTemp: null,
  djDisplayTime: null, djCodes: null,
})

export const FEED: NewsArticle[] = [
  row(1, 'NVDA US', '2', 1, 'Nvidia wins new data-centre order'),
  row(2, 'NVDA US', '2', 6, 'Nvidia raises guidance'),
  row(3, 'NVDA US', '5', 12, 'Analyst lifts Nvidia target'),
  row(4, 'AAPL US', '1', 4, 'Apple faces EU fine'),
  row(5, 'AAPL US', '4', 20, 'Apple supplier update'),
  row(6, 'TSLA US', '5', 9, 'Tesla deliveries preview'),
  row(7, 'AMD US', '3', 15, 'AMD chip launch'),
  row(8, 'AMD US', '6', 25, 'AMD partners with cloud provider'),
  row(9, 'MEI US', '2', 2, 'Methode announces restructuring'),
  row(10, 'MSFT US', '8', 3, 'Microsoft low-importance note'),
  row(11, 'COTY US', '2', 50, 'Coty story outside the 30 min window'),
]

export const WATCHING = ['NVDA US', 'AAPL US', 'TSLA US', 'AMD US', 'MEI US', 'MSFT US', 'COTY US', 'QUIET US']
export const displayTicker = (t: string) => t.replace(/ US$/, '')
export const SIZES = [{ w: 900, h: 520 }, { w: 420, h: 360 }, { w: 0, h: 0 }]
