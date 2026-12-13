/** In-memory file system and fake targets for the publisher and watchlist tests. */
import type { PublisherFs } from '../publisher/publisher'
import type { SendResult, Target } from '../publisher/targets'
import type { VolumeBatch } from '../../../functions/volume-ingest/types'

export class MemFs implements PublisherFs {
  files = new Map<string, Buffer>()
  writes: string[] = []
  size(p: string) { return this.files.get(p)?.length ?? null }
  read(p: string, start: number, length: number) { return this.files.get(p)!.subarray(start, start + length) }
  readText(p: string) { const b = this.files.get(p); return b ? b.toString('utf8') : null }
  writeAtomic(p: string, text: string) { this.writes.push(p); this.files.set(p, Buffer.from(text)) }
  append(p: string, text: string) { this.files.set(p, Buffer.concat([this.files.get(p) ?? Buffer.alloc(0), Buffer.from(text)])) }
}

export class FakeTarget implements Target {
  constructor(public kind: Target['kind'] = 'dev') {}
  sent: VolumeBatch[] = []
  script: SendResult[] = []
  calls = 0
  async send(chunk: VolumeBatch): Promise<SendResult> {
    this.calls++
    const r = this.script.shift() ?? { kind: 'ok' }
    if (r.kind === 'ok') this.sent.push(structuredClone(chunk))
    return r
  }
  get alerts() { return this.sent.flatMap(b => b.alerts) }
}
