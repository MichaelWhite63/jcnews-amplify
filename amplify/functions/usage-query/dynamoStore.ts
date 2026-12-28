/**
 * Usage on one DynamoDB table (on-demand, TTL `ttl`, 90 days). Separate from the Volume table.
 *
 *   pk = EVT#<eventId>     sk = EVT                 idempotency marker
 *   pk = DAY#<YYYY-MM-DD>  sk = USER#<personId>     one item per user per ET day; screen counters as attributes
 *
 * Day items keep email, lastAt, and per-screen opens / visibleMs / lastAt. No article text, tickers, or tokens.
 */
import type { DynamoApi } from '../volume-ingest/dynamoHttp'
import { DynamoError } from '../volume-ingest/dynamoHttp'
import { etDate, MAX_QUERY_PAGES, MAX_USERS, QUERY_PAGE_SIZE, ttlEpochSec } from './dates'
import { USAGE_SCREENS, type UsageScreen } from './screens'
import type { ScreenStat, UsageStore, UsageWrite, UserDayRow } from './store'

const S = (s: string) => ({ S: s })
const N = (n: number) => ({ N: String(n) })

const opensKey = (screen: UsageScreen) => `o_${screen}`
const timeKey = (screen: UsageScreen) => `t_${screen}`
const lastKey = (screen: UsageScreen) => `l_${screen}`

function num(item: Record<string, any> | undefined, key: string): number {
  const v = item?.[key]?.N
  const n = v == null ? 0 : Number(v)
  return Number.isFinite(n) ? n : 0
}

function str(item: Record<string, any> | undefined, key: string): string {
  return typeof item?.[key]?.S === 'string' ? item[key].S : ''
}

export class DynamoUsageStore implements UsageStore {
  constructor(
    private api: DynamoApi,
    private table: string,
    private now: () => number = () => Date.now(),
  ) {}

  async record(write: UsageWrite): Promise<boolean> {
    const ttl = ttlEpochSec(write.atMs)
    try {
      await this.api.call('PutItem', {
        TableName: this.table,
        Item: {
          pk: S(`EVT#${write.eventId}`),
          sk: S('EVT'),
          ttl: N(ttl),
        },
        ConditionExpression: 'attribute_not_exists(pk)',
      })
    } catch (err) {
      if (err instanceof DynamoError && /ConditionalCheckFailed/.test(err.type)) return false
      throw err
    }

    const date = etDate(write.atMs)
    const names: Record<string, string> = { '#email': 'email', '#pid': 'personId', '#date': 'date', '#last': 'lastAt', '#ttl': 'ttl' }
    const values: Record<string, unknown> = {
      ':email': S(write.email),
      ':pid': N(write.personId),
      ':date': S(date),
      ':last': N(write.atMs),
      ':ttl': N(ttl),
      ':zero': N(0),
    }
    const adds: string[] = []
    if (write.kind === 'open') {
      names['#opens'] = opensKey(write.screen)
      values[':one'] = N(1)
      adds.push('#opens :one')
    } else {
      names['#time'] = timeKey(write.screen)
      values[':ms'] = N(write.visibleMs)
      adds.push('#time :ms')
    }
    names['#slast'] = lastKey(write.screen)
    // lastAt / screen last: keep the newer timestamp.
    await this.api.call('UpdateItem', {
      TableName: this.table,
      Key: { pk: S(`DAY#${date}`), sk: S(`USER#${write.personId}`) },
      UpdateExpression:
        'SET #email = :email, #pid = :pid, #date = :date, #ttl = :ttl, ' +
        '#last = if_not_exists(#last, :zero), #slast = if_not_exists(#slast, :zero)' +
        (adds.length ? ` ADD ${adds.join(', ')}` : ''),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    })
    // Second update so lastAt only moves forward (UpdateItem cannot mix max() easily with ADD in older APIs;
    // a compare-and-set keeps the stored lastAt monotonic).
    try {
      await this.api.call('UpdateItem', {
        TableName: this.table,
        Key: { pk: S(`DAY#${date}`), sk: S(`USER#${write.personId}`) },
        UpdateExpression: 'SET #last = :last, #slast = :last',
        ConditionExpression: 'attribute_not_exists(#last) OR #last <= :last',
        ExpressionAttributeNames: { '#last': 'lastAt', '#slast': lastKey(write.screen) },
        ExpressionAttributeValues: { ':last': N(write.atMs) },
      })
    } catch (err) {
      if (!(err instanceof DynamoError && /ConditionalCheckFailed/.test(err.type))) throw err
    }
    return true
  }

  async listDay(date: string): Promise<UserDayRow[]> {
    const rows: UserDayRow[] = []
    let start: Record<string, unknown> | undefined
    for (let page = 0; page < MAX_QUERY_PAGES; page++) {
      const res = await this.api.call('Query', {
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': S(`DAY#${date}`) },
        Limit: QUERY_PAGE_SIZE,
        ...(start ? { ExclusiveStartKey: start } : {}),
      })
      for (const item of res.Items ?? []) {
        const row = itemToRow(item, date)
        if (row) rows.push(row)
        if (rows.length >= MAX_USERS) return rows
      }
      start = res.LastEvaluatedKey
      if (!start) break
    }
    return rows
  }
}

function itemToRow(item: Record<string, any>, date: string): UserDayRow | null {
  const personId = num(item, 'personId')
  const email = str(item, 'email')
  if (!personId || !email) return null
  const screens: ScreenStat[] = []
  for (const screen of USAGE_SCREENS) {
    const opens = num(item, opensKey(screen))
    const visibleMs = num(item, timeKey(screen))
    const lastAt = num(item, lastKey(screen))
    if (opens || visibleMs || lastAt) screens.push({ screen, opens, visibleMs, lastAt })
  }
  return {
    personId,
    email,
    date: str(item, 'date') || date,
    lastAt: num(item, 'lastAt'),
    screens,
  }
}
