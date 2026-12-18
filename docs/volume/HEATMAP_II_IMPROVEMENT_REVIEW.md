# Watchlist Heatmap II: trader-value improvement review

Written 2026-12-15 (read-only review of branch feature/heatmap-ii, local 9d203bb plus 19e318c). Not committed. No code, process, AWS or database was touched.
Audience: the users are institutional sales-traders (TP ICAP / Tullett Prebon, via TraFix) watching a watchlist for news and unusual volume.
Effort: S = under a day, client only. M = 1 to 3 days, or a small backend/publisher change. L = a week or more, or a new data source or a layout rewrite.

## 1. Verdict

Heatmap II answers one question well: "which of my names have important news right now, and is volume elevated?" It does not yet answer the next two questions a trader asks in the first second:

1. "Did the stock react?" (news time vs volume vs price: today the tile shows none of the three on one time axis).
2. "What is new since I last looked?" (the 2-minute glow is the only memory).

Most of the data to fix both already reaches the browser. The biggest gaps are display and interaction, not data. Three concrete defects to fix first (section 3).

Top 3 to build next (details in section 6):
1. News-to-volume sequence: headline age on the tile, "volume since the headline", news markers on the side-panel volume curve. Client only, M.
2. Stable layout plus "new since I last looked". S to M.
3. An urgency score (importance x recency x volume) used for a "Needs attention" strip first, and for tile size only after a backtest. M, then L.

## 2. What the page encodes today (evidence)

| Channel | Encodes | Where |
|---|---|---|
| Tile size | count of distinct High + Medium stories in the window (a story updated 3x counts once) | src/watchlistViz.ts:98-116, squarify at src/WatchlistHeatmap.tsx:157 |
| Tile order / position | count, then High count, then newest story, then A-Z. Position moves whenever counts change | src/watchlistViz.ts:114 |
| Fill colour | importance only: red High, amber Medium (High = importance 1-3, Medium 4-6) | src/watchlistViz.ts:11-16; NEWS_COLORS src/volume/stripeModel.ts:139 |
| Text in tile | newest headline of each level, plus the last price (9d203bb) in the old count slot | src/WatchlistHeatmap.tsx:208-219; src/volume/boxPrice.ts:47 |
| Badge | ticker + day change %, only while the name has a volume ratio | src/volume/volumeModel.ts:165 (dayChangeFor) |
| Gauge (right edge) | cumulative volume vs the 20-session median at the same time of day; log scale, 1x at half, 4x full; hatched = no data | src/volume/stripeModel.ts:17-28, 205-251 |
| Glow | a story shown in the last 2 minutes (by the story's own time) | src/newArticle.ts:2, src/watchlistViz.css:69 |
| Windows | 30 min (default) / 1 hour / Session; changes both counts and sizes | src/WatchlistTimeline.tsx:10, 46-52 |
| Side panel | selected ticker: ratio, tier, flag level, first-crossed times, volume sparkline with 5-min spike diamonds, then the story list | src/volume/WatchlistHeatmapII.tsx:150-178; src/volume/volumeParts.tsx:15-45 |
| "Volume, no news" row | watchlist names with no High/Medium box and ratio >= 2.0x, at most 12 tiles | src/volume/volumeOnlyModel.ts:15-28 |
| Status line / legend | feed live / warming up / delayed / closed | src/volume/stripeModel.ts:255-265 |

Sibling views, so nothing below duplicates them: Watchlist (table, with a "Vol" chip, src/App.tsx:953), Watchlist Timeline (one lane per ticker over time, filters and sort), Watchlist Heatmap I (the same tiles with no volume), and the Volume page (ranked list with news filter, sort, spikes, ratio-by-time heatmap, keyboard navigation, live announcements; src/volume/VolumePage.tsx:149-233). Heatmap II is the only view that puts news and volume on one tile, so that overlap is where it should be best.

## 3. Findings that change the recommendations

F1. The detector never sets the news flag on cumulative-volume events. make_payload (~/Documents/newsTrades/live/bin/lv_cumvol.py:218-226) leaves newsPrior120m and newsHeadline null; only the 5-minute spike alerts carry them (lv_cumvol.py:247). In the stored files: Dec 14, 0 of 9,162 cumVolume events had it; Dec 15 (to 14:16 ET), 0 of 408,358. Spikes with news: 46 of 596 on Dec 14, 45 of 433 on Dec 15. Consequence: the Volume page labels every flagged row "Unexplained vol" (src/volume/volumeModel.ts:372, 381; src/volume/VolumePage.tsx:189-190), even when the name has a High story. A trader will see "Unexplained" next to a name with news. Heatmap II is the right place to compute this, because it already holds the stories: do it on the client (item I1) rather than waiting for a detector change.

F2. The 1.2x watchlist flag level is loose as a trigger. Today, over the union of all users' names (1,458 on the detector's watchlist), the median cumulative ratio was 1.01; 538 names (40%) were at or above 1.2x, 267 at or above 2x, 78 at or above 5x. The gauge is fine (it is a continuous reading), but anything that fires on "flagged" (sound, flash, title count) will be noisy at 1.2x. Alert rules in D9 are therefore tied to news plus a higher ratio, or to a spike.

F3. Cumulative ratio goes blind late in the day. It is cumulative since 09:30, so a 10-minute burst at 14:00 barely moves it. The detector's spike5m catches bursts, but Heatmap II shows spikes only as diamonds inside the side panel curve. The tile can look quiet while the stock is trading 8x normal right now (item I3).

F4. Colour channel overload. Red means "High importance" on the fill, but the same screen uses red for a falling price (the day-change pill: green up, red down; src/volume/dayChange.css:1-4). Traders read red as bearish. The arrows keep it accessible, but the semantics clash on one tile.

F5. Layout instability. Tiles re-sort and move as counts change (src/watchlistViz.ts:114). The Volume page already prevents this for rows (stableOrder, src/volume/volumeModel.ts:444; resort at most every 5 s and never while hovering or with a row selected, src/volume/VolumePage.tsx:119-128). The heatmap has no such rule: a tile can move under the cursor just as it is clicked.

F6. Pre-open (known): Vol badges and the tab count show the previous session until the first detector event. The gauge and price already handle pre-market (stripeModel.ts:223 "scored from 9:45"; boxPrice.ts:47 "prev close"). The Watchlist badges fix is pending the customer's decision and is not repeated here.

F7. Many tiles are tiny. With a long watchlist most tiles have 1 or 2 stories, so sizes are nearly equal, and any tile under 70 px shows no text (src/WatchlistHeatmap.tsx:175). Size is carrying little information on a typical day.

## 4. Data inventory

| Data | In the browser today? | Used on the heatmap? | Evidence |
|---|---|---|---|
| cumRatio, cumVol, baseCumVol, price, pctChange (day %), threshold, detectedAt, eventType | yes, newest per ticker | ratio, price, day %, state | amplify/data/resource.ts:243-275; volumeModel.ts:111-127 |
| firstCrossedAt12 / 2 / 5 | yes | side panel text only | resource.ts:255-257; stripeModel.ts:213 |
| 5-minute curve (cum vs normal), up to 96 points per ticker | yes | side panel sparkline only | types.ts:80; volumeCore.ts:20, 266-277; volumeModel.ts:475 (cumAt) |
| Price history | no. CurvePoint has no price. Ticks carry a price every minute in the detector files, the client keeps only the newest | no | types.ts:80-84; ~/Documents/newsTrades/live/alerts_cum/<date>.jsonl |
| Spikes: volMult, ret5ExcessPct (vs SPY), strict10 (>=10x), optFlag, optDtdRatio, newsPrior120m | yes, 500 kept | diamonds on the side panel curve only | resource.ts:262-274; volumeModel.ts:102; volumeParts.tsx:93-107 |
| Previous close | detector has it for about 2,790 names in the baseline file (lv_cumvol.py:152-176, 310) but publishes only the derived day % | derived only | make_payload lv_cumvol.py:220 |
| Market median ratio (busy-day tilt) | yes, status.medianRatio | no (Volume page only) | resource.ts:277-287; volumeModel.ts:348-351 |
| Story fields: headline, time, importance, source, djHot, djCorrected, djTemp, djCodes, category, screen | yes | headline, time (tooltip), importance | resource.ts:58-79 |
| djCodes (Dow Jones subject codes, e.g. N/ERN) | carried to the browser, never displayed | no | src/djStory.ts:12, 124; amplify/functions/news-query/handler.ts:44 |
| djHot | carried; shown in the story detail only | no | src/StoryDetail.tsx:8 |
| Security: sector, industry, earningsDate, exDivDate, shortInterest, avgDailyVolume, indexes | only through a per-ticker query when a ticker is opened | no | resource.ts:88-102; src/App.tsx:1305-1350 |
| Sentiment | does not exist. Dow Jones supplies no sentiment or importance; Hot is urgency only (docs in the benchmarks folder, DJ_FIELDS_KEEP_REMOVE.md, row 22 and row 27) | n/a | |
| Pre-market price / gap | not in the feed (ticks start 09:45 ET; first event Dec 15 at 14:45Z = 09:45 ET) | n/a | CUMVOL_README.md ("Minute ticks") |

Coverage today (Dec 15, union watchlist of 1,458): every name got its first event at 09:45; 131 had no ratio all day (no baseline), 109 never had a day change (no previous close). These names show a hatched gauge and a dash for the price.

## 5. Recommendations

### Group 1: extra information that would benefit traders

| ID | Item | Benefit to the trader | Data today | Effort | Risk |
|---|---|---|---|---|---|
| I1 | **News-to-volume sequence.** Per ticker: time since the newest High/Medium headline ("12m"), and volume since that headline: the ratio of today's volume added since the story time to the normal volume for the same stretch, from the 5-min curve with cumAt(). Replaces the missing detector flag (F1) and also lets the Volume page show "News + Vol" for real. For stories before 09:30 the day's cumulative ratio is itself the reaction, so show "pre-open news, volume 2.4x since open". | Answers "did it react, and how fast?" which decides whether to call the client. Distinguishes news-driven from unexplained volume. | Exists: story times (displayTimeOf), curves, firstCrossedAt12/2 (volumeModel.ts:475; stripeModel.ts:213). Curve points are 5-minute and start about 09:45, so a story between 09:30 and 09:45 has no "before" point. | M | A wrong "caused by" reading: show it as timing only ("volume 1.9x since 10:12 headline"), never "caused". 5-minute resolution; label it. Keep the same guard for several stories (use the newest High, else newest Medium). |
| I2 | **Price move since the headline** (and vs the open). | The trader's real question is whether the price moved after the news. Day change alone mixes the overnight gap with the reaction. | Needs work: the browser has no price history (types.ts:80-84). The detector files have a price each minute. Add px to CurvePoint: schema VolumeCurvePoint (resource.ts:294), ingest validator and types, publisher; a backend deploy. | M to L | Backend deploy after 6 PM with Michael's go. Schema change affects Volume page and snapshot size (96 points x names). Detector does not change. |
| I3 | **Recent-window volume** ("last 15 min vs normal") so late-day bursts show (F3). | Catches a name that wakes up at 14:00 although its day ratio is 1.1x. | Exists: difference of two curve points divided by the difference of the normal curve (volumeModel.ts:475). | S to M | Noisy on thin names: reuse THIN_BASE (20,000 shares, volumeModel.ts:109) and a minimum share count. 5-minute grain. |
| I4 | **Spike badge on the tile**: "5-min spike 6.8x, +5.8% vs SPY, 10:12" and an "options" tag when optFlag is set (142 of 596 spikes on Dec 14). | Unusual options activity plus news is the strongest sales-trader cue. Today it is hidden inside the selected tile's curve. | Exists: state.spikes (volumeModel.ts:102, 353; volumeParts.tsx:93-107). | S | Small tiles have no room: show on tiles >= 120 px, otherwise the tooltip and the side panel. Do not imply direction from optFlag. |
| I5 | **Event-type tag from Dow Jones codes** (earnings, M&A, analyst action, guidance). Also a HOT marker (djHot). | "Why" at a glance: an earnings headline and a 3x ratio need no reading. | djCodes and djHot already reach the browser and are unused (djStory.ts:12; StoryDetail.tsx:8). The code-to-label map does not exist and some codes are "unverified" in the project's own notes (DJ_FIELDS_KEEP_REMOVE.md rows 13-16). | M (HOT alone: S) | A wrong label is worse than none. Start with HOT and 3 to 4 codes verified against the archive. Check the Dow Jones compliance rules (docs/dj-compliance) before showing codes. |
| I6 | **Earnings / ex-dividend today** badge, and average daily volume. | Explains volume without a headline; flags names where a ratio is expected. | Exists only per ticker through a query (resource.ts:88-102; App.tsx:1305). Needs a batch lookup for the watchlist. | M | Data accuracy and staleness of earningsDate; one query per ticker would be slow for 100 names, so batch it in a Lambda. |
| I7 | **Dollar volume** and liquidity ("$18M traded"). | Separates a real flow from a ratio on an illiquid name. | Exists: price x cumVol (volumeModel.ts:371). | S | Low. |
| I8 | **Market-adjusted ratio** on busy days. | On a high-volume market day every name glows; "vs market" shows who is unusual. | Exists: status.medianRatio, relative (volumeModel.ts:348-351, 380), unused on Heatmap II. | S | Two numbers on one gauge confuse. Show in the tooltip and side panel, switch the gauge only with a clear label. |
| I9 | **Big movers with no news** (day change beyond a set % and no High/Medium story). Extends the "Volume, no news" row. | The classic question from a client: "why is X moving?" | Exists: pctChange (volumeModel.ts:146-165). | S to M | Needs a rule for the % (use the stock's own typical move once available). The row already caps at 12 tiles. |
| I10 | Sentiment | Not recommended now. | No source; JCNews's own impact estimator is not in the news row. | L | A misleading arrow is a trading risk. Revisit only with a validated source. |

### Group 2: display and interaction

| ID | Item | Benefit | Data today | Effort | Risk |
|---|---|---|---|---|---|
| D1 | **Headline age on the tile** ("12m", turning from bold to normal weight as it ages) and the time in the tooltip. | Replaces the 2-minute glow with a continuous freshness cue. | Exists (story time). | S | Tile space: hide below the same size limits the price uses. |
| D2 | **Stable layout.** Keep tile positions fixed while hovering or with a tile selected, and rearrange at most every 5 to 10 s, with an "Apply layout" prompt like the Volume page's "Apply sort". | No mis-clicks; the trader's eye learns where a name is. | Pattern exists (volumeModel.ts:444; VolumePage.tsx:119-128, 209). | S to M | Squarified layout depends on all counts, so a held layout must hold sizes as well; new tiles append in a strip. |
| D3 | **New since I last looked.** Per ticker: a dot and "2 new" for stories newer than the last time that ticker was selected, or the page was last visible. A "New" tray listing them. Tab title shows the count (title code already exists for volume, src/volume/titleOwner.ts). | Closes the gap when a trader steps away for 5 minutes. | Needs only client state (localStorage; sync across tabs by the existing BroadcastChannel). | S to M | Define "seen" carefully (selected, not merely rendered). Multiple tabs. |
| D4 | **Urgency score and a "Needs attention" strip** (top 5 to 8 names) beside or above the map: score = importance weight (High 3, Medium 1) x recency decay x volume factor (1 at <=1.2x, rising to a cap) with a boost for a spike or HOT. Show the parts ("High 12m, vol 2.4x since, +1.8%"). | One ranked list that answers "what should I look at first" regardless of tile size. | Exists: all inputs. | M | Weights are a judgement: backtest on Dec 14 and Dec 15 data before shipping (section 7). Always show the parts. |
| D5 | **Tile size by urgency** as an opt-in toggle ("Size: Stories / Urgency"), default stays Stories until validated. | Sizes become informative on quiet days (F7). | Exists. | M | Hard to explain, tiles still move (use D2). The legend and tooltip must state the formula. Heatmap I stays as is. |
| D6 | **Colour semantics.** Keep fill = importance. Move price direction off red/green on the same fill: use a thin left edge or a small triangle badge (up/down) in neutral white/dark, and keep the pill coloured only on the neutral side-panel. Optionally a Colour toggle "Importance / Price move" for traders who prefer a market-map look. | Removes the red = High vs red = down clash (F4). | Exists. | M | Contrast rules already tested (white on red 4.83:1, dark on amber 8.59:1). A price-move fill needs a new text-colour scheme and new tests. Decided Dec 15: the palette is not a customer requirement and may change, so importance and price direction can use separate colours (see Decisions). |
| D7 | **News markers on the side-panel curve.** Draw each story as a flag at its time on the cumulative-volume curve (High red, Medium amber). | Shows the sequence "headline, then volume" in one picture, the cheapest high-value form of I1. | Exists: story times + curve + spikes (volumeParts.tsx:15-45). | S to M | Overlap of many stories: cap to the newest 6 and cluster. |
| D8 | **Tile sparkline.** A tiny today-vs-normal curve (later also a price line, needs I2) on tiles >= 160 x 100. | Shows shape (burst vs steady build) without a click. | Exists for volume (state.curves). | M | 100 SVGs refreshing every second: render on the 5-minute change only. The gauge already carries the level, so lower priority. |
| D9 | **Alert rules (visual only: flash / title).** Sound is out of scope (decided Dec 15: the desk does not allow sounds). Opt-in, off by default. Fire only for: a High story on a name with ratio >= 2x or a spike; or a name that newly crosses 2x with a story in the last 30 min. Visual flash and title count only, no sound; per-name cooldown (15 min); mute button for the visual flash. Use the existing crossing detection (volumeModel.ts:247-258). | A trader is not looking at the screen all the time. | Exists. | S to M | Alert fatigue (F2): never alert on the 1.2x flag. Alert fatigue from sound is moot; keep visual alerts opt-in and per user. |
| D10 | **Keyboard and click-through.** Roving tab index and arrow-key movement between tiles, Enter to select, Esc to clear, shortcuts for the 3 windows; Enter on a selected tile opens the Volume page row. Outbound click-through to a TraFix ticket: nothing exists today (handoff.ts is inbound only: TraFix opens a JCNews tab and the ticker is passed to the main tab); it needs a TraFix mechanism, which has not been asked for and should not be asked without Michael's go. | Speed. Heatmap tiles are buttons so Tab works (WatchlistHeatmap.tsx:222) but there is no arrow navigation; the Volume page list has one (VolumePage.tsx:149). | Exists (client). TraFix ticket link: unknown / blocked. | S to M; ticket link L | Do not contact TraFix. Keyboard handling inside a map of absolutely positioned buttons needs a layout-order map. |
| D11 | **List filter or grouping** (replaces sector grouping, decided Dec 15: coverage is organised by list). First as list chips or a list selector, later as grouped treemap. | Sales-traders cover lists. | List membership: use the user's own watchlist(s); a batch lookup of sector (see I6) is no longer needed. | M (chips) / L (nested treemap) | Needs the list names and how lists are stored; blanks are fine if a name is in no list. |
| D12 | **Pre-open mode.** Banner "Opens in 1h 22m, volume scored from 9:45", hide volume-derived chips and counts, and emphasise overnight news: "N High since 16:00 yesterday", "before the open" window option. If a pre-market price source exists, a gap vs previous close. | Pre-open is when news piles up and traders prepare the day. Today the page is mostly a news view then, and says so only in small text. | News exists. The previous close can be derived for names with yesterday's record as price / (1 + pct/100); for the rest the publisher would need to send prevClose from the baseline file (M, small schema change). Pre-market prices: unknown source. | S (banner and hiding) / M (prevClose) | Pairs with the pending badge fix: use the same "before the open" rule everywhere. |
| D13 | **Accessibility.** (a) A polite live region announcing new High stories and new 2x crossings, like the Volume page's (VolumePage.tsx:233). (b) A prefers-reduced-motion rule for the infinite glow (watchlistViz.css:69 has none). (c) Tile aria-labels already carry story counts, price and volume (WatchlistHeatmap.tsx:183, WatchlistHeatmapII.tsx:76); add the headline age. (d) Do not rely on colour for the gauge tiers alone (the tier names are in the tooltip only). (e) A list view toggle for screen-reader and keyboard users (the Needs-attention strip can serve). | Compliance and real use on a desk. | Exists. | S | Low. |
| D14 | **Dense-watchlist handling**: collapse singleton Medium tiles under a "+N more with 1 Medium story" tile, or a minimum tile size with scroll. | Keeps text readable (F7). | Exists. | M | Hides names; must remain selectable from the quiet line. |

## 6. Top 3 to build next

1. **News-to-volume sequence (I1 + D1 + D7, with the Volume page label fix).**
   Headline age on the tile, "volume X.Xx since the headline" in the tooltip and side panel, and story flags on the volume curve. All client-side from data already delivered. Fixes the "Unexplained vol" mislabel (F1) on the Volume page at the same time. Decided Dec 15: hide the "Unexplained vol" label until this change ships. No detector, publisher or backend change, no deploy beyond the normal front-end push. Effort M. Test with the stored Dec 14 and Dec 15 files plus the story archive (section 7).
2. **Stable layout and "new since I last looked" (D2 + D3).**
   Removes mis-clicks and the 2-minute memory limit. Pure client. Effort S to M. Add the polite live region and reduced-motion rule from D13 in the same change.
3. **Urgency score and a "Needs attention" strip (D4), then the opt-in size toggle (D5).**
   The strip is low-risk and shows the parts of the score, so traders can trust or overrule it. Tile size by urgency waits for the backtest. Effort M for the strip, L for size.

Next in line: I3 (recent-window volume) and I4 (spike and options badge), both small and client-side; then I2 (price history in the curve) which is the one worthwhile backend change; then D12 (pre-open mode) together with the pending badge fix.

Not recommended now: sentiment (I10), a nested sector treemap (D11 second stage), an outbound TraFix ticket link (D10). Alert sounds are out of scope (decided Dec 15).

## 7. How to validate before building

- Replay: for Dec 14 and Dec 15, take alerts_cum/<date>.jsonl (read-only) and the day's Dow Jones stories for the same tickers from the story archive; compute I1 and D4 for each High story; list the top 20 per day by score and have Michael or a trader mark each "would have wanted to see" or "noise". Tune weights from that, not by taste.
- Check the I1 claim on some names: after a High story, how often does the ratio rise within 10 minutes (curve points) versus names with no story. Report as a plain table.
- For F2: count the ratio-crossing events per user watchlist per day, not just the union (the union is 1,458 names today).
- Visual: a Playwright capture before and after at four map sizes (the existing headline-fit capture fixture can be reused).

## 8. Safeguards for any build

- Production changes only after 6 PM ET and only with Michael's explicit go; a push or merge to main deploys automatically.
- No write to in4mdatabase; no use of the production access secrets for tests; amplify_outputs.json never committed.
- No edits to the detector (~/Documents/newsTrades) or ~/dowjones-runtime. Items that need new fields (I2, prevClose in D12) are publisher and AppSync schema changes; hand the field list to the detector owner as a request, do not patch the detector.
- Keep Heatmap I unchanged. Keep every new element behind the existing Heatmap II flag.
- Show the formula for any computed score. Label every number's time basis ("since 10:12 headline", "prev close", "delayed").

## 9. Decisions (Dec 15, 2:47 PM ET, Michael)

Michael answered the open questions. Recorded as given.

| # | Question | Decision | Effect |
|---|---|---|---|
| 1 | Do desks allow sound at all, or only visual alerts? | The desk does not allow sounds, only visual alerts. | Sound is out of scope. D9 is visual only (flash, tile marker, tab-title count). |
| 2 | How do the customers organise coverage: by sector, by client, by list? | By list. | D11 becomes list filter or grouping; sector grouping is replaced. |
| 3 | Is a pre-market price source available? | Not answered. | Still open; decides the gap display in D12. |
| 4 | Is the red High / amber Medium fill a customer requirement, or can the palette change? | Not a customer requirement, so it may change. | D6 can give importance and price direction separate colours, so red no longer means both High and a falling price. Mockup proposal: importance on an indigo scale (High indigo, Medium light indigo), price direction green up / red down only as arrow and day-change value. Contrast to be re-tested. |
| 5 | Should the Volume page's "Unexplained vol" label be hidden until I1 ships? | Yes, it can be hidden. | Hide the label until the news-to-volume sequence (change 1) ships, then replace it with the real label. |
| 6 | Is the 90-minute half-life about right (from the mockup)? | Yes, about right. | D4 recency decay uses a 90-minute half-life as the default. |
