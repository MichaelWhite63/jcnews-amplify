# Claude prompt: Heatmap II volume-only tiles (watchlist names with 2.0x volume but no news)

---

You are working in /Users/michaelwhite/Documents/jcnews/Amplify on Michael White's Mac, on the local branch `feature/heatmap-ii`.
Michael asked for this, in his words:

> Have Claude add a small row of volume-only tiles under the map for names that have 2.0x volume but no news. They'd show the ticker and gauge on a neutral grey background, so it's clear there's no news behind them

Background: on Watchlist Heatmap II a box exists only for a ticker with High or Medium news in the selected window. A watchlist name
with heavy volume but no such news gets no box; it only appears, without its volume, in the grey line under the map
"No High or Medium news in the last 30 min: MSFT, COTY, …". On a quiet day (or a Saturday with only volume test messages) the page
can even say "No activity yet this session." while watchlist names are trading 2x or more. The new row makes those names visible.

## 1. Read first
1. `docs/volume/HEATMAP_II_DESIGN.md` (sections 2, 3 and 4: the screen, the gauge, the data flow) and `docs/volume/LOCAL_RUN.md`
   (section "Watchlist Heatmap II and the Saturday test"). `docs/volume/CLAUDE_PROMPT_HEATMAP_II_STRIPE_FIX.md` shows the last change.
2. The code:
   - `src/WatchlistHeatmap.tsx`: the optional `stripe`, `windowKey`, `subtitle` props and `HeatmapStripe`; the early return
     `if (feed.length === 0) return <EmptyFeed …/>`; the window state `useSavedWindow(windowKey)`; `counts = heatmapCounts(feed, sinceMs)`;
     the boxes from `squarify`; `counted = new Set(counts.map(c => c.ticker))`; and the quiet line
     `const quiet = [...new Set([...watching, ...feed.map(r => r.ticker)])].filter(t => !counted.has(t))` rendered as
     `<p className="viz-quiet">No High or Medium news {span}: <b>{quiet.map(displayTicker).join(', ')}</b></p>` (about line 152).
   - `src/volume/WatchlistHeatmapII.tsx` (the wrapper; it receives `Heatmap` as a prop and must keep only type-only imports of the
     shared watchlist modules, see the flag-off test in `heatmapII.test.ts`), `VolumeStripe.tsx`, `stripeModel.ts`
     (`stripeInfo`, `gaugeGeom`, `GaugeGeom`, `STRIPE_STALE_MS`, `feedStatusLine`), `stripe.css`.
   - `src/watchlistViz.ts` (`heatmapCounts`: only High/Medium stories in the window make a box), `src/WatchlistTimeline.tsx`
     (`WatchlistVizProps`, `EmptyFeed`, `windowStartMs`).
   - `src/volume/volumeModel.ts` (`WATCH_ON/WATCH_OFF` 1.2/1.1, `OTHER_ON/OTHER_OFF` 2.0/1.8, `thresholdFor`, `normTicker`, `fmtRatio`,
     `STALE_MS` 90 s), `useVolumeFeed.ts` (`volumeFeed.watch` is the viewer's watchlist from `interestTickers`; `state.latest` holds the
     newest cumVolume event per ticker, including its `eventType`), and `mergeLatest` in `amplify/functions/volume-ingest/volumeCore.ts`.
   - `src/App.tsx`: `watchlist_heatmap2` renders `WatchlistHeatmapII` with `feed={interestFeed}`, `watching={interestTickers}`,
     `volumeFeed={volumeFeed}`, `Heatmap={WatchlistHeatmap}`.
   - `tests/publish-volume.mjs` / `tests/publishVolumeLib.mjs` (flags) and the tests in `src/volume/__tests__/`
     (`heatmapHarness.ts`, `heatmapII.test.ts`, `heatmapRegression.test.ts`, fixture `fixtures/watchlistHeatmap.main.json`).

If this file and the code disagree, do not guess: choose the safest reading (smallest change, flag off and Heatmap I unchanged) and
list the conflict in your final report.

## 2. Hard rules
- Local only. Stay on `feature/heatmap-ii`. Run `git status`, `git branch --show-current` and `git log --oneline -5` first. Expected: branch
  `feature/heatmap-ii`, HEAD `732303d` or a later commit of that branch, no uncommitted changes to tracked files. If not, **stop and report**.
- Commit in small logical commits with clear messages, on `feature/heatmap-ii` only. **Never** push, merge into `main`, rebase or force anything
  (a merge to `main` auto-deploys production).
- Do not run `ampx`, `amplify`, `aws`, or any deploy/sandbox command. **Never run `tests/publish-article.mjs`** (it publishes to production
  AppSync; Michael runs it himself).
- **Never stage or commit `amplify_outputs.json`** (root or `amplify/`). Before every commit run `git status` and `git diff --cached --name-only`.
- Never print, log or copy secrets, `.env` values, the AppSync URL or AWS credentials. Never touch `in4mdatabase`.
- **No edits under `~/Documents/newsTrades`.**
- No new runtime dependency, no chart library. Tile CSS goes in `src/volume/` (e.g. `stripe.css` or a new file imported only from the lazy
  Heatmap II chunk), never in `src/watchlistViz.css` or other main CSS.
- **Heatmap II only.** The original Watchlist Heatmap, the Timeline, the Watchlist table, the Volume page and the flag-off build must not change:
  `src/volume/__tests__/heatmapRegression.test.ts` with fixture `fixtures/watchlistHeatmap.main.json` must still pass, and the flag-off main CSS
  must stay byte-identical. Any new prop on `WatchlistHeatmap` is optional and, when absent, must render exactly today's markup, including the
  empty-feed case (`"empty"` in the fixture).

## 3. What to build

### 3.1 Which names get a tile
Candidates are the names in the grey quiet line of Heatmap II for the **current window** (`quiet` above: `watching` plus feed tickers that have no
High/Medium box in that window). Restrict to the viewer's watchlist: `normTicker(t)` must be in `watching` (the `interestTickers` list passed as
`watching`). Names that only appear because they are in the feed but not watched do not get tiles.

A candidate gets a tile when its latest `cumRatio` from the volume feed (`state.latest.get(normTicker(t))?.cumRatio`) is **>= 2.0**.
Use shared named constants in a pure module (e.g. `src/volume/volumeOnlyModel.ts`): `VOLUME_ONLY_MIN_RATIO = 2.0` and
`VOLUME_ONLY_KEEP_RATIO = 1.8` (use `OTHER_ON` / `OTHER_OFF` from volumeModel if that reads better, and say so).

Hysteresis, so tiles do not flicker around 2.0x (same idea as the detector's clear at 1.8x):
- A name that is **not** showing becomes a tile only at >= 2.0.
- A name that **is** showing stays while its ratio is >= 1.8. It leaves when the ratio drops **below 1.8**, or when its latest event is a
  `clear` (`eventType === 'clear'`), or when it has no usable ratio any more.
- A name that gets High/Medium news in the current window gets a box on the map (with its gauge) and its tile disappears at the same time.
- Keep the "showing" memory per window in the Heatmap II wrapper (a ref holding the previous tile set per window key is fine). After a page
  reload or when coming back to the screen the memory is empty, so a name at 1.9x then shows only if it is >= 2.0; say so in the report.
- Phases: no tiles while the feed is `loading`, `offline`, `premarket` or `warmup`, or when the ratio is null. In `live`, `stale` and `closed`
  the tiles follow the rules above (closed = final ratios).
- Sort tiles by ratio descending, ties by ticker A–Z.

### 3.2 Placement and the quiet line
- The row sits **under the map** (below `.viz-heat-layout`), directly above the quiet line.
- Row title: **"Volume, no news"** with a short note, e.g. "Watchlist names at 2.0x volume or more with no High or Medium news {span}."
- Names shown as tiles are **removed from the quiet line**, so no name is listed twice. The quiet line keeps all the other names, in its
  current order and wording. If every quiet name became a tile, do not render an empty quiet line.
- The row must also appear when `feed` is empty (Saturday before any news): today `WatchlistHeatmap` returns `EmptyFeed` early in that case.
  On Heatmap II only, when the row has tiles, show the page with the "No High or Medium stories {span}." / empty map and the row underneath
  instead of only "No activity yet this session.". When there are no tiles, keep exactly today's empty message. Heatmap I and the flag-off
  build keep today's empty message in every case.
- Suggested wiring (you may choose another that meets the rules): an optional prop on `WatchlistHeatmap`, e.g.
  `volumeOnly?: { render(ctx: { quiet: string[]; span: string; win: Win }): ReactNode }`, rendered by Heatmap II's wrapper. The heatmap passes it the
  quiet names and the current window; the wrapper decides the tiles and returns the row (or null). The quiet line filters out the names the
  wrapper reports as tiled (e.g. a callback or a set returned through the same prop). Keep the heatmap's news logic, box layout and side panel unchanged.
- The row follows the window control: a name whose only High/Medium news is older than the 30 min window can be a tile in "30 min" and a box
  in "Session".

### 3.3 The tile
- Small, fixed size (about 96 × 120 px), **neutral grey** background (theme tokens such as `--bg-secondary` / `--bg-card` with a
  `--border` outline). Never red or amber, which mean news importance, and no glow.
- Content: the ticker label (`displayTicker`), the **existing gauge** (`VolumeStripe` with `stripeInfo` for that ticker, and a fixed
  `GaugeGeom` that suits the tile: about 10–14 px wide, with the bold 1x line, thin 0.5x/2x lines, the flag notch and the ▲ cap above 4x),
  and the ratio as text (e.g. `2.6x`, `fmtRatio`). Same log2 scale as the boxes (1x half full, 2x three quarters, 4x full).
- A small caption **"No news"** on the tile (or in its tooltip if it does not fit).
- Tooltip / aria-label: `"MSFT: no High or Medium news {span}. Volume 2.6x normal, High (watchlist flag 1.2x), first at or above 2.0x at …, as of …."`
  Reuse the volume sentence from `stripeInfo(...).label`, and include the first-crossed 2.0x time when present. The tile is a button or has a role
  and label so keyboard and screen-reader users get the same text.
- Click: mirror the map boxes where reasonable. Clicking a tile selects it (visible outline) and shows its ticker and the existing volume block
  (`StripeSide`: ratio, tier, flag level, first-crossed times, sparkline) in the side panel, with "No High or Medium news {span}." instead of
  stories. Clicking it again, or clicking a map box, clears the selection. If showing it in the side panel needs changes to Heatmap I's
  behaviour, keep the tooltip only and say so in the report.
- At most **12** tiles are visible; more are replaced by a **"+N more"** item at the end (the N hidden names and ratios in its tooltip/title).
- Wraps onto more lines on narrow screens.

### 3.4 Stale and feed states
- A tile whose name is stale (`stripeInfo(...).state === 'stale'`: more than `STRIPE_STALE_MS` older than the feed's latest poll, or the feed
  phase `stale`) is drawn faded (55% opacity, like a stale gauge) with the same "(N min ago)" wording in its tooltip. Selection uses the last
  known ratio.
- Whole-feed states use the status line the page already shows (`feedStatusLine`: "Volume: delayed, last update …", "Volume feed not connected",
  "Volume: warming up …"). Do not add a second notice.

### 3.5 Tests (`node:test` via tsx, in `src/volume/__tests__/`)
Unit tests for the selection logic:
- 2.0 shows; 1.99 does not show when it was not showing;
- 1.9 after showing stays; 1.8 after showing stays; 1.79 hides;
- a `clear` event hides even at 1.9;
- a name with a High/Medium box in the current window is not a tile;
- a name not on the viewer's watchlist is not a tile;
- null ratio / loading / offline / warmup give no tiles; closed still gives tiles;
- stale names are flagged stale but still listed;
- sorted by ratio descending; the cap of 12 and "+N more";
- names in tiles are removed from the quiet list, the rest keep their order.
Render tests (reuse `heatmapHarness.ts`):
- Heatmap II with simulated or hand-made volume renders the row with the expected tiles, gauges and ratios; the quiet line no longer lists
  the tiled names; Heatmap II with an empty news feed and a 2.6x watchlist name shows the row;
- Heatmap II with no qualifying names renders no row;
- `WatchlistHeatmap` without the new prop (and the plain Heatmap I) still matches the fixture, including `"empty"`.
Then run: `npm run test:dj`, `npm run test:viewer`, `npm run test:access`, `npm run test:volume`, `npx tsc --noEmit`, `npm run build` with
`VITE_VOLUME_PAGE` unset (confirm the main CSS is byte-identical to a build of the current HEAD made before your change) and
`VITE_VOLUME_PAGE=true npm run build`.

### 3.6 Docs
- Add a subsection "Volume-only tiles on Heatmap II" to the Heatmap II part of `docs/volume/LOCAL_RUN.md`, with these Saturday steps
  (the dev server and UI started as in steps 1–3 there; before 9:45 AM ET add `--at 10:30`):
  1. Make sure MSFT US, AAPL US and GS US are on the local watchlist (add `'GS US'` to the localStorage snippet), then reload.
  2. Send volume only, no news:
     `node tests/publish-volume.mjs --set "AAPL US=2.6,MSFT US=3.4,GS US=1.5" --at 10:30`
     Expect: on WATCHLIST HEATMAP II a "Volume, no news" row with tiles for **MSFT 3.4x** then **AAPL 2.6x**; **GS** stays in the grey
     "No High or Medium news …" line; AAPL and MSFT are not in that line. WATCHLIST HEATMAP is unchanged. If no news has arrived at all,
     the row still shows under the empty map.
  3. Hysteresis: `node tests/publish-volume.mjs --ticker "AAPL US" --ratio 1.9 --at 10:31` → AAPL stays (above 1.8).
     `node tests/publish-volume.mjs --ticker "AAPL US" --ratio 1.7 --at 10:32` → AAPL's tile goes and AAPL returns to the quiet line.
     (Or `node tests/publish-volume.mjs --ticker "MSFT US" --clear --at 10:32` → MSFT's tile goes.)
  4. News moves a name into the map (Michael runs this himself; it publishes to production AppSync):
     `AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "MSFT US" --headline "[TEST] Microsoft volume tile check"`
     (a unique headline). Expect: MSFT gets a box on the map with its gauge, and its tile disappears.
  5. Stale: stop publishing for more than 90 s → the tiles fade with the gauges and the status line says "Volume: delayed …".
- Add a short note to `docs/volume/HEATMAP_II_DESIGN.md` section 8 (the open point "Stocks with volume but no news") saying it is now
  covered for watchlist names at 2.0x or more.

## 4. Final report
Report:
- branch and commits (`git log --oneline` of what you added); confirm nothing was pushed or merged, `amplify_outputs.json` was not staged,
  nothing under `~/Documents/newsTrades` changed, and `publish-article.mjs` was not run;
- every test command and build result (flag off, with the main CSS comparison, and flag on), and the markup fixture result;
- how the row is wired into `WatchlistHeatmap` (the new optional prop), how the empty-feed case is handled, and how hysteresis memory is kept;
- tile size, colours, click behaviour (side panel or tooltip only), and the cap;
- anything that departs from this spec, conflicts found, and what was not checked in a browser.
