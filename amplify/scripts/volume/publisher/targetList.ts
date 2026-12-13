/**
 * `--target` value: one target or a comma-separated list (`dev`, `appsync`, `dev,appsync`). No default, so nothing
 * is sent by accident. Unknown, empty or repeated names are configuration errors (exit code 2).
 */
import { ConfigError } from './credentials'

export const TARGET_NAMES = ['dev', 'appsync'] as const
export type TargetName = typeof TARGET_NAMES[number]

export function parseTargetList(raw: string | undefined): TargetName[] {
  if (raw === undefined || raw.trim() === '') throw new ConfigError('--target dev|appsync|dev,appsync is required')
  const names = raw.split(',').map(s => s.trim())
  const out: TargetName[] = []
  for (const n of names) {
    if (!n) throw new ConfigError('--target: empty name in the list')
    if (!(TARGET_NAMES as readonly string[]).includes(n)) throw new ConfigError(`--target: unknown target "${n.slice(0, 20)}" (dev, appsync)`)
    if (out.includes(n as TargetName)) throw new ConfigError(`--target: "${n}" is given twice`)
    out.push(n as TargetName)
  }
  return out
}
