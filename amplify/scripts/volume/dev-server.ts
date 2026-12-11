/**
 * LOCAL ONLY: the volume dev server (stand-in for the AppSync volume operations). See docs/volume/LOCAL_RUN.md.
 *
 *   (cd amplify && npx tsx scripts/volume/dev-server.ts)                 # http://127.0.0.1:8790
 *   VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 npm run dev
 *
 * Store (VOLUME_STORE):
 *   auto   (default) DynamoDB Local at VOLUME_DYNAMO_ENDPOINT if it answers, else the JSON file
 *   dynamo DynamoDB Local only (fails if it is not running)
 *   json   JSON file at VOLUME_JSON_FILE (default local-dev/volume/volume-store.json, gitignored)
 *   memory nothing kept between restarts
 *
 * Only ever talks to a DynamoDB endpoint on this machine: never to an AWS table.
 */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DynamoVolumeStore, ensureLocalTable } from '../../functions/volume-ingest/dynamoStore'
import { dynamoHttpClient } from '../../functions/volume-ingest/dynamoHttp'
import { MemoryVolumeStore, type VolumeStore } from '../../functions/volume-ingest/store'
import { createVolumeDevServer } from './devServerApp'
import { JsonFileVolumeStore } from './jsonFileStore'

const PORT = Number(process.env.VOLUME_DEV_PORT || 8790)
const ORIGIN = process.env.VOLUME_DEV_ORIGIN || 'http://localhost:5173'
const MODE = (process.env.VOLUME_STORE || 'auto').toLowerCase()
const ENDPOINT = process.env.VOLUME_DYNAMO_ENDPOINT || 'http://127.0.0.1:8000'
const TABLE = process.env.VOLUME_DYNAMO_TABLE || 'jcnews-volume-local'
const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
const JSON_FILE = process.env.VOLUME_JSON_FILE || resolve(REPO, 'local-dev/volume/volume-store.json')

function localEndpoint(url: string): boolean {
  try {
    const h = new URL(url).hostname
    return h === '127.0.0.1' || h === 'localhost'
  } catch { return false }
}

async function openDynamoLocal(): Promise<VolumeStore> {
  if (!localEndpoint(ENDPOINT)) throw new Error(`VOLUME_DYNAMO_ENDPOINT must be on this machine (got ${ENDPOINT})`)
  // DynamoDB Local accepts any credentials; these fixed dummy values are not secrets.
  const api = dynamoHttpClient({
    endpoint: ENDPOINT, region: 'us-east-2',
    creds: () => ({ accessKeyId: 'local', secretAccessKey: 'local' }),
    fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(2000) }),
  })
  const r = await ensureLocalTable(api, TABLE, ENDPOINT)
  console.log(`[volume-dev] DynamoDB Local ${ENDPOINT}, table ${TABLE} (${r})`)
  return new DynamoVolumeStore(api, TABLE)
}

async function openStore(): Promise<{ store: VolumeStore; kind: string; flush?: () => void }> {
  if (MODE === 'memory') return { store: new MemoryVolumeStore(), kind: 'memory' }
  if (MODE === 'dynamo') return { store: await openDynamoLocal(), kind: 'dynamodb-local' }
  if (MODE === 'auto') {
    try {
      return { store: await openDynamoLocal(), kind: 'dynamodb-local' }
    } catch (e) {
      console.log(`[volume-dev] DynamoDB Local not reachable at ${ENDPOINT} (${e instanceof Error ? e.message : e}).`)
      console.log('[volume-dev] Is Docker running? Falling back to the JSON-file store.')
    }
  } else if (MODE !== 'json') {
    throw new Error(`VOLUME_STORE must be auto, dynamo, json or memory (got ${MODE})`)
  }
  const store = new JsonFileVolumeStore(JSON_FILE)
  console.log(`[volume-dev] JSON-file store ${JSON_FILE}`)
  return { store, kind: 'json-file', flush: () => store.flush() }
}

const { store, kind, flush } = await openStore()
const server = createVolumeDevServer({ store, storeKind: kind, origin: ORIGIN })
server.listen(PORT, '127.0.0.1', () =>
  console.log(`[volume-dev] listening on http://127.0.0.1:${PORT} (CORS: ${ORIGIN}, store: ${kind}, live updates: SSE /events)`))

const stop = () => {
  flush?.()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
