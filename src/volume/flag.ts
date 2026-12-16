import { chooseVolumeSource, devSourceWarning } from './volumeSource'

/**
 * Build-time switches for the Volume page. Written as plain comparisons on import.meta.env so a build with the
 * flag unset folds them to constants (same rule as isVolumePageEnabled: only the exact value 'true' turns it on).
 */
export const VOLUME_PAGE_ON: boolean = import.meta.env.VITE_VOLUME_PAGE === 'true'

/**
 * Watchlist Heatmap III (docs/volume/HEATMAP_III_DESIGN.md): its own switch on top of VITE_VOLUME_PAGE, because
 * Heatmap II is live in production with VITE_VOLUME_PAGE=true and a screen gated only by that flag would appear for
 * every user at the next push to main. Michael turns VITE_HEATMAP_III on in the Amplify Console when ready.
 */
export const HEATMAP_III_ON: boolean = import.meta.env.VITE_VOLUME_PAGE === 'true' && import.meta.env.VITE_HEATMAP_III === 'true'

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
// and Heatmap II show the same text). Production builds drop this block.
if (import.meta.env.DEV) {
  const w = devSourceWarning(import.meta.env)
  if (w) console.warn(`[volume] ${w}`)
}
