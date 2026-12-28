import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import UsageDashboard from '../UsageDashboard'
import { SAMPLE_USAGE_DASHBOARD } from '../sampleData'
import { formatDuration, formatEtDateTime } from '../format'
import { readFileSync } from 'node:fs'

test('sample dashboard is labeled and shows users, screens, and ET times', () => {
  const html = renderToStaticMarkup(createElement(UsageDashboard, {
    data: SAMPLE_USAGE_DASHBOARD,
    loading: false,
    error: null,
    sample: true,
    from: SAMPLE_USAGE_DASHBOARD.from,
    to: SAMPLE_USAGE_DASHBOARD.to,
    onRange: () => {},
    onRefresh: () => {},
  }))
  assert.match(html, /Sample data — not live usage/)
  assert.match(html, /alex.sample@example.com/)
  assert.match(html, /Equity News/)
  assert.match(html, /Timeline/)
  assert.match(html, /Volume/)
  assert.match(html, /Sector Map/)
  assert.match(html, /Watchlist/)
  assert.match(html, /Heatmap/)
  assert.match(html, /America\/New_York/)
  assert.match(html, /Refresh/)
  assert.doesNotMatch(html, /token=/)
})

test('format helpers use Eastern time and compact durations', () => {
  assert.equal(formatDuration(45_000), '45s')
  assert.equal(formatDuration(125_000), '2m 5s')
  assert.equal(formatDuration(3_720_000), '1h 2m')
  assert.match(formatEtDateTime(Date.parse('2026-12-28T17:42:00Z')), /ET$/)
  assert.match(formatEtDateTime(Date.parse('2026-12-28T17:42:00Z')), /Dec 28, 2026/)
})

test('preview page is a separate entry that does not boot the news app', () => {
  const html = readFileSync(new URL('../../../usage-preview.html', import.meta.url), 'utf8')
  assert.match(html, /src\/usage\/previewMain.tsx/)
  const preview = readFileSync(new URL('../previewMain.tsx', import.meta.url), 'utf8')
  assert.match(preview, /SAMPLE_USAGE_DASHBOARD/)
  assert.match(preview, /sample/)
})
