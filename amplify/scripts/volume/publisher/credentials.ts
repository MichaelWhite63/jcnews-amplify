/**
 * AWS credentials for the Mac-side scripts (publisher, watchlist consumer), without the AWS SDK:
 *   1. AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY (+ optional AWS_SESSION_TOKEN) from the environment, else
 *   2. one named profile of the shared credentials file (AWS_SHARED_CREDENTIALS_FILE, default ~/.aws/credentials).
 * Values are never logged. Only static keys are supported (no SSO, no assume-role chains: see the runbook).
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Credentials } from '../../../functions/volume-ingest/dynamoHttp'

/** Reads one [profile] section of an INI credentials file. Returns null if the profile or its keys are missing. */
export function parseCredentialsProfile(text: string, profile: string): Credentials | null {
  let inSection = false
  const kv: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const sec = /^\[\s*(?:profile\s+)?([^\]]+?)\s*\]$/.exec(line)
    if (sec) { inSection = sec[1] === profile; continue }
    if (!inSection) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    kv[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim()
  }
  if (!kv.aws_access_key_id || !kv.aws_secret_access_key) return null
  return {
    accessKeyId: kv.aws_access_key_id,
    secretAccessKey: kv.aws_secret_access_key,
    ...(kv.aws_session_token ? { sessionToken: kv.aws_session_token } : {}),
  }
}

export function resolveCredentials(
  env: Record<string, string | undefined>,
  profile: string,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): { creds: Credentials; source: 'env' | 'profile' } {
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    return {
      creds: {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
      },
      source: 'env',
    }
  }
  const file = env.AWS_SHARED_CREDENTIALS_FILE || join(homedir(), '.aws', 'credentials')
  let text: string
  try { text = readFile(file) } catch { throw new ConfigError(`no AWS credentials: not in the environment and the credentials file is not readable`) }
  const creds = parseCredentialsProfile(text, profile)
  if (!creds) throw new ConfigError(`no AWS credentials: profile "${profile}" not found or incomplete`)
  return { creds, source: 'profile' }
}

/** A bad configuration: the CLI exits with code 2. */
export class ConfigError extends Error {}
