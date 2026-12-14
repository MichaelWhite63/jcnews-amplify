/**
 * Minimal SQS client (AWS JSON 1.0 protocol over fetch + the repo's SigV4 signer; no SDK). The queue URL and AWS
 * error messages are never logged: errors carry the AWS error type only.
 */
import type { Credentials } from '../../../functions/volume-ingest/dynamoHttp'
import { signPost } from '../../../functions/volume-ingest/dynamoHttp'
import { ConfigError } from '../publisher/credentials'

export interface QueueMessage { id: string; receiptHandle: string; body: string; sentTimestampMs: number | null }

export interface MessageSource {
  /** Long poll: up to 10 messages, waits up to 20 s. */
  receive(signal?: AbortSignal): Promise<QueueMessage[]>
  /** Deletes the given messages; returns how many could not be deleted. */
  delete(messages: QueueMessage[]): Promise<number>
}

/** status 0 = no HTTP answer (type NetworkError or Timeout). Messages carry the type and status only. */
export class SqsError extends Error {
  constructor(public type: string, public status: number) { super(status ? `SQS ${type} (HTTP ${status})` : `SQS ${type}`); this.name = 'SqsError' }
  get retryable() { return this.status === 0 || this.status >= 500 || this.status === 429 || /Throttl|RequestThrottled|OverLimit|ServiceUnavailable|InternalError|BadResponse/.test(this.type) }
}

/** A call (the 20 s long poll included) that has not answered after this long is abandoned and retried. */
export const SQS_CALL_TIMEOUT_MS = 35_000

export function queueRegion(queueUrl: string): string {
  let u: URL
  try { u = new URL(queueUrl) } catch { throw new ConfigError('VOLUME_WATCHLIST_QUEUE_URL is not a URL') }
  if (u.protocol !== 'https:') throw new ConfigError('VOLUME_WATCHLIST_QUEUE_URL must use https')
  const m = /^sqs\.([a-z0-9-]+)\.amazonaws\.com$/.exec(u.hostname)
  if (!m) throw new ConfigError('VOLUME_WATCHLIST_QUEUE_URL must be an sqs.<region>.amazonaws.com queue URL')
  if (!/^\/\d{12}\/[A-Za-z0-9_-]{1,80}$/.test(u.pathname) || u.search || u.hash || u.username || u.port) {
    throw new ConfigError('VOLUME_WATCHLIST_QUEUE_URL must be https://sqs.<region>.amazonaws.com/<account>/<queue name>')
  }
  return m[1]
}

export function sqsSource(opts: {
  queueUrl: string
  creds: () => Credentials
  fetchImpl?: typeof fetch
  now?: () => Date
}): MessageSource {
  const region = queueRegion(opts.queueUrl)
  const endpoint = `${new URL(opts.queueUrl).origin}/`
  const doFetch = opts.fetchImpl ?? fetch
  const now = opts.now ?? (() => new Date())

  async function call(op: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
    const body = JSON.stringify({ QueueUrl: opts.queueUrl, ...input })
    const headers = signPost({
      url: endpoint, headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `AmazonSQS.${op}` },
      body, region, service: 'sqs', creds: opts.creds(), now: now(),
    })
    const timeout = AbortSignal.timeout(SQS_CALL_TIMEOUT_MS)
    let res: Response
    let text: string
    try {
      res = await doFetch(endpoint, { method: 'POST', headers, body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      text = await res.text()
    } catch {
      // The fetch error may carry the URL: only its class is kept.
      throw new SqsError(timeout.aborted && !signal?.aborted ? 'Timeout' : 'NetworkError', 0)
    }
    if (res.ok) {
      try { return text ? JSON.parse(text) : {} } catch { throw new SqsError('BadResponse', res.status) }
    }
    let type = 'Error'
    try { type = String(JSON.parse(text).__type ?? type).split('#').pop() ?? type } catch { /* not JSON */ }
    throw new SqsError(type, res.status)
  }

  return {
    async receive(signal) {
      const out = await call('ReceiveMessage', {
        MaxNumberOfMessages: 10, WaitTimeSeconds: 20, MessageSystemAttributeNames: ['SentTimestamp'],
      }, signal)
      return (out.Messages ?? []).map((m: any) => ({
        id: String(m.MessageId), receiptHandle: String(m.ReceiptHandle), body: String(m.Body ?? ''),
        sentTimestampMs: m.Attributes?.SentTimestamp ? Number(m.Attributes.SentTimestamp) : null,
      }))
    },
    async delete(messages) {
      if (!messages.length) return 0
      const out = await call('DeleteMessageBatch', {
        Entries: messages.map((m, i) => ({ Id: `m${i}`, ReceiptHandle: m.receiptHandle })),
      })
      return Array.isArray(out.Failed) ? out.Failed.length : 0
    },
  }
}

/** Local dry runs and tests: every *.json file of a folder is one message body (files are never changed). */
export function filesSource(list: () => { name: string; body: string }[]): MessageSource {
  let done = false
  return {
    async receive() {
      if (done) return []
      done = true
      return list().map((f, i) => ({ id: f.name, receiptHandle: `file-${i}`, body: f.body, sentTimestampMs: null }))
    },
    async delete() { return 0 },
  }
}
