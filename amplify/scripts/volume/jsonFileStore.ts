/**
 * LOCAL ONLY: the JSON-file fallback store for the volume dev server (when Docker / DynamoDB Local is not
 * running). Same VolumeStore interface as DynamoDB, so the ingest and snapshot code is identical.
 * Writes are debounced and atomic (temp file + rename).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { MemoryVolumeStore, type MemoryDump } from '../../functions/volume-ingest/store'

export class JsonFileVolumeStore extends MemoryVolumeStore {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private file: string, private debounceMs = 250) {
    super()
    if (existsSync(file)) {
      try {
        this.load(JSON.parse(readFileSync(file, 'utf8')) as MemoryDump)
      } catch (e) {
        console.warn(`[volume-dev] could not read ${file} (${e instanceof Error ? e.message : e}); starting empty`)
      }
    }
  }

  protected override changed(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), this.debounceMs)
  }

  flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.dump()))
    renameSync(tmp, this.file)
  }
}
