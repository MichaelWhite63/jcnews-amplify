// Watchlist Heatmap III: a stable map layout (HEATMAP_III_DESIGN.md, item 2a). Pure, no React.
//
// Tile positions AND sizes are held while the pointer is over the map or a tile is selected (a squarified layout
// depends on every count, so holding positions alone is not enough). New data still updates what a tile shows. A
// held layout that is out of date is applied when "Apply layout" is clicked, or once the hold ends, and never more
// often than every LAYOUT_MIN_MS. A name new to the map while the layout is held goes to a "New tiles" strip.

export interface Rect { x: number; y: number; w: number; h: number }

export interface HeldLayout {
  /** What the layout was made for (map size, window, list, grouping): a different key is laid out at once. */
  key: string
  rects: ReadonlyMap<string, Rect>
  /** When it was applied (ms). */
  at: number
}

export const LAYOUT_MIN_MS = 10_000
/** Rects closer than this (px, on every edge) count as unchanged. */
export const RECT_EPS = 0.5

export interface HoldResult {
  /** The layout to draw (the fresh one when applied). */
  layout: HeldLayout
  applied: boolean
  /** Tiles that would move, resize, appear or disappear if applied now (0 = up to date). */
  pending: number
  /** In the fresh layout, not in the drawn one: shown in the "New tiles" strip. */
  newcomers: string[]
  /** In the drawn one, no longer in the fresh layout: not drawn. */
  gone: string[]
}

const same = (a: Rect, b: Rect) =>
  Math.abs(a.x - b.x) < RECT_EPS && Math.abs(a.y - b.y) < RECT_EPS && Math.abs(a.w - b.w) < RECT_EPS && Math.abs(a.h - b.h) < RECT_EPS

export function diffLayouts(held: ReadonlyMap<string, Rect>, fresh: ReadonlyMap<string, Rect>) {
  const newcomers = [...fresh.keys()].filter(k => !held.has(k))
  const gone = [...held.keys()].filter(k => !fresh.has(k))
  const moved = [...fresh.entries()].filter(([k, r]) => held.has(k) && !same(held.get(k)!, r)).map(([k]) => k)
  return { newcomers, gone, moved, pending: newcomers.length + gone.length + moved.length }
}

/**
 * @param held the layout drawn last time (null on first render)
 * @param fresh the layout the current data gives
 * @param o.hold pointer over the map or a tile selected
 * @param o.force "Apply layout" was clicked
 */
export function holdLayout(
  held: HeldLayout | null,
  fresh: { key: string; rects: ReadonlyMap<string, Rect> },
  o: { hold: boolean; force: boolean; nowMs: number },
): HoldResult {
  const apply = (): HoldResult => ({ layout: { key: fresh.key, rects: fresh.rects, at: o.nowMs }, applied: true, pending: 0, newcomers: [], gone: [] })
  if (!held || held.key !== fresh.key || o.force) return apply()
  const d = diffLayouts(held.rects, fresh.rects)
  if (d.pending === 0) return { layout: held, applied: false, pending: 0, newcomers: [], gone: [] }
  if (!o.hold && o.nowMs - held.at >= LAYOUT_MIN_MS) return apply()
  return { layout: held, applied: false, pending: d.pending, newcomers: d.newcomers, gone: d.gone }
}
