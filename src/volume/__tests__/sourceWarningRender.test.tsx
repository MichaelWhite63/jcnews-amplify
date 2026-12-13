// Under vite dev with the access bypass and an AppSync volume source, the Volume page shows the source warning
// (and flag.ts logs it). Sets the stand-in Vite env (cssStub.mjs) before importing; this file is its own process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BYPASS_APPSYNC_WARNING } from '../volumeSource'
import { emptyFeed } from '../volumeModel'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmapII } from './heatmapHarness'

test('bypass + AppSync under vite dev: warning in the status area and on the console; no email', async () => {
  ;(globalThis as any).__VITE_ENV__ = {
    DEV: true, VITE_VOLUME_PAGE: 'true', VITE_ACCESS_DEV_BYPASS: '1', VITE_ACCESS_DEV_BYPASS_EMAIL: 'someone@example.com',
    VITE_VOLUME_SOURCE: 'appsync', VITE_VOLUME_DEV_API: 'http://localhost:8790',
  }
  const warned: string[] = []
  const warn = console.warn
  console.warn = (...a: unknown[]) => { warned.push(a.join(' ')) }
  try {
    const flag = await import('../flag')
    assert.equal(flag.VOLUME_DEV_API, undefined, 'the AppSync choice is kept')
    assert.deepEqual(warned, [`[volume] ${BYPASS_APPSYNC_WARNING}`])
    const { default: VolumePage } = await import('../VolumePage')
    const s = emptyFeed()
    const feed = {
      enabled: true, version: 1, state: s, watch: new Set<string>(), phase: 'offline' as const, flaggedWatchCount: 0,
      titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'appsync' as const,
    }
    const html = renderToStaticMarkup(createElement(VolumePage, {
      feed, nowMs: Date.parse('2026-12-11T15:00:00Z'), displayTicker: (t: string) => t, interestFeed: [],
      renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {}, focusTicker: null, onFocusHandled: () => {},
    }))
    assert.ok(html.includes('Local access bypass: volume uses AppSync'), 'shown in the volume status area')
    assert.ok(!html.includes('someone@example.com') && !warned.join('').includes('@'), 'no email')
  } finally {
    console.warn = warn
  }
})

test('bypass + AppSync under vite dev: Heatmap II status line carries the same warning', async () => {
  const { WatchlistHeatmap, WatchlistHeatmapII, renderToStaticMarkup: render, createElement: h } = await loadHeatmapII()
  const s = emptyFeed()
  const volumeFeed = {
    enabled: true, version: 1, state: s, watch: new Set(WATCHING), phase: 'offline' as const, flaggedWatchCount: 0,
    titleCount: 0, crossSeq: 0, lastCrossed: [], error: null, transportKind: 'appsync' as const,
  }
  const html = render(h(WatchlistHeatmapII, {
    feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null, volumeFeed, Heatmap: WatchlistHeatmap,
  }))
  assert.match(html, /class="vstripe-status">[^<]*· Local access bypass: volume uses AppSync/)
})
