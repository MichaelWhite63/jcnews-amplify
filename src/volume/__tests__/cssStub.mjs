// Test-only loader hook: lets node:test import components that import .css files (returns an empty module).
import { register } from 'node:module'
register('data:text/javascript,' + encodeURIComponent(
  'export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx) }'))
