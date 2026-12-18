# Claude prompt: Watchlist Heatmap III (news-to-volume sequence, stable layout, Needs attention, lists, new palette)

Paste line for Michael: "Read docs/volume/CLAUDE_PROMPT_WATCHLIST_HEATMAP_III.md and do it."

Repo: ~/Documents/jcnews/Amplify, branch feature/heatmap-ii (HEAD was 19e318c when this was written; 9d203bb and 19e318c are local, not pushed). Commit locally only.
Written 2026-12-15 (Tuesday) evening. Michael (18:49 ET): "Write the prompt for Claude to create Watchlist Heatmap III."
Inputs (read both before coding): docs/volume/HEATMAP_II_IMPROVEMENT_REVIEW.md (sections 3 to 9, especially "9. Decisions (Dec 15)") and docs/volume/HEATMAP_II_DESIGN.md. Michael has also seen a mockup page of Heatmap II next to Heatmap III; what it shows is written out below, so you do not need it.

Build a NEW view, "Watchlist Heatmap III", with its own nav button directly below "WATCHLIST HEATMAP II". Heatmap II and Heatmap I stay exactly as they are (markup, CSS, behaviour). Heatmap III implements items 1 to 8 below. The Massive pre-market feed at the end is OPTIONAL BACKEND and must NOT be implemented.

## Decisions already made by Michael (Dec 15) - do not reopen them

| # | Decision | What it means here |
|---|---|---|
| 1 | The desk does not allow sounds, only visual alerts. | No audio anywhere (no Audio, AudioContext, speechSynthesis, notification sound). Alerts are visual only (item 7). |
| 2 | Coverage is organised by list. | List selector / grouping (item 6), not sector grouping. |
| 3 | Pre-market price source: not decided. | Nothing in this task fetches pre-market prices. See OPTIONAL BACKEND. |
| 4 | The red High / amber Medium palette is not a customer requirement. | Heatmap III uses the new palette (item 5). Heatmap II keeps red/amber. |
| 5 | Hide the Volume page's "Unexplained vol" label until the news-to-volume sequence ships. | It ships in this same change (item 1d). |
| 6 | A 90-minute half-life is about right. | Default recency half-life for the Needs attention score is 90 minutes (item 3). |

## What the investigation already found (verify each point with file:line; do not just trust it)

A. Flag pattern: src/volume/flag.ts line 7 VOLUME_PAGE_ON = import.meta.env.VITE_VOLUME_PAGE === 'true'. src/App.tsx lines 64-67 lazy-load VolumePage / WatchlistHeatmapII / VolumeChip only when the flag is on; line 70 WATCHLIST_VIEWS; line 137 the activeView union; line 621 and line 1254 list the watchlist views; line 686 the title 'Watchlist Heatmap II'; lines 857-868 render WatchlistHeatmapII (feed, nowMs, watching, displayTicker, renderStory, volumeFeed, Heatmap={WatchlistHeatmap}); lines 1417-1422 the nav list, where ['watchlist_heatmap2', ..., 'WATCHLIST HEATMAP II'] is added only when VOLUME_PAGE_ON. VITE_VOLUME_PAGE is declared in src/vite-env.d.ts line 14 and .env.example. Heatmap II is in production with VITE_VOLUME_PAGE=true, so anything gated only by VOLUME_PAGE_ON goes live at the next push to main.
B. Shared code: src/WatchlistHeatmap.tsx, src/heatmapHeadlineFit.ts, src/watchlistViz.ts and src/watchlistViz.css are shared by Heatmap I and Heatmap II. Squarify at WatchlistHeatmap.tsx about line 157; ordering at watchlistViz.ts line 114 (count, then High count, then newest story, then A-Z), so tiles move whenever counts change. Glow: src/newArticle.ts line 2 (2-minute window) and watchlistViz.css line 69 (infinite animation, no prefers-reduced-motion rule). The regression fixture test src/volume/__tests__/heatmapRegression.test.ts covers Heatmap I; heatmapII.test.ts / heatmapHarness.ts render Heatmap II with renderToStaticMarkup.
C. Detector news flag (review F1): the detector never sets newsPrior120m / newsHeadline on cumulative-volume events (only the 5-minute spikes carry them). Dec 14: 0 of 9,162 cumVolume events had it; Dec 15 (to 14:16 ET): 0 of 408,358. So the Volume page labels every flagged row "Unexplained vol": src/volume/VolumePage.tsx line 190 and line 319, from r.signal === 'unexplained' (volumeModel.ts about lines 372 and 381). The spike row label "Unexplained spike" (src/volume/volumeParts.tsx line 107) IS correct (spikes carry the flag): leave it.
D. Data already in the browser (review section 4): per ticker the newest cumVolume event in state.latest (cumRatio, cumVol, baseCumVol, price, pctChange, detectedAt, eventType, firstCrossedAt12/2/5); the 5-minute curve (cum vs normal), up to 96 points per ticker (src/volume/types.ts about line 80; volumeCore.ts lines 20 and 266-277; cumAt at volumeModel.ts line 475); spikes (up to 500; volMult, ret5ExcessPct, strict10, optFlag, newsPrior120m); story times via displayTimeOf; story importance (High = 1-3, Medium = 4-6; watchlistViz.ts lines 11-16). THIN_BASE = 20,000 shares (volumeModel.ts line 109). stableOrder (volumeModel.ts line 444) and the Volume page's "resort at most every 5 s, never while hovering or with a row selected" plus "Apply sort" (VolumePage.tsx lines 119-128, 209). Live region pattern: VolumePage.tsx line 233. Tab title: src/volume/titleOwner.ts. Saved settings: src/volume/useSavedSetting.ts. The browser has NO price history (CurvePoint has no price), so "price since headline" is out of scope.
E. Curve timing: points are 5-minute, the first point is about 09:45 ET (ticks start at 09:45; first Dec 15 event 14:45Z). A story between 09:30 and the first point has no "before" point. On Dec 15, of the 1,458 watchlist names, 131 had no ratio all day (no baseline) and 109 never had a day change (no previous close).
F. The 1.2x watchlist flag is loose (review F2): on Dec 15, 40% of watchlist names were at or above 1.2x. Nothing in this task may alert, flash or count on 1.2x alone.
G. Lists: today there is ONE flat watchlist, interestTickers (src/App.tsx line 138, stored in localStorage 'interestTickers'). No list name / list id exists in the client, the AppSync schema or the Apollo messages ({"event":"initialRelevances","symbols":[...]} has no list). Confirm by searching src and amplify/functions.
H. Pre-open (pending badge issue, review F6): before the first detector event of the day, state still holds the previous session (e.g. the Dec 14 ratios BA 3.165, ORCL 2.089, CMG 3.249 were shown at 07:45 on Dec 15 as if live on the Watchlist badges and the Volume tab count). The Volume page and Heatmap II gauge/price already treat this as "prev close" (stripeModel.ts about line 223; boxPrice.ts about line 47; resetForDate in volumeModel.ts lines 136-144). The Watchlist-page badges and nav count are waiting on a customer decision: do NOT change them in this task.

## Hard rules (all of them apply)

- Stay on feature/heatmap-ii. Commit locally only. No push, merge, force-push or rebase. Check git status and git diff --cached --name-only before EVERY commit. Never stage or commit amplify_outputs.json.
- Do NOT commit this prompt file (leave docs/volume/CLAUDE_PROMPT_WATCHLIST_HEATMAP_III.md uncommitted), the other untracked CLAUDE_PROMPT_*.md files, HEATMAP_II_IMPROVEMENT_REVIEW.md, or the existing uncommitted edit to docs/volume/watchlist-feed-sqs.plist.example.
- No ampx, amplify or aws commands. Never run tests/publish-article.mjs. Never write to in4mdatabase. Never use jcnews/access/jwt or jcnews/access/link-hmac. Never print secrets, API keys, tokens, links or queue URLs.
- Never write the customer's email address into any file, test, doc, commit message or your report (use <customer-email> if you must refer to it).
- No edits under ~/Documents/newsTrades or ~/dowjones-runtime (read-only). No backend, schema, publisher or detector change in this task.
- Do not touch running processes or live data: the detector, the volume publisher, the watchlist SQS LaunchAgent, the dev server on 127.0.0.1:8790, vite on 5173, local-dev/volume/. Vite hot-reloads your edits into Michael's open page; that is fine, but do not restart anything. Use scratch folders and other ports if you need a server.
- No sound, ever (decision 1).
- Heatmap I and Heatmap II unchanged: their markup must stay byte-identical. heatmapRegression.test.ts must pass unchanged (do not re-capture fixtures). In Step 1 capture Heatmap II markup at four map sizes, live and pre-market, as a NEW fixture before changing any code, and add a test that asserts it is unchanged at the end. Shared files (WatchlistHeatmap.tsx, heatmapHeadlineFit.ts, watchlistViz.ts, watchlistViz.css, newArticle.ts) may only gain optional props/hooks that Heatmap I and II never pass; prefer new files under src/volume/ (e.g. src/volume/heatmap3/). New CSS lives in stylesheets imported only by the lazy Heatmap III chunk, scoped under a root class (e.g. .hm3) so Heatmap I/II never match it.
- Flag-off build (VITE_VOLUME_PAGE unset): main CSS byte-identical to before; main JS may differ only by tree-shaken-away guards; report exactly what differs.
- All tests and both builds pass: npm run test:dj, test:viewer, test:access, test:volume, test:news, npm --prefix amplify run test:volume, tsc at the root and with -p amplify, npm run build with the flag off and with VITE_VOLUME_PAGE=true (and once more with VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true). (npm run lint fails today for lack of an ESLint config; leave it and say so.)
- Every number on screen states its time basis ("since 10:12 headline", "last 15 min", "prev close", "delayed"). Volume after a headline is TIMING only: never write "caused", "because of", "driven by".

## Step 1: confirm the starting point

1. Read the files named in A-H and confirm or correct each point, with file:line.
2. Capture the Heatmap II "before" fixture (see hard rules) and run the full test list once to record the baseline numbers.
3. Read CurvePoint (types.ts) and cumAt (volumeModel.ts line 475) and write down exactly which fields give "cumulative volume at minute m" and "normal cumulative volume at minute m"; items 1 and 4 depend on both.

## Step 2: the flag, the view and the nav button

1. New flag VITE_HEATMAP_III (default off), exported from src/volume/flag.ts as HEATMAP_III_ON = VOLUME_PAGE_ON && import.meta.env.VITE_HEATMAP_III === 'true'. Declare it in src/vite-env.d.ts and add a commented line to .env.example. Reason: Heatmap II is live in production with VITE_VOLUME_PAGE=true, so a Heatmap III gated only by VOLUME_PAGE_ON would appear for every user at the next push; Michael turns VITE_HEATMAP_III on in the Amplify Console himself when he is ready.
2. View key 'watchlist_heatmap3', title 'Watchlist Heatmap III', nav label 'WATCHLIST HEATMAP III', placed immediately after the Heatmap II button, added only when HEATMAP_III_ON. Add the key to WATCHLIST_VIEWS, the activeView union and the lists at App.tsx lines 621 and 1254. Lazy-load src/volume/heatmap3/WatchlistHeatmapIII.tsx (default export) the same way as WatchlistHeatmapII, with a Suspense fallback, and pass it the same props Heatmap II gets.
3. Heatmap III starts from Heatmap II behaviour (same 30 min / 1 hour / Session windows, gauge, price slot from 9d203bb, day change, "Volume, no news" row, side panel, status line) and then applies items 1 to 8. Reuse Heatmap II's pure models (stripeModel, boxPrice, boxDayChange, volumeOnlyModel); do not fork them.

## Step 3: the eight items

### 1. News-to-volume sequence (review I1 + D1 + D7)

a. Headline age on the tile, e.g. "12m", "1h 05m", from the lead story's display time (lead = newest High story, else newest Medium). Bold while under 15 minutes old, regular weight after. Hidden under the same size limits the price uses; always in the tooltip and the side panel with the clock time ("10:12").
b. "Vol X.Xx since headline": (cum(now) - cum(tStory)) / (normal(now) - normal(tStory)) from the 5-minute curve. Rules, in one pure function (e.g. src/volume/heatmap3/newsVolume.ts) returning { kind, ratio, label }:
   - story before 09:30 ET: use the day's cumulative ratio and label it "Vol X.Xx since open (pre-open news)";
   - story between 09:30 and the first curve point: treat cum and normal as 0 at 09:30 and interpolate linearly to the first point; label with "≈";
   - fewer than 10 minutes since the story, or normal(now) - normal(tStory) below a minimum (reuse THIN_BASE-style logic; state the number), or no curve / no baseline: no ratio, label "Vol since headline: too soon" / "no baseline";
   - before the open (item 8): no ratio.
   Show it on tiles with room (same size rules as the price), in the tooltip, the side panel and the aria-label.
c. News markers on the side-panel curve (volumeParts.tsx sparkline, through an optional prop so the Volume page and Heatmap II are unchanged): a small flag at each story's time (newest 6 High/Medium stories, clustered when closer than one 5-minute step), coloured with the item 5 importance colours, with a shaded band from the lead headline to now and an accessible title per flag ("High 10:12: <headline>").
d. Volume page label: stop showing "Unexplained vol" (VolumePage.tsx lines 190 and 319) based on the detector's always-null news flag. Hide it unconditionally (this part is NOT behind VITE_HEATMAP_III; Michael approved hiding it). Do not invent a replacement label on the Volume page in this task unless the page already holds the stories for that ticker; if it does, you may show "News + vol" for a name with a High/Medium story in the last 120 minutes, computed on the client with the item 1b logic, and say in the report which you did. Leave "Unexplained spike" (volumeParts.tsx line 107) as it is. Update volumePage.test.tsx accordingly.

### 2. Stable layout, "new since you last looked", live region, reduced motion (review D2 + D3 + D13)

a. Hold the layout (positions AND sizes) while the pointer is over the map or a tile is selected. New data still updates text, price, gauge and markers in place. When the held layout is out of date, show an "Apply layout" button (like the Volume page's "Apply sort") with the number of pending changes; apply on click or when the hold ends and at most every 10 s. A name that is new to the map while the layout is held goes into a "New tiles" strip at the edge until Apply. Pure function for the hold logic, with tests.
b. "NEW" markers replace the 2-minute glow in Heatmap III (Heatmap II keeps its glow): per ticker, stories newer than the last time that ticker was SELECTED (opened in the side panel) count as new; show a small "NEW" / "2 new" marker on the tile and in the Needs attention strip. Store last-seen per ticker in localStorage (one key, pruned to today's names), and sync across tabs with BroadcastChannel if the app already uses one, else the storage event. Opening a tile clears its marker. A "Mark all seen" button.
c. Polite live region (aria-live="polite", visually hidden) announcing new High stories and new 2.0x crossings of watchlist names in the selected list, throttled (at most one announcement every 10 s, batched: "3 new High stories: AAPL, BA, PFE").
d. prefers-reduced-motion: no animation or flashing in Heatmap III when it is set (markers stay, flashes become a static outline). Also add the reduced-motion rule for Heatmap III's own CSS only; do not change watchlistViz.css (Heatmap I/II) in this task, but mention in the report that its infinite glow has no such rule.

### 3. "Needs attention" strip (review D4)

A strip above the map with the top 6 names in the selected list, ranked by
  score = importance weight (High 3, Medium 1, lead story) x recency (0.5 ^ (age minutes / half-life)) x volume factor (clamp(vol since headline / 1.2, 1, 3); 1 when there is no ratio).
A half-life selector (30 / 60 / 90 / 120 minutes, default 90, saved with useSavedSetting). Each chip shows ticker, NEW marker, and the parts: "High 12m · vol 2.4x since · ×0.91 recency", plus the day change (item 5 colours). A "How is this ranked?" disclosure prints the formula. Ties: higher importance, then newer story, then A-Z. The order follows the same hold rule as item 2a. Names with no High/Medium story in the window are not in the strip. Pure function (e.g. urgency.ts) with tests for the formula, the half-life, ties and missing data. Tile size stays the story count (size by urgency is NOT part of this task).

### 4. Last-15-minute ratio (review I3)

If Step 1.3 confirms the curve has both cumulative and normal values per point: ratio15 = (cum(now) - cum(now - 15 min)) / (normal(now) - normal(now - 15 min)), using the nearest points at or before each time. Require at least 4 points, now >= 10:00 ET, and a normal increment above a stated minimum (thin names); otherwise "n/a". Show "Last 15 min 6.1x" in the side panel and tooltip, and a small "15m 6.1x" tag on tiles with room when ratio15 >= 3 and greater than the cumulative ratio. If the data does not support it, skip item 4 and explain why in the report.

### 5. Palette (decision 4)

Heatmap III only. Importance on an indigo scale: High fill #4338ca with white text, Medium fill #c7d2fe with dark text #1e1b4b (starting proposal from the mockup). Red / green are used ONLY for the price move (arrow + day-change value), never for a fill. Proposed direction colours: up #16a34a, down #e11d48 - but #e11d48 on the dark panel #0d1320 is below 4.5:1, so pick lighter shades where they sit on dark backgrounds and dark shades where they sit on light ones. On a tile fill, put the day change in a neutral pill (dark or white background) so the red/green text meets 4.5:1. Every text/background pair used in Heatmap III (tile text, price, "prev close" label, headline age, NEW marker, chips, markers, side panel) must meet WCAG 4.5:1 for normal text: add a test that computes the contrast ratio for each pair from the CSS constants and fails below 4.5. Direction must not rely on colour alone (keep the ▲/▼ arrow). Update the legend for Heatmap III. Hover/active states must also stay at or above 4.5:1 (the Heatmap II red hover did not; do not repeat that).

### 6. List selector / grouping (decision 2)

Finding G says no list exists today. Build it client-side and keep it ready for a real source later:
- A list model (pure, tested): lists = [{ id, name, tickers }], always with a built-in "All watchlist" = interestTickers. Users can create, rename, delete lists and add/remove tickers (from the tile's side panel and from a small list editor), stored in localStorage under one Heatmap III key. Tickers that leave the watchlist drop out of lists; a list never adds tickers to the watchlist.
- A list selector above the map ("List: All watchlist ▾"). The map, "Volume, no news" row, Needs attention strip, live region and alerts all use the selected list.
- A "Group by list" toggle that shows one titled section per list (a name in two lists appears in both, marked "also in <list>"), using the same treemap per section. Names in no list go under "Other".
- Do not change interestTickers, its storage or anything that sends tickers anywhere (the TraFix / Apollo flow is untouched). In the report, list what a server-side list source would need (e.g. list names from TraFix); do NOT contact TraFix or design a TraFix change.

### 7. Visual-only alerts (decision 1, review D9)

Opt-in, off by default (a toggle saved with useSavedSetting), for the selected list only. Fire only for: a new High story on a name whose cumulative ratio >= 2.0x or with a 5-minute spike in the last 30 minutes; or a name that newly crosses 2.0x (existing crossing detection, volumeModel.ts about lines 247-258) with a High/Medium story in the last 30 minutes. Never on the 1.2x flag alone. Per-name cooldown 15 minutes. Effect: a brief outline flash on the tile (static outline under reduced motion), an entry in the Needs attention strip, and a count in the tab title through titleOwner without breaking the existing volume prefix (write a test for the combined title). A "Mute alerts" button. No sound, no Notification API, no vibration. Before the open (item 8) no alert fires.

### 8. Pre-market handling (pending badge issue, finding H)

In Heatmap III, before the open and until today's first detector data (and on weekends / holidays, when the stored session is an earlier day), every volume-derived value (gauge, cumulative ratio, day change, price, vol since headline, last 15 min, ratio parts in the strip) comes from the previous session: show it dimmed (regular weight, never a lighter colour that breaks 4.5:1) with a "prev close" label (or "Dec 14 close" in the side panel), never as live, and exclude it from alerts and from the score's volume factor (factor = 1). Reuse the existing phase / sessionDate logic (stripeModel, boxPrice) in one shared helper. A pre-open banner in Heatmap III: "Pre-market. Volume is scored from 9:45 AM ET; values shown are the Dec 14 close." Stories keep arriving pre-open and drive size, age and NEW markers as usual. Do NOT change the Watchlist page badges or the VOLUME nav count in this task.

## Step 4: tests

Add tests (node test runner, renderToStaticMarkup as in heatmapII.test.ts / heatmapHarness.ts) for at least: newsVolume (all branches in 1b), headline age format, recent ratio (item 4) or its documented absence, urgency score and ordering, layout hold and Apply, last-seen store and NEW counts (with a fake localStorage), list model, alert rules and cooldown (including "never on 1.2x" and "never pre-market"), the pre-market helper, the palette contrast test, Heatmap III markup (flag on), the nav (Heatmap III button present only when both flags are on, placed after Heatmap II), the Volume page with no "Unexplained vol", and the Heatmap II unchanged-fixture test. Use the stored Dec 14 / Dec 15 detector files only read-only, through small extracted fixtures under src/volume/__tests__/fixtures (no customer email, no full copies of live files).

## Step 5: commits and docs

Split the work into logical local commits, for example:
1. "Volume page: hide the Unexplained vol label (detector never sets the cumulative news flag)"
2. "Heatmap III: pure models (news-to-volume, recent ratio, urgency, pre-market helper, lists, alerts) with tests"
3. "Heatmap III: view, nav button and VITE_HEATMAP_III flag; palette and contrast tests"
4. "Heatmap III: headline age, vol since headline, curve news markers, last 15 min"
5. "Heatmap III: stable layout with Apply, NEW markers, live region, reduced motion"
6. "Heatmap III: Needs attention strip"
7. "Heatmap III: list selector and grouping"
8. "Heatmap III: visual-only alerts"
9. "Docs: HEATMAP_III_DESIGN.md"
Each commit must build and pass the tests it touches. Check git status and git diff --cached --name-only before each commit.
Write docs/volume/HEATMAP_III_DESIGN.md (what each element shows, the formulas with their minimums, the time-basis labels, the flag, the palette with contrast numbers, what is client-only, and what needs the optional backend) and add a one-line pointer in HEATMAP_II_DESIGN.md.

## OPTIONAL BACKEND: Massive pre-market feed (NOT part of this task)

Do NOT implement anything in this section: it needs a backend and schema change, AWS resources, a deploy after 6 PM ET and Michael's explicit approval. Do not call the Massive API, do not read the tfa/massive secret, do not add Massive code. Only say in your report which UI hooks you left ready for it (e.g. an optional premarket field in the Heatmap III view model, rendered when present).

What was confirmed on Dec 15 (read-only test calls by the assistant, 18:53 ET, AAPL / PFE / BA):
- The account's Stocks plan is paid and REAL-TIME: last trade lag 3 s, snapshot updated within 17 s, last NBBO and v3 trades/quotes allowed. Massive says paid asset classes have no REST request limit (unpaid ones are 5/min). One WebSocket connection per cluster per account, shared by all keys: the stocks socket is already used by the TradeFlow Alert box and the detector, so a new consumer must use REST, not the WebSocket.
- Endpoints that returned 200 (base https://api.massive.com, auth header "Authorization: Bearer <key>", never ?apiKey= in logs):
  - GET /v2/snapshot/locale/us/markets/stocks/tickers?tickers=AAPL,PFE,BA (and the full market, about 13,300 tickers, in one call): per ticker prevDay {o,h,l,c,v,vw} (official previous close = prevDay.c), day {o,h,l,c,v,vw}, min (latest minute bar, with av = accumulated volume), lastTrade {p,t}, lastQuote, todaysChange, todaysChangePerc, updated. Pre-market, todaysChangePerc is the gap vs prevDay.c and min.av / day.v is pre-market volume so far.
  - GET /v3/snapshot?ticker.any_of=AAPL,PFE,BA (universal snapshot): session {previous_close, price, change, change_percent, early_trading_change, early_trading_change_percent, regular_trading_change(_percent), late_trading_change(_percent), overnight_trading_change(_percent), open, high, low, close, volume, vwap, last_updated (ns)}, market_status (e.g. "early_trading", "late_trading"), last_trade, last_quote, last_minute. Gives the pre-market gap directly.
  - GET /v2/aggs/ticker/{T}/prev: previous session OHLCV.
  - GET /v2/aggs/ticker/{T}/range/1/minute/{date}/{date}: minute bars including extended hours (Dec 15 bars ran from the prior evening's overnight session through 18:51 ET); filter 04:00-09:30 ET for pre-market volume (AAPL about 317k, PFE 1.31M, BA 75k shares incl. overnight bars on Dec 15).
  - GET /v1/open-close/{T}/{date}: open/close plus preMarket, afterHours, overnightTrading prices.
  - GET /v2/aggs/grouped/locale/us/market/stocks/{date}: all tickers' daily bars in one call (about 12,700).
  - GET /v2/last/trade/{T}, /v2/last/nbbo/{T}, /v3/trades/{T}, /v3/quotes/{T}: real-time.
  - GET /v2/reference/news?ticker={T}: Massive's own news (title, publisher, published_utc, tickers, description, insights). Not Dow Jones; licensing and duplication with the DJ feed would need a decision before showing it.
  - GET /v1/marketstatus/now: "extended-hours" / earlyHours / afterHours flags.
- Proposed pre-market fields per watchlist ticker: prevClose (official, prevDay.c), preLast (last pre-market trade), gapPct (early_trading_change_percent or (preLast - prevClose) / prevClose), preVol (04:00-now), preVolNormal (median pre-market volume to the same minute over the last 20 sessions, built nightly from minute aggregates or the Massive minute flat files) and preVolRatio = preVol / preVolNormal, asOf, source "Massive (real-time)" or "delayed".
- Proposed delivery (for Michael to choose; not built): a Lambda in the JCNews account (us-east-2) on an EventBridge schedule every minute 04:00-09:35 ET Mon-Fri calls the multi-ticker snapshot for the watchlist union (or the full-market snapshot filtered to it) and writes per-ticker premarket records through the existing volume ingest path (DynamoDB volume store, getVolumeSnapshot / onVolumeBatch) as a new optional VolumePremarket type; or an AppSync query getPremarketQuotes(tickers) backed by a Lambda with a 30-60 s cache that the client polls pre-open. The tfa/massive secret is in us-east-1 of the same account: the Lambda would read it by full ARN with an IAM policy limited to GetSecretValue on that one ARN (or Michael creates a replica in us-east-2 himself). Market-data display licensing for showing real-time Massive prices to external users must be confirmed by Michael before any of this ships.

## End with a report

The report must say: what you confirmed or corrected in A-H (file:line); the flag and nav behaviour (both flags, placement); for each of items 1 to 8 what was built, where, and any rule or minimum you chose (state the numbers); whether item 4 was possible; the palette with every contrast pair and its ratio; what the Volume page now shows instead of "Unexplained vol"; confirmation that Heatmap I and Heatmap II markup are byte-identical (fixture tests) and what differs in the flag-off build; commits (git log --oneline from 19e318c); tests and builds (numbers, before and after); which hooks are ready for the optional Massive pre-market feed; open questions for Michael (e.g. server-side lists, the Massive display licence); and confirmation that no running process, backend, AWS resource, live data file, ~/Documents/newsTrades or ~/dowjones-runtime was touched, no sound was added, and no secret or customer email was printed or written.
