# Claude prompt: Heatmap II stripe fix (inside the box, readable scale)

---

You are working in /Users/michaelwhite/Documents/jcnews/Amplify on the local branch `feature/heatmap-ii`.
Michael tested Watchlist Heatmap II and reported two problems:

1. "Move the volume bar inside of the volume box as this design makes it difficult to know where one box ends and the next begins."
   Today the stripe (`.vstripe` in `src/volume/stripe.css`, `VolumeStripe.tsx`) sits flush on the box's right edge
   (`right: 2px; top: 2px; bottom: 2px`) and the news sections are pushed left to make room
   (`.viz-box.has-stripe .viz-secs { right: ... }`). On screen the stripe reads as the border/gap between two boxes.
2. "It is difficult to determine the increments. I cannot easily tell where the 1.0x line is."
   Today the 1.0x tick is a 2 px line the same width as a ~6 px stripe; the other ticks are 1 px. There are no labels.

## Hard rules (unchanged)
- Local only. Stay on `feature/heatmap-ii`. No push, no merge, no remote.
- Never run `ampx`, `amplify`, `aws`, or `tests/publish-article.mjs`.
- Never stage or commit `amplify_outputs.json` (check `git status` before every commit).
- No edits under `~/Documents/newsTrades`.
- Flag-off build must stay unchanged: main CSS byte-identical and the WatchlistHeatmap markup fixture
  (`src/volume/__tests__/fixtures/watchlistHeatmap.main.json`) must still pass without the stripe prop.
- Do not change news logic, box size, order or colours. Keep the log2 scale (fill = 0.5 + log2(ratio)/4, 1.0x = half, 4x = full).

## Change 1: the gauge sits inside the box
- Draw the gauge inside the coloured news area, inset from the box edges: about 8 px from the right edge and
  8 px from top and bottom (scale down for small boxes, minimum 4 px). The box's own colour must be visible on all four
  sides of the gauge, so the box edge and the gap between boxes look exactly like Watchlist Heatmap I.
- Make the gauge wider so it reads as an instrument, not a border: about 14 px on large boxes, 10 px on medium,
  8 px minimum (update `stripeWidth`/`HeatmapStripe.width`).
- Give the track a dark, solid background with a 1 px light outline and 3 px radius so it stands out on red and amber.
- The news sections no longer need to be pushed left for the whole height; only make sure the centred count/label and
  the ticker badge never sit under the gauge (reserve the gauge width + inset on the right, as now, but measured from the inset).

## Change 2: a readable scale
- Draw a ruler on the gauge at 0.5x, 1x, 2x and 4x (positions 25%, 50%, 75%, 100%).
- 1.0x is the reference: a bold line (3 px) that extends about 4 px beyond both sides of the track, in white
  (dark theme) / near-black (light theme), with a dark halo so it shows over both the track and the fill.
- 0.5x and 2x: thin 1 px lines across the track only. 4x is the top of the track.
- Labels to the left of the gauge, inside the box: "1x" always when the box is at least ~120 px tall; "2x" and "4x"
  too when the box is at least ~240 px tall. Small, semi-bold, white text with a dark text-shadow so it reads on red/amber.
  Hide labels on smaller boxes (the bold 1x line stays).
- Keep the flag-level marker (1.2x on watchlist, 2.0x off it) but draw it as a small notch/triangle on the left edge of the
  track, not a full line, so it can't be confused with 1x.
- Keep the ▲ cap above 4x, hatching for no data, 55% opacity when stale, dashed outline for a thin baseline.
- Update the legend sample next to "Right-edge stripe = ..." to show the 1x line, and change the legend text to:
  "Volume gauge (inside each box) = today's volume vs normal for this time of day. The bold line is 1x (normal). Half full = 1x, three quarters = 2x, full = 4x or more."

## Also
- Commit the existing uncommitted change in `tests/publish-article.mjs` as its own commit first:
  "publish-article.mjs: return importance, summary, article, url, category so subscribers receive them".
  (AppSync subscriptions only deliver the fields in the mutation's selection set; importance was arriving empty, so test stories showed as Low.)
- Update tests: stripe model/width tests, the contrast test (1x line vs track, fill, red and amber), and keep the
  flag-off markup fixture passing.
- Update `docs/volume/HEATMAP_II_DESIGN.md` section 3 and the LOCAL_RUN.md Heatmap II section to match.
- Run test:dj, test:viewer, test:access, test:volume, `npx tsc --noEmit`, `npm run build` (flag unset, confirm main CSS
  unchanged) and `VITE_VOLUME_PAGE=true npm run build`.

## Final report
List commits, test/build results, the new gauge sizes and label rules, and anything not verified in a browser.
