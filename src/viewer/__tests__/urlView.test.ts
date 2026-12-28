import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isKnownView, knownViewInSearch, normalizeViewParam, viewFromParam, viewFromSearch } from '../urlView'

test('?view=volume opens the Volume page only when the Volume page is enabled', () => {
  assert.equal(viewFromSearch('?ticker=AMZN+US&view=volume', true), 'volume')
  assert.equal(viewFromSearch('?ticker=AMZN+US&view=VOLUME', true), 'volume')
  assert.equal(viewFromSearch('?ticker=AMZN+US&view=volume', false), 'db')
})

test('?view= aliases for the other main views; missing or unknown -> Equity News (db)', () => {
  assert.equal(viewFromParam('news', true), 'db')
  assert.equal(viewFromParam('db', true), 'db')
  assert.equal(viewFromParam('timeline', true), 'watchlist_timeline')
  assert.equal(viewFromParam('watchlist', true), 'interest_list')
  assert.equal(viewFromParam('sector', true), 'sector_map')
  assert.equal(viewFromParam('sector_map', true), 'sector_map')
  assert.equal(viewFromParam('heatmap', true), 'watchlist_heatmap3')
  assert.equal(viewFromParam('usage', true), 'usage')
  assert.equal(viewFromSearch('?ticker=AMZN+US', true), 'db')
  assert.equal(viewFromParam('bogus', true), 'db')
  assert.equal(viewFromParam('<script>', true), 'db')
  assert.equal(viewFromParam(null, true), 'db')
  assert.equal(viewFromParam('', true), 'db')
})

test('view names on handoff messages: short [a-z0-9_] words, known aliases only', () => {
  assert.equal(normalizeViewParam(' Volume '), 'volume')
  assert.equal(normalizeViewParam('a b'), undefined)
  assert.equal(normalizeViewParam('x'.repeat(33)), undefined)
  assert.equal(normalizeViewParam(42), undefined)
  assert.equal(isKnownView('volume'), true)
  assert.equal(isKnownView('bogus'), false)
  assert.equal(knownViewInSearch('?ticker=AMZN+US&view=volume'), 'volume')
  assert.equal(knownViewInSearch('?ticker=AMZN+US&view=bogus'), undefined)
  assert.equal(knownViewInSearch('?ticker=AMZN+US'), undefined)
})
