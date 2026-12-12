# Claude Code prompt: build the Volume page (phase 1, local only)

Copy everything below the line into Claude Code, started in
`/Users/michaelwhite/Documents/jcnews/Amplify`.

---

You are working in the jcnews-amplify repo at `/Users/michaelwhite/Documents/jcnews/Amplify` on Michael White's Mac.
Your job: build **phase 1 of the Volume page, entirely locally**. No AWS resources, no Amplify sandbox, no
production deploy, no SQS queue, and no publishing from the real detector.

## 1. Read first
1. `docs/volume/VOLUME_PAGE_DESIGN.md`: **the source of truth**. Read all of it. Section numbers below refer to it.
2. `CLAUDE.md` in the repo root.
3. `docs/access/LOCAL_TESTING.md` (local auth: dev exchange server, localhost bypass, docker MySQL).
4. The existing code you will extend or imitate:
   - `src/App.tsx` (views, `activeView`, nav buttons, `interestTickers`, `interestFeed`, `nowMs`, subscriptions)
   - `src/WatchlistTimeline.tsx`, `src/WatchlistHeatmap.tsx`, `src/watchlistViz.ts`, `src/watchlistViz.css`
   - `src/newArticle.ts`, `src/viewer/handoff.ts`, `src/main.tsx` (title flash)
   - `amplify/data/resource.ts`, `amplify/backend.ts`, `amplify/functions/news-query/handler.ts`
   - `amplify/scripts/access/dev-server.ts` (the local dev-server pattern to follow)
   - `src/access/exchangeClient.ts` (the `VITE_ACCESS_DEV_API` local-mode trick)

If the design doc and the code disagree, or the doc is unclear, **do not guess**: list the conflict in your final
report and choose the safest reading (smallest change, flag off = no change). Say which you chose.

## 2. Hard rules
- **Branch:** create a new local branch `feature/volume-page` from the current local `main` (expected `f0229cf`,
  which is 1 commit ahead of `origin/main`). Check with `git status` and `git log --oneline -3` first. If `main`
  is not at `f0229cf`, or the working tree has changes other than the untracked `docs/volume/` folder, stop and
  report instead of continuing.
- **Never** push, merge into `main`, rebase onto or force anything. A merge to `main` auto-deploys production.
- Commit in **small logical commits on `feature/volume-page` only**.
- **Never commit `amplify_outputs.json`** (root or `amplify/`; both are gitignored). Do not edit it. Before every
  commit run `git status` and `git diff --cached --name-only` and make sure it is not staged.
- **Never print, log or copy secrets or `.env` values** (including `local-dev/access.env`).
- **Never touch** the production database `in4mdatabase`, or the production secrets `jcnews/access/jwt` and
  `jcnews/access/link-hmac`. Phase 1 needs no database and no AWS credentials at all.
- Do not run `ampx`, `amplify`, `aws`, or any deploy/sandbox command.
- **Do not edit anything under `~/Documents/newsTrades`** (the detector is owned separately). You may **read**
  `~/Documents/newsTrades/live/alerts/*.csv` (read-only) for realistic `spike5m` data. Build only against the
  agreed `VolumeAlert` contract in section 4.1 of the design doc.
- Do not add a chart library. Everything is hand-built SVG/CSS (section 7 of the doc). Do not add other new
  runtime dependencies unless unavoidable; if you need a dev dependency (for example a WebSocket library for the
  local dev server), prefer Node built-ins and explain any addition in the report.
- Do not change existing behaviour of the Timeline, Heatmap, Watchlist or news views, except adding the volume
  chips described below, and only when the flag is on.

## 3. What to build, in order (tests at each step)

Use `node:test` via `tsx`, like the existing tests (`npm run test:dj` runs `src/__tests__/*.test.ts`). Put pure
logic in modules without React so it is testable.

### Step 1: Schema and handlers (section 4.1, 4.2, 4.4)
In `amplify/data/resource.ts` add, following the existing style (`publishNewArticle` / `onNewArticle`):
- `VolumeAlert` custom type with at least: `alertId`, `alertKind` (`spike5m` | `cumVolume`), `eventType`
  (`cross` | `update` | `clear` | `tick`), `ticker` ("XXX US"), `onWatchlist` (Boolean, informational only),
  `detectedAt` (AWSDateTime, UTC), `minuteEt`, `cumVol`, `baseCumVol`, `cumRatio`, `price`, `pctChange`,
  `firstCrossedAt12`, `firstCrossedAt2`, `firstCrossedAt5` (AWSDateTime or null), `newsPrior120m`, `newsHeadline`,
  `newsAt`, and the `spike5m` fields (`volMult`, `moveMult`, `ret5ExcessPct`, `ret5RawPct`, `vol5`, `baseVol5`,
  `strict10`, `optFlag`, `optDtdRatio`, `optContractsDtd`). Use Float for volumes (AppSync Int is 32-bit).
- `VolumeStatus`, `VolumeBatch` (status + alerts), and a snapshot result type (latest alert per ticker, `status`,
  `curve` points, today's `spike5m` alerts).
- `publishVolumeBatch` mutation: **IAM only** (`allow.guest()`, like `publishNewArticle`).
- `onVolumeBatch` subscription for that mutation, and `getVolumeSnapshot` query: **session auth**
  (`allow.custom()`), same as the existing reader operations use for sessions. No per-user allow-list.
- Handlers in a new `amplify/functions/volume-ingest/` (or extend an existing function if simpler; justify it):
  pass-through for publish, `null` for the subscription event, snapshot read from the store. Keep the storage
  access behind a small interface so the same logic can run against DynamoDB Local now and DynamoDB later.
- Store design: DynamoDB, key `sessionDate#ticker` for latest state and curve, and each spike kept separately
  (section 2.10, 4.3). Do not create the table in AWS.
- These must **type-check and build** (`npx tsc --noEmit` in `amplify/` if available, and `npm run build`).
  **Do not deploy.** Unit-test the pure parts of the handlers (validation, batch reduction, snapshot shaping).

### Step 2: Local ingest path (section 6, Stage L1)
Create `amplify/scripts/volume/dev-server.ts`, modelled on `amplify/scripts/access/dev-server.ts`
(Node `http`, bound to `127.0.0.1`, CORS only for `http://localhost:5173`):
- `POST /publishVolumeBatch`: accepts a batch `{ status, alerts: VolumeAlert[] }`, validates it, updates the
  store, and pushes the batch to connected local UI clients.
- `POST /getVolumeSnapshot` (or `GET`): returns the snapshot for page load/reload (section 2.6 startup order).
- Live updates to the UI: Server-Sent Events (`GET /events`) or WebSocket; pick one and document it.
- Store: **DynamoDB Local in Docker** (for example `amazon/dynamodb-local` on port 8000, created by the script or
  a documented `docker run`). If Docker is not running, say so and support a JSON-file store fallback behind the
  same storage interface, so the rest can still be tested. Never point at any AWS table.
- Reuse the batch-reduction and snapshot logic from Step 1 rather than duplicating it.
- Tests: validation rejects bad batches; reducer keeps latest state per ticker; snapshot returns watchlist names
  plus top market names and today's spikes.

### Step 3: Replay / fake publisher (section 6, Stage L3-L4)
Create `amplify/scripts/volume/fake-publisher.ts` (run with `npx tsx`):
- Sends realistic batches to the dev server over HTTP, one per simulated 15 s poll (speed adjustable, e.g.
  `--speed 10`).
- Uses the exact field names, types and formats of section 4.1: ticker "XXX US", UTC ISO timestamps, null (not
  "") for missing values, `alertKind`, `eventType`, `onWatchlist`, `firstCrossedAt12/2/5`, `status` block
  (`sessionDate`, `asOf`, `session`, `universeCount`, `medianRatio`, `countAtOrAbove`).
- Produces: `cumVolume` events `cross` / `update` / `clear` / `tick` (ticks once a minute for watchlist symbols),
  and `spike5m` events. Model the scale on the replay figures: ~2,800 names, ~48% crossing 1.2x, ~18% crossing
  2.0x on a normal day (section 2.9).
- May read `~/Documents/newsTrades/live/alerts/*.csv` **read-only** to turn real `spike5m` rows into events
  (CSV columns: `date,time_et,ticker,vol_mult,move_mult,ret5_excess_pct,ret5_raw_pct,price,vol5,base_vol5,strict10,opt_flag,opt_dtd_ratio,opt_contracts_dtd,news_prior_120m,...`;
  tickers there are bare, so add " US"; `Y`/`N` become booleans; blank becomes null). Otherwise generate them.
- Scenarios via flags: normal day, busy day, stale feed (stop sending), market closed, pre-open warm-up.
- A local watchlist file (list of "XXX US" symbols) stands in for the future SQS queue (section 5.1).
- Tests for the conversion of CSV rows and the batch shaping.

### Step 4: UI (sections 2, 3)
Behind the build-time flag **`VITE_VOLUME_PAGE`**, default off: only the exact value `true` turns it on, same
pattern as `VITE_SINGLE_TAB_HANDOFF`. Add `VITE_VOLUME_PAGE=false` to `.env.example` with a short comment.
When off: no VOLUME nav button, no chips, no title prefix, no volume subscription or dev-server calls.

Build, all hand-built SVG/CSS, reusing `viz-*` styles, `Segmented`, `useSavedWindow`, `timeTicks`, `fmtTimeET`,
`EmptyFeed` pattern, `displayTicker`, and the `nowMs` clock (section 1.8):
1. **Navigation:** add a `volume` view to the existing `activeView` union, title map, nav button list and the
   narrow-right-column check in `src/App.tsx` (section 1.4 notes these are repeated by hand; update all of them).
2. **Data hook** `useVolumeFeed()` at App level (section 2.6): in local mode (`import.meta.env.DEV` and
   `VITE_VOLUME_DEV_API`, like `VITE_ACCESS_DEV_API`) use the dev server snapshot + live stream; the AppSync path
   can be stubbed for phase 1 but must be structured so the sandbox phase only swaps the transport. Subscribe
   first, then snapshot, then replay buffered events. Buffer and flush to React state at most once per second.
3. **Watchlist membership (section 2.1, decided):** the viewer's own UI watchlist decides the threshold:
   localStorage `interestTickers` plus the server list (`getTickersOfInterest`). The UI applies the threshold.
   The event's `onWatchlist` is informational only.
4. **Thresholds (section 2.1):** watchlist stocks flagged at `cumRatio >= 1.2`, cleared below `1.1`; all other
   stocks flagged at `>= 2.0`, cleared below `1.8`. Same rule for page highlight, tab-title count and nav count.
5. **Ranked bullet bars (section 2.3):** one row per symbol, bar length = ratio (square-root scale, 6x cap),
   marks at 1.0x and at the row's threshold, tier colours cyan to magenta (not red/amber, which mean news
   importance; section 2.7), ratio number and tier marker always printed.
6. **Scopes:** Watchlist (default) and **Market top 100** by ratio (section 2.2, 2.9), with "Show more" up to 300.
7. **Detail pane:** cumulative-volume-vs-normal sparkline (SVG), crossed-at times from `firstCrossedAt12/2/5`,
   news in the prior 120 minutes with headline, and a link to the ticker's news (section 2.8).
8. **Ratio-by-time heatmap** (section 2.3), collapsible.
9. **Spikes (section 2.10):** diamond markers on ranked rows and on the sparkline, and a Spike feed panel.
   Spikes are visually distinct from cumulative flags and **do not** change tab-title or nav counts.
10. **Sorting and filtering** (section 2.4). Re-sorting at most every **5 seconds**, paused while hovering or
    with a selection.
11. **States** (section 2.5): loading, no watchlist, pre-market, 09:30-09:45 warm-up, live, stale (no batch for
    more than 90 s in market hours), market closed, detector offline, nothing flagged. Quiet watchlist names are
    listed **greyed**, even without ticks.
12. **Tab title** (section 3.4): `(N) JC News - TICKER`, where N = watchlist names currently flagged at >= 1.2x
    (cleared below 1.1x). Reset when N = 0, at session close, on a new session date, and on sign-out. It must not
    conflict with the single-tab handoff title flash (`src/main.tsx`, `src/viewer/handoff.ts`): use one title
    owner so the flash restores the prefixed title.
13. **Nav count** on the VOLUME button: watchlist names flagged at >= 1.2x.
14. **Chips** in the watchlist rows and the ticker header (section 3.2), flag-gated.
15. **Accessibility** (section 2.7): not colour-only, keyboard reachable rows, `prefers-reduced-motion`.

Pure logic module (for example `src/volume/volumeModel.ts`) with `node:test` tests covering at least:
threshold and hysteresis (watchlist and non-watchlist), tier assignment, ranking and top-100 cap, sort/filter,
stale detection, title count and resets, spike marker placement, batch reduction and snapshot merge.

### Step 5: Prove the flag-off app is unchanged
- `npm run test:dj`, `npm run test:viewer`, `npm run test:access`, plus your new volume tests.
- `npm run build` (with the flag unset) and confirm it passes.
- With `VITE_VOLUME_PAGE` unset or `false`, check in the browser or by code inspection that the rendered views,
  nav buttons and `document.title` behaviour are the same as on `main`.

## 4. Local run guide
Write `docs/volume/LOCAL_RUN.md` with exact commands to:
1. start DynamoDB Local in Docker (and what to do if Docker is not running; the JSON-file fallback),
2. start the local volume dev server,
3. start the fake publisher (each scenario),
4. start the UI with `VITE_VOLUME_PAGE=true npm run dev` (plus `VITE_VOLUME_DEV_API=...`), and how to sign in
   locally per `docs/access/LOCAL_TESTING.md`,
5. stop everything, and how to check the flag-off build.
Do not put secrets in the guide.

## 5. Final report
Report:
- branch name and the list of commits on it (`git log --oneline main..feature/volume-page`); confirm nothing was
  pushed or merged and `amplify_outputs.json` was not committed;
- test results for every test command and the build result;
- what you built, mapped to the steps above;
- what is stubbed or simplified (for example the AppSync transport, DynamoDB fallback);
- conflicts or ambiguities found in the design doc and how you resolved them;
- what remains for the sandbox / AWS phase (section 6, Stage S and P): real AppSync schema deploy, DynamoDB
  table, IAM publisher principal, SQS queue for watchlist symbols, detector publisher.
