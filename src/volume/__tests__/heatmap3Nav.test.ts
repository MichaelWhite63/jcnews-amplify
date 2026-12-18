// Watchlist Heatmap III nav button (HEATMAP_III_DESIGN.md): the only heatmap, present when VITE_VOLUME_PAGE is 'true',
// directly after TIMELINE. Evaluates App.tsx's own nav list with the flag on and off (App itself is too large
// to render here).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')

function navLabels(volume: boolean): string[] {
  const m = app.match(/\{\(\[\n([^]*?)\] as \[string, string, string\]\[\]\)\.map/)
  assert.ok(m, 'the nav list in App.tsx')
  const list = new Function('VOLUME_PAGE_ON', `return [${m![1]}]`)(volume) as [string, string, string][]
  return list.map(([, , label]) => label)
}

test('one heatmap button, HEATMAP, between Timeline and Volume; none with the flag off', () => {
  const on = navLabels(true)
  assert.deepEqual(on.filter(l => l.includes('HEATMAP')), ['HEATMAP'])
  const i = on.indexOf('HEATMAP')
  assert.deepEqual([on[i - 1], on[i + 1]], ['TIMELINE', 'VOLUME'])
  assert.deepEqual(navLabels(false).filter(l => l.includes('HEATMAP')), [])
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
