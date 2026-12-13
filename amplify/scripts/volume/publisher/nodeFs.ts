/** Node file access for the publisher and the watchlist consumer: read-only on detector files, atomic writes elsewhere. */
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PublisherFs } from './publisher'

export const nodeFs: PublisherFs = {
  size(path) {
    try { return statSync(path).size } catch (e: any) { if (e?.code === 'ENOENT') return null; throw e }
  },
  read(path, start, length) {
    const fd = openSync(path, 'r')
    try {
      const buf = Buffer.alloc(length)
      let got = 0
      while (got < length) {
        const n = readSync(fd, buf, got, length - got, start + got)
        if (n === 0) break
        got += n
      }
      return buf.subarray(0, got)
    } finally { closeSync(fd) }
  },
  readText(path) {
    try { return readFileSync(path, 'utf8') } catch (e: any) { if (e?.code === 'ENOENT') return null; throw e }
  },
  writeAtomic(path, text) {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, path)
  },
}
