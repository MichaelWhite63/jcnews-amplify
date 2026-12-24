import { useCallback, useEffect, useRef, useState } from 'react'
import { parseDoc, type SignalDoc } from './signalModel'

export interface SignalAnswer { allowed: boolean; sessionDate: string | null; doc: unknown }
/** null = the backend has no signal trial (not deployed yet). */
export type SignalLoader = (sessionDate: string | null) => Promise<SignalAnswer | null>

export const devSignalLoader = (baseUrl: string): SignalLoader => async sessionDate => {
  const r = await fetch(`${baseUrl.replace(/\/$/, '')}/getSignalTrial`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionDate }),
  })
  if (r.status === 404) return null
  if (!r.ok) throw new Error(`dev server ${r.status}`)
  return r.json()
}

/** `client.queries.getSignalTrial` with the session; a backend without the operation answers null. */
export const appsyncSignalLoader = (client: any, authOpts: () => object): SignalLoader => async sessionDate => {
  const call = client?.queries?.getSignalTrial
  if (!call) return null
  const { data, errors } = await call({ sessionDate }, authOpts())
  if (errors?.length) throw new Error(errors[0]?.message ?? 'query failed')
  return data ?? null
}

export const SIGNAL_REFRESH_MS = 30_000

export interface SignalTrial {
  /** This person may see the trial. False until the backend says so: the menu item stays hidden. */
  allowed: boolean
  doc: SignalDoc | null
  failed: boolean
  date: string | null
  setDate: (d: string | null) => void
}

/** One quiet check at start (is this person a viewer?), then a refresh every 30 s while the page is open. */
export function useSignalTrial(load: SignalLoader | null, open: boolean): SignalTrial {
  const [allowed, setAllowed] = useState(false)
  const [doc, setDoc] = useState<SignalDoc | null>(null)
  const [failed, setFailed] = useState(false)
  const [date, setDate] = useState<string | null>(null)
  const loadRef = useRef(load)
  loadRef.current = load
  const seq = useRef(0)

  const refresh = useCallback(async (d: string | null) => {
    if (!loadRef.current) return
    const mine = ++seq.current
    try {
      const r = await loadRef.current(d)
      if (mine !== seq.current) return
      setAllowed(!!r?.allowed)
      setDoc(r?.allowed ? parseDoc(r.doc) : null)
      setFailed(false)
    } catch {
      if (mine === seq.current) setFailed(true)
    }
  }, [])

  useEffect(() => { void refresh(date) }, [date, refresh])
  useEffect(() => {
    if (!open) return
    void refresh(date)
    const t = setInterval(() => void refresh(date), SIGNAL_REFRESH_MS)
    return () => clearInterval(t)
  }, [open, date, refresh])

  return { allowed, doc, failed, date, setDate }
}
