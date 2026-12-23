import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { navGroups } from '../../NavMenu'
import SignalTrialPage from '../signals/SignalTrialPage'
import { afterText, etfText, parseDoc, rowsFor, tally, type SignalAlert, type SignalDay, type SignalDoc } from '../signals/signalModel'
import { appsyncSignalLoader } from '../signals/useSignalTrial'

const alert = (o: Partial<SignalAlert>): SignalAlert => ({
  id: `d:now:${o.ticker}`, rule: 'now', ticker: 'AAA', e: 100, time: '11:10', category: 'company', dir: 1, price: 10, movePct: 5.2, moveDays: 2.4,
  dayPct: 6, volX: 8.1, marketVolX: 0.9, etf: 'XBI', etfPct: 0.1, etfDays: 0.05, etfSame: true, etfFit: 0.6, relatedMoving: 1, relatedVolX: 1,
  related: [], before1015: false, group: null, headlines: [], news: [], ...o,
})
const count = (n: number, important: number) => ({ n, important, anyNews: important, after1015: n - 1, importantAfter1015: important })
const dayRow = (date: string, complete: boolean): SignalDay => ({ date, complete, messages: 2, rules: { 'now.company': count(4, 1), 'now.sector': count(2, 0) } })
const doc: SignalDoc = {
  v: 1, sessionDate: '2026-12-22', asOf: '2026-12-22T20:00:00Z', phase: 'live', market: [{ from: '14:01', to: '14:05', peak: 2.1 }],
  days: [dayRow('2026-12-21', true), dayRow('2026-12-22', false)],
  alerts: [
    alert({ ticker: 'SOLO', news: [{ at: '2026-12-22T17:34:00Z', kind: 'important', h: 'Solo to be acquired', mins: 84, byNextClose: true }] }),
    alert({ ticker: 'STNE', category: 'sector', group: 'now1', e: 30, time: '10:00', before1015: true }),
    alert({ ticker: 'XP', category: 'sector', group: 'now1', e: 31, time: '10:01' }),
    alert({ ticker: 'MKT', category: 'market', e: 272 }),
    alert({ ticker: 'LST', id: 'd:list:LST', rule: 'list', e: 200 }),
  ],
  groups: [{
    id: 'now1', rule: 'now', name: 'Brazilian stocks', dir: -1, count: 9, tickers: ['STNE', 'XP'], others: [{ t: 'PAGS', pct: -3.1, volX: 9 }],
    time: '10:00', e: 30, etf: 'EWZ', etfPct: -2.97, etfDays: -1.4, etfSame: true, etfFit: 0.83,
    headlines: [{ at: '2026-12-22T11:38:00Z', t: null, h: 'Brazilian Markets Set for Selloff', after: false }],
  }],
}
const trial = (o = {}) => ({ allowed: true, doc, failed: false, date: null, setDate() {}, ...o })
const html = (o = {}) => renderToStaticMarkup(createElement(SignalTrialPage, { trial: trial(o), onSelectTicker() {} }))

test('a sector group is one line; market alerts are not in the trader list', () => {
  const rows = rowsFor(doc, 'now')
  assert.deepEqual(rows.map(r => r.kind), ['company', 'sector'], 'newest first')
  assert.equal(rows[1].kind === 'sector' && rows[1].alerts.length, 2)
  assert.deepEqual(rowsFor(doc, 'list').map(r => r.key), ['d:list:LST'])
})

test('page: sector line with its headline, ETF, news after the alert, the 10:15 mark, and the market section', () => {
  const h = html()
  assert.match(h, /Brazilian stocks, 9 names/)
  assert.match(h, /News that may explain it.*Brazilian Markets Set for Selloff/)
  assert.match(h, /EWZ −3\.0%, moving the same way/)
  assert.match(h, /1 hour later/)
  assert.doesNotMatch(h, /could not be read/)
  assert.match(html({ doc: { ...doc, newsOk: false } }), /could not be read/)
  assert.match(h, /Solo to be acquired/)
  assert.match(h, /Before 10:15/)
  assert.match(h, /not counted as alerts \(1\).*MKT 11:10/)
  assert.match(h, /Volume Alerts/)
})

test('the score counts finished days only', () => {
  const t = tally(doc.days, 'now')
  assert.deepEqual([t.days, t.company, t.sector, t.companyAfter1015],
    [1, { alerts: 4, important: 1 }, { alerts: 2, important: 0 }, { alerts: 3, important: 1 }])
  assert.match(html(), /1 of 4 \(25%\)/)
})

test('texts: ETF hardly moving / other way / no data; time after the alert', () => {
  const x = { etf: 'KBE', etfPct: -0.27, etfDays: -0.2, etfSame: true, etfFit: 0.6 }
  assert.equal(etfText(x), 'Closest ETF: KBE −0.3%, hardly moving')
  assert.equal(etfText({ ...x, etfFit: 0.21 }), 'No sector ETF tracks this closely')
  assert.equal(etfText({ ...x, etfDays: 1, etfSame: false }), 'Closest ETF: KBE −0.3%, moving the other way')
  assert.equal(etfText({ ...x, etfPct: null }), 'Closest ETF: KBE, no data')
  assert.deepEqual([afterText(12), afterText(60), afterText(960), afterText(4000)], ['12 min later', '1 hour later', '16 hours later', '3 days later'])
})

test('document parsing: string, double string, object; anything else is null', () => {
  assert.ok(parseDoc(doc) && parseDoc(JSON.stringify(doc)) && parseDoc(JSON.stringify(JSON.stringify(doc))))
  for (const bad of [null, undefined, '{', 'x', 3, {}, { ...doc, v: 2 }, { ...doc, alerts: null }]) assert.equal(parseDoc(bad), null)
})

test('the menu item exists only for a viewer', () => {
  const views = (on?: boolean) => navGroups(true, on).flat().map(i => i.view)
  assert.ok(!views().includes('signal_trial'))
  assert.ok(!views(false).includes('signal_trial'))
  assert.ok(views(true).includes('signal_trial'))
})

test('loader: a backend without the operation is "no trial"; errors are thrown, not shown as data', async () => {
  assert.equal(await appsyncSignalLoader({ queries: {} }, () => ({}))(null), null)
  const seen: unknown[] = []
  const ok = { queries: { getSignalTrial: async (...a: unknown[]) => { seen.push(a); return { data: { allowed: false, sessionDate: null, doc: null } } } } }
  assert.equal((await appsyncSignalLoader(ok, () => ({ authMode: 'lambda' }))('2026-12-22'))!.allowed, false)
  assert.deepEqual(seen, [[{ sessionDate: '2026-12-22' }, { authMode: 'lambda' }]])
  await assert.rejects(appsyncSignalLoader({ queries: { getSignalTrial: async () => ({ errors: [{ message: 'no' }] }) } }, () => ({}))(null), /no/)
})
