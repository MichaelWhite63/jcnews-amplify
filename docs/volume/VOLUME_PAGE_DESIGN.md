# Volume page and abnormal-volume signals: design and recommendation

Status: **DRAFT for Michael's review. Nothing here is built, committed or deployed.**
Written 2026-12-11, revised the same day with Michael's answers (section 8 lists them).
Read-only review of `main` (7caeb4a, then e324bce and f0229cf).
Labels used throughout: **[exists]** = verified in code, **[proposed]** = new in this doc.

---

## 0. Summary

* The UI gets live data only from **AppSync** (`onNewArticle`, `onTickerOfInterest`). It never talks to the
  Apollo subscriptionServer. So volume data must reach the UI through an **AppSync mutation + subscription**
  plus a **snapshot query** (the UI has no history on page load; its watchlist feed is session-only).
* The detector will send cumulative-volume events (`cross` / `update` / `clear`) from the Mac. The page also
  needs a steady "tick" for every watchlist symbol, because `update` is sent only on 0.5x steps or every 15 min.
* Build the page the way Claude built the Timeline and Heatmap: plain React + SVG/CSS, pure helper functions
  with `node:test` tests, the `viz-*` CSS, the `Segmented` control, `nowMs` re-render clock.
* Do not use red/amber for volume: they already mean news importance High/Medium. Use a cyan to magenta ramp.
* Thresholds (Michael's decision): **watchlist stocks 1.2x, every other stock 2.0x**, everywhere (page
  highlight, tab-title count, nav count). About 48% of ~2,800 names cross 1.2x on a normal day and ~18% cross
  2.0x, so lists are capped, ranked and counted carefully (section 2.9).
* The **5-minute spike alerts (`spike5m`) are shown on the page** as markers and a spike feed (section 2.10).
* No per-user access gating (Michael's decision): volume reads use the existing session auth, and the page sits
  behind the build-time flag `VITE_VOLUME_PAGE`, default off (section 4.2).
* The **market-wide top 100** view is in v1. Alerts show in the **tab title** (section 3.4).
* Everything is built and tested **locally on the Mac first**, then a sandbox, then production (section 6).
* Store: **DynamoDB** (section 4.3).

---

## 1. What Claude Code built (review)

### 1.1 Where it is
| Item | Detail |
|---|---|
| Commit | `84c646f` 2026-12-09 "Watchlist: grouped stories, Timeline and Heatmap views" (Co-Authored-By Claude). Later touch-ups: `0541d9b`, `95689af` (timeline headline / now-line). Branch `main`, merged via PRs #10 and #11. No other local branch holds viz work. |
| Uncommitted on `main` | 4 files, +9/-11: `src/App.css` (`.right-column--narrow`, 220 px), `src/App.tsx` (applies it on the three watchlist views), `src/WatchlistTimeline.tsx` and `src/watchlistViz.css` (removes the "Last" column from the timeline). |
| Files | `src/WatchlistTimeline.tsx` (181 lines), `src/WatchlistHeatmap.tsx` (123), `src/watchlistViz.ts` (158, pure functions), `src/watchlistGroups.ts` (69, story grouping), `src/watchlistViz.css` (80), tests `src/__tests__/watchlistViz.test.ts` (80) and `watchlistGroups.test.ts` (56). |

### 1.2 Approach and charting
* **No chart library.** Timeline = CSS grid lanes with absolutely positioned `<button>` dots (left = percent
  of window). Heatmap = absolutely positioned boxes from a hand-written **squarified treemap**
  (`watchlistViz.ts:124-158`, measured with `useLayoutEffect` + `ResizeObserver`, `WatchlistHeatmap.tsx:17-33`).
  No chart library: `recharts` (used only by the old macro dashboards) was removed with them on 2026-12-22.
* Pure data logic is separate from React and unit tested: `levelOf` (12-16), `buildLanes` (44-69),
  `timeTicks` (72-80), `heatmapCounts` (98-116), `squarify` (124-158).

### 1.3 Data sources and queries
* Both views take the same prop set (`WatchlistVizProps`, `WatchlistTimeline.tsx:33-40`): `feed`, `nowMs`,
  `watching`, `displayTicker`, `renderStory`. **They run no queries.**
* `feed` = `interestFeed` in `App.tsx:133`. It is filled **only** by the live `onNewArticle` subscription
  (`App.tsx:240-330`, `setInterestFeed` at ~260) for tickers in `interestTickers`. It starts empty on every
  tab open, so the views say "No activity yet this session" after a reload (`EmptyFeed`, line 60-67).
* `watching` = `interestTickers` (`App.tsx:124-132`): localStorage `interestTickers` (24 h window) merged with
  Valkey via `getTickersOfInterest` (`App.tsx:~364-384`). See section 5 for where the watchlist really lives.

### 1.4 Routing and navigation
* No router. `activeView` is a string-union `useState` (`App.tsx:123`); the views are an if/else chain in the
  JSX (`App.tsx:775-791`); navigation is a list of buttons (`App.tsx:~1306-1320`) that toggle `activeView`
  back to `'db'`. `viewTitle` (line ~641) holds titles. One more view means touching ~6 places in a 1,300-line file.
* The 15 s `nowMs` tick (`App.tsx:143-147`, `NEW_ARTICLE_TICK_MS`) drives the "new" glow/pulse (`isNewArticle`, 2 min).

### 1.5 Styling, colors, accessibility
* One shared stylesheet `watchlistViz.css`, `viz-` prefix, uses the app tokens (`--bg-card`, `--border`,
  `--accent`, `--radius-md`, ...; light theme overrides exist in `index.css`).
* Colors are **hard-coded hex** matching the importance badges: High `#f87171` / `#dc2626`, Medium `#fbbf24` /
  `#f59e0b`, Low `var(--accent-hover)`. Importance is also encoded by **dot size** (14/11/8 px) and by text
  (counts and labels in heatmap boxes), so it is not color-only. Dots are real `<button>`s with `aria-label`;
  `Segmented` uses `role="group"` + `aria-pressed`; heatmap has `role="group"` + label.
* Window choice persists per view in localStorage (`useSavedWindow`, `WatchlistTimeline.tsx:46-58`).

### 1.6 Live-update hooks and flags
* Live data arrives only via the one `onNewArticle` subscription in `App.tsx`; the viz components are pure
  render of props. No view has its own subscription.
* **No feature flag** for the Timeline/Heatmap (they ship on in production). The only flag in the app is
  `VITE_SINGLE_TAB_HANDOFF` (build-time).

### 1.7 Quality notes
Good: pure/testable helpers, accessible controls, no new dependency, story-level grouping, thoughtful empty states.
Issues to know about:
1. The feed is session-only (no snapshot query), so every reload starts blank. Volume must not copy this.
2. `activeView` union and the nav/title/narrow-column checks are repeated by hand (lines 123, 578, 641, 1154,
   1306): easy to miss one. Add a small `VIEWS` table before adding a fourth view.
3. Hard-coded hex colors, not tokens; and **red/amber already mean news importance**.
4. Only pure functions have tests; no component tests. `useLayoutEffect` dependency in the heatmap is
   `[feed.length > 0]` (works, but fragile).
5. The `onNewArticle` handler logs every raw payload with `console.log(JSON.stringify(raw))` (`App.tsx:~251`);
   do not copy that for a feed that may carry thousands of events.
6. `84c646f` committed `amplify_outputs.json` (production config). It has since been removed from tracking
   by `f0229cf` "Stop tracking amplify_outputs.json (production config)" and added to `.gitignore`; it is
   still in older history.
7. The uncommitted edits noted earlier (narrow button column, timeline "Last" column) are now committed
   as PR #12 (`ff10539`, merge `e324bce`).

### 1.8 What the Volume page should reuse
`Segmented`, `useSavedWindow` (generalise to `useSavedSetting<T>`), `windowStartMs`, `fmtTimeET`, `EmptyFeed`
pattern, `timeTicks`, `squarify` (optional), `levelOf` pattern for `tierOf`, the `viz-*` CSS (toolbar, legend,
lanes box, side panel, empty/hint), `.ticker-chip`, `.importance-badge` shapes, `displayTicker`, `nowMs`,
`isNewArticle`-style glow for "just crossed", the `renderInterestStory` accordion for linked news, and the
`node:test` setup (`npm run test:dj` globs `src/__tests__/*.test.ts`).

---

## 2. Volume page design **[proposed]**

### 2.1 Definitions
* `cumRatio = cumVol / baseCumVol` at the same minute of the day (detector's definition). Baseline: median or
  trimmed mean of the last 20 sessions, half-days excluded. First 15 min after the open suppressed, minimum
  share volume applies.
* **Two thresholds, chosen by watchlist membership** (Michael's decision):
  | Stock | Flag ("abnormal") when | Stays flagged until (clear level) | Hysteresis gap |
  |---|---|---|---|
  | On the viewer's watchlist | `cumRatio >= 1.2` | `cumRatio < 1.1` | 0.1 (about 8% of 1.2) |
  | Not on the viewer's watchlist | `cumRatio >= 2.0` | `cumRatio < 1.8` | 0.2 (10% of 2.0) |
  The clear level scales with the threshold (about 90% of it): 1.1 for 1.2, 1.8 for 2.0. It stops rows and
  counts flickering when a ratio hovers around the line. The detector already clears at 1.1 for 1.2.
* These thresholds apply **everywhere**: page highlight, tab-title count, nav count, chips. There is no separate
  "attention level".
* **Which watchlist? (decided)** The **viewer's own UI watchlist**: localStorage `interestTickers` (24 h window)
  plus the server list from `getTickersOfInterest` (`App.tsx:124-132`, `~364-384`). The **UI** decides
  membership and applies the threshold; the detector does not. The detector's boolean `onWatchlist` (union of
  all users' daily lists) is informational only: it tells the detector which symbols get the once-a-minute
  tick, and is not used for the 1.2x / 2.0x choice.
* **Membership can change during the day** (the viewer opens a ticker in TraFix). When a ticker joins the
  viewer's watchlist, its threshold drops from 2.0 to 1.2, so a stock at 1.5x becomes flagged at once; the
  reverse removes the flag if it is below 2.0.
* **Quiet watchlist names (decided):** watchlist names with no data yet, or no tick, are still listed, greyed,
  with "no volume data" instead of a ratio.
* Optional user control: a "Stricter" toggle that shows watchlist names at 1.5x or 2.0x, for exploration only;
  it never changes the counts. Detector emission floor: non-watchlist names are emitted from 1.2 (agreed), so
  the 2.0 rule can be applied in the UI; ticks exist only for watchlist names.

### 2.2 Layout (wireframe)
```
WATCHLIST VOLUME            as of 10:42:15 ET  (live)   Market tilt: median 1.08x   [Normal 1.0x | watchlist 1.2x | others 2.0x]
Scope [Watchlist|Market]  Show [All|Flagged]  Spikes [On|Off]  News [Any|With news|No news]  Sort [Ratio|Crossed|$ Vol|% Chg|A-Z]
Legend: |1.0x normal  ¦threshold (1.2x watchlist / 2.0x others)  ▲ 1.2-2x  ▲▲ 2-5x  ▲▲▲ >=5x  ◆ 5-min spike   (quiet = grey)    [Apply sort]
+------------------------------------------------------------------+----------------------------------------+
| Ticker  Ratio  0x    1x  1.2x       3x          6x   Crossed News | NVDA US     3.4x ▲▲   $142.10  +2.1%   |
|--------------------------------------------------------------------| Cumulative volume vs normal (today)    |
| MEI     6.8x▲▲▲ |████████|████¦████████████████████| 09:46 ● News  |  vol ┤        ____..--  today           |
| NVDA    3.4x▲▲ ◆|████████|████¦████████          |  10:05 ● News  |      │   ..--''  _.--''  normal (20d)    |
| COTY    2.2x▲▲  |████████|████¦████▌             |  09:58  no news|      └─09:45──11:00──12:30──14:00──16:00 |
| AAPL    1.3x▲   |████████|████¦▌                 |  10:31 ○ no    | Crossed 1.2x at 10:05 ET, 2x at 10:21  |
| DELL    1.0x    |███████▌|    ¦                  |   --           | News in prior 120 min (10:02 ET):      |
| IBM     0.7x    |█████   |    ¦                  |   --           |  [High] Nvidia target raised ... ▸     |
| ...  (grey rows = below their threshold, collapsed under "Quiet (n)")          | [Open news for NVDA US]               |
+------------------------------------------------------------------+----------------------------------------+
| Ratio by time of day (heatmap)   09:45 10:00 10:15 10:30 10:45 11:00 ...   cell color = ratio at that time  |
| MEI   ░░░▒▒▓▓██████                                                                                         |
| NVDA  ░░░░░░▒▒▓▓▓▓▓▓                                                                                        |
+--------------------------------------------------------------------------------------------------------------+
```
* Left column: ranked list (main visual). Right column: detail for the selected row (reuses `.viz-side` and
  `renderInterestStory`). Bottom: time-bucket heatmap (collapsible, top 25 rows).
* Two scopes: **Watchlist** (default; every watchlist symbol, flagged = ratio >= 1.2, flagged first, quiet ones
  listed below) and **Market** (top 100 by ratio among ~2,800; non-watchlist names are flagged at >= 2.0;
  watchlist names marked and flagged at >= 1.2). **Both are in v1** (Michael's decision).

### 2.3 Visualizations
1. **Ranked bullet bars** (main). One row per symbol. Bar length = ratio on a square-root scale (0 to 6x, clipped
   with a "6x+" cap mark) so 1.2x and 5x are both readable. Fixed vertical marks at **1.0x (normal)** and at
   **the threshold that applies to that row** (1.2x for watchlist, 2.0x for others). Bar color = tier. The number and ▲ count are always printed, so color is never the only cue.
2. **Cumulative volume vs normal sparkline** (per row on hover/select, large in the detail pane). Two SVG
   polylines on a fixed 09:30-16:00 x-axis: today's cumulative volume and the baseline curve; area between is
   shaded where today is above normal. 5-minute points (78 max). Hand-written SVG, no chart lib.
3. **Ratio-by-time heatmap.** Rows = tickers, columns = 15-minute buckets from 09:30, cell = standalone slice
   ratio on the same tier ramp. The 09:30-09:45 cell colors from the first 09:35+ point and updates through 09:45.
   Shows when the surge began and whether it is still building.
4. Optional later: treemap of abnormal names sized by dollar volume (reuses `squarify`).

### 2.4 Sorting and filtering
Sort: ratio (default), crossed time (newest first), dollar volume (`price x cumVol`), % change, A-Z, news-first.
Filters (all `Segmented`, saved per user in localStorage): Show (All / Flagged, using each row's own threshold), Spikes (On / Off), News
(Any / With news / No news), Scope. Search box for ticker. Defaults hide rows below a liquidity floor
(`cumVol` and `baseCumVol` minimums set by the detector; UI shows "thin" when `baseCumVol` is small, because a
ratio on tiny baselines is noise). Re-sorting is **paused while the user is hovering/selecting** and applied on
a 5 s timer or on click of "Apply sort" (rows must not jump under the cursor).

### 2.5 States
| State | Behavior |
|---|---|
| Loading | skeleton rows; snapshot query + subscription started together |
| No watchlist yet | "Waiting for ticker-of-interest events..." (same wording as `EmptyFeed`) |
| Pre-market / before 09:30 ET | "Market not open. Volume starts after 09:35 ET." Show yesterday's closing ratios dimmed with the date |
| 09:30-09:35 ET | "Warming up: the first 5 minutes are not scored." Today's first real ratio (from 09:35) ends the prior-session banner. If the detector still sends first ratios at 09:45, 09:30-09:44 null-ratio ticks stay pre-open. |
| Open and healthy | live, header shows "as of HH:MM:SS" from the batch `status.asOf` |
| Stale | no batch for >90 s in market hours (detector polls every 15 s): amber banner "Volume feed delayed, last update 10:41:02", rows dimmed, per-row age shown |
| Closed / weekend / holiday | static "Closed. Final ratios as of 16:00 ET, 2026-12-10." No animation. Decide from the snapshot `sessionDate` and `status.session`, not from a hard-coded calendar |
| Detector offline all day | "No volume data for today" + last session's snapshot if present |
| No names flagged | Watchlist scope: "Nothing above 1.2x right now"; Market scope: "Nothing above 2.0x right now". The quiet list is still shown |

### 2.6 Live updates and throttling
* One `useVolumeFeed()` hook at **App level** (not inside the page), because badges elsewhere need it (section 3).
  It holds a `Map<ticker, VolumeState>` in a ref and a version counter.
* Events are buffered and flushed to React state at most **once per second**; list re-order at most every 5 s;
  a `cross`/`clear` for a watchlist symbol flushes immediately (it is rare and matters).
* Startup order: subscribe first (buffer), then call `getVolumeSnapshot`, apply snapshot, replay buffered events
  newer than `asOf`. On reconnect or when the tab becomes visible after >60 s hidden: refetch the snapshot.
* Subscribe with the same `authMode: 'lambda'` + `authOpts()` pattern as `App.tsx:240-330`.
* Scale: ~2,800 names, but the client keeps only: all watchlist names, plus the top 300 by ratio for the Market
  scope. Batch messages (one per 15 s poll) keep the AppSync message count low.

### 2.7 Accessibility and color
* Volume has its own hue family: **cyan to magenta**, not red/amber. Tiers: 1.2-2x light cyan `#67e8f9`;
  2-5x teal-blue `#06b6d4` (text `#04222b`); >=5x magenta `#e879f9`. Quiet = `var(--text-muted)`. Final hex
  must be checked for 4.5:1 text contrast in both themes and for color-blind separation (lightness steps differ).
* Not color-only: ratio number, ▲ count, tier name in `aria-label`, bar length, the 1.0x and T marks.
* Rows are buttons; arrow-key navigation between rows; a visually-hidden live region announces only
  **new crosses for watchlist names** (not every update). Respect `prefers-reduced-motion` (turn off glow/pulse).

### 2.8 Linking to news
* Each row shows a news badge from `newsPrior120m` with `newsAt` time; hover shows `newsHeadline`.
* Detail pane lists the ticker's High/Medium stories using the existing `interestFeed` + `renderInterestStory`;
  button "Open news for NVDA US" calls the same path as the Search button (`src/viewer/tickerSearch.ts`
  `applyTickerSearch`) and sets `activeView = 'db'`.
* Because `interestFeed` is empty after a reload, the detail pane falls back to the detector's headline and a
  `getTickerNews` fetch for the selected ticker (existing query, `limit` 10).
* Timeline and Heatmap rows get a "Vol 2.4x" chip, which opens the Volume page on that ticker.

### 2.9 Coping with ~1,300 flagged names (replay: 48% of ~2,800 at 1.2x, 32% at 1.5x, 18% at 2.0x)
At 1.2x, "flagged" is the normal state of roughly half the market, so 1.2x is used only for watchlist stocks;
every other stock is flagged at 2.0x (about 18%, ~500 names), which is still too many to list in full.
* **Market scope = top 100 by ratio** (v1). Rows at or above their threshold (2.0x for non-watchlist, 1.2x for
  watchlist names) are highlighted; rows below are shown dimmed so the ranking is still readable. Header:
  "Top 100 by ratio; N names at or above 2.0x" using `status.countAtOrAbove["2.0"]`. A "Show more" button adds
  the next 100 (max 300 kept client-side). Nothing is rendered for the rest; they are only counted.
* **Watchlist scope** shows every watchlist symbol (small list), flagged first, with a "Quiet (n)" group
  collapsed at the bottom.
* **Nav count and tab title count only watchlist names**, never market names (a market count would read
  "1,300" and mean nothing).
* **Chips elsewhere** (watchlist, timeline, heatmap) show the ratio for that ticker only; no global list.
* **Alerts** (tab title, nav count, glow) use the same rule as the highlight: watchlist names at >= 1.2x
  (clear below 1.1x). Market names are never counted in the nav or title.
* **Counts in the header** come from `status` (all thresholds), so the user sees the market picture without
  downloading it.
* **Payload size:** only tick/cross/update/clear events are sent, batched per 15 s poll. Worst case is
  ~1,300 `cross` events at 09:45 plus ticks for watchlist names. Batch events are compact (arrays), and the
  ingest keeps the latest state so the snapshot query returns at most: all watchlist names + top 300 market
  names, not 2,800.
* **Sorting** uses tier, then ratio; ties broken by dollar volume so tiny illiquid names do not crowd the top.
  Thin-name guard: `baseCumVol` below a floor is marked "thin" and ranked after normal names.

### 2.10 5-minute spike alerts (`spike5m`) on the page **[proposed]**
Michael: if the 5-minute spike alerts can be shown on the page, they should be.
A `spike5m` alert is a short burst: 5-minute volume >= 5x its time-of-day baseline and a 5-minute move (net of
SPY) >= 5x its baseline, at most one per ticker per 30 minutes (detector header). It is a **point event**,
unlike the cumulative flag, which is a **state** that lasts. The page shows both, kept visually distinct:

| | Cumulative flag (`cumVolume`) | 5-minute spike (`spike5m`) |
|---|---|---|
| Meaning | day-to-date volume vs normal by this time | burst in the last 5 minutes |
| Shape | horizontal bar in the row, tier color (cyan to magenta) | **diamond ◆** marker, outlined, in the app accent indigo `#818cf8`; filled diamond if `strict10 = Y` (5-min volume >= 10x) |
| Where | bar + ratio in the ranked row | (a) small ◆ after the ratio in the ranked row, with count if several today ("◆2"); (b) ◆ markers on the sparkline at the spike time; (c) a **Spike feed** panel |
| Duration on screen | while flagged (until cleared) | stays for the rest of the session as a marker; pulses for 2 min after arrival (same idea as `isNewArticle`) |
| Label | "Vol 3.4x" | "Spike 6.8x vol, +5.8% vs SPY, 10:12" |
| Threshold | 1.2x watchlist / 2.0x others (cumulative ratio) | the detector's own rule (5x on 5 minutes); no extra UI threshold |

* **Spike feed:** a collapsible panel under the ranked list (right side on wide screens), newest first, one line
  per spike: time ET, ticker, `vol_mult`, `ret5_excess_pct` with direction arrow, price, `strict10`, `opt_flag`,
  news badge. Filter: All / Watchlist / Market. Clicking a line selects that ticker in the ranked list and
  opens its detail pane. Keeps the last 200 spikes.
* **Ranked rows:** a stock with a spike today gets the ◆ even if its cumulative ratio is below its threshold;
  in that case the row is not "flagged" but shows the marker, so a burst is never hidden.
* **Sparkline:** ◆ at the spike minute on the cumulative curve; hover shows the spike details.
* **Scope:** spikes for watchlist names always appear; market spikes appear in the feed and on rows that are in
  the top 100. Market spikes do not change the tab-title or nav counts (those count watchlist cumulative flags).
* **Not color-only:** the diamond shape and the word "Spike" carry the meaning.
* **Data:** `spike5m` alerts travel in the same `VolumeAlert` batch (4.1). The snapshot returns today's spikes
  so the feed and markers survive a reload. Storage keeps each spike (key `sessionDate#ticker#time`), not only
  the latest state.

---

## 3. Recommendation: showing abnormal volume across the app **[proposed]**

### 3.1 Tiers and why
| Tier | cumRatio | Label | Why |
|---|---|---|---|
| 0 | < 1.2 | none | below the watchlist threshold |
| 1 Elevated | 1.2 to < 2.0 | "Vol 1.4x" | flagged only for **watchlist** stocks (Michael's 1.2x). About 48% of names cross it on a normal day, so for other stocks it is not flagged: light styling |
| 2 High | 2.0 to < 5.0 | "Vol 3.1x" | flagged for **every** stock (Michael's 2.0x for non-watchlist). About 18% of names cross it on a normal day |
| 3 Extreme | >= 5.0 | "Vol 6.8x" | exceptional; usually news, halt-resume or squeeze |

Rationale for the numbers:
* **Cumulative ratios are much steadier than the earlier 5-minute `vol_mult`**, so 2x and 5x cumulative are
  far rarer than 2x/5x on 5 minutes. Do not reuse the 5x/10x cut-offs of `strict10`.
* **Replay result (detector side):** on a normal day about **48% of ~2,800 names cross 1.2x, 32% cross 1.5x
  and 18% cross 2.0x**. So even 2.0x is common market-wide (~500 names). Michael keeps **1.2x** as the default
  threshold for watchlist stocks and set **2.0x for every other stock**. Consequences: lists are capped
  (top 100 in Market scope); the tier colors still show 1.2 / 2 / 5 bands, but whether a row is *flagged*
  depends on watchlist membership. Tier boundaries stay 1.2 / 2 / 5 because they match the detector's
  first-crossed fields.
* **Market tilt:** show the median ratio of the whole universe in the header (from `status.medianRatio`). When
  the median is above 1.1, also show `relative = ratio / median` and sort Market scope by it. Otherwise busy
  days (FOMC, index rebalance, quad witching) flag everything.
* **Quality guards:** require the detector's minimum cumulative shares; mark "thin" when `baseCumVol` is small;
  keep the first-15-minute suppression.

### 3.2 Where to show it
| Place | What |
|---|---|
| Watchlist table and ticker chips | small chip beside the ticker: `1.4x` in the tier color, hidden below the threshold that applies (1.2x for watchlist names; 2.0x for any other ticker shown). Tooltip: "Volume 1.4x normal since 10:05 ET" |
| Ticker header (search view) and Security panel (next to existing "Avg Daily Volume", `App.tsx:~1196`) | "Today vs normal: 2.4x, crossed at 10:05 ET" |
| Timeline lanes | a "Vol" column in the space freed by the removed "Last" column |
| Heatmap boxes | outline ring in the tier color + ratio in the label |
| Nav | "VOLUME" button with a count of **watchlist** names at or above **1.2x** (with the 1.1x clear level; never the market count); unread dot (reuse `unreadScreens`) on a new cross for a watchlist name |
| Tab title | see 3.4 |
| Timestamp | "crossed at HH:MM ET" comes from the detector's `firstCrossedAt12`, `firstCrossedAt2`, `firstCrossedAt5` (first time the ratio reached 1.2x, 2x, 5x today), so the UI can show "2x at 10:21" even when the user's T is 2.0 |

### 3.3 Combined news + volume signal
Use `newsPrior120m` (+ headline) and the app's News importance (High/Medium):
| Volume tier | News (prior 120 min) | Label | Meaning |
|---|---|---|---|
| flagged (>= 1.2 watchlist, >= 2.0 others) | High/Medium | **News + Vol** (solid badge, top of ranking) | volume confirms the story |
| flagged | none | **Unexplained vol** (outlined badge) | volume before/without news; the most interesting for the News Predicting Trades use |
| flagged | Low only | Vol (low news) | treat as unexplained |
| not flagged | High/Medium | existing news styling | no change |
| 5-min spike (`spike5m`) | any | spike marker plus the same news rule | a burst with no news is "Unexplained spike" |
Default combined rank score: `tier*2 + (news ? 1 : 0)`, then ratio, then recency. A single "Signals" filter
(All / News+Vol / Unexplained vol) on the Volume page and the Watchlist.

### 3.4 Tab-title alerts (Michael wants alerts in the tab title) **[proposed rule]**
* **Format:** keep the existing title (`document.title = \`JC News - ${ticker}\``, `App.tsx:333`) and add a
  prefix: **`(3) JC News - NVDA`**. `(3)` = number of **watchlist** symbols currently flagged, i.e. at or
  above **1.2x** (Michael's decision; clear below 1.1x). Market names are not counted. Alternative form
  "▲3 vol" is possible; `(3)` is the common browser convention and survives narrow tabs better.
* **Format decided:** `(3) JC News - TICKER`. The prefix appears only when `VITE_VOLUME_PAGE` is on.
* **Count changes:** recomputed on each applied feed update (throttled with the 1 s flush). It is a *current*
  count, so it falls when a watchlist name clears (below 1.1) and rises on a new cross. **Decided:** only
  cumulative flags raise the tab-title and nav counts; `spike5m` alerts do not.
* **Reset rules:**
  1. count reaches 0 -> prefix removed;
  2. market close / session end (`status.session` = closed) -> prefix removed, title back to normal;
  3. new trading day (snapshot `sessionDate` changes) -> prefix removed and recomputed;
  4. sign-out or loss of access -> removed.
  Opening the Volume page does **not** reset it (it is a live state, not an unread counter). The nav unread
  dot keeps the "new since you looked" meaning.
* **Conflict with the single-tab handoff title flash** (`src/main.tsx:51`, `handoff.ts:277`): that code
  flashes the title and then restores its saved "normal" title. The volume prefix must be applied through
  one title owner (a small `setBaseTitle`) so the flash restores the prefixed title, not a stale one.
* **Background tabs:** browsers may throttle timers; the count is refreshed on `visibilitychange`.
* No sound, no OS notifications.

---

## 4. Data contract **[proposed]** (one `VolumeAlert` type, as agreed with the detector side)

### 4.1 Shape
Everything uses **one `VolumeAlert` type** with
`alertKind: "spike5m" | "cumVolume"` and `eventType: "cross" | "update" | "clear" | "tick"`.
The Volume page uses `alertKind = "cumVolume"`. `spike5m` is the earlier 5-minute spike alert and is carried
in the same type and batch, so one subscription serves both.

Detector behaviour for `cumVolume` (agreed): events every 15 s poll; `update` when the ratio steps up by
0.5x or at most every 15 min; `clear` when the ratio falls below 1.1; first 15 min after the open suppressed;
minimum share volume; baseline = median or trimmed mean of 20 sessions, half-days excluded; coverage ~2,800
stocks plus watchlist symbols. **Added by the detector (Michael's request):** a once-a-minute `tick` for every
watchlist stock, and `firstCrossedAt12`, `firstCrossedAt2`, `firstCrossedAt5`. **Also added:** a boolean
`onWatchlist` on every event (both `alertKind`s). It is informational (the detector's union of all users'
daily lists, used for ticks); the UI applies the 1.2x / 2.0x threshold from the viewer's own watchlist (2.1).

Delivery: the Mac detector sends **one batched mutation** per 15 s poll (IAM SigV4 in AWS, like the DJ
publisher; plain HTTP to the local dev server while testing locally) with a `status` block and 0..N alerts.

```json
{
  "status": {
    "sessionDate": "2026-12-11",
    "asOf": "2026-12-11T15:42:15Z",
    "session": "open",
    "universeCount": 2812,
    "medianRatio": 1.08,
    "countAtOrAbove": { "1.2": 1349, "1.5": 900, "2.0": 506 },
    "baselineDays": 20,
    "baselineMethod": "median",
    "thresholdFloor": 1.2
  },
  "alerts": [
    {
      "alertId": "2026-12-11:NVDA US:cumVolume:cross:154203",
      "alertKind": "cumVolume",
      "eventType": "cross",
      "ticker": "NVDA US",
      "onWatchlist": true,
      "detectedAt": "2026-12-11T15:42:03Z",
      "minuteEt": 732,
      "cumVol": 18452300,
      "baseCumVol": 5421900,
      "cumRatio": 3.4,
      "price": 142.10,
      "pctChange": 2.1,
      "firstCrossedAt12": "2026-12-11T15:05:10Z",
      "firstCrossedAt2": "2026-12-11T15:21:02Z",
      "firstCrossedAt5": null,
      "newsPrior120m": true,
      "newsHeadline": "Nvidia Price Target Raised ...",
      "newsAt": "2026-12-11T15:02:00Z"
    },
    {
      "alertId": "2026-12-11:AAPL US:cumVolume:tick:154200",
      "alertKind": "cumVolume",
      "eventType": "tick",
      "ticker": "AAPL US",
      "onWatchlist": true,
      "detectedAt": "2026-12-11T15:42:00Z",
      "minuteEt": 732,
      "cumVol": 9120400,
      "baseCumVol": 7015000,
      "cumRatio": 1.3,
      "price": 231.55,
      "pctChange": 0.4,
      "firstCrossedAt12": "2026-12-11T15:31:00Z",
      "firstCrossedAt2": null,
      "firstCrossedAt5": null,
      "newsPrior120m": false,
      "newsHeadline": null,
      "newsAt": null
    }
  ]
}
```
(`countAtOrAbove` values are illustrative, scaled from the replay percentages.)

A `spike5m` alert in the same batch looks like this (fields from the detector's alert CSV):
```json
{
  "alertId": "2026-12-11:MEI US:spike5m:144502",
  "alertKind": "spike5m",
  "eventType": "cross",
  "ticker": "MEI US",
  "onWatchlist": false,
  "detectedAt": "2026-12-11T14:45:02Z",
  "minuteEt": 585,
  "volMult": 66.82,
  "moveMult": 8.72,
  "ret5ExcessPct": -7.875,
  "ret5RawPct": -7.857,
  "price": 5.16,
  "vol5": 264268,
  "baseVol5": 3856.3,
  "strict10": true,
  "optFlag": true,
  "optDtdRatio": 4.76,
  "optContractsDtd": 142,
  "newsPrior120m": false,
  "newsHeadline": null
}
```
For `spike5m`, `eventType` is `cross` (the detector emits one alert per spike); `update`, `clear` and `tick`
are not used for it.

The `spike5m` fields are optional on `VolumeAlert` and null for `cumVolume`; the `cumVolume` fields
(`cumVol`, `baseCumVol`, `cumRatio`, `firstCrossedAt*`) are null for `spike5m`. `strict10` and `optFlag` are
Boolean (`Y`/`N` in the CSV is converted by the publisher).

Field types (AppSync): `ticker` String ("XXX US", upper-case, same as the app); `alertKind`, `eventType`
String (enum-like); `onWatchlist` Boolean; `detectedAt`, `asOf`, `newsAt`, `firstCrossedAt12/2/5` AWSDateTime (UTC `Z`, or null);
`sessionDate` AWSDate; `minuteEt` Int (minutes since 00:00 ET); `cumVol`, `baseCumVol` **Float** (AppSync `Int`
is 32-bit); `cumRatio`, `price`, `pctChange` Float; booleans Boolean; empty values are **null**, never `""`.

Snapshot query `getVolumeSnapshot(scope: String, tickers: [String!], sessionDate: AWSDate)` returns the latest
`VolumeAlert` per ticker (watchlist tickers plus the top 300 market names), the `status`, and `curve`
(`[{m, cum, base}]`, 5-min points) for sparkline/heatmap, and today's `spike5m` alerts, so a reload is not blank.

### 4.2 Access: existing session auth, no per-user gating **[decided]**
Michael does not want per-user access gating; it would make the program more complex, and he will make sure he
is the only one who views the page.
* **Reads:** `getVolumeSnapshot` and `onVolumeBatch` use the existing session auth (`allow.custom()`, the
  session JWT checked by the Lambda authorizer), the same as `onNewArticle`. Guest IAM is not allowed for them.
* **Publish:** `publishVolumeBatch` is IAM only (`allow.guest()`, like `publishNewArticle`), never callable by
  browsers.
* **Page visibility:** one build-time flag **`VITE_VOLUME_PAGE`**, default off, same pattern as
  `VITE_SINGLE_TAB_HANDOFF`. When it is off, the VOLUME nav button, the volume chips, the tab-title prefix and
  the volume subscription are not rendered or started. It is turned on by rebuilding with the flag set.
* Note: anyone with a valid JCNews session could technically query or subscribe to the volume data; Michael accepted this on 2026-12-11.

### 4.3 Store choice: DynamoDB **[proposed]**
* **Local-first:** DynamoDB Local (a single jar/Docker image, also bundled in LocalStack, which already runs on
  the Mac for the DJ pipeline) gives the same API as AWS DynamoDB, so the same ingest/snapshot code runs
  locally, in the sandbox and in production. Valkey in the VPC is not reachable from the Mac without a tunnel,
  and a local Valkey/Redis would differ from the cluster-mode Valkey in AWS.
* DynamoDB needs no VPC. Valkey would put the volume Lambda in the VPC (like `valkeyQuery`, `backend.ts:30-58`).
* Data is small (a few thousand items per day), on-demand billing, TTL of ~3 days, key `sessionDate#ticker`.
* Valkey's advantage (existing daily-expiry pattern) is minor; DynamoDB TTL covers it.

### 4.4 Backend pieces needed (none exist today)
| # | Piece | Where | Size |
|---|---|---|---|
| 1 | Schema: `VolumeAlert`, `VolumeStatus`, `VolumeBatch`, input types; `publishVolumeBatch` mutation (IAM only), `onVolumeBatch` subscription (`custom`), `getVolumeSnapshot` query (`custom`) | `amplify/data/resource.ts` | ~100 lines |
| 2 | Ingest handler that **stores** latest state + curve points, then returns the batch | new `amplify/functions/volume-ingest/` | ~150 lines |
| 3 | DynamoDB table (on-demand, TTL) | `backend.ts` | ~40 lines |
| 4 | Snapshot query handler (reads the store) | same function or new | ~60 lines |
| 5 | **Local dev server** (stand-in for AppSync volume ops): HTTP publish endpoint for the detector, snapshot endpoint, WebSocket/SSE push to the UI, DynamoDB Local or JSON-file store | new `amplify/scripts/volume/dev-server.ts`, modelled on `amplify/scripts/access/dev-server.ts` | ~200 lines |
| 6 | Detector publisher: batching, retries, drops on failure (never blocks the detector); target URL/credentials by config | Mac `lv_*.py` | ~80 lines |
| 7 | IAM principal for the Mac with `appsync:GraphQL` limited to `Mutation/publishVolumeBatch` (AWS stage only) | AWS IAM | small |
| 8 | SQS queue subscribed to SNS `sendTickerFromApolloServerToAmplify` (AWS stage only, approved) | AWS | small |
| 9 | UI: `useVolumeFeed`, `VolumePage`, bullet list, sparkline, heatmap, chips, title prefix, CSS, tests | `src/` | ~1,100-1,500 lines + ~250 CSS + ~250 test |
| 10 | Build-time flag `VITE_VOLUME_PAGE`, default off (same pattern as `VITE_SINGLE_TAB_HANDOFF`) | `src/` | ~20 lines |

### 4.5 Auth summary
* Publishing requires IAM (AWS) or is local-only (dev server bound to 127.0.0.1).
* Browsers read with the session JWT (`custom`), like `onNewArticle`. There is no per-user check (4.2).
* Do not use the production access secrets for testing; local sessions use the local dev secrets.

---

## 5. Where watchlists are stored (for the detector)

The "watchlist" is the **ticker-of-interest list**, which is **per user, per day, and not a database table**:

| Layer | Exact source | Scope | Lifetime |
|---|---|---|---|
| **System of record** | Valkey (ElastiCache) **set `interestList:<email>`** (lower-level key written in `subscriptionServer/src/appCache.ts:107-126`, `markNewTickersOfInterest`; members are `TICKER` upper-cased, e.g. `AAPL US`) | per user (email) | `EXPIRE` = seconds until midnight; resets daily |
| Written when | a user's client (TraFix) calls Apollo `initialRelevance(s)` (`src/resolvers.ts:~220-240`); first time per user per day only | | |
| Notification | SNS topic `sendTickerFromApolloServerToAmplify`, message `{event, email, symbol|symbols}`; Lambda `AWS_Lambda/readSNSTickersOfInterestThenWriteToAmplify` turns it into AppSync `notifyTickerOfInterest(email, ticker)` | per user | live event only, no history |
| UI read (page load) | AppSync query `getTickersOfInterest(email)` -> `amplify/functions/valkey-query/handler.ts:35` (`SMEMBERS interestList:<email>`; email taken only from the verified session, guest and IAM callers refused) | per user | |
| UI cache | browser localStorage key **`interestTickers`** = `[{ticker, ts}]`, kept 24 h (`App.tsx:124-132, 224-228, 372-381`) | per browser | 24 h |
| Not used | DB table `positions` (`database/position.ts`) exists but the call in `initialRelevances` is commented out | | dormant |

Consequences for the detector:
* There is **no shared/global watchlist**. The effective set to watch is the **union of all `interestList:*`
  sets for today**. A symbol is on someone's list only after that user's TraFix requested it that day.
* Valkey lives in the VPC; the Mac cannot read it directly. The approved route is a **new SQS queue subscribed
  to the existing SNS topic `sendTickerFromApolloServerToAmplify`** (section 5.1): the detector learns each new
  symbol when it is first requested, with no Apollo or UI change. After a restart it reloads its own saved
  watchlist file for the day.
* The detector should treat a symbol as watched until local midnight ET and drop it after (matches the TTL).
* A UI user may also have a ticker in localStorage that Valkey no longer holds (24 h vs midnight); those will
  not get ticks. Decided: they are still shown, greyed, as "no volume data".
* **Is it an aggregate of all user watchlists?** In effect yes, but only as a union computed by the reader:
  each `interestList:<email>` is one user's list for today, and there is no stored aggregate key.

### 5.1 The approved SQS queue on the ticker topic (AWS stage)
Michael approved adding an SQS queue subscribed to SNS topic `sendTickerFromApolloServerToAmplify`.

**What Apollo publishes** (`subscriptionServer`, branch `feature/token-links`; `src/AWSServices/SNSWriter.ts:27-36`
sends `Message: JSON.stringify(resolverArgs)` with **no MessageAttributes and no Subject**):

| Caller | Code | Message body (JSON) |
|---|---|---|
| `initialRelevances(symbols, email)` | `src/resolvers.ts:236-239` | `{"event":"initialRelevances","email":"<user email>","symbols":["AAPL US","TSLA US"]}` |
| `initialRelevance(symbol, email)` | `src/resolvers.ts:275-278` | `{"event":"initialRelevance","email":"<user email>","symbol":"AAPL US"}` |

* **The email is included.** Symbols are trimmed and upper-cased (`appCache.ts:111`), in "AAPL US" form.
* Published only for tickers **new for that user today** (Valkey dedup in `markNewTickersOfInterest`), and only
  when at least one is new. Fire-and-forget: a failed publish is not retried.
* The topic comes from env `SNS_ARN_INITIAL_RELEVANCE` (`SNSWriter.ts:61-62`); standard topic, not FIFO.
* The queue receives the SNS envelope (`{"Type":"Notification","MessageId","TopicArn","Message":"<json string>",
  "Timestamp",...}`) unless raw message delivery is turned on. The reader should handle both and ignore unknown
  `event` values. The body has no timestamp; use the envelope `Timestamp`.
* The existing Lambda `readSNSTickersOfInterestThenWriteToAmplify` stays subscribed; adding a queue does not change it.

**Who reads it (as built):** the **watchlist consumer on Michael's Mac** (`amplify/scripts/volume/watchlist-consumer.ts
--source sqs`), not the detector itself. It long-polls `ReceiveMessage`, parses each message, adds the symbols to the
day's union, writes the managed block of the detector's watchlist file, then deletes the message
([DETECTOR_PUBLISHER_INTERFACE.md](DETECTOR_PUBLISHER_INTERFACE.md) section 3). It uses AWS credentials limited to
`sqs:ReceiveMessage`, `sqs:DeleteMessage` and `sqs:GetQueueAttributes` on that one queue. Messages are kept at most
**1 day** (dead-letter queue 2 days): they hold emails, and only today's are useful. A daily cap (1,500 symbols by
default) bounds what junk calls to the public mutations can add. Tickers a user added before the queue existed are
not replayed (the first-day gap; seeding in the runbook, B3).
Because the email is in the message, the detector can keep per-user sets if ever needed; for ticks it only
needs the union. Emails are personal data: do not log them.

**Restart backfill (Michael's decision):** after a restart the detector reloads **its own saved watchlist file
for the day**, and the consumer reloads its own day state (`<state-dir>/<date>.txt`, ignored if from an earlier
day). Messages that arrived while the consumer was down stay in the queue (retention, 1 day) and are read after
the restart. No union query is needed.
Local stage: no SQS. The detector reads a local file of "XXX US" lines behind the same reader interface, so
moving to SQS later is a config change.

---

## 6. Build plan: local first, then sandbox, then production **[proposed]**

Michael: everything is built and tested locally on the Mac before moving to AWS.

### Stage L: local on the Mac (no AWS)
| Step | What | Notes |
|---|---|---|
| L0 | Pure logic + unit tests: thresholds by the viewer's watchlist (1.2/1.1 and 2.0/1.8), tiers, ranking and caps, title-count rule, spike markers and feed, batch reducer, snapshot merge | `node:test`, same style as `src/__tests__/watchlistViz.test.ts` |
| L1 | **Local volume dev server** `amplify/scripts/volume/dev-server.ts`, following `amplify/scripts/access/dev-server.ts` (Node `http`, bound to 127.0.0.1, CORS for `http://localhost:5173`) | `POST /publishVolumeBatch` (detector), `POST /getVolumeSnapshot` (UI), `GET /events` (SSE) or WebSocket for live batches. Store: DynamoDB Local, or a JSON file if Docker is not wanted. |
| L2 | UI: `useVolumeFeed` talks to the dev server when `import.meta.env.DEV && VITE_VOLUME_DEV_API` is set (same trick as `VITE_ACCESS_DEV_API` in `src/access/exchangeClient.ts:11-12`; production builds ignore it) | `vite dev` on :5173; local session through the existing localhost bypass / dev exchange server (`docs/access/LOCAL_TESTING.md` section 3) |
| L3 | Detector replay (`lv_detector.py --replay <date>`) feeds recorded alerts to the dev server through the publisher, at real or faster speed | Replay a normal day (~1,300 names at 1.2x) and a busy day; check caps, top 100, title count, stale and closed states |
| L4 | Watchlist input locally: a text file of "XXX US" symbols, standing in for the SQS queue; the same file is the detector's saved watchlist for restart | edited by a test script |
| L5 | Live local run on a market day, with the real detector writing to the dev server | Michael reviews the page |

Exit criteria: tests pass; a full replayed day looks right; with `VITE_VOLUME_PAGE` off nothing volume-related
appears; no AWS touched.

**Status (2026-12-13): AWS Phase A done** (code, tests and local checks, no AWS): table, Lambda grant and publisher
user in `amplify/volume/volumeResources.ts`; publisher allow-list and read guard in the handler; detector-file
publisher and SQS watchlist consumer in `amplify/scripts/volume/`; queue template in `infra/`; payload limits.
Phase B (sandbox, queue, production) is Michael's checklist in [AWS_PHASE_B_RUNBOOK.md](AWS_PHASE_B_RUNBOOK.md);
the detector side is in [DETECTOR_PUBLISHER_INTERFACE.md](DETECTOR_PUBLISHER_INTERFACE.md).

### Stage S: Amplify sandbox (AWS, separate AppSync API)
* Same code, DynamoDB table in the sandbox, Lambda authorizer in the loop. Check that a session can query and
  subscribe, and that guest IAM cannot.
* Create the SQS queue on `sendTickerFromApolloServerToAmplify` (approved) and point the detector's reader at it.
* IAM principal for the Mac limited to `publishVolumeBatch`. The sandbox must not use production
  `in4mdatabase` tables or the production access secrets.

### Stage P: production
* Only after 6 PM ET and with Michael's explicit go. Merge with `VITE_VOLUME_PAGE` off, then enable it with a rebuild.
  Merges to `main` auto-deploy.

### Effort (rough)
| Phase | Work | Effort |
|---|---|---|
| 0 | Detector: tick, firstCrossedAt fields, unified `VolumeAlert`, publisher, watchlist reader | 2-3 d (detector side) |
| L | Local dev server, store, UI MVP incl. Market top 100, chips, title prefix, tests | 6-8 d |
| L+ | Detail pane, sparklines, heatmap, news links, accessibility, replay load test | 3-4 d |
| S | Sandbox wiring, auth check, SQS queue | 1-2 d |
| P | Production rollout | 0.5 d |

---

## 7. Chart library question (Timeline and Heatmap)
Short answer: **keep the hand-rolled views.** They are small (about 750 lines including CSS and tests), tested,
and were polished in the last few days. A library adds bundle weight and rewrite risk without fixing a real
problem. The Volume page can also be hand-rolled SVG/CSS in the same style. Reasoning is in the report to Michael.

---

## 8. Michael's answers (2026-12-11)

| Question | Answer | Where applied |
|---|---|---|
| Default threshold | **1.2x** for watchlist stocks, **2.0x** for every other stock, everywhere (page, tab title, nav) | 2.1, 2.2, 2.9, 3.1, 3.2, 3.4 |
| Separate 2.0x attention level for watchlist names | **Dropped**; tab-title and nav counts use 1.2x for watchlist names | 2.9, 3.2, 3.4 |
| Which watchlist decides 1.2x | the **viewer's own UI watchlist** (localStorage `interestTickers` plus the server list); the UI applies the threshold | 2.1 |
| Quiet watchlist names | **shown greyed**, even without ticks | 2.1, 5 |
| Who sees Massive data | Michael will make sure he is the only viewer; **no per-user gating** (would add complexity). Existing session auth; `VITE_VOLUME_PAGE` default off | 4.2 |
| Market-wide top 100 in v1 | **Yes**; flags non-watchlist names at 2.0x | 2.2, 2.9 |
| Detector additions | once-a-minute `tick` per watchlist stock; `firstCrossedAt12/2/5`; one `VolumeAlert` type with `alertKind` and `eventType`; boolean `onWatchlist` on every event (informational) | 4.1 |
| Replay counts | ~48% / 32% / 18% of ~2,800 names cross at 1.2 / 1.5 / 2.0x | 2.9, 3.1 |
| 5-minute spike alerts (`spike5m`) | **Show them on the page**; they do **not** raise the tab-title or nav counts (only cumulative flags do) | 2.10, 3.4, 4.1 |
| Alerts | shown in the **tab title**, format **`(3) JC News - TICKER`** | 3.4 |
| Build location | **locally on the Mac first**, then AWS | 6 |
| SQS queue on the ticker topic | **approved** for the AWS stage | 5.1 |
| Backfill after a restart | detector **reloads its own saved watchlist file for the day** | 5.1 |
| Store | left to us: **DynamoDB** | 4.3 |
| Production `amplify_outputs.json` | to be removed: done by `f0229cf` (untracked and gitignored) | 1.7 |

Nothing is left open.
