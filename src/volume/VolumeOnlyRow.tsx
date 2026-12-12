import { fmtDayChange, fmtRatio, fmtTimeEtMs } from './volumeModel'
import { VolumeStripe } from './VolumeStripe'
import type { GaugeGeom } from './stripeModel'
import { splitTiles, VOLUME_ONLY_MIN_RATIO, type VolumeOnlyTile } from './volumeOnlyModel'
import './volumeOnly.css'

/**
 * The gauge inside a 96 x 120 px tile: 12 px wide, 12 px from the tile's right edge, 100 px track (tall enough for the
 * 0.5x / 2x lines and the flag notch, see MINOR_TICK_MIN_H / FLAG_TICK_MIN_H). No ruler labels: the ratio is written.
 */
export const TILE_GEOM: GaugeGeom = { width: 12, right: 12, top: 10, bottom: 10, trackH: 100, labels: [], reserve: 0 }

/** Longest change text ("+12.3%") that still fits beside its arrow in the tile's text column; longer drops the arrow. */
export const PCT_ARROW_MAX_CHARS = 6

/** "Day change +2.3%" ('' when there is none). */
export const dayChangeText = (pct: number | null) => (pct === null ? '' : `Day change ${fmtDayChange(pct).num}`)

/**
 * "MSFT: no High or Medium news in the last 30 min. Volume 2.6x normal, ... Day change +2.3%.
 * First at or above 2.0x at 10:12 AM ET."
 */
export function tileLabel(tile: VolumeOnlyTile, span: string, displayTicker: (t: string) => string): string {
  const at2 = tile.info.firstCrossed.at2
  const day = tile.dayChangePct !== null ? ` ${dayChangeText(tile.dayChangePct)}.` : ''
  const first = at2 !== null ? ` First at or above ${VOLUME_ONLY_MIN_RATIO.toFixed(1)}x at ${fmtTimeEtMs(at2)} ET.` : ''
  return `${displayTicker(tile.ticker)}: no High or Medium news ${span}. ${tile.info.label}${day}${first}`
}

/** The day change under the ratio: arrow + number in the tile's neutral text colour; nothing when null. */
function TilePct({ pct }: { pct: number | null }) {
  if (pct === null) return null
  const { arrow, num } = fmtDayChange(pct)
  return (
    <span className="vonly-pct">
      {arrow && num.length <= PCT_ARROW_MAX_CHARS && <span className="vonly-arrow" aria-hidden="true">{arrow}</span>}
      {num}
    </span>
  )
}

/**
 * Watchlist Heatmap II's "Volume, no news" row (under the map, above the quiet line): a neutral grey tile per watchlist
 * name at 2.0x volume or more with no High/Medium news in the window. Grey on purpose: red and amber mean news.
 */
export function VolumeOnlyTiles({ tiles, span, selected, onSelect, displayTicker }: {
  tiles: VolumeOnlyTile[]
  span: string
  selected: string | null
  onSelect: (ticker: string) => void
  displayTicker: (t: string) => string
}) {
  const { shown, more } = splitTiles(tiles)
  const moreText = more.map(t => `${displayTicker(t.ticker)} ${fmtRatio(t.ratio)}`).join(', ')
  return (
    <section className="vonly" aria-label="Volume, no news">
      <div className="vonly-head">
        <strong>Volume, no news</strong>
        <span>Watchlist names at {VOLUME_ONLY_MIN_RATIO.toFixed(1)}x volume or more with no High or Medium news {span}.</span>
      </div>
      <div className="vonly-tiles">
        {shown.map(t => {
          const label = tileLabel(t, span, displayTicker)
          const sel = selected === t.ticker
          return (
            <button key={t.key} className={`vonly-tile${t.stale ? ' stale' : ''}${sel ? ' sel' : ''}`}
              aria-label={label} title={label} aria-pressed={sel} onClick={() => onSelect(t.ticker)}>
              <span className="vonly-tk">{displayTicker(t.ticker)}</span>
              <span className="vonly-ratio">{fmtRatio(t.ratio)}</span>
              <TilePct pct={t.dayChangePct} />
              <span className="vonly-cap">No news</span>
              <VolumeStripe info={t.info} geom={TILE_GEOM} />
            </button>
          )
        })}
        {more.length > 0 && (
          <span className="vonly-more" role="note" tabIndex={0} title={moreText} aria-label={`${more.length} more: ${moreText}`}>
            +{more.length} more
          </span>
        )}
      </div>
    </section>
  )
}
