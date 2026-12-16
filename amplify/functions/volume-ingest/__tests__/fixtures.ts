import type { VolumeAlert, VolumeBatch, VolumeStatus } from '../types'

export const DATE = '2026-12-11'

export function cum(ticker: string, detectedAt: string, extra: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    alertId: `${DATE}:${ticker}:cumVolume:${extra.eventType ?? 'update'}:${detectedAt}`,
    alertKind: 'cumVolume', eventType: 'update', ticker, onWatchlist: false, detectedAt, minuteEt: 630,
    cumVol: 1_000_000, baseCumVol: 500_000, cumRatio: 2, price: 10, pctChange: 1,
    firstCrossedAt12: null, firstCrossedAt2: null, firstCrossedAt5: null,
    newsPrior120m: false, newsHeadline: null, newsAt: null,
    volMult: null, moveMult: null, ret5ExcessPct: null, ret5RawPct: null, vol5: null, baseVol5: null,
    strict10: null, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    prevClose: null, session: null, priceSource: null, priceAt: null, preMarketVol: null, preMarketChangePct: null,
    ...extra,
  }
}

/**
 * A pre-market price tick as NPT's lv_premarket.py writes it (section 6), after validation: null volumes and ratio,
 * pctChange = preMarketChangePct, session "pre" before 09:30 ET.
 */
export function preTick(ticker: string, detectedAt: string, extra: Partial<VolumeAlert> = {}): VolumeAlert {
  return cum(ticker, detectedAt, {
    alertId: `${DATE}:${ticker.replace(/ US$/, '')}:cumVolume:tick:${detectedAt.slice(11, 19)}`,
    eventType: 'tick', onWatchlist: true, minuteEt: 454,
    cumVol: null, baseCumVol: null, cumRatio: null, price: 121.2399, pctChange: 1.694,
    prevClose: 119.22, session: 'pre', priceSource: 'lastTrade', priceAt: detectedAt, preMarketVol: 812_000, preMarketChangePct: 1.694,
    ...extra,
  })
}

export function spike(ticker: string, detectedAt: string, extra: Partial<VolumeAlert> = {}): VolumeAlert {
  return {
    ...cum(ticker, detectedAt),
    alertId: `${DATE}:${ticker}:spike5m:${detectedAt}`,
    alertKind: 'spike5m', eventType: 'cross',
    cumVol: null, baseCumVol: null, cumRatio: null, pctChange: null,
    volMult: 6.8, moveMult: 5.5, ret5ExcessPct: 5.8, ret5RawPct: 5.9, vol5: 50_000, baseVol5: 7_000,
    strict10: false, optFlag: null, optDtdRatio: null, optContractsDtd: null,
    ...extra,
  }
}

export function status(asOf: string, extra: Partial<VolumeStatus> = {}): VolumeStatus {
  return {
    sessionDate: DATE, asOf, session: 'open', universeCount: 2812, medianRatio: 1.08,
    countAtOrAbove: { '1.2': 1349, '1.5': 900, '2.0': 506 },
    baselineDays: 20, baselineMethod: 'median', thresholdFloor: 1.2,
    ...extra,
  }
}

export const batch = (asOf: string, alerts: VolumeAlert[], extra: Partial<VolumeStatus> = {}): VolumeBatch =>
  ({ status: status(asOf, extra), alerts })
