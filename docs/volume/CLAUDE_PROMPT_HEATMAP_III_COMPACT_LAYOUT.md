# Claude prompt: Heatmap III compact layout (no List row, no ALERTS row, bottom news ticker)

## Goal
Michael, Dec 17: "The Heatmap III page can be improved by using the space more efficiently.
- The 'List' is not necessary as everyone watches their own watchlist that comes Apollo.
- The 'ALERTS' row is not necessary as all alerts are muted.
- The 'Needs attention' box should be a scrolling 'ticker' at the the bottom of the page that always displays the most recent five or six High/Medium news items."

Make three changes to **Watchlist Heatmap III only**:
1. Remove the **List** row and all list UI.
2. Remove the **ALERTS** row and the alert behaviour behind it.
3. Replace the top **Needs attention** box with a compact, single-line **scrolling news ticker at the bottom of the page** that shows the **6 most recent High/Medium news items**, newest first.

The space freed at the top goes to the map and the side panel. Heatmap III is already live in production behind the build flag, so keep everything else on the page working exactly as it does now.

## Where
All under \`src/volume/heatmap3/\` unless noted:
- \`WatchlistHeatmapIII.tsx\`: page layout. \`ListsBar\` at :244-245, the ALERTS bar at :246-253, \`NeedsAttention\` at :254-255, legend at :256-263, map + side column at :265-318 (\`belowRef\` at :319), quiet line and the polite live region at :329-332. List state (\`useLists\`, \`lists\`, \`sel3\`, \`listFilter\`, \`grouped\`, \`sections\`) at about :88-138 and :228-238. Alert state and effects at :119-129, :157, :164-213. Selection / NEW markers at :150-162. Side-panel \`ListMembership\` at :296 and :307, and the hint "Click a box or a Needs attention name…" at :313.
- \`ListsBar.tsx\` (\`ListsBar\`, \`ListMembership\`), \`lists.ts\`: list UI and model.
- \`NeedsAttention.tsx\`: the strip with HALF-LIFE, "Apply order (n)" and "How is this ranked?". \`urgency.ts\`: the ranking score, \`HALF_LIVES\`, \`STRIP_SIZE\`, \`FORMULA\`.
- \`alerts.ts\`: \`detectEvents\` (also feeds the live region), \`takeAnnouncement\`, \`fireAlerts\`, \`flashing\`, \`FLASH_MS\`, \`ALERT_SPIKE_WINDOW_MS\`.
- \`Hm3Map.tsx\`: \`flashing\` prop, the alert ring class \`hm3-flash\`, the height calculation at :61-76 (\`window.innerHeight - top - 24 - below\`, using the \`below\` ref), the "Apply layout (n)" button and the "New tiles:" strip inside the map (:108-122).
- \`heatmap3.css\`: \`.hm3-bar\`, \`.hm3-lists\`, \`.hm3-strip*\`, \`.hm3-chip*\`, \`.hm3-inlists\`, the alert ring (\`.hm3-flash\`, \`hm3-pulse\`), \`.hm3-tag.hm3-alert\`, the reduced-motion block (:125-128).
- \`palette.ts\`: \`HM3\` includes \`alertTag\` and \`ring.alert\`.
- \`src/volume/titleOwner.ts\`: \`setAlertPrefix\` ("⚑n" in the tab title), used only by Heatmap III.
- \`lastSeen.ts\`: NEW markers (keep).
- Tests: \`src/volume/__tests__/heatmapIII.test.tsx\`, \`heatmap3Models.test.ts\`, \`heatmap3Title.test.ts\`, \`heatmap3Palette.test.ts\`, and any Heatmap III checks in \`preMarketTicks.test.tsx\` / \`priorBanner.test.tsx\`.
- Design doc: \`docs/volume/HEATMAP_III_DESIGN.md\` (sections 2, 3, 5, 6, 8 mention the list bar, alert bar, Needs attention, lists, alerts and alert colours).

## 1. Remove the List row
- Remove \`List: All watchlist ▾\`, \`Group by list\`, \`Edit lists\` and the list editor panel. Remove the "Lists:" checkboxes (\`ListMembership\`) from the side panel.
- The map always shows the **whole Apollo watchlist, ungrouped, as one map**. Drop the list filter and the grouped sections. Drop any list name from empty-state text and aria labels (e.g. just "Watchlist news heatmap III").
- Delete \`ListsBar.tsx\`. Delete \`lists.ts\` too if nothing left imports it (check \`src/\` and \`src/volume/__tests__/\` first; only Heatmap III uses it today). Remove \`useLists\`, the \`heatmap3.group\` saved setting and the \`heatmap3.lists\` reads. Leave any existing \`heatmap3.lists\` / \`heatmap3.group\` values already in browsers' localStorage alone (just ignore them).
- A user who had picked a list earlier must not stay filtered: with the list code gone, everyone sees the full watchlist.

## 2. Remove the ALERTS row
- Remove \`ALERTS Off / On\`, \`Mute alerts\`, the "Visual only: outline, Needs attention entry, tab-title count. No sound." text and \`Mark all seen\`.
- Remove the alert behaviour that row controlled: \`fireAlerts\` firing, the active-alert list, the pulsing alert ring on tiles (\`hm3-flash\`), alert entries, the \`heatmap3.alerts\` saved setting and the tab-title alert count (\`titleOwner.setAlertPrefix\`). Remove the now-unused \`setAlertPrefix\` support from \`titleOwner.ts\` and its test, as long as the \`(n)\` volume prefix and the handoff flash behave exactly as before.
- **Keep the screen-reader live region** (\`<p class="hm3-sr" aria-live="polite">\`) and the event detection it needs (\`detectEvents\`, the announcement queue, \`takeAnnouncement\`). It is invisible and announces new High stories / 2.0x crossings. If \`alerts.ts\` ends up holding only that, you may rename it (e.g. \`events.ts\`) and delete the alert-only functions.
- **Keep the NEW markers.** They are "stories since you last opened the box" from \`lastSeen.ts\`, not alerts. Opening a tile still marks it seen, so its NEW badge still clears when clicked. There is no longer a "Mark all seen" button; that is intended.
- Remove alert-only CSS and palette entries (\`.hm3-flash\`, \`hm3-pulse\`, \`.hm3-tag.hm3-alert\`, \`alertTag\`, \`ring.alert\`) if nothing uses them, and update the palette test accordingly. Keep the existing "no sound" test.

## 3. Replace "Needs attention" with a bottom news ticker
### Remove
- Remove the top "Needs attention" section and its header: HALF-LIFE (30 / 60 / 90 / 120 min), "Apply order (n)", "How is this ranked?" and the urgency score / recency / vol-since parts shown on its chips. Delete \`NeedsAttention.tsx\`. Delete \`urgency.ts\` (and its model tests) if nothing else imports it; otherwise leave it unused-free.
- The held **map** layout ("Apply layout (n)" and the "New tiles:" strip inside the map) is separate and **stays**.

### What the ticker shows
- **The 6 most recent High/Medium news items** on the Apollo watchlist, **newest first** by story time (\`shownMs(g.latest)\`, the same time the tiles use). Ties: High before Medium, then ticker A–Z.
- An "item" is a **story** (a story group as counted on the tiles, \`c.stories\`), not a ticker: if one ticker has two recent High/Medium stories, both may appear. Use the story's own level and headline (\`storiesOf(c, headlineTip)\` gives \`{ level, ms, headline }\`). Low stories never appear.
- **Respect the selected WINDOW** (30 min / 1 hour / Session) like the map does, so the ticker and the map agree. Within that window it always shows the most recent 6 (fewer only if fewer exist).
- Before the open, the feed holds the earlier session's stories; show them the same way, as the map does.

### Each item (compact, one line)
\`[High|Medium badge] TICKER headline… 12m\`
- The High / Medium badge uses the existing \`.hm3-tag hm3-high\` / \`hm3-mid\` (Heatmap II's red / amber).
- Ticker in bold (\`displayTicker\`).
- Headline truncated with an ellipsis at a fixed max width (about 28–36 characters), full headline in the \`title\` tooltip.
- Age with the existing \`fmtAge\` (\`<1m\`, \`12m\`, \`1h 05m\`), bold when under 15 min like the tiles (\`FRESH_MS\`).
- Optional: the NEW badge if that ticker has unseen stories, if it fits cleanly. **No** price, % change or volume on ticker items (keeps the line short and avoids red/green on small text).
- Items are separated by a clear divider (e.g. "•" or a gap).

### Placement and layout
- Top to bottom after the change: pre-market / prior-session banner (unchanged) → legend (unchanged) → map + right-hand side column (WINDOW box, detail panel, curve) → the existing block under the map (volume-gauge legend / status line, "Volume, no news" tiles) → the quiet line → **the news ticker, last**.
- The ticker is one line tall (about 28–32 px plus a small top margin), full width of the page, with a small "Latest news" label fixed at its left edge (outside the scrolling area).
- The map already sizes itself to the window height minus the content below it (\`below\`). Make sure the ticker's height is counted in that measurement (e.g. move the ticker inside the \`belowRef\` wrapper, or observe it too), so the ticker stays visible at the bottom without scrolling the page, and the map + side panel take all the freed height. Check at 1280×800 and on a shorter window.

### Scrolling behaviour
- If the items overflow the available width, scroll them **horizontally, right to left, slowly and smoothly** (about 40 px/s) as a seamless loop: render the list twice and animate \`translateX\` from 0 to −50%. If they fit without overflowing, show them **static**, left-aligned after the label, with no animation and no duplicate.
- Measure overflow after render and on resize (ResizeObserver), and re-check when the item list changes.
- **Pause** while the pointer is over the ticker, and while any item in it has keyboard focus.
- \`prefers-reduced-motion: reduce\`: no animation; show the items static in a horizontally scrollable line (native overflow-x scroll) so every item is still reachable.
- The duplicated copy for the loop must be hidden from screen readers and from the tab order (\`aria-hidden="true"\`, \`tabindex="-1"\` on its buttons).
- Do not re-announce ticker changes through the live region.

### Interaction
- Each item is a \`<button>\`. Clicking it (or Enter/Space) selects that ticker exactly like clicking its tile: the side panel opens with its stories and curve, and the tile's NEW badge clears. If the ticker is only in the "New tiles" strip or has no High/Medium story in the window any more, behave as a tile click on that name would.
- The item for the currently selected ticker shows the selected state (\`aria-pressed="true"\`).
- Accessible name per item, e.g. "High, PLD, <headline>, 12m ago". The ticker container is a \`section\`/\`role="region"\` labelled "Latest High and Medium news".

### Empty state
- If there are no High/Medium items in the window, keep the ticker's one-line bar with the "Latest news" label and a quiet "No High or Medium news <in the last 30 min / in the last hour / this session>." so the layout does not jump when the first story arrives.

### Themes
- Use the page's existing tokens (\`--bg-card\`, \`--border\`, \`--text-primary\`) and the existing tag classes, in both dark and light themes. Text at least 4.5:1. Every ticker rule scoped under \`.hm3\` / \`hm3-*\` like the rest of heatmap3.css, so Heatmap I / II never match it.

## Keep unchanged
- The banner (pre-market / prior session), legend, WINDOW (30 min / 1 hour / Session), map tiles with Heatmap II's red / amber colours, pre-market prices and change, NEW markers, the held layout with "Apply layout" and the "New tiles" strip, the side panel and curve, the volume-gauge legend / status line, "Volume, no news" tiles, the quiet line, and the empty-feed state.
- Update the side-panel hint text: "Click a box or a news ticker item to list its High and Medium stories here. Opening a box marks its stories seen."
- Update \`docs/volume/HEATMAP_III_DESIGN.md\`: the screen order, lists removed, alerts removed (live region kept, NEW kept), and the bottom news ticker (6 most recent High/Medium stories, newest first, within the selected window). Note "Michael, Dec 17".

## Tests
- Update the Heatmap III render tests that expect \`List:\`, \`Alerts\`, \`Mark all seen\`, the "Needs attention" strip, its ranking, and the Lists / Group by list behaviour. Remove model tests for deleted list / alert / urgency code.
- Add tests:
  - No List row, no ALERTS row, no "Needs attention", no HALF-LIFE / Apply order / How is this ranked on Heatmap III.
  - The ticker renders at the bottom, after the map and the quiet line.
  - Ticker selection: the 6 newest High/Medium stories, newest first, Low excluded, window respected, ties ordered High then A–Z (test the pure helper).
  - Clicking a ticker item selects that ticker (side panel shows it).
  - Empty state text when there are no High/Medium items.
  - Reduced-motion CSS turns the ticker animation off.
- All tests and both builds must pass.

## Rules (standard)
- Stay on \`feature/heatmap-ii\` and commit locally only. No push, merge, force-push or rebase.
- No \`ampx\`, \`amplify\` or \`aws\` commands.
- Never run \`tests/publish-article.mjs\`.
- Never stage or modify \`amplify_outputs.json\`. Stage only the files you changed (not the untracked docs/volume prompt files, the plist example or DETECTOR_PUBLISHER_INTERFACE.md, and not the modified docs/volume/DETECTOR_PUBLISHER_INTERFACE.md or watchlist-feed-sqs.plist.example).
- No edits under \`~/Documents/newsTrades\` or \`~/dowjones-runtime\`.
- Never print secrets or the customer email.
- Do not touch any other pages (Heatmap I, Heatmap II, Volume page, Watchlist, Timeline, etc.). Shared helpers used by the Volume page (\`newsVolume.ts\`, \`preMarket.ts\`) must keep their current behaviour.
- Update/add unit tests for the new bottom ticker and the removed controls; all tests and both builds (\`npm run build\` and \`VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true npm run build\`) must pass.

## Report
End with a concise report: commit hash, files changed (and deleted), test counts and both build results, and notable decisions (story vs ticker items, window handling, overflow/scroll behaviour, what was kept of the live region and NEW markers, files removed).
