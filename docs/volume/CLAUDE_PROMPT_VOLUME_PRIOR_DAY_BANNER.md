# Claude prompt: make the Volume page's "prior day" banner impossible to miss

## Goal
Before the open (and when there is no volume for today), the Volume page shows the **previous session's** ratios. The only warning is a small grey line:
"Market not open. Volume starts after 09:45 ET. Showing closing ratios from 2026-12-15, dimmed."
It is the same muted style as every other banner (`.vol-banner`, src/volume/volume.css:52), so traders miss it and read yesterday's 2389x as today's.
Make it **bold, bright and instantly visible**. Michael, Dec 16: "needs to be much bolder and brighter so that a person sees it instantly."

## Where
- `src/volume/VolumePage.tsx` `Banner()` (about lines 53-61): the `premarket` and `offline` cases.
- `src/volume/volume.css`: `.vol-banner` (:52) and `.vol-banner--stale` (:53-54).
- The rows dim with `vol--dim` (VolumePage.tsx:179, :227) when the phase is premarket, offline or stale.

## Changes
1. **New modifier `vol-banner--prior`** for the `premarket` case *when prior-session data is shown* (`st && st.session !== 'pre'`) and for the `offline` case when `st` exists:
   - Solid, saturated fill in both themes: amber/orange (e.g. bg `#f59e0b`, text `#111`, weight 700). Pick values that pass WCAG AA (4.5:1) and record the ratios in the report.
   - Larger text (about 1.05–1.15rem title line), full width, thicker left accent or border, a warning icon (inline SVG or ⚠ glyph with `aria-hidden`), `role="status"`.
   - Two lines. Line 1, big: **"PRIOR SESSION — <Tue Dec 15> closing volume"**. Format the date from `st.sessionDate` as weekday plus month and day, in ET. Line 2, normal weight: "Market not open. Today's volume starts after 09:45 ET." (for `offline`, use "No volume data for today.").
   - Visually distinct from `--stale` (the amber outline). The prior banner is a solid fill.
   - Keep it static. No animation or flashing (desk rule: visual only, and nothing distracting).
   - Make it sticky at the top of the Volume page's scroll area so it stays visible while scrolling the 100 rows, if that is easy without layout breakage. If not, say so in the report.
2. **Same treatment for the "As of" line** under the Volume title. While prior-session data shows, the header "As of 16:29:50 ET (premarket)" is misleading. Change it to "As of <Tue Dec 15> 16:29:50 ET (prior session)" in the same amber accent colour.
3. **Check the dimming actually shows.** In Michael's screenshot at 7:13 AM premarket, the bars and ratios look full-brightness purple, not dimmed. Verify `vol--dim` is applied in this phase and that its CSS really fades bars, ratios and tags (e.g. opacity about 0.5 or desaturate). Fix it if it doesn't, and say what was wrong.
4. **Heatmap II / III and Watchlist**: if they show a premarket/prior-session note (e.g. the Heatmap III pre-market banner or "Volume: market closed, final ratios"), apply the same `--prior` styling for consistency. Do **not** change the Watchlist Vol badges' hide-vs-dim behaviour; that waits on the customer.
5. The 'pre' session case (NPT's pre-market ticks, live from Thu Dec 17) is not prior-day data and must **not** get the prior banner. Keep the existing text for `st.session === 'pre'`.
6. Tests: add or extend unit tests for `Banner` covering premarket+prior, premarket+pre, offline+state, offline-no-state, and the date formatting (an ET weekday, including a Monday showing Friday's session).

## Rules (standard)
- Stay on `feature/heatmap-ii`, commit locally only. No push, merge, force-push or rebase.
- No `ampx`, `amplify` or `aws` commands. Never run `tests/publish-article.mjs`.
- Never stage `amplify_outputs.json`. Stage only the files you changed (not the untracked docs/volume prompt files, not the plist example, not DETECTOR_PUBLISHER_INTERFACE.md).
- No edits under `~/Documents/newsTrades` or `~/dowjones-runtime`.
- Never print secrets or the customer's email.
- All tests and both builds (`npm run build`, plus the flag-on build `VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true npm run build`) must pass.

## Report
Commit hash(es), files changed, before/after banner text, colours with contrast ratios (dark and light themes), whether sticky worked, what was wrong with dimming (if anything), test counts, build results.
