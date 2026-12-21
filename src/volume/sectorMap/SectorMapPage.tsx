import { useEffect, useMemo, useRef, useState } from 'react'
import type { NewsArticle } from '../../djStory'
import { Segmented, fmtTimeET } from '../../timelineParts'
import type { VolumeFeed } from '../useVolumeFeed'
import { normTicker } from '../volumeModel'
import {
  buildSectorMap,
  formatCompactMcap,
  formatPct,
  formatPctShort,
  formatPrice,
  formatRvol,
  isHighVolBar,
  returnBucket,
  toMetaRecord,
  universeTickers,
  volBarPercent,
  type AreaMode,
  type SectorTile,
  type SecurityMetaInput,
  type SecurityMetaRecord,
  type SpotlightFilter,
  type UniverseMode,
} from './sectorMapModel'
import './sectorMap.css'

export interface SectorMapPageProps {
  volumeFeed: VolumeFeed
  interestFeed: NewsArticle[]
  watching: string[]
  nowMs: number
  displayTicker: (t: string) => string
  onSelectTicker: (ticker: string) => void
  fetchSecurityMeta: (tickers: string[]) => Promise<SecurityMetaInput[]>
}

// Module-level cache so switching views does not re-fetch security metadata already loaded this session.
const metaCache = new Map<string, SecurityMetaRecord>()
const metaAttempted = new Set<string>()
const META_BATCH_SIZE = 150

const AREA_OPTIONS: [AreaMode, string][] = [
  ['mcap', 'Market Cap'],
  ['rvol', 'Rel Vol'],
]

const SPOTLIGHT_OPTIONS: [SpotlightFilter, string][] = [
  ['all', 'All'],
  ['high_news', 'High News'],
  ['unexplained_vol', 'High Vol, No News'],
  ['movers', 'Movers ≥ ±2%'],
]

function tileTooltip(t: SectorTile): string {
  const parts = [
    t.companyName ? `${t.displayTicker} — ${t.companyName}` : t.displayTicker,
    `Sector: ${t.sector}`,
    `Price: ${formatPrice(t.price)} (${formatPct(t.pctChange)})`,
    `RVOL: ${formatRvol(t.relVol)}`,
  ]
  if (t.marketCap != null) parts.push(`Mkt Cap: ${formatCompactMcap(t.marketCap)}`)
  if (t.unexplainedVol) parts.push('Flag: Unexplained Volume (>= 2.0x, no High/Med news)')
  if (t.headlines.length > 0) parts.push(`Top headline: ${t.headlines[0].headline}`)
  return parts.join('\n')
}

export default function SectorMapPage({
  volumeFeed,
  interestFeed,
  watching,
  nowMs,
  displayTicker,
  onSelectTicker,
  fetchSecurityMeta,
}: SectorMapPageProps) {
  const [universe, setUniverse] = useState<UniverseMode>(() => (watching.length > 0 ? 'watchlist' : 'market'))
  const [areaMode, setAreaMode] = useState<AreaMode>('mcap')
  const [spotlight, setSpotlight] = useState<SpotlightFilter>('all')
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null)
  const [metaVersion, setMetaVersion] = useState(0)
  const inFlightRef = useRef(false)
  const fetchRef = useRef(fetchSecurityMeta)
  fetchRef.current = fetchSecurityMeta

  const watchCount = useMemo(
    () => universeTickers('watchlist', watching, volumeFeed.state).length,
    [watching, volumeFeed.state, volumeFeed.version],
  )
  const marketCount = useMemo(
    () => universeTickers('market', watching, volumeFeed.state).length,
    [watching, volumeFeed.state, volumeFeed.version],
  )

  const visibleTickers = useMemo(
    () => universeTickers(universe, watching, volumeFeed.state),
    [universe, watching, volumeFeed.state, volumeFeed.version],
  )

  // Batch-fetch security metadata once per newly visible ticker; gracefully tolerate backends without getSecurityMeta.
  useEffect(() => {
    const missing = visibleTickers.filter(tk => !metaAttempted.has(tk))
    if (missing.length === 0 || inFlightRef.current) return

    let cancelled = false
    inFlightRef.current = true
    const batch = missing.slice(0, META_BATCH_SIZE)
    for (const tk of batch) metaAttempted.add(tk)

    ;(async () => {
      try {
        const rows = await fetchRef.current(batch)
        let added = 0
        for (const row of rows ?? []) {
          const rec = toMetaRecord(row)
          if (!rec) continue
          metaCache.set(rec.ticker, rec)
          metaCache.set(normTicker(rec.ticker), rec)
          added++
        }
        if (!cancelled && added > 0) setMetaVersion(v => v + 1)
      } catch {
        // Gracefully ignore when getSecurityMeta is not yet deployed on the active AppSync endpoint.
      } finally {
        inFlightRef.current = false
      }
    })()

    return () => { cancelled = true }
  }, [visibleTickers])

  // Escape clears tile selection.
  useEffect(() => {
    if (!selectedTicker) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedTicker(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedTicker])

  const sectors = useMemo(
    () => buildSectorMap({
      universe,
      areaMode,
      spotlight,
      watching,
      volumeFeed,
      interestFeed,
      metaByTicker: metaCache,
      nowMs,
      displayTicker,
    }),
    // volumeFeed.version & metaVersion track mutable map updates.
    [universe, areaMode, spotlight, watching, volumeFeed, volumeFeed.version, interestFeed, metaVersion, nowMs, displayTicker],
  )

  const selectedTile = useMemo(() => {
    if (!selectedTicker) return null
    for (const g of sectors) {
      const hit = g.tiles.find(t => t.ticker === selectedTicker)
      if (hit) return hit
    }
    return null
  }, [sectors, selectedTicker])

  const summary = useMemo(() => {
    let total = 0
    let unexplained = 0
    let highNews = 0
    let movers = 0
    for (const g of sectors) {
      total += g.count
      unexplained += g.unexplainedCount
      highNews += g.highNewsCount
      for (const t of g.tiles) {
        if (t.pctChange != null && Math.abs(t.pctChange) >= 2.0) movers++
      }
    }
    return { total, unexplained, highNews, movers }
  }, [sectors])

  const universeOptions: [UniverseMode, string][] = [
    ['watchlist', `Watchlist (${watchCount})`],
    ['market', `Market (${marketCount})`],
  ]

  return (
    <div className="sm-page">
      <div className="viz-controls sm-controls">
        <Segmented label="Universe" options={universeOptions} value={universe} onChange={setUniverse} />
        <Segmented label="Tile Area" options={AREA_OPTIONS} value={areaMode} onChange={setAreaMode} />
        <Segmented label="Spotlight" options={SPOTLIGHT_OPTIONS} value={spotlight} onChange={setSpotlight} />
        <div className="sm-legend" aria-label="Sector map summary">
          <span className="sm-legend-pill sm-legend-pill--unexplained" title="Rel Vol >= 2.0x with no High/Med news">
            ! VOL {summary.unexplained}
          </span>
          <span className="sm-legend-pill sm-legend-pill--high" title="High-importance news">
            H·N {summary.highNews}
          </span>
          <span className="sm-legend-pill" title="Intraday move >= ±2%">
            ±2% {summary.movers}
          </span>
        </div>
      </div>

      {sectors.length === 0 ? (
        <p className="viz-empty">
          {universe === 'watchlist'
            ? 'No watchlist tickers loaded yet. Switch to Market to inspect the live volume universe.'
            : 'Waiting for live volume or watchlist tickers…'}
        </p>
      ) : (
        <div className={`sm-workspace${selectedTile ? ' sm-workspace--with-inspector' : ''}`}>
          <div className="sm-grid">
            {sectors.map(group => {
              const secRetClass = group.sectorPctChange == null
                ? 'sm-sec-ret--none'
                : group.sectorPctChange > 0.05
                  ? 'sm-sec-ret--up'
                  : group.sectorPctChange < -0.05
                    ? 'sm-sec-ret--dn'
                    : 'sm-sec-ret--flat'
              const weightTip = group.weightedByMcap ? 'Market-cap weighted return' : 'Equal-weighted return'
              return (
                <section
                  key={group.sector}
                  className="sm-sector"
                  aria-label={`${group.sector} sector`}
                >
                  <header className="sm-sector-head">
                    <div className="sm-sector-title-wrap">
                      <h3 className="sm-sector-title">{group.sector}</h3>
                      <span className="sm-sector-count">{group.count}</span>
                    </div>
                    <span className={`sm-sector-ret ${secRetClass}`} title={weightTip}>
                      {formatPctShort(group.sectorPctChange)}
                    </span>
                  </header>

                  <div className="sm-tiles">
                    {group.tiles.map(tile => {
                      const isSel = selectedTicker === tile.ticker
                      const bucket = returnBucket(tile.pctChange)
                      const barW = volBarPercent(tile.relVol)
                      const highBar = isHighVolBar(tile.relVol)
                      // Flex grow scales with area share while clamping extremes so small caps stay legible.
                      const flexGrow = Math.max(1, Math.min(8, Math.round((tile.areaSharePct / 100) * group.count * 2)))
                      const flexBasis = Math.max(92, Math.min(220, Math.round(92 + tile.areaSharePct * 1.4)))

                      return (
                        <button
                          key={tile.ticker}
                          type="button"
                          className={[
                            'sm-tile',
                            bucket,
                            tile.unexplainedVol ? 'sm-tile--unexplained' : '',
                            tile.dimmed ? 'sm-tile--dim' : '',
                            isSel ? 'sm-tile--selected' : '',
                          ].filter(Boolean).join(' ')}
                          style={{ flexGrow, flexBasis: `${flexBasis}px` }}
                          title={tileTooltip(tile)}
                          aria-pressed={isSel}
                          onClick={() => setSelectedTicker(prev => (prev === tile.ticker ? null : tile.ticker))}
                        >
                          <div className="sm-tile-top">
                            <span className="sm-tile-tk">{tile.displayTicker}</span>
                            {tile.badge === 'unexplained' && (
                              <span className="sm-badge sm-badge--unexplained" title="Unexplained Volume (>= 2.0x, no High/Med news)">
                                ! VOL
                              </span>
                            )}
                            {tile.badge === 'high' && (
                              <span className="sm-badge sm-badge--high" title="High-importance news">
                                H·N
                              </span>
                            )}
                            {tile.badge === 'medium' && (
                              <span className="sm-badge sm-badge--medium" title="Medium-importance news">
                                M·N
                              </span>
                            )}
                          </div>

                          <div className="sm-tile-metrics">
                            <span className="sm-tile-ret">{formatPctShort(tile.pctChange)}</span>
                            <span className="sm-tile-rvol">{formatRvol(tile.relVol)}</span>
                          </div>

                          <div className="sm-vol-track" aria-hidden="true">
                            {barW > 0 && (
                              <div
                                className={`sm-vol-fill${highBar ? ' sm-vol-fill--high' : ''}`}
                                style={{ width: `${barW}%` }}
                              />
                            )}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>

          {selectedTile && (
            <aside className="sm-inspector" aria-label={`Inspector for ${selectedTile.displayTicker}`}>
              <div className="sm-insp-head">
                <div>
                  <div className="sm-insp-title-row">
                    <h3 className="sm-insp-tk">{selectedTile.displayTicker}</h3>
                    <span className="sm-insp-sector">{selectedTile.sector}</span>
                    {selectedTile.badge === 'unexplained' && (
                      <span className="sm-badge sm-badge--unexplained">! VOL</span>
                    )}
                    {selectedTile.badge === 'high' && (
                      <span className="sm-badge sm-badge--high">H·N</span>
                    )}
                    {selectedTile.badge === 'medium' && (
                      <span className="sm-badge sm-badge--medium">M·N</span>
                    )}
                  </div>
                  {selectedTile.companyName && (
                    <p className="sm-insp-name">{selectedTile.companyName}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="sm-insp-close"
                  aria-label="Close inspector"
                  onClick={() => setSelectedTicker(null)}
                >
                  ✕
                </button>
              </div>

              <div className="sm-insp-stats">
                <div className="sm-stat">
                  <span className="sm-stat-label">Price</span>
                  <span className="sm-stat-value">{formatPrice(selectedTile.price)}</span>
                  {selectedTile.preLabel && <span className="sm-stat-sub">{selectedTile.preLabel}</span>}
                </div>
                <div className="sm-stat">
                  <span className="sm-stat-label">Intraday</span>
                  <span className={`sm-stat-value ${selectedTile.pctChange == null ? '' : selectedTile.pctChange >= 0 ? 'sm-val-up' : 'sm-val-dn'}`}>
                    {formatPct(selectedTile.pctChange)}
                  </span>
                </div>
                <div className="sm-stat">
                  <span className="sm-stat-label">RVOL</span>
                  <span className={`sm-stat-value ${selectedTile.relVol != null && selectedTile.relVol >= 2.0 ? 'sm-val-amber' : ''}`}>
                    {formatRvol(selectedTile.relVol)}
                  </span>
                </div>
                <div className="sm-stat">
                  <span className="sm-stat-label">Mkt Cap</span>
                  <span className="sm-stat-value">{formatCompactMcap(selectedTile.marketCap)}</span>
                </div>
              </div>

              <div className="sm-insp-actions">
                <button
                  type="button"
                  className="sm-open-btn"
                  onClick={() => onSelectTicker(selectedTile.ticker)}
                >
                  Open {selectedTile.displayTicker} in Equity News →
                </button>
              </div>

              <div className="sm-insp-news">
                <h4>Live Headlines ({selectedTile.headlines.length})</h4>
                {selectedTile.headlines.length === 0 ? (
                  <p className="sm-insp-empty">
                    {selectedTile.unexplainedVol
                      ? 'Unusual volume (>= 2.0x) with no High or Medium news in the live feed.'
                      : 'No live headlines in this session.'}
                  </p>
                ) : (
                  <ul className="sm-headline-list">
                    {selectedTile.headlines.slice(0, 12).map((h, i) => (
                      <li key={h.id ?? `hl-${i}`} className="sm-headline-item">
                        <div className="sm-headline-meta">
                          <span className={`sm-lvl sm-lvl--${h.level.toLowerCase()}`}>{h.level}</span>
                          {h.publishedAtMs != null && <span>{fmtTimeET(h.publishedAtMs)} ET</span>}
                          {h.source && <span className="sm-headline-src">{h.source}</span>}
                        </div>
                        <p className="sm-headline-text">{h.headline}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  )
}
