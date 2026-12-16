import { useState } from 'react'
import {
  addTicker, createList, deleteList, listOptions, removeTicker, renameList, selectList, type ListsState,
} from './lists'
import { normTicker } from '../volumeModel'

const newId = () => `l${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`

/** "List: All watchlist ▾", the "Group by list" toggle and a small editor (HEATMAP_III_DESIGN.md, item 6). */
export function ListsBar({ lists, setLists, watching, grouped, setGrouped, displayTicker }: {
  lists: ListsState
  setLists: (f: (s: ListsState) => ListsState) => void
  watching: string[]
  grouped: boolean
  setGrouped: (on: boolean) => void
  displayTicker: (t: string) => string
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [rename, setRename] = useState('')
  const [pick, setPick] = useState('')
  const cur = lists.lists.find(l => l.id === lists.selected) ?? null
  const addable = [...new Set(watching.map(normTicker))].filter(t => !cur?.tickers.includes(t)).sort()
  return (
    <>
      <div className="hm3-bar">
        <label>
          List:{' '}
          <select value={lists.selected} onChange={e => setLists(s => selectList(s, e.target.value))} aria-label="List">
            {listOptions(lists).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <button className="hm3-btn" aria-pressed={grouped} onClick={() => setGrouped(!grouped)}>Group by list</button>
        <button className="hm3-btn" aria-expanded={editing} onClick={() => setEditing(e => !e)}>Edit lists</button>
      </div>
      {editing && (
        <div className="hm3-lists" role="group" aria-label="Edit lists">
          <span>Lists are kept in this browser only.</span>
          <form onSubmit={e => { e.preventDefault(); if (name.trim()) { setLists(s => createList(s, name, newId())); setName('') } }}>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="New list name" aria-label="New list name" maxLength={40} />{' '}
            <button className="hm3-btn" type="submit">Create</button>
          </form>
          {cur ? (
            <>
              <form onSubmit={e => { e.preventDefault(); if (rename.trim()) { setLists(s => renameList(s, cur.id, rename)); setRename('') } }}>
                <input value={rename} onChange={e => setRename(e.target.value)} placeholder={cur.name} aria-label={`Rename ${cur.name}`} maxLength={40} />{' '}
                <button className="hm3-btn" type="submit">Rename</button>
              </form>
              <button className="hm3-btn" onClick={() => setLists(s => deleteList(s, cur.id))}>Delete “{cur.name}”</button>
              <span>
                <select value={pick} onChange={e => setPick(e.target.value)} aria-label={`Add a watchlist ticker to ${cur.name}`}>
                  <option value="">Add ticker…</option>
                  {addable.map(t => <option key={t} value={t}>{displayTicker(t)}</option>)}
                </select>{' '}
                <button className="hm3-btn" disabled={!pick} onClick={() => { setLists(s => addTicker(s, cur.id, pick, watching)); setPick('') }}>Add</button>
              </span>
              <ul aria-label={`Tickers in ${cur.name}`}>
                {cur.tickers.map(t => (
                  <li key={t}>
                    <button className="hm3-btn" onClick={() => setLists(s => removeTicker(s, cur.id, t))} aria-label={`Remove ${displayTicker(t)} from ${cur.name}`}>
                      {displayTicker(t)} ×
                    </button>
                  </li>
                ))}
                {cur.tickers.length === 0 && <li>No tickers yet: add them here or from a tile's side panel.</li>}
              </ul>
            </>
          ) : <span>“All watchlist” is built in: create a list, or pick one above, to rename it, delete it or change its tickers.</span>}
        </div>
      )}
    </>
  )
}

/** Side panel: which lists this ticker is in (checkboxes); only for names on the watchlist. */
export function ListMembership({ lists, setLists, ticker, watching }: {
  lists: ListsState
  setLists: (f: (s: ListsState) => ListsState) => void
  ticker: string
  watching: string[]
}) {
  const k = normTicker(ticker)
  if (!lists.lists.length || !watching.some(w => normTicker(w) === k)) return null
  return (
    <div className="hm3-inlists" role="group" aria-label="Lists">
      <span>Lists:</span>
      {lists.lists.map(l => {
        const on = l.tickers.includes(k)
        return (
          <label key={l.id}>
            <input type="checkbox" checked={on}
              onChange={() => setLists(s => (on ? removeTicker(s, l.id, k) : addTicker(s, l.id, k, watching)))} /> {l.name}
          </label>
        )
      })}
    </div>
  )
}
