/**
 * Which volume data source the UI uses (pure, tested in __tests__/volumeSource.test.ts):
 *   - volume flag off (VITE_VOLUME_PAGE not 'true'): nothing runs.
 *   - production build: always AppSync; VITE_VOLUME_DEV_API and VITE_VOLUME_SOURCE are ignored.
 *   - `vite dev` with VITE_VOLUME_DEV_API: the local dev server, unless VITE_VOLUME_SOURCE=appsync forces AppSync
 *     (so one .env.local can serve both: flip one line to test against a sandbox API).
 *   - `vite dev` without VITE_VOLUME_DEV_API: AppSync.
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
