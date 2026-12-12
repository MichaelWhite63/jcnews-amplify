// Regression (HEATMAP_II_DESIGN.md section 5, item 5): without the `stripe` prop, WatchlistHeatmap renders markup
// byte-identical to the component as it was on feature/volume-page before Heatmap II (fixture captured from it).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FEED, NOW_MS, SIZES, WATCHING, displayTicker, loadHeatmap, seedSize } from './heatmapHarness'

const fixture: Record<string, string> = JSON.parse(
  readFileSync(new URL('./fixtures/watchlistHeatmap.main.json', import.meta.url), 'utf8'))

test('WatchlistHeatmap without a stripe renders exactly the pre-Heatmap-II markup', async () => {
  const { WatchlistHeatmap, renderToStaticMarkup, createElement } = await loadHeatmap()
  const props = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  for (const s of SIZES) {
    seedSize(s.w ? s : null)
    assert.equal(renderToStaticMarkup(createElement(WatchlistHeatmap, props)), fixture[`${s.w}x${s.h}`], `${s.w}x${s.h}`)
  }
  seedSize(null)
  assert.equal(renderToStaticMarkup(createElement(WatchlistHeatmap, { ...props, feed: [] })), fixture.empty)
})

test('the fixture really contains boxes (the seeded size reached the component)', () => {
  assert.equal((fixture['900x520'].match(/class="viz-box[ "]/g) ?? []).length, 5)
  assert.match(fixture['900x520'], /aria-label="NVDA: 2 High, 1 Medium"/)
  assert.ok(!fixture['900x520'].includes('has-stripe'))
})
