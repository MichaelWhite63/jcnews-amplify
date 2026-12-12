import { stripeHeight, tickVisible, type StripeInfo } from './stripeModel'
import './volume.css'
import './stripe.css'

/**
 * The thin volume gauge on the right edge of a Heatmap II box (HEATMAP_II_DESIGN.md 3). Grows from the bottom;
 * half full = 1.0x. aria-hidden: the box (a single button) carries the same sentence in its aria-label.
 */
export function VolumeStripe({ info, width, boxH }: { info: StripeInfo; width: number; boxH: number }) {
  const h = stripeHeight(boxH)
  const fill = info.fill
  const cls = ['vstripe', `t${info.tier}`, `s-${info.state}`]
  if (fill === null) cls.push('hatch')
  if (info.state === 'stale') cls.push('stale')
  if (info.thin) cls.push('thin')
  if (info.capped) cls.push('capped')
  return (
    <span className={cls.join(' ')} style={{ width }} title={info.tooltip} aria-hidden="true">
      {fill !== null && (
        <>
          <span className="vstripe-fill" style={{ height: `${(fill * 100).toFixed(2)}%` }} />
          {fill === 0 && <span className="vstripe-base" />}
          {info.ticks.filter(t => tickVisible(t.kind, h)).map(t => (
            <span key={t.kind} className={`vstripe-tick ${t.kind}${t.pos <= fill ? ' on-fill' : ''}`}
              style={{ bottom: `${(t.pos * 100).toFixed(2)}%` }} />
          ))}
          {info.capped && <><span className="vstripe-cap" /><span className="vstripe-cap-mark">▲</span></>}
        </>
      )}
    </span>
  )
}
