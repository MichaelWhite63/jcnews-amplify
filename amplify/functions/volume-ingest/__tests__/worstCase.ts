/**
 * Fixture generator for payload-size tests: a full busy session day (every name with a full-day 5-minute curve,
 * spikes up to the snapshot cap) and large polls. Values use realistic magnitudes and decimals.
 */
import { MemoryVolumeStore } from '../store'
import type { VolumeAlert, VolumeBatch } from '../types'
import { etToUtcMs, OPEN_MIN } from '../volumeCore'
import { cum, DATE, spike, status } from './fixtures'

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
export const tickerN = (i: number) => `T${String(i).padStart(4, '0')}X US`

/** A cumVolume alert with every field filled the way the detector fills it (long-ish headline, all crossed times). */
export function fullCum(i: number, minuteEt: number, eventType: VolumeAlert['eventType'] = 'update'): VolumeAlert {
  const at = iso(etToUtcMs(DATE, minuteEt) + 7000)
  return cum(tickerN(i), at, {
    alertId: `${DATE}:${tickerN(i).replace(' US', '')}:cumVolume:${eventType}:${at.slice(11, 19)}`,
    eventType, minuteEt, onWatchlist: i % 10 === 0,
    cumVol: 12_345_678 + i, baseCumVol: 4_567_890.3, cumRatio: 2.703 + i / 1000, price: 142.105, pctChange: -12.629,
    firstCrossedAt12: at, firstCrossedAt2: at, firstCrossedAt5: null,
    newsPrior120m: true, newsHeadline: 'Company Announces Quarterly Results Above Expectations, Raises Full-Year Guidance', newsAt: at,
  })
}

export function fullSpike(i: number, minuteEt: number): VolumeAlert {
  const at = iso(etToUtcMs(DATE, minuteEt) + 4000)
  return spike(tickerN(i), at, {
    alertId: `${DATE}:${tickerN(i).replace(' US', '')}:spike5m:${at.slice(11, 19)}`,
    minuteEt, price: 347.255, volMult: 66.82, moveMult: 8.72, ret5ExcessPct: -7.875, ret5RawPct: -7.857,
    vol5: 894_089, baseVol5: 159_946.8, strict10: true, optFlag: true, optDtdRatio: 4.76, optContractsDtd: 493_085,
    newsPrior120m: false, newsHeadline: null,
  })
}

/** A poll with `n` cumVolume alerts (the 09:45 burst is ~1,300 crosses plus ticks). */
export function bigBatch(n: number): VolumeBatch {
  return { status: status(iso(etToUtcMs(DATE, 585) + 15000)), alerts: Array.from({ length: n }, (_, i) => fullCum(i, 585, 'cross')) }
}

/** Busy full day: `names` names, each with a state and a full 09:30-16:00 curve (78 points), plus `spikes` spikes. */
export async function busyDayStore(names = 2800, spikes = 600): Promise<MemoryVolumeStore> {
  const s = new MemoryVolumeStore()
  await s.putStatus(status(iso(etToUtcMs(DATE, 959))))
  await s.putLatest(DATE, Array.from({ length: names }, (_, i) => fullCum(i, 955)))
  const points = Array.from({ length: 78 }, (_, k) => ({ m: OPEN_MIN + 5 * k + 4, cum: 123_456_789.5 + k * 1_000_001, base: 98_765_432.1 + k * 999_999 }))
  await s.putCurves(DATE, Array.from({ length: names }, (_, i) => ({ ticker: tickerN(i), points })))
  await s.putSpikes(DATE, Array.from({ length: spikes }, (_, i) => fullSpike(i % names, OPEN_MIN + (i % 380))))
  return s
}
