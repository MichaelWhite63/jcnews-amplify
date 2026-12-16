// Watchlist Heatmap III nav button (HEATMAP_III_DESIGN.md): present only when VITE_VOLUME_PAGE and VITE_HEATMAP_III are
// both 'true', directly after WATCHLIST HEATMAP II. Evaluates App.tsx's own nav list with each pair of flags (App itself
// is too large to render here), and checks the flag's definition.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')
const flag = readFileSync(new URL('../flag.ts', import.meta.url), 'utf8')

function navLabels(volume: boolean, h3: boolean): string[] {
  const m = app.match(/\{\(\[\n([^]*?)\] as \[string, string, string\]\[\]\)\.map/)
  assert.ok(m, 'the nav list in App.tsx')
  const list = new Function('VOLUME_PAGE_ON', 'HEATMAP_III_ON', `return [${m![1]}]`)(volume, h3) as [string, string, string][]
  return list.map(([, , label]) => label)
}

test('Heatmap III button only with both flags, right after Heatmap II', () => {
  assert.ok(!navLabels(false, false).includes('WATCHLIST HEATMAP III'))
  assert.ok(!navLabels(true, false).includes('WATCHLIST HEATMAP III'))
  const on = navLabels(true, true)
  assert.equal(on[on.indexOf('WATCHLIST HEATMAP II') + 1], 'WATCHLIST HEATMAP III')
  assert.equal(on[on.indexOf('WATCHLIST HEATMAP III') + 1], 'VOLUME')
})

test('HEATMAP_III_ON needs both flags, exact value "true", as plain comparisons (folded in builds)', () => {
  assert.match(flag, /export const HEATMAP_III_ON: boolean = import\.meta\.env\.VITE_VOLUME_PAGE === 'true' && import\.meta\.env\.VITE_HEATMAP_III === 'true'/)
  assert.match(app, /const WatchlistHeatmapIII = HEATMAP_III_ON \? lazy\(\(\) => import\('\.\/volume\/heatmap3\/WatchlistHeatmapIII'\)\) : null/)
  assert.match(app, /activeView === 'watchlist_heatmap3' && WatchlistHeatmapIII \?/)
})

test('flag.ts with each env pair (Vite env shim, a fresh module per case)', async () => {
  const cases: [Record<string, string>, boolean][] = [
    [{}, false], [{ VITE_VOLUME_PAGE: 'true' }, false], [{ VITE_HEATMAP_III: 'true' }, false],
    [{ VITE_VOLUME_PAGE: 'true', VITE_HEATMAP_III: 'TRUE' }, false], [{ VITE_VOLUME_PAGE: 'true', VITE_HEATMAP_III: 'true' }, true],
  ]
  for (const [i, [env, want]] of cases.entries()) {
    ;(globalThis as any).__VITE_ENV__ = { DEV: false, ...env }
    const mod = await import(`../flag.ts?case=${i}`)
    assert.equal(mod.HEATMAP_III_ON, want, JSON.stringify(env))
  }
  delete (globalThis as any).__VITE_ENV__
})
