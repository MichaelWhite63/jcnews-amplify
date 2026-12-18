// Watchlist Heatmap III render tests (HEATMAP_III_DESIGN.md): markup with the flag on, live and pre-market, NEW
// markers, the compact layout (no List / ALERTS rows, no Needs attention) with the bottom news ticker (Michael,
// Dec 17), the curve's news flags; plus "no sound" over the Heatmap III sources.
;(globalThis as any).__VITE_ENV__ = { DEV: false, VITE_VOLUME_PAGE: 'true', VITE_HEATMAP_III: 'true' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { FEED, NOW_MS, WATCHING, displayTicker, loadHeatmap, seedSize } from './heatmapHarness'
import { buildUniverse, DetectorSim, generateSpikes } from '../../../amplify/scripts/volume/fakeModel'
import { etToUtcMs } from '../../../amplify/functions/volume-ingest/volumeCore'
import type { VolumeFeed } from '../useVolumeFeed'
import { applyBatch, emptyFeed, marketPhase, recomputeFlags, titleCount, watchFlaggedCount, type Phase } from '../volumeModel'
import { LAST_SEEN_KEY } from '../heatmap3/lastSeen'
import { headlineOf, sectionTip } from '../../heatmapHeadlineTip'

const watch = new Set(WATCHING)

function feedFor(date: string, untilMinute: number, phase?: Phase): VolumeFeed {
  const universe = buildUniverse({ size: 600, seed: 7, scenario: 'normal', include: watch })
  const sim = new DetectorSim({ date, scenario: 'normal', universe, spikes: generateSpikes(date, universe, 50, 7) })
  const s = emptyFeed()
  s.loaded = true
  for (let m = 585; m <= untilMinute; m++) {
    const at = etToUtcMs(date, m)
    applyBatch(s, sim.poll(at, watch), at)
    recomputeFlags(s, watch)
  }
  const ph = phase ?? marketPhase(s, NOW_MS)
  return {
    enabled: true, version: 1, state: s, watch, phase: ph,
    flaggedWatchCount: watchFlaggedCount(s, watch), titleCount: titleCount(s, watch, ph),
    crossSeq: 0, lastCrossed: [], error: null, transportKind: 'dev',
  }
}

const load = loadHeatmap

function withStorage<T>(items: Record<string, string>, f: () => T): T {
  const store = new Map(Object.entries(items))
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  try { return f() } finally { delete (globalThis as any).localStorage }
}

const boxes = (html: string) => [...html.matchAll(/<button class="viz-box([^"]*)" style="([^"]*)" aria-label="([^"]*)"/g)]
  .map(m => ({ cls: m[1], style: m[2], label: m[3] }))

async function render(volumeFeed: VolumeFeed, size = { w: 900, h: 520 }, storage: Record<string, string> = {}, feed = FEED) {
  const { WatchlistHeatmapIII, renderToStaticMarkup, createElement } = await load()
  const viz = { feed, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  seedSize(size)
  try {
    return withStorage(storage, () => renderToStaticMarkup(createElement(WatchlistHeatmapIII, { ...viz, volumeFeed, headlineTip: { headlineOf, sectionTip } })))
  } finally { seedSize(null) }
}

test('Heatmap III live: red / amber tiles, gauge, price, headline age, vol since headline, strip, legend, live region', async () => {
  const html = await render(feedFor('2026-12-11', 640))
  const b = boxes(html)
  assert.equal(b.length, 5, 'one box per ticker with High / Medium news')
  assert.match(html, /class="viz-sec hm3-high"/)
  assert.match(html, /class="viz-sec hm3-mid"/)
  assert.ok(!/class="viz-sec (high|mid)"/.test(html), 'no red / amber importance fill')
  assert.ok(!/ new"|viz-box new/.test(html), 'no 2-minute glow class')
  assert.match(html, /class="vstripe /)
  assert.match(html, /class="vbp vbp-live"/)
  assert.match(html, /class="hm3-meta"/)
  assert.match(html, /class="hm3-age fresh">\dm</, 'bold age while under 15 min')
  const nvda = b.find(x => x.label.startsWith('NVDA'))!
  assert.match(nvda.label, /^NVDA: 2 High, 1 Medium\. 3 new since you last opened it\. High headline 1m ago \(10:39 AM\)\. Vol since headline: too soon\./)
  assert.match(nvda.label, /Last 15 min (\d+\.\dx|n\/a)/)
  const aapl = b.find(x => x.label.startsWith('AAPL'))!
  assert.match(aapl.label, /High headline 4m ago/)
  assert.match(html, /<section class="hm3-ticker" role="region" aria-label="Latest High and Medium news">/)
  assert.match(html, /<p class="hm3-sr" aria-live="polite"><\/p>/)
  assert.ok(!html.includes('hm3-banner'), 'no pre-open banner while live')
  assert.ok(!/caused|because of|driven by/i.test(html), 'volume after a headline is timing only')
})

test('compact layout: no List row, no ALERTS row, no Needs attention (Michael, Dec 17)', async () => {
  const html = await render(feedFor('2026-12-11', 640))
  for (const gone of ['List:', 'Group by list', 'Edit lists', 'Lists:', 'Alerts', 'Mute alerts', 'Visual only', 'Mark all seen',
    'Needs attention', 'Half-life', 'HALF-LIFE', 'Apply order', 'How is this ranked', 'hm3-strip', 'hm3-chip', 'hm3-bar', 'hm3-lists',
    'hm3-flash', 'hm3-group', 'score =']) {
    assert.ok(!html.includes(gone), gone)
  }
  assert.match(html, /role="group" aria-label="Watchlist news heatmap"/, 'no list name in the label')
  assert.match(html, /Click a box or a news ticker item to list its High and Medium stories here\. Opening a box marks its stories seen\./)
})

test('news ticker: last on the page, after the map; no gauge legend, status line or quiet-names line', async () => {
  const html = await render(feedFor('2026-12-11', 640))
  const map = html.indexOf('aria-label="Watchlist news heatmap"')
  const ticker = html.indexOf('class="hm3-ticker"')
  assert.ok(map >= 0 && ticker > map, `${map} ${ticker}`)
  assert.ok(!/Volume gauge \(inside each box\)|vstripe-legend|vstripe-status/.test(html), 'gauge legend and status line removed')
  assert.ok(!html.includes('viz-quiet') && !html.includes('No High or Medium news in the last 30 min:'), 'quiet-names line removed')
  assert.ok(!html.slice(ticker).includes('class="viz-'), 'nothing visible after the ticker')
  assert.match(html, /<span class="hm3-ticker-label">Latest news<\/span><div class="hm3-ticker-view">/)
})

test('no volume-only tiles: heavy volume without High / Medium news adds nothing under the map (Michael, Dec 18)', async () => {
  const vf = feedFor('2026-12-11', 640)
  const t = [...watch].find(x => vf.state.latest.has(x) && !FEED.some(r => r.ticker === x && Number(r.importance) <= 6 && NOW_MS - Date.parse(r.publishedDate) < 30 * 60000))!
  vf.state.latest.set(t, { ...vf.state.latest.get(t)!, cumRatio: 5 })
  const html = await render(vf)
  assert.ok(!/vonly|Volume, no news|>No news</.test(html))
  assert.match(html, /<p class="hm3-sr" aria-live="polite"><\/p><div><section class="hm3-ticker"/, 'the news ticker is the first thing under the map')
  assert.equal(boxes(html).some(b => b.label.startsWith(`${displayTicker(t)}:`)), false, t)
  // With no news at all the page keeps its empty message, whatever the volume.
  const empty = await render(vf, undefined, {}, [])
  assert.match(empty, /No activity yet this session\./)
  assert.ok(!/viz-map/.test(empty))
})

test('news ticker items: High / Medium stories in the window, newest first, red / amber text (no pill), bold ticker, headline, age', async () => {
  const html = await render(feedFor('2026-12-11', 640))
  const bar = html.match(/<section class="hm3-ticker".*?<\/section>/s)![0]
  const buttons = [...bar.matchAll(/<button class="hm3-ticker-item (hm3-ticker-high|hm3-ticker-mid)" aria-pressed="(true|false)" title="([^"]*)" aria-label="([^"]*)"/g)]
  const labels = buttons.map(m => m[4])
  assert.deepEqual(labels.map(l => l.split(', ').slice(0, 2).join(' ')).slice(0, 6), ['High NVDA', 'High MEI', 'High AAPL', 'High NVDA', 'Medium TSLA', 'Medium NVDA'],
    'stories, not tickers: NVDA appears three times')
  assert.ok(labels.length > 6, 'no fixed count: every story in the window')
  assert.equal(labels[0], 'High, NVDA, Nvidia wins new data-centre order, 1m ago, 3 new since you last opened it')
  assert.match(bar, /title="Nvidia wins new data-centre order"/, 'full headline in the tooltip')
  // No High / Medium pill (Michael, Dec 17): the level is the item's colour class and stays in the accessible name.
  assert.match(bar, /<button class="hm3-ticker-item hm3-ticker-high"[^>]*><b>NVDA<\/b><span class="hm3-ticker-hl">Nvidia wins new data-centre order<\/span><span class="hm3-age fresh">1m<\/span><span class="hm3-new">3 new<\/span><\/button>/)
  assert.match(bar, /<button class="hm3-ticker-item hm3-ticker-mid"[^>]*><b>TSLA<\/b>/)
  assert.equal(buttons.length, labels.length)
  for (const m of buttons) assert.equal(m[1], m[4].startsWith('High, ') ? 'hm3-ticker-high' : 'hm3-ticker-mid', m[4])
  assert.ok(buttons.some(m => m[1] === 'hm3-ticker-mid'), 'a Medium item is present')
  assert.ok(!/hm3-tag/.test(bar), 'no High / Medium pill in the ticker')
  assert.ok(!/<button[^>]*>[^]*?>(High|Medium)<\/span>/.test(bar), 'no High / Medium text inside an item')
  assert.ok(!/Microsoft low-importance/.test(bar), 'Low never appears')
  assert.ok(!/Coty story outside/.test(bar), 'the 30 min window is respected')
  assert.ok(!/hm3-pct|vbp|\$\d|▲|▼/.test(bar), 'no price, change or volume on ticker items')
  assert.equal((bar.match(/class="hm3-ticker-list"/g) ?? []).length, 1, 'one list, no duplicate copy for a loop')
  assert.equal(new Set(labels).size, labels.length, 'nothing shown twice')
  const mins = labels.map(l => Number(l.match(/, (\d+)m ago/)?.[1] ?? 0))
  assert.deepEqual(mins, [...mins].sort((x, y) => x - y), 'newest first')
})

test('news ticker: empty state keeps the one-line bar with its label', async () => {
  const lowOnly = FEED.filter(r => r.ticker === 'MSFT US')
  const html = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 }, {}, lowOnly)
  assert.match(html, /<section class="hm3-ticker" role="region" aria-label="Latest High and Medium news"><span class="hm3-ticker-label">Latest news<\/span><div class="hm3-ticker-view"><p class="hm3-ticker-empty">No High or Medium news in the last 30 min\.<\/p><\/div><\/section>/)
  const session = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 }, { watchlistHeatmap3Window: 'session' }, lowOnly)
  assert.match(session, /No High or Medium news this session\./)
})

// A minimal hooks stub (no DOM library in this repo): calls a component directly, keeps its state between calls, and
// skips effects, so a test can call the onClick / onSelect props it returned and render again.
function hooked<P>(C: (p: P) => any, props: P) {
  const React = createRequire(import.meta.url)('react')
  const internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED
  const slots: any[] = []
  return () => {
    let i = 0
    const prev = internals.ReactCurrentDispatcher.current
    internals.ReactCurrentDispatcher.current = {
      useState: (init: any) => {
        const k = i++
        if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init
        return [slots[k], (v: any) => { slots[k] = typeof v === 'function' ? v(slots[k]) : v }]
      },
      useRef: (init: any) => { const k = i++; if (!(k in slots)) slots[k] = { current: init }; return slots[k] },
      useMemo: (f: () => any) => { i++; return f() },
      useCallback: (f: any) => { i++; return f },
      useEffect: () => { i++ },
      useLayoutEffect: () => { i++ },
    }
    try { return C(props) } finally { internals.ReactCurrentDispatcher.current = prev }
  }
}
function findAll(node: any, pred: (el: any) => boolean, out: any[] = []): any[] {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out }
  if (!node || typeof node !== 'object' || !node.props) return out
  if (pred(node)) out.push(node)
  findAll(node.props.children, pred, out)
  return out
}

test('news ticker: clicking an item selects that ticker like its tile (side panel opens, NEW clears)', async () => {
  const { WatchlistHeatmapIII, renderToStaticMarkup } = await load()
  const { NewsTicker } = await import('../heatmap3/NewsTicker')
  const vf = feedFor('2026-12-11', 640)
  const viz = { feed: FEED, nowMs: NOW_MS, watching: WATCHING, displayTicker, renderStory: () => null }
  const store = new Map<string, string>()
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  try {
    const page = hooked(WatchlistHeatmapIII as any, { ...viz, volumeFeed: vf, headlineTip: { headlineOf, sectionTip } })
    const tickerEl = () => findAll(page(), el => el.type === NewsTicker)[0]
    const t1 = tickerEl()
    assert.equal(t1.props.sel, null)
    // The ticker's own buttons call onSelect with the item's ticker.
    let picked: string | null = null
    const bar = hooked(NewsTicker as any, { ...t1.props, onSelect: (t: string) => { picked = t } })()
    const buttons = findAll(bar, el => el.type === 'button' && String(el.props.className).startsWith('hm3-ticker-item '))
    assert.ok(buttons.length > 0)
    buttons[0].props.onClick()
    assert.equal(picked, 'NVDA US')
    // ...which is the page's tile selection: the side panel lists NVDA, the item is pressed, the name is marked seen.
    t1.props.onSelect('NVDA US')
    const tree = page()
    assert.equal(findAll(tree, el => el.type === NewsTicker)[0].props.sel, 'NVDA US')
    const html = renderToStaticMarkup(tree)
    assert.match(html, /<aside class="viz-side"><h3>NVDA<\/h3>/)
    assert.match(html, /<button class="hm3-ticker-item hm3-ticker-high" aria-pressed="true"[^>]*aria-label="High, NVDA, /)
    assert.ok(JSON.parse(store.get(LAST_SEEN_KEY)!)['NVDA US'] > 0, 'opening it marks it seen (its NEW clears)')
  } finally { delete (globalThis as any).localStorage }
})

test('Equity News ticker: the same bar for the whole session, the open ticker pressed, no NEW; a click passes the ticker on', async () => {
  const { renderToStaticMarkup, createElement } = await load()
  const { default: EquityNewsTicker } = await import('../heatmap3/EquityNewsTicker')
  const { NewsTicker } = await import('../heatmap3/NewsTicker')
  let picked: string | null = null
  const props = { feed: FEED, nowMs: NOW_MS, sel: 'AAPL US', displayTicker, headlineOf, onSelect: (t: string) => { picked = t } }
  const html = renderToStaticMarkup(createElement(EquityNewsTicker, props))
  assert.match(html, /^<section class="hm3-ticker" role="region" aria-label="Latest High and Medium news"><span class="hm3-ticker-label">Latest news<\/span>/)
  const items = [...html.matchAll(/aria-pressed="(true|false)"[^>]*aria-label="(\w+), (\w+), /g)]
  assert.deepEqual(items.slice(0, 5).map(m => `${m[2]} ${m[3]}`), ['High NVDA', 'High MEI', 'High AAPL', 'High NVDA', 'Medium TSLA'], 'newest first')
  for (const m of items) assert.equal(m[1], String(m[3] === 'AAPL'), m[3])
  assert.match(html, /Coty story outside/, 'whole session, not the last 30 min')
  assert.ok(!/Microsoft low-importance/.test(html), 'Low never appears')
  assert.ok(!/hm3-new|new since you last/.test(html), 'no NEW without tiles')
  const el = hooked(EquityNewsTicker as any, props)()
  assert.equal(el.type, NewsTicker)
  findAll(hooked(NewsTicker as any, el.props)(), e => e.type === 'button')[0].props.onClick()
  assert.equal(picked, 'NVDA US')
  assert.match(renderToStaticMarkup(createElement(EquityNewsTicker, { ...props, feed: [] })), /No High or Medium news this session\./)
})

test('news ticker style: 0.9rem text in a 36px line, red / amber item text by theme, neutral label and bullet (Michael, Dec 17)', () => {
  const css = readFileSync(new URL('../heatmap3/newsTicker.css', import.meta.url), 'utf8')
  assert.match(css, /\.hm3-ticker \{[^}]*height: 36px;[^}]*font-size: 0\.9rem;/)
  assert.match(css, /\.hm3-ticker-item\.hm3-ticker-high \{ color: var\(--hm3-flag-high\); \}/)
  assert.match(css, /\.hm3-ticker-item\.hm3-ticker-mid \{ color: var\(--hm3-flag-mid\); \}/)
  // Dark: #f87171 / #fbbf24; light (class or system preference): #dc2626 / #b45309.
  assert.match(css, /^\.hm3-ticker \{[^}]*--hm3-flag-high: #f87171; --hm3-flag-mid: #fbbf24;/m)
  assert.match(css, /:root\.light \.hm3-ticker \{[^}]*--hm3-flag-high: #dc2626; --hm3-flag-mid: #b45309;/)
  assert.match(css, /:root:not\(\.dark\) \.hm3-ticker \{[^}]*--hm3-flag-high: #dc2626; --hm3-flag-mid: #b45309;/)
  assert.match(css, /\.hm3-ticker \{[^}]*color: var\(--text-primary\);/, 'the "Latest news" label stays --text-primary')
  assert.match(css, /\.hm3-ticker-sep \{[^}]*color: var\(--text-muted\);/, 'neutral bullet')
})

test('news ticker: stands still; moves one slot only for a new story (no loop, nothing rerun)', () => {
  const css = readFileSync(new URL('../heatmap3/newsTicker.css', import.meta.url), 'utf8')
  assert.ok(!/hm3-ticker-run|@keyframes hm3-ticker|animation: hm3-ticker|translateX\(-50%\)/.test(css), 'no looping animation')
  assert.match(css, /\.hm3-ticker-view \{[^}]*overflow-x: auto;/, 'older stories reachable by sideways scroll / Tab')
  const src = readFileSync(new URL('../heatmap3/NewsTicker.tsx', import.meta.url), 'utf8')
  assert.ok(!/aria-hidden=\{dup|infinite|iterations/.test(src), 'no duplicate copy and no repeating animation')
  assert.match(src, /const n = arrivals\(prev, keys\)/, 'moves by the number of new stories at the front')
  assert.match(src, /if \(reducedMotion\(\) \|\| typeof list\.animate !== 'function'\) return/, 'no movement under reduced motion')
  assert.ok(!/aria-live/.test(src), 'ticker changes are not announced')
})

test('Heatmap III pre-market: banner, previous-session values labelled, no vol since headline', async () => {
  const pre = feedFor('2026-12-10', 959, 'premarket')
  const html = await render(pre)
  assert.match(html, /<p class="hm3-banner hm3-banner--prior" role="status"><span class="hm3-prior-icon" aria-hidden="true">⚠<\/span>Pre-market\. Volume is scored from 9:45 AM ET; values shown are the Dec 10 close\.<\/p>/)
  assert.match(html, /class="vbp vbp-prevClose"/)
  assert.match(html, /prev close/)
  const b = boxes(html)
  assert.match(b[0].label, /Vol since headline: market not open yet\./)
  assert.match(b[0].label, /Last 15 min n\/a \(before the open\)\./)
  assert.match(b[0].label, /Prev close \(Dec 10 close\): volume \d+\.\dx normal\./)
  assert.match(html, /values shown are the Dec 10 close/)
})

test('NEW markers: none for a name opened after its stories (fake localStorage)', async () => {
  const html = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 }, { [LAST_SEEN_KEY]: JSON.stringify({ 'NVDA US': NOW_MS }) })
  const nvda = boxes(html).find(x => x.label.startsWith('NVDA'))!
  assert.ok(!/new since you last opened/.test(nvda.label))
  const aapl = boxes(html).find(x => x.label.startsWith('AAPL'))!
  assert.match(aapl.label, /2 new since you last opened it/)
  assert.match(html, /class="hm3-new hm3-newbox"[^>]*>2 new</)
})

test('lists gone: a list picked earlier (old localStorage) no longer filters; the whole watchlist shows', async () => {
  const lists = { lists: [{ id: 'a', name: 'Chips', tickers: ['NVDA US', 'AMD US'] }], selected: 'a' }
  const html = await render(feedFor('2026-12-11', 640), { w: 900, h: 520 }, { 'heatmap3.lists': JSON.stringify(lists), 'heatmap3.group': 'on' })
  assert.equal(boxes(html).length, 5)
  assert.ok(!html.includes('Chips'))
})

test('side panel: curve with news flags, a band from the lead headline, labelled time bases', async () => {
  const { SideVolume, renderToStaticMarkup, createElement } = await load()
  const { tileModel } = await import('../heatmap3/viewModel')
  const { sessionBasis } = await import('../heatmap3/preMarket')
  const vf = feedFor('2026-12-11', 640)
  const basis = sessionBasis(vf, NOW_MS)
  const ctx = { state: vf.state, watch: vf.watch, phase: vf.phase, nowMs: NOW_MS, basis, seen: {} }
  const stories = [
    { level: 'High' as const, ms: NOW_MS - 30 * 60000, headline: 'Big news' },
    { level: 'Medium' as const, ms: NOW_MS - 28 * 60000, headline: 'Follow-up' },
    { level: 'Medium' as const, ms: NOW_MS - 10 * 60000, headline: 'Later' },
  ]
  // The watchlist name with the largest normal volume (the fake universe makes some names thin).
  const t = [...watch].filter(x => vf.state.latest.has(x)).sort((a, b) => (vf.state.latest.get(b)!.baseCumVol ?? 0) - (vf.state.latest.get(a)!.baseCumVol ?? 0))[0]
  const m = tileModel(ctx, t, stories)
  const html = renderToStaticMarkup(createElement(SideVolume, { m, state: vf.state, basis, stories, displayTicker }))
  assert.match(html, /<rect class="vol-spark-band"/)
  const flags = [...html.matchAll(/<g class="vol-spark-flag (High|Medium)"><title>([^<]*)<\/title>/g)].map(x => [x[1], x[2]])
  assert.equal(flags.length, 2, '10:10 and 10:12 share one flag (closer than 5 min)')
  assert.equal(flags[0][0], 'High')
  assert.match(flags[0][1], /^High 10:10 AM: Big news\nMedium 10:12 AM: Follow-up$/)
  assert.match(html, /aria-label="[A-Z]+: cumulative volume today against normal\. \d+ spikes? today\. News: High 10:10 AM, Medium 10:12 AM; Medium 10:30 AM\."/)
  assert.match(html, /Vol \d+\.\dx since 10:10 AM headline/)
  assert.match(html, /Lead headline: High headline 30m ago \(10:10 AM\)/)
  assert.match(html, /Volume <b>\d+\.\dx<\/b> normal · \w+ · flag level 1\.2x · today/)
})

test('no sound anywhere in Heatmap III (decision 1)', () => {
  const dir = new URL('../heatmap3/', import.meta.url)
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), 'utf8')
    assert.ok(!/\bAudio\b|AudioContext|speechSynthesis|new Notification|Notification\.requestPermission|navigator\.vibrate|\.mp3|\.wav/.test(src), f)
  }
})
