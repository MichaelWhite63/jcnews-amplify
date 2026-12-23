/**
 * VolumeStore on one DynamoDB table (on-demand, TTL attribute `ttl`).
 *
 *   pk = "VOL#<sessionDate>"   sk = "STATUS"                         status of the day
 *                              sk = "STATE#<ticker>"                 latest cumVolume alert   (sessionDate#ticker)
 *                              sk = "CURVE#<ticker>"                 5-minute curve points    (sessionDate#ticker)
 *                              sk = "SPIKE#<ticker>#<time>#<alertId>" one spike5m alert       (sessionDate#ticker#time)
 *   pk = "VOL#META"            sk = "LATEST"                         newest session date
 *   pk = "BLK#<sessionDate>"   sk = "BLK#<ticker>#<tradeId>"         one block trade (attribute c: none/correct/cancel)
 *   pk = "BLK#META"            sk = "LATEST"                         newest session date with blocks
 *   pk = "SIG#<sessionDate>"   sk = "DOC"                            signal trial document of the day (60-day TTL)
 *   pk = "SIG#META"            sk = "LATEST"                         newest session date with a signal trial document
 *
 * A block's sort key has no time: the same tradeId always maps to the same item, also when a correction or a second
 * producer reports another time, so dedupe and corrections need no lookup. readBlocks sorts by time.
 *
 * The payload is stored as a JSON string in `data`, so no attribute marshalling is needed. The partition key
 * is the session date (not date#ticker) so the snapshot can rank a whole day with one Query; see
 * docs/volume/LOCAL_RUN.md for why.
 *
 * No table is created in AWS by this code. ensureLocalTable() only runs against DynamoDB Local.
 */
import type { DynamoApi } from './dynamoHttp'
import { DynamoError } from './dynamoHttp'
import type { BlockTrade } from './blockTrades'
import { SIGNAL_TTL_DAYS } from './signalTrial'
import type { VolumeStore } from './store'
import type { TickerCurve, VolumeAlert, VolumeStatus } from './types'

const TTL_DAYS = 3
const pk = (date: string) => `VOL#${date}`
const blkPk = (date: string) => `BLK#${date}`
const S = (s: string) => ({ S: s })
/** Parallel DynamoDB calls for block trades. */
const BLOCK_PARALLEL = 25

async function inParallel<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += BLOCK_PARALLEL) out.push(...await Promise.all(items.slice(i, i + BLOCK_PARALLEL).map(fn)))
  return out
}

export class DynamoVolumeStore implements VolumeStore {
  constructor(private api: DynamoApi, private table: string, private now: () => number = Date.now) {}

  private ttl() { return { N: String(Math.floor(this.now() / 1000) + TTL_DAYS * 86400) } }

  private item(date: string, sk: string, data: unknown) {
    return { pk: S(pk(date)), sk: S(sk), data: S(JSON.stringify(data)), ttl: this.ttl() }
  }

  private async batchWrite(items: Record<string, unknown>[]) {
    for (let i = 0; i < items.length; i += 25) {
      let req: Record<string, unknown> = { [this.table]: items.slice(i, i + 25).map(Item => ({ PutRequest: { Item } })) }
      for (let attempt = 0; Object.keys(req).length; attempt++) {
        if (attempt > 6) throw new Error('DynamoDB BatchWriteItem: unprocessed items after retries')
        if (attempt) await new Promise(r => setTimeout(r, 25 * 2 ** attempt))
        const out = await this.api.call('BatchWriteItem', { RequestItems: req })
        req = out.UnprocessedItems ?? {}
      }
    }
  }

  private async batchGet(date: string, sks: string[]): Promise<any[]> {
    const rows: any[] = []
    const unique = [...new Set(sks)]
    for (let i = 0; i < unique.length; i += 100) {
      let req: Record<string, any> = {
        [this.table]: { Keys: unique.slice(i, i + 100).map(sk => ({ pk: S(pk(date)), sk: S(sk) })) },
      }
      for (let attempt = 0; Object.keys(req).length; attempt++) {
        if (attempt > 6) throw new Error('DynamoDB BatchGetItem: unprocessed keys after retries')
        if (attempt) await new Promise(r => setTimeout(r, 25 * 2 ** attempt))
        const out = await this.api.call('BatchGetItem', { RequestItems: req })
        rows.push(...(out.Responses?.[this.table] ?? []))
        req = out.UnprocessedKeys ?? {}
      }
    }
    return rows
  }

  private async query(date: string, prefix: string, key = pk(date)): Promise<any[]> {
    const rows: any[] = []
    let start: unknown
    do {
      const out = await this.api.call('Query', {
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': S(key), ':p': S(prefix) },
        ...(start ? { ExclusiveStartKey: start } : {}),
      })
      rows.push(...(out.Items ?? []))
      start = out.LastEvaluatedKey
    } while (start)
    return rows
  }

  private parse<T>(row: any): T { return JSON.parse(row.data.S) as T }

  async latestSessionDate() {
    const out = await this.api.call('GetItem', { TableName: this.table, Key: { pk: S('VOL#META'), sk: S('LATEST') } })
    return out.Item?.d?.S ?? null
  }

  async getStatus(date: string) {
    const out = await this.api.call('GetItem', { TableName: this.table, Key: { pk: S(pk(date)), sk: S('STATUS') } })
    return out.Item ? this.parse<VolumeStatus>(out.Item) : null
  }

  async putStatus(status: VolumeStatus) {
    await this.api.call('PutItem', { TableName: this.table, Item: this.item(status.sessionDate, 'STATUS', status) })
    await this.putIf({
      Item: { pk: S('VOL#META'), sk: S('LATEST'), d: S(status.sessionDate) },
      ConditionExpression: 'attribute_not_exists(d) OR d <= :d',
      ExpressionAttributeValues: { ':d': S(status.sessionDate) },
    })
  }

  /** Conditional PutItem: false when the condition does not hold. */
  private async putIf(input: Record<string, unknown>): Promise<boolean> {
    try {
      await this.api.call('PutItem', { TableName: this.table, ...input })
      return true
    } catch (e) {
      if (e instanceof DynamoError && e.type === 'ConditionalCheckFailedException') return false
      throw e
    }
  }

  /** The `supersedes` rule as atomic conditions, so two producers can write at the same time. */
  async putBlocks(date: string, blocks: BlockTrade[]) {
    // In a batch, a block and its correction share an item: same-tradeId writes run one after the other.
    const rounds: BlockTrade[][] = []
    const seen = new Map<string, number>()
    for (const b of blocks) {
      const n = seen.get(b.tradeId) ?? 0
      seen.set(b.tradeId, n + 1)
      ;(rounds[n] ??= []).push(b)
    }
    const changed: BlockTrade[] = []
    for (const round of rounds) {
      const ok = await inParallel(round, (b) => {
        const data = JSON.stringify(b)
        const Item = { pk: S(blkPk(date)), sk: S(`BLK#${b.ticker}#${b.tradeId}`), data: S(data), c: S(b.correction ?? 'none'), ttl: this.ttl() }
        if (b.correction === null) return this.putIf({ Item, ConditionExpression: 'attribute_not_exists(sk)' })
        if (b.correction === 'cancel') {
          return this.putIf({
            Item, ConditionExpression: 'attribute_not_exists(sk) OR c <> :x', ExpressionAttributeValues: { ':x': S('cancel') },
          })
        }
        return this.putIf({
          Item, ConditionExpression: 'attribute_not_exists(sk) OR (c <> :x AND #data <> :data)',
          ExpressionAttributeNames: { '#data': 'data' }, ExpressionAttributeValues: { ':x': S('cancel'), ':data': S(data) },
        })
      })
      changed.push(...round.filter((_, i) => ok[i]))
    }
    if (changed.length) {
      await this.putIf({
        Item: { pk: S('BLK#META'), sk: S('LATEST'), d: S(date) },
        ConditionExpression: 'attribute_not_exists(d) OR d < :d',
        ExpressionAttributeValues: { ':d': S(date) },
      })
    }
    return changed
  }

  async getBlocks(date: string, tickers: string[]) {
    const rows = await inParallel(tickers, t => this.query(date, `BLK#${t}#`, blkPk(date)))
    return rows.flat().map(r => this.parse<BlockTrade>(r))
  }

  async latestBlockDate() {
    const out = await this.api.call('GetItem', { TableName: this.table, Key: { pk: S('BLK#META'), sk: S('LATEST') } })
    return out.Item?.d?.S ?? null
  }

  async putSignalDoc(date: string, doc: string) {
    const ttl = { N: String(Math.floor(this.now() / 1000) + SIGNAL_TTL_DAYS * 86400) }
    await this.api.call('PutItem', { TableName: this.table, Item: { pk: S(`SIG#${date}`), sk: S('DOC'), data: S(doc), ttl } })
    await this.putIf({
      Item: { pk: S('SIG#META'), sk: S('LATEST'), d: S(date) },
      ConditionExpression: 'attribute_not_exists(d) OR d < :d',
      ExpressionAttributeValues: { ':d': S(date) },
    })
  }

  async getSignalDoc(date: string) {
    const out = await this.api.call('GetItem', { TableName: this.table, Key: { pk: S(`SIG#${date}`), sk: S('DOC') } })
    return out.Item?.data?.S ?? null
  }

  async latestSignalDate() {
    const out = await this.api.call('GetItem', { TableName: this.table, Key: { pk: S('SIG#META'), sk: S('LATEST') } })
    return out.Item?.d?.S ?? null
  }

  async getLatest(date: string, tickers?: string[]) {
    const rows = tickers ? await this.batchGet(date, tickers.map(t => `STATE#${t}`)) : await this.query(date, 'STATE#')
    return rows.map(r => this.parse<VolumeAlert>(r))
  }

  async putLatest(date: string, states: VolumeAlert[]) {
    await this.batchWrite(states.map(s => this.item(date, `STATE#${s.ticker}`, s)))
  }

  async getCurves(date: string, tickers: string[]) {
    if (!tickers.length) return []
    return (await this.batchGet(date, tickers.map(t => `CURVE#${t}`))).map(r => this.parse<TickerCurve>(r))
  }

  async putCurves(date: string, curves: TickerCurve[]) {
    await this.batchWrite(curves.map(c => this.item(date, `CURVE#${c.ticker}`, c)))
  }

  async putSpikes(date: string, spikes: VolumeAlert[]) {
    // One write per spike; the same alertId always maps to the same key, so a resend overwrites itself.
    const unique = [...new Map(spikes.map(s => [s.alertId, s])).values()]
    await this.batchWrite(unique.map(s => this.item(date, `SPIKE#${s.ticker}#${s.detectedAt}#${s.alertId}`, s)))
  }

  async getSpikes(date: string) {
    return (await this.query(date, 'SPIKE#')).map(r => this.parse<VolumeAlert>(r))
  }
}

/** Creates the table on DynamoDB Local if it is missing. Refuses any endpoint that is not on this machine. */
export async function ensureLocalTable(api: DynamoApi, table: string, endpoint: string): Promise<'exists' | 'created'> {
  const host = new URL(endpoint).hostname
  if (host !== '127.0.0.1' && host !== 'localhost') throw new Error(`refusing to create a table on ${host}: local only`)
  try {
    await api.call('DescribeTable', { TableName: table })
    return 'exists'
  } catch (e) {
    if (!(e instanceof DynamoError && e.type === 'ResourceNotFoundException')) throw e
  }
  await api.call('CreateTable', {
    TableName: table,
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
  })
  return 'created'
}
