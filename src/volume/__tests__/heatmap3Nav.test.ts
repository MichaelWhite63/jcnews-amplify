// Watchlist Heatmap III in the view menu (HEATMAP_III_DESIGN.md): the only heatmap, present when VITE_VOLUME_PAGE is
// 'true', directly after Timeline. The menu itself is covered by navMenu.test.tsx.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { navGroups } from '../../NavMenu'

const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')

const navLabels = (volume: boolean) => navGroups(volume).flat().map(i => i.label)

test('one heatmap item, Heatmap, after Watchlist before the macro group; none with the flag off', () => {
  const on = navLabels(true)
  assert.deepEqual(on.filter(l => l.includes('Heatmap')), ['Heatmap'])
  const i = on.indexOf('Heatmap')
  assert.deepEqual([on[i - 1], on[i + 1]], ['Watchlist', 'Oil'])
  assert.deepEqual(navLabels(false).filter(l => l.includes('Heatmap')), [])
})

test('Heatmap III is lazy-loaded behind VITE_VOLUME_PAGE, with no second volume subscription', () => {
  assert.match(app, /const WatchlistHeatmapIII = VOLUME_PAGE_ON \? lazy\(\(\) => import\('\.\/volume\/heatmap3\/WatchlistHeatmapIII'\)\) : null/)
  assert.match(app, /activeView === 'watchlist_heatmap3' && WatchlistHeatmapIII \?/)
  assert.ok(!/^import .*WatchlistHeatmapIII/m.test(app), 'no static import')
  assert.equal((app.match(/useVolumeFeed\(/g) ?? []).length, 1)
})

test('flag.ts: only the exact value "true" turns the screens on', async () => {
  const cases: [Record<string, string>, boolean][] = [[{}, false], [{ VITE_VOLUME_PAGE: 'TRUE' }, false], [{ VITE_VOLUME_PAGE: 'true' }, true]]
  for (const [i, [env, want]] of cases.entries()) {
    ;(globalThis as any).__VITE_ENV__ = { DEV: false, ...env }
    const mod = await import(`../flag.ts?case=${i}`)
    assert.equal(mod.VOLUME_PAGE_ON, want, JSON.stringify(env))
  }
  delete (globalThis as any).__VITE_ENV__
})
