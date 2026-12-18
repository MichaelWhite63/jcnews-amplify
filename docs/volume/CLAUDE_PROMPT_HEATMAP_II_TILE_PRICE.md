# Claude prompt: Watchlist Heatmap II tiles show the stock price instead of the story count

Paste line for Michael: "Read docs/volume/CLAUDE_PROMPT_HEATMAP_II_TILE_PRICE.md and do it."

Repo: ~/Documents/jcnews/Amplify, branch feature/heatmap-ii (HEAD was c41fa9f when this was written). Commit locally only.
Written 2026-12-15 (Tuesday). Michael (07:53 ET): "The number on each news tile is reflective of the size of the tile; therefore, the number really isn't necessary. The number should be removed and replaced with the price of the stock."
The number is the High / Medium story count drawn in each section of a Heatmap II news box (".viz-n"). Replace it with the stock's last price, formatted like "$123.45".

## What the investigation already found (verify each point; do not just trust it)

A. The count: src/WatchlistHeatmap.tsx line 210 draws `<span className="viz-n" style={{ fontSize: nSize }}>{n}</span>` in each High / Medium section (section() at lines 203-215), only when the box is not "small" (small = min(w, h) < 70, line 170). nSize = max(14, min(40, min(w, h) / 4)) (line 172). A box with both High and Medium stories has TWO sections and so two counts (e.g. "2" and "1"), each its section's own count; the box size follows High + Medium. The headline under the count is fitted by fitHeadline (src/heatmapHeadlineFit.ts lines 30-48), whose vertical room subtracts g.nSize + HL_GAP (line 44), so the count's font size decides how many headline lines fit. WatchlistHeatmap.tsx, heatmapHeadlineFit.ts and watchlistViz.css are shared with Heatmap I.
B. The price IS already in the client. Every cumVolume event carries "price" (the detector's last trade price at that poll): the detector's make_payload writes price=_f(price, 4) (~/Documents/newsTrades/live/bin/lv_cumvol.py lines 218-226); the publisher passes it through (amplify/scripts/volume/publisher/normalize.ts line 29 copies every ALERT_FIELDS key, and "price" is in ALERT_FIELDS, graphqlDoc.ts line 13); the backend validates it (amplify/functions/volume-ingest/volumeCore.ts line 187); the schema has it (amplify/data/resource.ts line 255, VolumeAlert.price). It reaches the browser in getVolumeSnapshot "latest" (latest cumVolume alert per ticker, resource.ts lines 305-311 and 331-340; service.ts lines 48-61) and in onVolumeBatch. The client keeps the newest event per ticker in state.latest (volumeModel.ts applySnapshot / applyBatch; mergeLatest at volumeCore.ts lines 249-258). The Volume page already shows it: src/volume/VolumePage.tsx line 312 `{a?.price != null && <span>${a.price.toFixed(2)}</span>}`.
C. Evidence from the detector's 2026-12-14 file (alerts_cum/2026-12-14.jsonl, read-only): 9,162 cumVolume lines (897 cross, 7,609 update, 656 clear), all with a price, covering 751 tickers. Last prices: CMG 37.73 (15:59, cumRatio 3.249), ORCL 99.05 (15:55, 2.089), BA 152.27 (15:47, 3.165). Watchlist names that never crossed 2.0x had NO event: PFE, MU, MRK, PLD, NVT and IFF had 0 cumVolume events that day, so no price. Of the 751 tickers, the last event of the day was before 15:00 for 426, so a non-watchlist name's "last price" can be hours old even at the close.
D. Ticks: watchlist names (in the detector's data/extra_symbols.txt) get a "tick" event once a minute from 09:45 ET with the same fields, price included (shadow files alerts_cum_shadow/2026-12-11_tick_T*.jsonl: 52 ticks, all with price). At 07:58 ET on Dec 15 the managed block in extra_symbols.txt was still empty (the SQS feed's first run is 09:10), and no alerts_cum file for Dec 15 existed yet.
E. No other price source: the AppSync schema has no quote or price query (Security has no price field, resource.ts lines 81-97); no Massive / Polygon / quote call exists in src or amplify. prev_close is used by the detector to compute dayChangePct but is not sent.
F. Phases (marketPhase, volumeModel.ts lines 277-292): before the open on a weekday, the newest stored session is the previous day and the phase is "premarket". From 09:30 until today's first status arrives the phase is "offline"; after today's status arrives and before 09:45 it is "warmup". After 16:00 it is "closed". When today's first batch arrives, resetForDate clears state.latest (volumeModel.ts lines 136-144), so yesterday's prices disappear at that moment.
G. What the tile shows today besides the count:
   - Gauge (right edge): hatched, no fill, in premarket / warmup ("Volume is scored from 9:45 AM ET."), offline / loading, and for a name with no usable ratio (stripeModel.ts lines 198, 221-226; stripe.css lines 60-61). Otherwise filled by ratio; "stale" = delayed, "closed" = final.
   - Day change: in the ticker badge when it fits, else a bottom-left pill (boxDayChange.ts), from dayChangeFor (volumeModel.ts lines 165-171), which returns null unless the phase is live, stale or closed AND the name has a usable cumRatio. So before the open no day change is shown, and a name with no volume record never shows one.
   So a price shown before the open sits next to a hatched gauge and no day change: it must be visibly marked as the previous close, or it looks live.

## What price can be shown

- (a) Market hours: the price of the ticker's newest cumVolume event in state.latest, i.e. about once a minute for watchlist names that tick (from 09:45), or the last cross / update / clear for other names (can be old: see C).
- (b) Pre-market (and on weekends, when the newest session is the last trading day): the previous session's last recorded price for that ticker, labelled "prev close" and dimmed. Between 09:30 and today's first data, and in warm-up before the first event, the same, or a dash once today's session has reset the state. After the close: the session's last recorded price; when the session date is today, no "prev close" label.
- (c) Watchlist names with no volume record: no price is available anywhere in the client, so the tile shows a dash. Once the watchlist feed fills extra_symbols.txt and ticks start at 09:45, those names get a price each minute.

## Hard rules (all of them apply)

- Stay on feature/heatmap-ii. Commit locally only. No push, merge, force-push or rebase. Check git status and git diff --cached --name-only before EVERY commit. Never stage or commit amplify_outputs.json.
- Do NOT commit this prompt file (leave docs/volume/CLAUDE_PROMPT_HEATMAP_II_TILE_PRICE.md uncommitted).
- No ampx, amplify or aws commands. Never run tests/publish-article.mjs. Never write to in4mdatabase. Never use jcnews/access/jwt or jcnews/access/link-hmac. Never print secrets, tokens, links or queue URLs.
- Never write the customer's email address into any file, test, doc, commit message or your report.
- No edits under ~/Documents/newsTrades or ~/dowjones-runtime (read-only).
- Do not touch running processes or live data: the detector, the volume publisher, the watchlist SQS LaunchAgent, the dev server on 127.0.0.1:8790, vite on 5173, local-dev/volume/. Vite hot-reloads your edits into Michael's open page; that is fine, but do not restart anything. Use scratch folders and other ports if you need a server.
- No backend change in this task (see the optional section at the end, which you must NOT implement).
- Heatmap I and the flag-off build stay byte-identical. WatchlistHeatmap.tsx, heatmapHeadlineFit.ts and watchlistViz.css are shared with Heatmap I: do not change their output for Heatmap I. Any new prop or hook must be optional and absent for Heatmap I; new CSS lives in a stylesheet imported only by the lazy Heatmap II chunk (src/volume/*.css) or is scoped so Heatmap I never matches it. The regression fixture test (src/volume/__tests__/heatmapRegression.test.ts) must pass unchanged; do not re-capture fixtures.
- All tests and both builds pass: npm run test:dj, test:viewer, test:access, test:volume, test:news, npm --prefix amplify run test:volume, tsc at the root and with -p amplify, npm run build with the flag off and with VITE_VOLUME_PAGE=true. (npm run lint fails today for lack of an ESLint config; leave it and say so.)

## Step 1: confirm the starting point

1. Read the files named in A-G and confirm or correct each point, with file:line.
2. Render Heatmap II markup in a node test (renderToStaticMarkup, as in heatmapII.test.ts / heatmapHarness.ts) with a feed that has prices, and list which boxes contain "viz-n" and what they show. Do not start a browser against the live page.

## Step 2: replace the count with the price (Heatmap II only)

1. Remove the story count from every Heatmap II section. In its place show the stock price once per box, formatted "$123.45" (a "$", two decimals, thousands separator for prices of 1,000 and above, e.g. "$1,234.50"; one shared formatter, e.g. fmtPrice in a new src/volume/boxPrice.ts). Put the price in the box's largest section (ties: the High section); the other section of a split box shows no count and no second price. Keep the same font size rule as the count (nSize) unless the price would not fit the section's width left of the gauge; then shrink it, and if it still cannot fit, show the dash.
2. No price known (no cumVolume record for the ticker in state.latest, price null, or not a finite number > 0): show a dash "–", never "0", "$0.00" or an empty slot.
3. Stale or previous-close price: when the stored session is an earlier day (phase premarket, or closed / offline with state.sessionDate before today), show the price dimmed with a small "prev close" label. When the feed is delayed today (phase stale), dim the price without "prev close". When the phase is closed and the session is today, show the price normally. Put the rule in one pure function that takes the feed state, the phase and today's ET date and returns { text, kind: 'live' | 'prevClose' | 'stale' | 'none' }. The price and label must stay readable on the red (#dc2626) and amber (#f59e0b) fills: check contrast (4.5:1) and put the numbers in the report.
4. Keep the headline text and its fitting unchanged: give the headline fitting the same nSize it gets today (the price uses the count's slot and height), so the same headlines appear with the same lines. If the "prev close" label would take headline room, place it so the fitting does not change, or drop the label on boxes where it would (the dimming stays). Keep box size, order and colour logic unchanged (still High + Medium counts). Keep the ticker badge, the day-change badge / pill, the gauge and the side panel unchanged. Small boxes (min(w, h) < 70) show no count today: leave them as they are (no price).
5. Day-change pill placement (boxDayChange.ts lines 105-106) checks clearance from the centred count; the price now sits there and is wider. Make the Heatmap II check use the price's box (plus its label) instead of the count's, without changing any shared output, and keep the pill clear of the price.
6. Accessibility: the box aria-label (WatchlistHeatmap.tsx line 178) already says the High / Medium counts, so screen readers keep the counts; add the price to the Heatmap II box label through an existing optional hook if one fits (e.g. stripe.label), e.g. "Price $123.45." or "Previous close $123.45.". Do not change the label for Heatmap I.
7. Data: read state.latest.get(normTicker(t))?.price from the App-level volume feed already passed to WatchlistHeatmapII (no new request or subscription). Do NOT gate the price on cumRatio the way dayChangeFor does: a record with a price but a null ratio still has a price.
8. Pass the price into the shared component through an optional Heatmap II-only hook (e.g. a new optional field on HeatmapStripe, or an extension of stripe.box), absent for Heatmap I, so Heatmap I keeps drawing its counts.

## Step 3: tests

Add or update tests (node --import tsx --test, the style of src/volume/__tests__):
- formatter: 37.73 -> "$37.73", 1234.5 -> "$1,234.50", null / undefined / 0 / negative / NaN -> dash;
- the staleness rule: premarket with yesterday's session -> prevClose (dimmed, labelled); live today -> live; stale -> stale; closed today -> normal; no record -> none;
- Heatmap II markup: no "viz-n" count on Heatmap II boxes; the price appears once per box, also on a split High + Medium box; dash when no price; "prev close" label before the open; small boxes unchanged;
- headlines: the fitted headline text and line counts on Heatmap II boxes are the same as before the change for a fixture feed;
- the day-change pill stays clear of the price on a table of box sizes;
- Heatmap I: headlineLabel.test.ts and the regression fixture still pass unchanged, and Heatmap I markup still has its counts.

## Step 4: finish

1. Run every test and both builds listed in the hard rules; compare the build outputs with the previous byte-identical results.
2. Check git status and git diff --cached --name-only (no amplify_outputs.json), then commit locally (message e.g. "Heatmap II: stock price in place of the story count on news boxes").
3. Update docs/volume/HEATMAP_II_DESIGN.md with a short paragraph: the price replaces the count, where it comes from, the dash rule, the prev-close / stale labelling, and that names with no volume record show a dash.

## Optional (NOT part of this task; needs a backend or detector change, a deploy and Michael's explicit approval)

Do not implement any of this. Only say in your report whether it would help.
- Prices for names with no volume record, and fresher prices for names that stopped crossing: the detector could write a once-a-minute price for every watchlist name from 09:30 (ticks start at 09:45 today), or a price snapshot for all names. That is a detector change owned by News Predicting Trades, or a new backend field.
- A previous close field (prev_close exists in the detector but is not sent) would let the tile show the official previous close before the open instead of the last recorded price.

End with a report. The report must say: what you confirmed or corrected from the findings above; where the price appears on each kind of box (single section, split, small) and when a dash is shown; the prev-close / stale rule; the contrast numbers for the price and label on red and amber; whether headlines, box sizes and colours are unchanged; whether Heatmap I and the flag-off build are byte-identical; commits (git log --oneline from the starting HEAD); tests and builds (numbers); and confirmation that no running process, backend or live data file was touched.
