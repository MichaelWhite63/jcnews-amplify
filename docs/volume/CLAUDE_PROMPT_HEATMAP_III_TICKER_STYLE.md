# Heatmap III: Larger, Coloured Bottom News Ticker (No High/Medium Pill)

Change the Watchlist Heatmap III bottom news ticker (`src/volume/heatmap3/NewsTicker.tsx`, `src/volume/heatmap3/tickerNews.ts`, `src/volume/heatmap3/heatmap3.css`) so each item shows more of the headline in larger, colour-coded text instead of spending space on a `High` or `Medium` pill.

## Scope

Only touch Watchlist Heatmap III ticker files, their tests, and `docs/volume/HEATMAP_III_DESIGN.md`. Do not touch any other page (Heatmap I, Heatmap II, Volume page, Watchlist, etc.) or change how the ticker selects, orders, or slides in stories.

## Required changes

1. **Remove the `High` / `Medium` text pill from ticker items (`NewsTicker.tsx`).**
   - Remove the `<span className="hm3-tag ...">{it.level}</span>` element from each `.hm3-ticker-item`.
   - Keep `it.level` in the button's `aria-label` so screen readers still announce importance.
   - Add a level class to the button (e.g., `hm3-ticker-high` for `High`, `hm3-ticker-mid` for `Medium`).

2. **Colour ticker item text red (High) or yellow/amber (Medium) (`heatmap3.css`).**
   - Colour the ticker item text (ticker symbol, headline, and age) by importance:
     - **Dark theme:** High `#f87171` (red), Medium `#fbbf24` (yellow/amber) on `--bg-card`.
     - **Light theme:** High `#dc2626` (red), Medium `#b45309` (deep amber/yellow, readable on light `--bg-card` with ≥ 4.5:1 contrast).
   - Check how light vs dark theme selectors work in `heatmap3.css` (and `palette.ts` if colours are mirrored/tested there) and follow the same pattern.
   - Keep the `"Latest news"` label in `--text-primary` and keep `.hm3-new` with its existing readable badge styling.
   - Keep the bullet separator (`•`) subtle/neutral (e.g., `--text-muted` or `--text-primary`).

3. **Increase the ticker font size and bar height (`heatmap3.css`).**
   - Increase `.hm3-ticker` `font-size` from `0.75rem` to `0.9rem` (about 14.4 px).
   - Increase `.hm3-ticker` `height` from `30px` to `36px` so the larger text and `NEW` tag sit cleanly with comfortable vertical padding. (Because the map measures the block below it, the map height adjusts automatically.)

4. **Show more of each headline (`tickerNews.ts`).**
   - Increase `TICKER_HEADLINE_MAX` from `32` to `48` so the space freed by removing the `High` / `Medium` pill displays more of each headline (full headline remains in the `title` tooltip).

5. **Tests and design doc.**
   - Update unit tests (`src/volume/__tests__/heatmapIII.test.tsx`, `src/volume/__tests__/heatmap3Models.test.ts`, and any palette/ticker tests) to verify:
     - No `High` / `Medium` pill text is rendered inside ticker items, while `aria-label` still carries the level.
     - High items get the red class (`hm3-ticker-high`) and Medium items get the yellow/amber class (`hm3-ticker-mid`).
     - `clipHeadline` uses the new `TICKER_HEADLINE_MAX` (`48`).
   - Update `docs/volume/HEATMAP_III_DESIGN.md` briefly to reflect the updated ticker styling ("Michael, Dec 17").

## Guardrails

- Stay on `feature/heatmap-ii` and **commit locally only**. No `git push`, `merge`, `force-push`, or `rebase`.
- Stage only the files you changed for this task. Do not stage untracked prompt docs, `docs/volume/DETECTOR_PUBLISHER_INTERFACE.md`, `docs/volume/watchlist-feed-sqs.plist.example`, or `amplify_outputs.json`.
- No `ampx`, `amplify`, or `aws` commands.
- Never run `tests/publish-article.mjs`.
- No edits under `~/Documents/newsTrades` or `~/dowjones-runtime`.
- Never print secrets or the customer email.

## Verification & Report

Run:
- `npm run test:volume`
- `npm run test:dj`
- `npm run test:viewer`
- `npm run build`
- `VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true npm run build`

All tests and both builds must pass. End with a concise report: commit hash, files changed, test/build results, and any notable decisions.
