/**
 * Minimal DynamoDB JSON-protocol client (fetch + SigV4, Node built-ins only). Used by DynamoVolumeStore, so the
 * volume code needs no new package. Works against DynamoDB Local (any credentials) and AWS DynamoDB (Lambda
 * environment credentials). The signer is checked against aws4fetch in the tests.
 *
 * In the sandbox phase this can be swapped for @aws-sdk/client-dynamodb behind the same DynamoApi interface.
 */
import { createHash, createHmac } from 'node:crypto'

/** One DynamoDB API call, e.g. call('Query', {...}). Returns the parsed JSON response. */
export interface DynamoApi {
  call(op: string, input: Record<string, unknown>): Promise<any>
}

export interface Credentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

const sha256hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s, 'utf8').digest()

/** "20261211T154203Z" */
export const amzDate = (d: Date) => d.toISOString().replace(/[:-]|\.\d{3}/g, '')

/**
 * SigV4 for a POST to "/" with a JSON body (all DynamoDB calls). Signs host, x-amz-* headers.
 * Returns the headers to send, including authorization.
 */
export function signPost(opts: {
  url: string
  headers: Record<string, string>
  body: string
  region: string
  service: string
  creds: Credentials
  now: Date
}): Record<string, string> {
  const url = new URL(opts.url)
  const datetime = amzDate(opts.now)
  const date = datetime.slice(0, 8)
  const headers: Record<string, string> = { ...opts.headers, 'x-amz-date': datetime }
  if (opts.creds.sessionToken) headers['x-amz-security-token'] = opts.creds.sessionToken

  const signed: Record<string, string> = { host: url.host }
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase()
    if (key === 'content-type' || key === 'content-length' || key === 'authorization') continue
    signed[key] = String(v).trim().replace(/\s+/g, ' ')
  }
  const names = Object.keys(signed).sort()
  const canonicalHeaders = names.map(n => `${n}:${signed[n]}\n`).join('')
  const signedHeaders = names.join(';')
  const canonicalRequest = ['POST', url.pathname || '/', '', canonicalHeaders, signedHeaders, sha256hex(opts.body)].join('\n')
  const scope = `${date}/${opts.region}/${opts.service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', datetime, scope, sha256hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${opts.creds.secretAccessKey}`, date)
  const kSigning = hmac(hmac(hmac(kDate, opts.region), opts.service), 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')
  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${opts.creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return headers
}

const RETRYABLE = /ProvisionedThroughputExceeded|ThrottlingException|RequestLimitExceeded|InternalServerError|ServiceUnavailable/

export class DynamoError extends Error {
  constructor(public type: string, message: string) { super(message) }
}

export function dynamoHttpClient(cfg: {
  endpoint: string
  region: string
  creds: () => Credentials
  fetchImpl?: typeof fetch
}): DynamoApi {
  const doFetch = cfg.fetchImpl ?? fetch
  return {
    async call(op, input) {
      const body = JSON.stringify(input)
      for (let attempt = 0; ; attempt++) {
        const headers = signPost({
          url: cfg.endpoint,
          headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `DynamoDB_20120810.${op}` },
          body, region: cfg.region, service: 'dynamodb', creds: cfg.creds(), now: new Date(),
        })
        const res = await doFetch(cfg.endpoint, { method: 'POST', headers, body })
        const text = await res.text()
        if (res.ok) return text ? JSON.parse(text) : {}
        let type = `HTTP ${res.status}`
        let message = text.slice(0, 300)
        try {
          const j = JSON.parse(text)
          type = String(j.__type ?? type).split('#').pop() ?? type
          message = String(j.message ?? j.Message ?? message)
        } catch { /* not JSON */ }
        if (attempt < 3 && RETRYABLE.test(type)) {
          await new Promise(r => setTimeout(r, 50 * 2 ** attempt))
          continue
        }
        throw new DynamoError(type, `DynamoDB ${op}: ${type}: ${message}`)
      }
    },
  }
}

/** Lambda: region and credentials from the standard environment variables. */
export function dynamoFromEnv(env: Record<string, string | undefined> = process.env): DynamoApi {
  const region = env.AWS_REGION || 'us-east-2'
  return dynamoHttpClient({
    endpoint: env.VOLUME_DYNAMO_ENDPOINT || `https://dynamodb.${region}.amazonaws.com`,
    region,
    creds: () => ({
      accessKeyId: env.AWS_ACCESS_KEY_ID ?? '',
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY ?? '',
      sessionToken: env.AWS_SESSION_TOKEN,
    }),
  })
}
