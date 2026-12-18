# Claude prompt: Heatmap III uses Heatmap II's High / Medium colours

## Goal
Michael, Dec 16: "Use the same colors for High and Medium on the volume tile boxes as is used on Heatmap II."
Heatmap III currently fills High boxes indigo (#4338ca) and Medium pale indigo (#c7d2fe) (src/volume/heatmap3/palette.ts `HM3`, mirrored in heatmap3.css). Heatmap II uses red for High and amber for Medium. Replace the indigo importance palette with **Heatmap II's exact colours**, everywhere Heatmap III shows importance.

## Where
- Source of truth for Heatmap II colours: `src/watchlistViz.css` (e.g. `.viz-swatch.high, .viz-sec.high { background: #dc2626 }`, the medium equivalents, the box fills used by `WatchlistHeatmap.tsx`, and any light-theme overrides). Read the colours from there, do not guess. If possible, reuse Heatmap II's classes or CSS variables instead of copying hex values, so the two stay in step.
- Heatmap III: `src/volume/heatmap3/palette.ts` (`HM3.high`, `HM3.mid`, `flagHigh`, `flagMid`), `heatmap3.css` (:4-15, :60, :100 and every other indigo use), `Hm3Map.tsx`, `NeedsAttention.tsx` (High tag), the legend swatches, the curve flags (`sparkNews.ts`), the side-panel level tags.

## Rules for the change
1. Box fills, legend swatches, High/Medium tags in Needs attention and the side panel, and news flags on the volume curve all use Heatmap II's High and Medium colours in both themes.
2. **Price colours must stay readable on a red fill.** Today the day change uses red/green arrows plus values. On Heatmap II they sit on the dark semi-transparent ticker badge (badge bg #0d0f14 at 0.78), which keeps them legible. Keep that badge behind every red/green value in Heatmap III so a red "▼ −3.6%" never sits directly on a red box. The big price and headline text on the fill must meet WCAG 4.5:1 against the red and amber fills (use Heatmap II's text colours on those fills).
3. Keep the "NEW" marker (yellow #fde047) distinct from amber. If it's too close to the Medium fill, change NEW (for example to white with a dark outline, or cyan) and say what you chose.
4. Selected, hover and alert rings must still reach 3:1 on the new fills. Alerts currently use a yellow ring; on amber Medium boxes that may vanish, so pick an alert ring that works on red, amber and the dark page.
5. Update the palette test that checks palette.ts and heatmap3.css agree and that every pair meets 4.5:1 (3:1 for graphics), in both themes, including hover and selected states.
6. Update comments and `docs/volume/HEATMAP_III_DESIGN.md` item 5: the palette now matches Heatmap II (Michael, Dec 16), replacing the indigo decision of Dec 15.
7. Don't change Heatmap I or Heatmap II.
8. Commit b626990 added a bold pre-market banner to Heatmap III in an inverted neutral (not amber), because a design test bans amber in heatmap3.css. With this change amber becomes the Medium fill, so: keep that banner neutral (amber now means Medium news), and narrow the design test so it allows amber only for the Medium fill, swatch and tag, still banning it anywhere else (banners, alerts, NEW). Say exactly how the test changed.

## Rules (standard)
- Stay on `feature/heatmap-ii`, commit locally only. No push, merge, force-push or rebase.
- No `ampx`, `amplify` or `aws` commands. Never run `tests/publish-article.mjs`.
- Never stage `amplify_outputs.json`. Stage only the files you changed (not the untracked docs/volume prompt files, the plist example or DETECTOR_PUBLISHER_INTERFACE.md).
- No edits under `~/Documents/newsTrades` or `~/dowjones-runtime`.
- Never print secrets or the customer's email.
- All tests and both builds (`npm run build`, plus `VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true npm run build`) must pass.

## Report
Commit hash, files changed, the colours used (hex, dark and light) and where they came from in Heatmap II, contrast ratios for every text/fill and ring/fill pair, what changed for NEW and the alert ring, test counts, build results.
