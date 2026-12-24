import { fmtTimeET } from '../../timelineParts'
import {
  NEWS_LABEL, afterText, etfText, marketAlerts, pct, rowsFor, tally,
  type NewsAfter, type RelatedHeadline, type Rule, type SignalAlert, type SignalRow, type Tally,
} from './signalModel'
import type { SignalTrial } from './useSignalTrial'
import './signals.css'

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const Move = ({ dir, value }: { dir: number; value: string }) => <span className={dir > 0 ? 'sig-up' : 'sig-down'}>{dir > 0 ? '▲' : '▼'} {value}</span>
const WINDOW: Record<Rule, string> = { now: '30 min', list: '5 min' }

function Headline({ x }: { x: RelatedHeadline }) {
  return (
    <li>
      <span className="sig-when">{day(x.at.slice(0, 10))} {fmtTimeET(Date.parse(x.at))}{x.after ? ', after the alert' : ''}</span>
      {x.t && <strong>{x.t} </strong>}{x.h}
    </li>
  )
}
function News({ x }: { x: NewsAfter }) {
  const important = x.kind === 'important' || x.kind === 'important2'
  return (
    <li>
      <span className={`sig-tag${important ? ' sig-tag--news' : ''}`}>{NEWS_LABEL[x.kind]}</span>
      <span className="sig-when">{afterText(x.mins)}</span>{x.h}
    </li>
  )
}

function Ticker({ t, onSelect }: { t: string; onSelect: (t: string) => void }) {
  return <button type="button" className="sig-ticker" onClick={() => onSelect(`${t} US`)} title={`Open ${t} news`}>{t}</button>
}

function CompanyCard({ a, onSelect }: { a: SignalAlert; onSelect: (t: string) => void }) {
  return (
    <>
      <div className="sig-line">
        <span className="sig-chip sig-chip--company">Company</span>
        <Ticker t={a.ticker} onSelect={onSelect} />
        <Move dir={a.dir} value={`${pct(a.movePct)} vs SPY in ${WINDOW[a.rule]}`} />
        <span>{a.volX}× normal volume</span>
        {a.before1015 && <span className="sig-tag">Before 10:15</span>}
      </div>
      <div className="sig-sub">
        {etfText(a)}. Related stocks moving the same way: {a.relatedMoving} of 15.
      </div>
      {a.news.length > 0
        ? <><h4>News after the alert</h4><ul>{a.news.map(n => <News key={n.h} x={n} />)}</ul></>
        : <div className="sig-sub">No company news since the alert.</div>}
      {a.headlines.length > 0 && (
        <details><summary>News on related stocks ({a.headlines.length})</summary><ul>{a.headlines.map(h => <Headline key={h.h} x={h} />)}</ul></details>
      )}
    </>
  )
}

function SectorCard({ row, onSelect }: { row: Extract<SignalRow, { kind: 'sector' }>; onSelect: (t: string) => void }) {
  const g = row.group
  const withNews = row.alerts.filter(a => a.news.length)
  return (
    <>
      <div className="sig-line">
        <span className="sig-chip sig-chip--sector">Sector</span>
        <strong>{g.name}, {g.count} name{g.count === 1 ? '' : 's'}</strong>
        <span className={g.dir > 0 ? 'sig-up' : 'sig-down'}>{g.dir > 0 ? '▲ rising' : '▼ falling'}</span>
        {row.alerts.some(a => a.before1015) && <span className="sig-tag">Before 10:15</span>}
      </div>
      <div className="sig-sub">
        Alerted: {row.alerts.map((a, i) => (
          <span key={a.id}>{i > 0 && ', '}<Ticker t={a.ticker} onSelect={onSelect} /> {pct(a.movePct)}, {a.volX}× volume</span>
        ))}
      </div>
      {g.others.length > 0 && <div className="sig-sub">Also moving: {g.others.map(o => `${o.t} ${pct(o.pct)}`).join(', ')}</div>}
      <div className="sig-sub">{etfText(g)}.</div>
      {g.headlines.length > 0
        ? <><h4>News that may explain it</h4><ul>{g.headlines.map(h => <Headline key={h.h} x={h} />)}</ul></>
        : <div className="sig-sub">No Dow Jones headline found that explains this move.</div>}
      {withNews.length > 0 && (
        <><h4>News after the alert</h4><ul>{withNews.flatMap(a => a.news.map(n => <News key={a.id + n.h} x={{ ...n, h: `${a.ticker}: ${n.h}` }} />))}</ul></>
      )}
    </>
  )
}

function Rows({ rows, empty, onSelect }: { rows: SignalRow[]; empty: string; onSelect: (t: string) => void }) {
  if (!rows.length) return <p className="sig-empty">{empty}</p>
  return (
    <ol className="sig-rows">
      {rows.map(r => (
        <li key={r.key} className="sig-row">
          <time>{r.time}</time>
          <div>{r.kind === 'company' ? <CompanyCard a={r.alert} onSelect={onSelect} /> : <SectorCard row={r} onSelect={onSelect} />}</div>
        </li>
      ))}
    </ol>
  )
}

const share = (t: Tally) => (t.alerts ? `${t.important} of ${t.alerts} (${Math.round((100 * t.important) / t.alerts)}%)` : 'none yet')

export default function SignalTrialPage({ trial, onSelectTicker }: { trial: SignalTrial; onSelectTicker: (t: string) => void }) {
  const { doc, failed } = trial
  if (!doc) return <p className="viz-empty">{failed ? 'Could not load the alerts. Trying again every 30 seconds.' : 'No alerts yet. The first can appear at 9:45 ET on a trading day.'}</p>
  const now = rowsFor(doc, 'now')
  const list = rowsFor(doc, 'list')
  const market = marketAlerts(doc)
  const nowTally = tally(doc.days, 'now')
  const listTally = tally(doc.days, 'list')
  const dates = [...new Set([...doc.days.map(d => d.date), doc.sessionDate])].sort().reverse()
  return (
    <div className="sig-page">
      <header className="sig-head">
        <h2>Volume Alerts</h2>
        <span className="sig-tag">Unusual volume and price moves with no company news</span>
        <label>Day{' '}
          <select value={doc.sessionDate} onChange={e => trial.setDate(e.target.value === dates[0] ? null : e.target.value)}>
            {dates.map(d => <option key={d} value={d}>{day(d)}</option>)}
          </select>
        </label>
        <span className="sig-when">
          {doc.phase === 'replay' ? 'Rebuilt from past data' : `Updated ${fmtTimeET(Date.parse(doc.asOf))} ET`}{failed && '. Last refresh failed'}
        </span>
      </header>

      {doc.newsOk === false && <p role="status">Dow Jones stories could not be read, so some of these stocks may already have news.</p>}

      <table className="sig-score">
        <caption>How often important news followed by the next close ({nowTally.days} finished day{nowTally.days === 1 ? '' : 's'})</caption>
        <thead><tr><th scope="col" /><th scope="col">Immediate alerts</th><th scope="col">15:45 list</th></tr></thead>
        <tbody>
          <tr><th scope="row">Company alerts</th><td>{share(nowTally.company)}</td><td>{share(listTally.company)}</td></tr>
          <tr><th scope="row">Sector alerts</th><td>{share(nowTally.sector)}</td><td>{share(listTally.sector)}</td></tr>
          <tr><th scope="row">Test: company alerts after 10:15 only</th><td>{share(nowTally.companyAfter1015)}</td><td>{share(listTally.companyAfter1015)}</td></tr>
        </tbody>
      </table>

      <section>
        <h3>Immediate alerts ({now.length})</h3>
        <p className="sig-sub">No company news since the last close, 30-minute volume at least 7× normal, and a 30-minute move of at least 2 normal daily moves.</p>
        <Rows rows={now} empty="None on this day." onSelect={onSelectTicker} />
      </section>
      <section>
        <h3>15:45 list ({list.length})</h3>
        <p className="sig-sub">No company news since the last close, 5-minute volume at least 7× normal, and a move at least 10× normal for that time of day.</p>
        <Rows rows={list} empty="None on this day." onSelect={onSelectTicker} />
      </section>
      <section>
        <h3>Whole-market moves, not counted as alerts ({market.length})</h3>
        {doc.market.length > 0 && <p className="sig-sub">Market busy: {doc.market.map(m => `${m.from}–${m.to} (${m.peak}× volume)`).join(', ')}</p>}
        {market.length > 0 ? <p className="sig-sub">{market.map(a => `${a.ticker} ${a.time}`).join(', ')}</p> : <p className="sig-empty">No stock alerts were caused by the market.</p>}
      </section>
    </div>
  )
}
