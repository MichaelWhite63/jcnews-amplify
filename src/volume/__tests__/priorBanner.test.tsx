// Volume page "prior session" banner (CLAUDE_PROMPT_VOLUME_PRIOR_DAY_BANNER.md): solid amber, two lines, dated
// "Tue Dec 15"; not for the detector's own 'pre' session. Also the "As of" line, the dimming CSS and the colours.
// Run with the CSS stub: node --import tsx --import ./src/volume/__tests__/cssStub.mjs --test ...
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import type { VolumeFeed } from '../useVolumeFeed'
import VolumePage, { Banner, showsPriorSession } from '../VolumePage'
import { fmtSessionDay } from '../heatmap3/preMarket'
import { contrastRatio, emptyFeed, marketPhase, PRIOR_COLORS, type Phase } from '../volumeModel'

type Session = 'pre' | 'open' | 'closed'

function feedOf(phase: Phase, status: { sessionDate: string; asOf: string; session: Session } | null): VolumeFeed {
  const s = emptyFeed()
  s.loaded = true
  if (status) {
    s.status = { ...status, universeCount: null } as any
    s.sessionDate = status.sessionDate
    s.lastUpdateMs = Date.parse(status.asOf)
  }
  return {
    enabled: true, version: 1, state: s, watch: new Set(), phase, flaggedWatchCount: 0, titleCount: 0,
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

const CLOSE_TUE = { sessionDate: '2026-12-15', asOf: '2026-12-15T21:29:50Z', session: 'closed' as const }
const banner = (f: VolumeFeed) => renderToStaticMarkup(<Banner phase={f.phase} feed={f} />)

test('session day: an ET weekday, month and day; Monday morning shows Friday', () => {
  assert.equal(fmtSessionDay('2026-12-15'), 'Tue Dec 15')
  assert.equal(fmtSessionDay('2026-12-11'), 'Fri Dec 11')
  assert.equal(fmtSessionDay('2027-01-01'), 'Fri Jan 1')
  // Monday Dec 14, 07:13 ET: the stored session is Friday's, the phase is premarket, the banner names Friday.
  const fri = { sessionDate: '2026-12-11', asOf: '2026-12-11T21:30:00Z', session: 'closed' as const }
  const s = feedOf('loading', fri).state
  assert.equal(marketPhase(s, Date.parse('2026-12-14T12:13:00Z')), 'premarket')
  assert.match(banner(feedOf('premarket', fri)), /PRIOR SESSION — Fri Dec 11 closing volume/)
})

test('premarket showing the prior session: solid amber two-line banner, icon hidden, role=status', () => {
  const html = banner(feedOf('premarket', CLOSE_TUE))
  assert.match(html, /^<div class="vol-banner vol-banner--prior" role="status"><svg class="vol-prior-icon"[^>]*aria-hidden="true"/)
  assert.match(html, /<p class="vol-prior-title">PRIOR SESSION — Tue Dec 15 closing volume<\/p>/)
  assert.match(html, /<p class="vol-prior-detail">Market not open\. Today&#x27;s volume starts after 09:45 ET\.<\/p>/)
  assert.ok(!html.includes('dimmed'))
})

test("premarket in the detector's own 'pre' session: not prior-day data, the existing text", () => {
  const f = feedOf('premarket', { sessionDate: '2026-12-17', asOf: '2026-12-17T12:10:00Z', session: 'pre' })
  assert.equal(banner(f), '<p class="vol-banner">Market not open. Volume starts after 09:45 ET.</p>')
  assert.equal(showsPriorSession(f.phase, f.state.status), false)
})

test('offline with an earlier status: prior banner, "No volume data for today."', () => {
  const html = banner(feedOf('offline', CLOSE_TUE))
  assert.match(html, /vol-banner--prior/)
  assert.match(html, /PRIOR SESSION — Tue Dec 15 closing volume/)
  assert.match(html, /<p class="vol-prior-detail">No volume data for today\.<\/p>/)
})

test('offline without a status: the plain banner', () => {
  assert.equal(banner(feedOf('offline', null)), '<p class="vol-banner">No volume data for today.</p>')
})

test('other phases never get the prior banner', () => {
  for (const phase of ['warmup', 'live', 'stale', 'closed'] as Phase[]) {
    assert.ok(!banner(feedOf(phase, CLOSE_TUE)).includes('vol-banner--prior'), phase)
  }
})

test('"As of" line: dated and amber while prior data shows; unchanged otherwise; page is dimmed', () => {
  const props = (f: VolumeFeed) => ({
    feed: f, nowMs: Date.parse('2026-12-16T12:13:00Z'), displayTicker: (t: string) => t, interestFeed: [],
    renderStory: () => null, loadTickerNews: async () => [], onOpenNews: () => {}, focusTicker: null, onFocusHandled: () => {},
  })
  const pre = renderToStaticMarkup(<VolumePage {...props(feedOf('premarket', CLOSE_TUE))} />)
  assert.match(pre, /<span class="vol-asof--prior">As of <b>Tue Dec 15 16:29:50 ET<\/b> \(prior session\)<\/span>/)
  assert.match(pre, /class="viz vol vol--dim"/)
  assert.ok(!pre.includes('(premarket)'))
  const ownPre = renderToStaticMarkup(<VolumePage {...props(feedOf('premarket', { sessionDate: '2026-12-16', asOf: '2026-12-16T12:10:00Z', session: 'pre' }))} />)
  assert.match(ownPre, /As of <b>07:10:00 ET<\/b> \(premarket\)/)
  assert.ok(!ownPre.includes('vol-asof--prior'))
})

test('colours: CSS uses PRIOR_COLORS; text >= 4.5:1 in both themes', () => {
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  const hm3 = readFileSync(new URL('../heatmap3/heatmap3.css', import.meta.url), 'utf8')
  const c = PRIOR_COLORS
  assert.ok(css.includes(`background: ${c.fill}; color: ${c.text};`), 'solid fill + text')
  assert.ok(css.includes(`border: 2px solid ${c.accent}; border-left-width: 8px;`), 'thick left accent')
  // Heatmap III: the same solid weight, inverted neutral (amber means Medium importance on that map).
  assert.match(hm3, /\.hm3-banner--prior \{ border: 2px solid var\(--text-primary\); border-left-width: 8px; background: var\(--text-primary\); color: var\(--bg-primary\);/)
  assert.ok(css.includes(`.vol-asof--prior, .vol-asof--prior b { color: ${c.asOfDark};`))
  assert.equal(css.split(`.vol-asof--prior b { color: ${c.asOfLight}; }`).length - 1, 2, '.light and prefers light')
  assert.ok(!/vol-banner--prior[^}]*animation/.test(css) && !/hm3-banner--prior[^}]*animation/.test(hm3), 'static')
  assert.match(css, /\.vol-banner--prior \{ position: sticky; top: 0;/)
  assert.ok(contrastRatio(c.text, c.fill) >= 4.5)
  assert.ok(contrastRatio('#0d0f14', '#f0f2f8') >= 4.5 && contrastRatio('#f4f5f9', '#111827') >= 4.5, 'Heatmap III inverted pair')
  for (const bg of ['#0d0f14', '#181b25']) assert.ok(contrastRatio(c.asOfDark, bg) >= 4.5, `dark ${bg}`)
  for (const bg of ['#f4f5f9', '#ffffff']) assert.ok(contrastRatio(c.asOfLight, bg) >= 4.5, `light ${bg}`)
})

test('dimming fades and desaturates the rows, header, detail ratio, sparkline and panels', () => {
  const css = readFileSync(new URL('../volume.css', import.meta.url), 'utf8')
  const rule = css.match(/([^\n]*)\{ opacity: 0\.45; filter: grayscale\(0\.75\); \}/)
  assert.ok(rule, 'dim rule')
  for (const sel of ['.vol--dim .vol-list', '.vol--dim .vol-list-head', '.vol--dim .vol-detail .vol-ratio', '.vol--dim .vol-spark', '.vol--dim .vol-panel']) {
    assert.ok(rule![1].includes(sel), sel)
  }
})
