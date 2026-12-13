// Test-only loader hooks for node:test:
//   - components that import .css files get an empty module;
//   - `import.meta.env` (Vite's build-time env, absent in Node) in the app's own src files reads
//     globalThis.__VITE_ENV__, default { DEV: false } (what a production build sees). A test file that needs other
//     values sets globalThis.__VITE_ENV__ before importing the module dynamically (each test file is its own process).
import { register } from 'node:module'
register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, ctx, next) {
  if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true }
  const r = await next(url, ctx)
  if (url.startsWith('file:') && url.includes('/src/') && !url.includes('/node_modules/') && r.source != null) {
    const text = typeof r.source === 'string' ? r.source : new TextDecoder().decode(r.source)
    if (text.includes('import.meta.env')) {
      return { ...r, source: text.replaceAll('import.meta.env', '(globalThis.__VITE_ENV__ ?? { DEV: false })') }
    }
  }
  return r
}`))
