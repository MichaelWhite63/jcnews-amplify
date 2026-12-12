# Claude prompt: Heatmap II box tooltips show the latest headline

Michael: "The hover over tip informs of what is being visualized so it adds no value. It should display the headline of the most recent High article or Medium article depending on which it is being hovered over."

Today a box's tooltip is the sentence "AAPL: 1 High, 0 Medium. Volume 0.6x normal, as of 10:30 AM ET (23 min ago)." (`src/WatchlistHeatmap.tsx` ~lines 136-147: `label` is used for both `aria-label` and `title` on the box button; Heatmap II adds volume words through the stripe props).

---

## 1. Context
- Repo /Users/michaelwhite/Documents/jcnews/Amplify, branch `feature/heatmap-ii` (head ca35342 or later). Read `src/WatchlistHeatmap.tsx`, `src/watchlistViz.ts` (levelOf: 1-3 High, 4-6 Medium), `src/volume/WatchlistHeatmapII.tsx`, `src/volume/VolumeStripe.tsx`, `src/volume/VolumeOnlyRow.tsx`, and how the heatmap groups stories (same-headline merging).
- A box is one button containing a red High section and an amber Medium section (sized by count).

## 2. Hard rules
Stay on `feature/heatmap-ii`; commit locally only. No push, merge or force. No ampx, amplify or aws commands. Never run `tests/publish-article.mjs`. Never stage or commit `amplify_outputs.json`. No edits under ~/Documents/newsTrades. **Watchlist Heatmap I and the flag-off build stay byte-identical** (existing fixture and main-CSS check must pass); do this through an optional prop that only Heatmap II passes.

## 3. What to build (Heatmap II only)
1. **Hover over the red High section:** the tooltip is the headline of the most recent High story for that ticker within the selected window (30 min / 1 hour / session), then a second line with its time and source, e.g. `10:42 AM ET · Reuters`. If there are more High stories in the window, add `+2 more High`.
2. **Hover over the amber Medium section:** the same, for the most recent Medium story.
3. "Most recent" = the newest publishedDate (or arrival time if that's what the heatmap already uses for ordering) among the stories counted in that section, after the existing same-headline merging. Use the same story data the side panel lists, so the tooltip and the panel agree.
4. **Remove the count/volume sentence from the visible tooltip.** Keep the full sentence in the button's `aria-label` for screen readers.
5. **The gauge keeps its own tooltip** with the volume information (ratio, as-of time, day change if present), so volume detail is still available by hovering the gauge itself. Make sure hovering the gauge shows the gauge tooltip, not the headline.
6. **Volume-only tiles are unchanged** (they have no news); keep their volume tooltip.
7. Long headlines: let the native tooltip wrap; if you use a custom tooltip, cap it at about 60ch wide and 3 lines with an ellipsis. Prefer native `title` per section unless a custom one is clearly needed; say which in the report.
8. Headline text comes from article data; render it as text only (no HTML).

## 4. Tests
Unit tests for picking the latest High and latest Medium story per ticker and window (ties, merged headlines, window boundaries, a box with only one level). A render test that the High section's title is the High headline, the Medium section's title is the Medium headline, the gauge's title is the volume sentence, and the button's aria-label is unchanged. Then `npm run test:dj`, `test:viewer`, `test:access`, `test:volume`, `npx tsc --noEmit`, `npm run build` with the flag unset and with `VITE_VOLUME_PAGE=true`.

## 5. Docs and report
Add a line to the Heatmap II section of `docs/volume/LOCAL_RUN.md` on checking the tooltips (send one High and one Medium article for the same ticker with different `--headline` and `--importance 2` / `--importance 5`). Final report: commits, test and build results, and anything you changed from this spec and why.
