import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BYPASS_APPSYNC_WARNING, chooseVolumeSource, devSourceWarning, volumeSourceWarning } from '../volumeSource'

const DEV_API = 'http://localhost:8790'

test('flag off: nothing runs, whatever else is set', () => {
  for (const dev of [true, false]) {
    assert.deepEqual(chooseVolumeSource({ enabled: false, dev, devApi: DEV_API, sourceFlag: 'appsync' }), { kind: 'off' })
  }
})

test('production build: always AppSync; the dev API and the source switch are ignored', () => {
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: false, devApi: DEV_API }), { kind: 'appsync' })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: false, devApi: DEV_API, sourceFlag: 'dev' }), { kind: 'appsync' })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: false }), { kind: 'appsync' })
})

test('vite dev: the dev server when VITE_VOLUME_DEV_API is set (unchanged), unless VITE_VOLUME_SOURCE=appsync', () => {
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: DEV_API }), { kind: 'dev', url: DEV_API })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: ` ${DEV_API} ` }), { kind: 'dev', url: DEV_API })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: DEV_API, sourceFlag: 'appsync' }), { kind: 'appsync' })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: DEV_API, sourceFlag: ' AppSync ' }), { kind: 'appsync' })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: DEV_API, sourceFlag: 'dev' }), { kind: 'dev', url: DEV_API })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: DEV_API, sourceFlag: '' }), { kind: 'dev', url: DEV_API })
})

test('vite dev without a dev API: AppSync (unchanged)', () => {
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true }), { kind: 'appsync' })
  assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: '  ' }), { kind: 'appsync' })
})

// ── Local access bypass (VITE_ACCESS_DEV_BYPASS=1): signs in as a guest, which AppSync refuses on volume ──────────

const base = { enabled: true, dev: true, bypass: '1' }

test('bypass: the cjordan start flags pick the dev server, no warning', () => {
  const o = { ...base, devApi: DEV_API, sourceFlag: 'dev' }
  assert.deepEqual(chooseVolumeSource(o), { kind: 'dev', url: DEV_API })
  assert.equal(volumeSourceWarning(o), null)
})

test('bypass: VITE_VOLUME_SOURCE unset with a dev API defaults to the dev server, no warning', () => {
  for (const sourceFlag of [undefined, '', '  ']) {
    const o = { ...base, devApi: DEV_API, sourceFlag }
    assert.deepEqual(chooseVolumeSource(o), { kind: 'dev', url: DEV_API })
    assert.equal(volumeSourceWarning(o), null)
  }
})

test('bypass: an AppSync result is kept, with the warning (explicit appsync, or no dev API)', () => {
  for (const o of [
    { ...base, devApi: DEV_API, sourceFlag: 'appsync' },
    { ...base },
    { ...base, sourceFlag: 'dev' },          // dev asked for, but no dev API to use
    { ...base, devApi: ' ', sourceFlag: 'dev' },
  ]) {
    assert.deepEqual(chooseVolumeSource(o), { kind: 'appsync' }, JSON.stringify(o))
    assert.equal(volumeSourceWarning(o), BYPASS_APPSYNC_WARNING, JSON.stringify(o))
  }
  assert.match(BYPASS_APPSYNC_WARNING, /guest/)
  assert.match(BYPASS_APPSYNC_WARNING, /VITE_VOLUME_SOURCE=dev/)
  assert.ok(!/@/.test(BYPASS_APPSYNC_WARNING), 'no email in the warning')
})

test('no bypass, production build, or flag off: never a warning, choice unchanged', () => {
  for (const bypass of [undefined, '', '0', 'true', '1 ']) {
    assert.equal(volumeSourceWarning({ enabled: true, dev: true, bypass, sourceFlag: 'appsync' }), null, String(bypass))
    assert.equal(volumeSourceWarning({ enabled: true, dev: true, bypass }), null)
    assert.deepEqual(chooseVolumeSource({ enabled: true, dev: true, devApi: DEV_API }), { kind: 'dev', url: DEV_API })
  }
  assert.equal(volumeSourceWarning({ enabled: true, dev: false, bypass: '1' }), null, 'production build')
  assert.equal(volumeSourceWarning({ enabled: false, dev: true, bypass: '1' }), null, 'flag off')
  assert.deepEqual(chooseVolumeSource({ enabled: false, dev: true, bypass: '1' } as any), { kind: 'off' })
})

test('devSourceWarning reads the Vite env names', () => {
  assert.equal(devSourceWarning({ VITE_VOLUME_PAGE: 'true', VITE_ACCESS_DEV_BYPASS: '1' }), BYPASS_APPSYNC_WARNING)
  assert.equal(devSourceWarning({ VITE_VOLUME_PAGE: 'true', VITE_ACCESS_DEV_BYPASS: '1', VITE_VOLUME_DEV_API: DEV_API }), null)
  assert.equal(devSourceWarning({ VITE_VOLUME_PAGE: 'true', VITE_ACCESS_DEV_BYPASS: '1', VITE_VOLUME_DEV_API: DEV_API, VITE_VOLUME_SOURCE: 'dev' }), null)
  assert.equal(devSourceWarning({ VITE_ACCESS_DEV_BYPASS: '1' }), null, 'flag off')
  assert.equal(devSourceWarning({ VITE_VOLUME_PAGE: 'true' }), null, 'no bypass')
})
