/**
 * Which volume data source the UI uses (pure, tested in __tests__/volumeSource.test.ts):
 *   - volume flag off (VITE_VOLUME_PAGE not 'true'): nothing runs.
 *   - production build: always AppSync; VITE_VOLUME_DEV_API and VITE_VOLUME_SOURCE are ignored.
 *   - `vite dev` with VITE_VOLUME_DEV_API: the local dev server, unless VITE_VOLUME_SOURCE=appsync forces AppSync
 *     (so one .env.local can serve both: flip one line to test against a sandbox API).
 *   - `vite dev` without VITE_VOLUME_DEV_API: AppSync.
 *   - local access bypass (`vite dev` with VITE_ACCESS_DEV_BYPASS=1): the same choice. With VITE_VOLUME_DEV_API set
 *     and VITE_VOLUME_SOURCE unset it is already the dev server; when the choice is AppSync anyway,
 *     volumeSourceWarning() explains why the page stays empty (the bypass calls AppSync as a guest, and the volume
 *     operations refuse guests by design).
 */
export type VolumeSource = { kind: 'off' } | { kind: 'dev'; url: string } | { kind: 'appsync' }

export function chooseVolumeSource(o: {
  enabled: boolean
  /** import.meta.env.DEV */
  dev: boolean
  devApi?: string
  sourceFlag?: string
}): VolumeSource {
  if (!o.enabled) return { kind: 'off' }
  if (!o.dev) return { kind: 'appsync' }
  if (o.sourceFlag?.trim().toLowerCase() === 'appsync') return { kind: 'appsync' }
  const url = o.devApi?.trim()
  return url ? { kind: 'dev', url } : { kind: 'appsync' }
}

/** Shown in the volume status area and the console under the local bypass when the source is AppSync. No email. */
export const BYPASS_APPSYNC_WARNING =
  'Local access bypass: volume uses AppSync, which refuses the bypass (it signs in as a guest), so no volume data ' +
  'will load. Use the local dev source: run the volume dev server on port 8790 and start the UI with ' +
  'VITE_VOLUME_DEV_API=http://localhost:8790 VITE_VOLUME_SOURCE=dev (docs/volume/LOCAL_RUN.md).'

/**
 * The warning for the current settings, or null. Only under `vite dev` with the access bypass on
 * (VITE_ACCESS_DEV_BYPASS === '1', the same test as AccessProvider) and the volume source resolving to AppSync.
 */
export function volumeSourceWarning(o: {
  enabled: boolean
  dev: boolean
  /** import.meta.env.VITE_ACCESS_DEV_BYPASS */
  bypass?: string
  devApi?: string
  sourceFlag?: string
}): string | null {
  if (!o.enabled || !o.dev || o.bypass !== '1') return null
  return chooseVolumeSource(o).kind === 'appsync' ? BYPASS_APPSYNC_WARNING : null
}

/** volumeSourceWarning from a Vite env object (the volume components call it only under import.meta.env.DEV). */
export function devSourceWarning(env: {
  VITE_VOLUME_PAGE?: string; VITE_ACCESS_DEV_BYPASS?: string; VITE_VOLUME_DEV_API?: string; VITE_VOLUME_SOURCE?: string
}): string | null {
  return volumeSourceWarning({
    enabled: env.VITE_VOLUME_PAGE === 'true', dev: true, bypass: env.VITE_ACCESS_DEV_BYPASS,
    devApi: env.VITE_VOLUME_DEV_API, sourceFlag: env.VITE_VOLUME_SOURCE,
  })
}
