import { chooseVolumeSource, devSourceWarning } from './volumeSource'

/**
 * Build-time switch for the Volume page and Watchlist Heatmap III. Written as a plain comparison on import.meta.env so
 * a build with the flag unset folds it to a constant (same rule as isVolumePageEnabled: only the exact value 'true'
 * turns it on).
 */
export const VOLUME_PAGE_ON: boolean = import.meta.env.VITE_VOLUME_PAGE === 'true'

/**
 * LOCAL TESTING ONLY (vite dev): base URL of amplify/scripts/volume/dev-server.ts, or undefined for AppSync.
 * Production builds fold this to undefined (AppSync). Under vite dev, VITE_VOLUME_SOURCE=appsync forces AppSync even
 * when VITE_VOLUME_DEV_API is set. The rule is chooseVolumeSource (volumeSource.ts); App.tsx picks the transport from it.
 */
export const VOLUME_DEV_API: string | undefined = import.meta.env.DEV
  ? devUrl(import.meta.env.VITE_VOLUME_DEV_API, import.meta.env.VITE_VOLUME_SOURCE)
  : undefined

function devUrl(devApi: string | undefined, sourceFlag: string | undefined): string | undefined {
  const s = chooseVolumeSource({ enabled: true, dev: true, devApi, sourceFlag })
  return s.kind === 'dev' ? s.url : undefined
}

// LOCAL TESTING ONLY: under the access bypass with an AppSync volume source, say why volume stays empty (the page
// and Heatmap III show the same text). Production builds drop this block.
if (import.meta.env.DEV) {
  const w = devSourceWarning(import.meta.env)
  if (w) console.warn(`[volume] ${w}`)
}
