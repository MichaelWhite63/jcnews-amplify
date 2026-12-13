import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseVolumeSource } from '../volumeSource'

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
