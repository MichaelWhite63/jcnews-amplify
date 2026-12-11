/**
 * Build-time switches for the Volume page. Written as plain comparisons on import.meta.env so a build with the
 * flag unset folds them to constants (same rule as isVolumePageEnabled: only the exact value 'true' turns it on).
 */
export const VOLUME_PAGE_ON: boolean = import.meta.env.VITE_VOLUME_PAGE === 'true'

/** LOCAL TESTING ONLY (vite dev): base URL of amplify/scripts/volume/dev-server.ts. Ignored in production builds. */
export const VOLUME_DEV_API: string | undefined = import.meta.env.DEV ? import.meta.env.VITE_VOLUME_DEV_API : undefined
