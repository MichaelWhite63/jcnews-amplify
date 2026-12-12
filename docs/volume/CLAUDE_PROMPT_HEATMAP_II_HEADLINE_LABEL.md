# Claude prompt: Heatmap II sections show the headline instead of "High" / "Medium"

Michael: "The word High on a red tile is not necessary as a red tile is a High tile. Instead of the word High put the headline. Enable the headline to be displayed on a hover over as small tiles will not be able to display the full headline."

Builds on the headline tooltip change (CLAUDE_PROMPT_HEATMAP_II_HEADLINE_TOOLTIP.md), which already picks the newest High and newest Medium story per section and shows it on hover.

---

## 1. Context
Repo /Users/michaelwhite/Documents/jcnews/Amplify, branch `feature/heatmap-ii` (latest head). Read `src/WatchlistHeatmap.tsx`, the Heatmap II wrapper and its tooltip/headline-picking code, and the heatmap CSS.

## 2. Hard rules
Stay on `feature/heatmap-ii`; commit locally only. No push, merge or force. No ampx, amplify or aws commands. Never run `tests/publish-article.mjs`. Never stage or commit `amplify_outputs.json`. No edits under ~/Documents/newsTrades. **Watchlist Heatmap I and the flag-off build stay byte-identical** (fixture and main-CSS check must pass); do it through an optional prop that only Heatmap II passes.

## 3. What to build (Heatmap II only)
1. In each red High section and amber Medium section, keep the count number and replace the word "High" / "Medium" under it with the newest headline for that section (the same story the tooltip uses).
2. Fit the headline to the section: centred, white, word-wrapped, clamped with an ellipsis to as many lines as fit (CSS line-clamp), with side padding that clears the volume gauge and its labels. Font about the size of today's "High" label, a little larger on big sections is fine.
3. Small sections: if fewer than about 2 lines fit, or the section is under ~80 px wide, show only the count (no headline, no "High" word). Very small sections that today show nothing keep showing nothing.
4. The full headline, time and source stay on hover for every section, including ones where the label is truncated or hidden (already done by the tooltip change; keep it).
5. Colour already tells the level, so do not add "High"/"Medium" anywhere else in the box. The legend above the map already explains red and amber. Keep the full count sentence in the button's `aria-label` for screen readers.
6. Render headline text as plain text only. Don't change box sizes, order, colours or glow.
7. Volume-only tiles are unchanged.

## 4. Tests
Render tests: a large High section shows the count and headline and no "High" word; a Medium section shows its own headline; a small section shows only the count; the title still has the full headline; aria-label unchanged. Then `npm run test:dj`, `test:viewer`, `test:access`, `test:volume`, `npx tsc --noEmit`, `npm run build` with the flag unset and with `VITE_VOLUME_PAGE=true`.

## 5. Report
Commits, test and build results, the size cut-offs you chose, and anything you changed from this spec and why.
