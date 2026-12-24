/**
 * LOCAL ONLY: HTTP stand-in for the AppSync volume operations (design doc section 6, stage L1).
 *
 *   POST /publishVolumeBatch   detector / fake publisher -> validate, store, push to UI clients
 *   POST /getVolumeSnapshot    UI page load -> { tickers, scope, sessionDate } -> VolumeSnapshot
 *   POST /publishBlockTrades   block-trade producer -> { sessionDate, blocks } -> validate, store by tradeId, push new ones
 *   POST /getBlockTrades       Watchlist Timeline load -> { sessionDate, tickers } -> { sessionDate, blocks }
 *   POST /publishSignalTrial   signal trial -> { sessionDate, doc } -> validate, store
 *   POST /getSignalTrial       Signal Trial page -> { sessionDate } -> { allowed, sessionDate, doc } (always allowed here)
 *   GET  /events               UI live updates as Server-Sent Events ("batch" events, one per poll; "blocks" events with
 *                              new, corrected or cancelled block trades)
 *   GET  /health               store kind, connected clients
 *
 * Uses the same validateBatch / ingestBatch / readSnapshot as the Lambda handler.
 */
import { createServer, Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { ingestBlocks, readBlocks } from '../../functions/volume-ingest/blockService'
import { validateBlockBatch } from '../../functions/volume-ingest/blockTrades'
import { ingestBatch, readSnapshot } from '../../functions/volume-ingest/service'
import { readSignals, validateSignalPublish } from '../../functions/volume-ingest/signalTrial'
import type { VolumeStore } from '../../functions/volume-ingest/store'
import type { VolumeBatch } from '../../functions/volume-ingest/types'
import { validateBatch } from '../../functions/volume-ingest/volumeCore'

const MAX_PUBLISH_BYTES = 12 * 1024 * 1024
const MAX_QUERY_BYTES = 100 * 1024
const HEARTBEAT_MS = 15000

export interface DevServerOptions {
  store: VolumeStore
  storeKind: string
  /** The only browser origin allowed (CORS). */
  origin: string
  log?: (line: string) => void
}

async function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > max) return null
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function summary(b: VolumeBatch): string {
  const n: Record<string, number> = {}
  for (const a of b.alerts) {
    const k = a.alertKind === 'spike5m' ? 'spike' : a.eventType
    n[k] = (n[k] ?? 0) + 1
  }
  const parts = Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ')
  return `asOf=${b.status.asOf} session=${b.status.session} alerts=${b.alerts.length}${parts ? ` (${parts})` : ''}`
}

export function createVolumeDevServer(opts: DevServerOptions): Server & { clientCount: () => number } {
  const log = opts.log ?? ((l: string) => console.log(l))
  const clients = new Set<ServerResponse>()

  const json = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))

  const broadcast = (event: 'batch' | 'blocks', b: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(b)}\n\n`
    for (const c of clients) c.write(frame)
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', opts.origin)
    res.setHeader('Access-Control-Allow-Headers', 'content-type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Vary', 'Origin')
    const path = (req.url ?? '/').split('?')[0]
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return }

      if (req.method === 'GET' && path === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        res.write('retry: 3000\n\nevent: hello\ndata: {}\n\n')
        clients.add(res)
        const beat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS)
        req.on('close', () => { clearInterval(beat); clients.delete(res) })
        return
      }

      if (req.method === 'GET' && path === '/health') {
        json(res, 200, { ok: true, store: opts.storeKind, clients: clients.size })
        return
      }

      if (req.method !== 'POST') { res.writeHead(405).end(); return }

      if (path === '/publishVolumeBatch') {
        const body = await readBody(req, MAX_PUBLISH_BYTES)
        if (body === null) { json(res, 413, { ok: false, errors: ['batch too large'] }); return }
        let input: unknown
        try { input = JSON.parse(body) } catch { json(res, 400, { ok: false, errors: ['body is not JSON'] }); return }
        const v = validateBatch(input)
        if (!v.ok) {
          log(`[volume-dev] rejected batch: ${v.errors[0]}${v.errors.length > 1 ? ` (+${v.errors.length - 1} more)` : ''}`)
          json(res, 400, { ok: false, errors: v.errors })
          return
        }
        await ingestBatch(opts.store, v.batch)
        broadcast('batch', v.batch)
        log(`[volume-dev] batch ${summary(v.batch)} -> ${clients.size} client(s)`)
        json(res, 200, { ok: true, accepted: v.batch.alerts.length, clients: clients.size })
        return
      }

      if (path === '/getVolumeSnapshot') {
        const body = await readBody(req, MAX_QUERY_BYTES)
        if (body === null) { json(res, 413, { error: 'request too large' }); return }
        let args: any
        try { args = JSON.parse(body || '{}') } catch { json(res, 400, { error: 'body is not JSON' }); return }
        const snap = await readSnapshot(opts.store, {
          scope: typeof args.scope === 'string' ? args.scope : null,
          tickers: Array.isArray(args.tickers) ? args.tickers : [],
          sessionDate: typeof args.sessionDate === 'string' ? args.sessionDate : null,
        })
        log(`[volume-dev] snapshot ${snap.sessionDate ?? '(empty)'}: ${snap.latest.length} names, ${snap.spikes.length} spikes`)
        json(res, 200, snap)
        return
      }

      if (path === '/publishBlockTrades') {
        const body = await readBody(req, MAX_PUBLISH_BYTES)
        if (body === null) { json(res, 413, { ok: false, errors: ['batch too large'] }); return }
        let input: unknown
        try { input = JSON.parse(body) } catch { json(res, 400, { ok: false, errors: ['body is not JSON'] }); return }
        const v = validateBlockBatch(input)
        if (!v.ok) { json(res, 400, { ok: false, errors: v.errors }); return }
        const out = await ingestBlocks(opts.store, v.sessionDate, v.blocks)
        if (out.blocks.length) broadcast('blocks', out)
        log(`[volume-dev] blocks ${v.sessionDate}: accepted ${v.blocks.length}, new ${out.blocks.length}, dropped ${v.droppedCount}`)
        json(res, 200, { ok: true, accepted: v.blocks.length, changed: out.blocks.length, dropped: v.dropped, clients: clients.size })
        return
      }

      if (path === '/getBlockTrades') {
        const body = await readBody(req, MAX_QUERY_BYTES)
        if (body === null) { json(res, 413, { error: 'request too large' }); return }
        let args: any
        try { args = JSON.parse(body || '{}') } catch { json(res, 400, { error: 'body is not JSON' }); return }
        json(res, 200, await readBlocks(opts.store, args ?? {}))
        return
      }

      if (path === '/publishSignalTrial') {
        const body = await readBody(req, MAX_PUBLISH_BYTES)
        if (body === null) { json(res, 413, { ok: false, errors: ['document too large'] }); return }
        let input: unknown
        try { input = JSON.parse(body) } catch { json(res, 400, { ok: false, errors: ['body is not JSON'] }); return }
        const v = validateSignalPublish(input)
        if (!v.ok) { json(res, 400, { ok: false, errors: [v.error] }); return }
        await opts.store.putSignalDoc(v.sessionDate, v.doc)
        json(res, 200, { ok: true, sessionDate: v.sessionDate })
        return
      }

      if (path === '/getSignalTrial') {
        const body = await readBody(req, MAX_QUERY_BYTES)
        if (body === null) { json(res, 413, { error: 'request too large' }); return }
        let args: any
        try { args = JSON.parse(body || '{}') } catch { json(res, 400, { error: 'body is not JSON' }); return }
        json(res, 200, await readSignals(opts.store, args ?? {}))
        return
      }

      res.writeHead(404).end()
    } catch (e) {
      log(`[volume-dev] error: ${e instanceof Error ? e.message : String(e)}`)
      if (!res.headersSent) json(res, 500, { error: 'internal error' })
      else res.end()
    }
  })

  return Object.assign(server, {
    clientCount: () => clients.size,
    close(cb?: (err?: Error) => void) {
      for (const c of clients) c.end()
      clients.clear()
      return Server.prototype.close.call(server, cb)
    },
  }) as Server & { clientCount: () => number }
}
