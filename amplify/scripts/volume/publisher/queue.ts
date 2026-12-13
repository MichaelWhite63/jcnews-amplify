/**
 * Bounded in-memory queue of alerts waiting to be sent (the target may be down). When full, the oldest `tick`
 * and `update` alerts are dropped first; `cross`, `clear` and spikes are never dropped (they are few: ~600 a day).
 */
import type { VolumeAlert } from '../../../functions/volume-ingest/types'

export const DEFAULT_QUEUE_LIMIT = 20_000

const droppable = (a: VolumeAlert) => a.alertKind === 'cumVolume' && (a.eventType === 'tick' || a.eventType === 'update')

export class AlertQueue {
  private items: VolumeAlert[] = []
  dropped = 0
  constructor(private limit = DEFAULT_QUEUE_LIMIT) {}

  get length() { return this.items.length }

  push(...alerts: VolumeAlert[]) {
    this.items.push(...alerts)
    this.trim()
  }

  /** Put unsent alerts back at the front (oldest first), e.g. after a failed send. */
  unshift(alerts: VolumeAlert[]) {
    this.items = [...alerts, ...this.items]
    this.trim()
  }

  takeAll(): VolumeAlert[] {
    const out = this.items
    this.items = []
    return out
  }

  private trim() {
    let excess = this.items.length - this.limit
    if (excess <= 0) return
    const keep: VolumeAlert[] = []
    for (const a of this.items) {
      if (excess > 0 && droppable(a)) { excess--; this.dropped++; continue }
      keep.push(a)
    }
    this.items = keep
  }
}
