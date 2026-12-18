# Claude prompt: show today's pre-market % change before the open (publisher, backend, UI)

Michael, Wed Dec 16 2026, 7:32 AM ET: "Instead of displaying yesterday's percentage price change display today's
pre-market percentage price change. NVDA was down yesterday but it is up pre-market. It is more important to know
what is happening today pre-market than what happened yesterday."

On Heatmap III this morning NVDA showed "▼ −3.6%" (the Dec 15 day change) and "$119.13 prev close". Google showed
NVDA pre-market at 121.19, +1.97 (+1.65%) against the Dec 15 close of 119.22. NPT's early shadow file for today has
the same picture: NVDA price 121.2399, prevClose 119.22, preMarketChangePct +1.694 at 07:34 ET.

## Goal
Before the open, wherever a day change or a price is shown, show **today's pre-market price and its % change
against the previous close**, not yesterday's day change. Label the price clearly as pre-market and show that
name's own tick time, e.g. **"$121.24 pre-mkt 7:34"** with **"▲ +1.7%"**. When a name has no pre-market tick yet,
show the previous close price labelled "prev close · no pre-market trade yet" and **no % change**. Never show
yesterday's change as if it were today's.

The data comes from NPT's pre-market ticks (News Predicting Trades, NPT-16). The spec is section 6 of
docs/volume/DETECTOR_PUBLISHER_INTERFACE.md (NPT's uncommitted edit; read it, do not edit or stage it).

## Where things stand (verify each file:line before changing anything)
**NPT spec (section 6, lines 120-173) and what the shadow output really contains**
- bin/lv_premarket.py appends one cumVolume tick per watchlist name per minute to alerts_cum/D.jsonl. Section 6
  line 167-169: the production default start is **07:00 ET** (not 08:30), through the 09:44 minute; from 09:45 the
  detector writes ticks as today.
- New fields on every line: prevClose, session ("pre" before 09:30, "rth" from 09:30), priceSource
  ("lastTrade"/"min"), priceAt (UTC ISO or null), preMarketVol, preMarketChangePct (lines 138-147).
- On pre ticks cumVol, baseCumVol and cumRatio are null, dayChangePct = preMarketChangePct, feed =
  "snapshot-premarket" (lines 149-151). A name with no price gets no tick; a name whose last trade is from an
  earlier day still gets a tick, and priceAt shows how old it is (lines 152-153).
- The shadow files use feed "shadow-premarket", not "snapshot-premarket". **Never key behaviour on feed** (the
  publisher drops it anyway). Key on session / the new fields / the time.
- From 09:30 to 09:44 the pre ticks carry session "rth" but still null ratios. Treat them as pre-open ticks.

**Publisher**
- amplify/scripts/volume/publisher/graphqlDoc.ts:11-16 ALERT_FIELDS lists the contract fields only.
- amplify/scripts/volume/publisher/normalize.ts:28-29 copies only ALERT_FIELDS, so all six new fields are dropped.
  :30 maps dayChangePct to pctChange; :32 turns an empty cumVolume eventType into "tick".
- amplify/scripts/volume/publisher/normalize.ts:60 and volumeCore.ts:163-211 validateAlert: unknown fields are
  ignored, nulls are accepted, there is no time-of-day gate, so pre ticks already pass validation.
- amplify/scripts/volume/__tests__/publisher.test.ts:66-72 checks parity between normalize.ts and
  tests/publishVolumeLib.mjs. Adding fields in normalize.ts alone will break it; decide how to keep it passing
  (update the lib in the same commit, or compare only the old fields) and say which.
- publisher/status.ts:10-19, 42-53: the derived status uses the publisher's clock; session is "pre" before 09:30
  and "open" from 09:30. Heartbeats run 09:00-16:30, but publisher.ts:426 sends whenever alerts are queued, so
  pre ticks from 07:00 are sent. Confirm with a test.
- The production publisher (PID 30425) runs the checked-out code. Do not touch it.

**Backend (amplify/)**
- functions/volume-ingest/types.ts:18-57 VolumeAlert has none of the new fields.
- functions/volume-ingest/volumeCore.ts:176-205 validateAlert builds the stored alert from known fields only, so
  the new fields are dropped here too, even if the publisher sends them.
- amplify/data/resource.ts:243-275 VolumeAlert custom type; :305-311 VolumeSnapshot; :331-340 getVolumeSnapshot.
  graphqlDoc.ts:30-35 PUBLISH_MUTATION selection set decides what onVolumeBatch subscribers receive.
- The store keeps each alert as JSON (dynamoStore.ts:30-31, 112), so new fields persist once they are on the type.
- **Session switch:** functions/volume-ingest/service.ts:47-48 returns the newest stored session when no date is
  given; putStatus moves the LATEST pointer forward (dynamoStore.ts:92-99, store.ts:65-66). The first pre tick of
  the day makes **today** the newest session. src/volume/volumeModel.ts:206-210 and :224-227 then reset the client
  state for the new date. Today holds only pre rows, whose cumRatio is null, so yesterday's closing ratios,
  gauges and curves disappear from the Volume page, Heatmap II and III at about 07:00. This must be solved (UI
  change 3.1).
- Ranking and flags with null ratios: volumeCore.ts:345-349 byRatioDesc sorts null as -1; volumeModel.ts:34-35
  nextFlag treats a null ratio as not flagged; :463-469 chipFor needs a flag and a ratio; buildRow :375, :386
  mark ratio null as noData. Check each, and check the Heatmap III alerts (heatmap3/alerts.ts:47-62, :96).

**UI**
- volumeModel.ts:14-16 OPEN_MIN 570, SCORING_START_MIN 585. :287-303 marketPhase: status.session "pre" gives
  "premarket" (:299); from 09:30 to 09:44 with today's status it gives "warmup" (:301).
- volumeModel.ts:156-166 noteDayChange / dayChangeOf keep the newest non-null pctChange. On pre ticks pctChange is
  the pre-market change, so this map mixes yesterday's and today's values unless it is made aware of pre ticks.
- volumeModel.ts:175-181 dayChangeFor (used by App.tsx:175 and :900 for the plain Watchlist Heatmap badges,
  WatchlistHeatmap.tsx:180) returns null unless the phase is live, stale or closed, and needs a usable ratio.
- heatmap3/viewModel.ts:71-76 pctFor: when basis.prev it returns dayChangeOf, i.e. yesterday's change. This is
  the −3.6% on the boxes. Used by Hm3Map.tsx:130, :145, :155 and WatchlistHeatmapIII.tsx:356.
- heatmap3/NeedsAttention.tsx:91-101 shows the change with " prev close".
- boxPrice.ts:33, :47-55 priceFor labels the price "prevClose" when the stored session is an earlier day or the
  phase is premarket (:52). Heatmap II (WatchlistHeatmapII.tsx:63-86, the tile price from commit 9d203bb) and
  Heatmap III (viewModel.ts:91) use it.
- heatmap3/preMarket.ts:36-39 isPrevSession; :41-53 sessionBasis banner ("Pre-market. Volume is scored from
  9:45 AM ET; values shown are the Dec 15 close."), shown at WatchlistHeatmapIII.tsx:243.
- Volume page: VolumePage.tsx:50-51 showsPriorSession treats premarket as prior only when st.session !== 'pre';
  :70-89 Banner; :258 the "As of" line; :367-368 the detail panel price and % change. The "% Chg" sort is
  VolumePage.tsx:40 and volumeModel.ts:405. Volume-only tiles: volumeOnlyModel.ts:57 and VolumeOnlyRow.tsx.
  Heatmap II side panel: WatchlistHeatmapII.tsx:77, :111, :144-165. Heatmap II status line:
  stripeModel.ts:255-260.
- Watchlist Vol chips (VolumeChip.tsx, chipFor) show a ratio only, no price or change. Check whether any
  Watchlist list row shows a price or day change; if so include it, if not say so in the report.

## Changes

### Commit 1: publisher
1. Add prevClose, session, priceSource, priceAt, preMarketVol and preMarketChangePct to VolumeAlert
   (types.ts) as optional-or-null fields, so old stored rows and old lines read as null (section 6 line 155).
   Name the per-alert session so it cannot be confused with VolumeStatus.session if that helps; if you rename,
   keep the wire name "session".
2. normalize.ts: carry the six fields. Validate them loosely in the publisher: a bad value in a new field becomes
   null rather than dropping the whole line (a price tick must not be lost because of one bad extra field).
   priceAt: normalise fractional seconds and +00:00 like the other times (normalize.ts:42).
3. graphqlDoc.ts: add the fields to ALERT_FIELDS (the completeness check at :23-28 requires it).
4. Keep parity with tests/publishVolumeLib.mjs passing (see above).
5. Tests: a pre tick line keeps all six fields; an old line without them gives nulls; pctChange still equals the
   pre-market change; invalid new-field values become null.

### Commit 2: backend and schema
1. resource.ts: add the six fields to VolumeAlert (prevClose, price, preMarketVol as Float; preMarketChangePct
   Float; session and priceSource String; priceAt AWSDateTime). Adding nullable fields is backward compatible.
2. volumeCore.ts validateAlert: keep and validate the six fields (numbers finite, session "pre"/"rth" or null,
   priceSource string or null, priceAt UTC ISO or null). Unknown or missing stays null. Do not reject a batch for
   a bad new field; null it.
3. Snapshot and subscription return the new fields (selection sets, handler mapping).
4. Session switch: confirm that today's pre ticks create today's session and that the snapshot for today returns
   the pre rows with the new fields. Do **not** change which session getVolumeSnapshot returns; solve the lost
   prior volume in the UI (3.1), unless you find a reason the UI cannot do it. If you choose a backend route,
   explain why in the report.
5. Pre rows never count as flagged, never add to the VOLUME nav count, never trigger a cross. Add tests with
   null cumRatio pre rows for ranking, flags, chips and snapshot selection.
6. Tests in amplify/functions/volume-ingest/__tests__ and scripts/volume/__tests__ (dev server round trip:
   publish a pre tick batch, read it back from the snapshot with all six fields).

### Commit 3: UI
1. **Keep the prior session's volume when today starts with pre ticks.** When the newest session is today and
   its rows are pre ticks (before 09:45, null ratios), the volume ratios, gauges, curves, spike list and
   dimming must still show the previous session's closing values, as they do today before the first tick.
   Page load: fetch today's snapshot, and when it is a pre-open session, also fetch the previous session with
   getVolumeSnapshot sessionDate = the previous weekday (walk back over a weekend or holiday until a session
   with data is found, at most 5 days). An open tab: when the first batch for today arrives, keep the previous
   session's volume state instead of dropping it (applyBatch volumeModel.ts:224-227, applySnapshot :206-210).
   From 09:45 today's regular ticks replace it as today. Keep this in one place so every view uses it.
2. **One pre-market price rule**, shared by every view, e.g. preMarketPriceFor(feed, ticker, nowMs):
   - Applies before 09:45 ET on a weekday while today's pre ticks are the newest data (and, for a name, until
     that name's first regular tick with a ratio arrives).
   - A name has a pre-market trade when its latest pre tick has a price and priceAt falls on today's ET date.
     If priceAt is from an earlier day, or the name has no pre tick, it has no pre-market trade.
   - With a pre-market trade: price = the tick's price, change = preMarketChangePct (fall back to
     (price / prevClose − 1) × 100 if it is null and prevClose > 0), time = priceAt in ET (fall back to
     detectedAt). Label "pre-mkt" before 09:30; from 09:30 to 09:44 use "live" instead of "pre-mkt", since
     session is "rth" then.
   - Without one: price = prevClose from today's tick if present, else the previous session's closing price;
     label "prev close · no pre-market trade yet" (short form "prev close" where space is tight, full text in
     the tooltip and aria-label); **no % change**.
   - Before the first pre tick of the day, on weekends and holidays, and whenever there is no pre-market data:
     the same fallback (prev close, no % change). This replaces showing yesterday's change before the open.
   - After 09:45: unchanged behaviour.
3. Apply it everywhere the day change or price shows before the open:
   - Heatmap III boxes: badge / meta change (Hm3Map.tsx), price slot, tooltip and aria-label.
   - Heatmap III Needs attention cards (NeedsAttention.tsx:91-101): replace "prev close" after the change with
     "pre-mkt".
   - Heatmap III side panel (WatchlistHeatmapIII.tsx:345-356): price with "pre-mkt HH:MM", change labelled
     "Pre-market change".
   - Heatmap II boxes and badges (WatchlistHeatmapII.tsx:61-86, WatchlistHeatmap.tsx:180), tile price (9d203bb),
     side panel and gauge tooltip (:77, :111, :144-165).
   - Plain Watchlist Heatmap day-change badges (App.tsx:175, :900).
   - Volume page detail panel price and % (VolumePage.tsx:367-368), the "% Chg" sort (volumeModel.ts:405), and
     the volume-only tiles' day change (volumeOnlyModel.ts:57).
   - Any Watchlist row that shows a price or change.
4. **Banners.** When today's pre ticks exist, say that the volume is the prior session but prices are live
   pre-market, e.g. Volume page: "PRIOR SESSION — Tue Dec 15 closing volume" with line 2 "Prices are live
   pre-market, with the change vs Tue Dec 15 close. Today's volume starts after 09:45 ET." Heatmap III banner:
   "Pre-market. Prices are live pre-market; volume values are the Dec 15 close (scored from 9:45 AM ET)."
   Keep the Volume page's amber PRIOR SESSION styling and Heatmap III's neutral banner (amber means Medium news
   on Heatmap III). Before the first pre tick keep the b626990 text. Heatmap II's status line may add "prices
   are live pre-market" in the same way. Do not change the Watchlist Vol badges' hide-vs-dim behaviour.
5. Small boxes: the "pre-mkt HH:MM" label must fit or fall back to the tooltip, as "prev close" does now
   (boxPrice.ts:107-183). Keep WCAG AA contrast (4.5:1) in both themes, and keep price-change colours on their
   existing backing so they stay readable on red / amber boxes.
6. Tests: pre tick present (before 09:30 and 09:30-09:44), no tick yet, priceAt from an earlier day, name
   missing from pre ticks, reload with today's pre session keeping prior volume, open tab receiving the first
   pre batch, 09:45 handover, weekend. Update the Heatmap II unchanged-markup fixture only if the before-open
   output must change, and say so.

### Local test path (dev server replay)
1. Add a small fixture of pre ticks under a gitignored folder (local-dev/volume/ is gitignored, .gitignore:40)
   or a small committed fixture with a few names including NVDA, laid out as <dir>/2026-12-16.jsonl (plus the
   previous day's closing ticks if needed for the prior-session volume).
2. Fixture source, read-only, copy only; never edit anything under ~/Documents/newsTrades:
   - ~/Documents/newsTrades/live/patches/premarket_2026-12-15/shadow_early_2026-12-16/2026-12-16_premarket.jsonl
     (NPT early shadow run today, 06:57 onward, feed "shadow-premarket")
   - ~/Documents/newsTrades/live/patches/premarket_2026-12-15/shadow_out/ (Dec 15 simulation)
   - today's main shadow output is planned in
     ~/Documents/newsTrades/live/patches/premarket_2026-12-15/shadow_2026-12-16/ (run_shadow_2026-12-16.sh)
   If you copy from these, copy prices only; never copy secrets, and do not commit the copied file unless it is
   small and holds only market data.
3. Replay into the dev server on port 8790 with a scratch store, e.g.
   (cd amplify && VOLUME_STORE=memory npx tsx scripts/volume/dev-server.ts), then
   (cd amplify && npx tsx scripts/volume/publish-detector.ts --target dev --dir <fixture dir> --date 2026-12-16 --from start --state-dir <scratch dir>).
   Use --target dev only, never appsync. Do not use the default state dir while the production publisher runs.
   The publisher stamps status with the real clock, so a replay after 09:45 will not look pre-market; say how
   you handled that (for example a fixture replay helper that sets the status time), without changing
   production behaviour.
4. Open the UI with VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true VITE_VOLUME_DEV_API=http://localhost:8790 npm run dev.
   Document the steps in docs/volume/LOCAL_RUN.md.

## Deploy notes (for the report, not for you to do)
- Deploy order matters: the backend/schema must be deployed **before** the production publisher is restarted
  with commit 1, because AppSync rejects mutation input fields that the schema does not define. Then the UI.
- The backend deploy and any publisher restart happen only after 6 PM ET with Michael's explicit go, after NPT
  confirms the shadow test (after 16:05 ET today). Target: before Thu Dec 17 07:00 ET.
- Before the backend deploy, the new UI must behave as today when the new fields are absent.

## Rules (standard)
- Stay on feature/heatmap-ii, commit locally only. No push, merge, force-push or rebase.
- No ampx, amplify or aws commands. Never run tests/publish-article.mjs.
- Never stage amplify_outputs.json. Stage only the files you changed (not the untracked docs/volume prompt files,
  not the plist example, not DETECTOR_PUBLISHER_INTERFACE.md).
- No edits under ~/Documents/newsTrades or ~/dowjones-runtime. Do not touch PID 30425 or the daemons.
- Never write to the production database. Never print secrets or the customer's email (use <customer-email>).
- All tests and both builds (npm run build, and VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true npm run build) must pass.

## Report
End with a report: the three commit hashes, files changed per commit, how the prior-session volume is kept after
today's first pre tick, the pre-market price rule and fallback as implemented, before/after text for each view
and banner, how the parity test was kept passing, the local replay steps and what you saw (or that you did not
check in a browser), test counts, build results, and anything left open.
