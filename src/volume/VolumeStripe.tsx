import { rulerLabel, stripeFill, tickVisible, type GaugeGeom, type StripeInfo } from './stripeModel'
import './volume.css'
import './stripe.css'

const pct = (f: number) => `${(f * 100).toFixed(2)}%`

/**
 * The volume gauge inside a Heatmap III box (HEATMAP_II_DESIGN.md 3): a dark track inset from the box edges, filled
 * from the bottom (half full = 1.0x), with a ruler: a bold 1.0x line that extends past the track, thin 0.5x and 2x
 * lines, the name's flag level as a notch on the left edge, and "1x / 2x / 4x" labels on tall boxes.
 * aria-hidden: the box (a single button) carries the same sentence in its aria-label.
 */
export function VolumeStripe({ info, geom }: { info: StripeInfo; geom: GaugeGeom }) {
  const fill = info.fill
  const cls = ['vstripe', `t${info.tier}`, `s-${info.state}`]
  if (fill === null) cls.push('hatch')
  if (info.state === 'stale') cls.push('stale')
  if (info.thin) cls.push('thin')
  if (info.capped) cls.push('capped')
  const ticks = fill === null ? [] : info.ticks.filter(t => tickVisible(t.kind, geom.trackH))
  return (
    <span className={cls.join(' ')} style={{ right: geom.right, top: geom.top, bottom: geom.bottom, width: geom.width }}
      title={info.tooltip} aria-hidden="true">
      <span className="vstripe-track">
        {fill !== null && (
          <>
            <span className="vstripe-fill" style={{ height: pct(fill) }} />
            {fill === 0 && <span className="vstripe-base" />}
            {ticks.filter(t => t.kind === 'minor').map(t => (
              <span key={`minor-${t.ratio}`} className={`vstripe-tick${t.pos <= fill ? ' on-fill' : ''}`} style={{ bottom: pct(t.pos) }} />
            ))}
            {info.capped && <><span className="vstripe-cap" /><span className="vstripe-cap-mark">▲</span></>}
          </>
        )}
      </span>
      {ticks.filter(t => t.kind === 'flag').map(t => (
        <span key="flag" className="vstripe-flag" style={{ bottom: pct(t.pos) }} />
      ))}
      {ticks.some(t => t.kind === 'one') && <span className="vstripe-one" style={{ bottom: pct(stripeFill(1)!) }} />}
      {fill !== null && geom.labels.map(r => (
        <span key={r} className="vstripe-lbl" style={{ bottom: pct(stripeFill(r)!) }}>{rulerLabel(r)}</span>
      ))}
    </span>
  )
}
