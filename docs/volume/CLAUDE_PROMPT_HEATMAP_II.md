# Claude Code prompt: build Watchlist Heatmap II and the Saturday test tools (local only)

Copy everything below the line into Claude Code, started in
`/Users/michaelwhite/Documents/jcnews/Amplify`.

---

You are working in the jcnews-amplify repo at `/Users/michaelwhite/Documents/jcnews/Amplify` on Michael White's Mac.
Your job: build **Watchlist Heatmap II** (a new screen: the existing watchlist heatmap plus a volume stripe on each news block) and the
**local test tools** for it, **entirely locally**. No AWS resources, no Amplify sandbox, no production deploy.

## 1. Read first
1. `docs/volume/HEATMAP_II_DESIGN.md`: **the source of truth for this task**. Read all of it. Section numbers below refer to it.
2. `docs/volume/VOLUME_PAGE_DESIGN.md` (the Volume page design), `docs/volume/LOCAL_RUN.md`, `docs/access/LOCAL_TESTING.md`, and `CLAUDE.md` in the repo root.
3. The code you will extend or imitate:
   - `src/WatchlistHeatmap.tsx`, `src/watchlistViz.ts`, `src/watchlistViz.css`, `src/WatchlistTimeline.tsx` (the `WatchlistVizProps`, `Segmented`, `useSavedWindow`, `EmptyFeed` it exports)
   - `src/App.tsx` (the views union, title map, nav list, the line ~611 view check, the `right-column--narrow` check, how `VolumePage` is lazy-loaded behind the flag, `volumeFeed`, `interestFeed`, `interestTickers`)
   - `src/volume/volumeModel.ts` (`tierOf`, `thresholdFor`, `normTicker`, `marketPhase`, `THIN_BASE`, `fmtRatio`, `fmtTimeEtMs`, `contrastRatio`), `useVolumeFeed.ts`, `volumeTransport.ts`, `volumeParts.tsx` (`VolumeSparkline`), `volume.css`, `flag.ts`
   - `amplify/functions/volume-ingest/types.ts` and `volumeCore.ts` (the `VolumeBatch` contract and `validateBatch`), `amplify/scripts/volume/dev-server.ts`, `devServerApp.ts`, `fake-publisher.ts`, `fakeModel.ts`
   - `tests/publish-article.mjs` (Michael's existing news test script) and `amplify/functions/news-query/handler.ts` (confirm `publishNewArticle` writes no database row and say so in your report)
   - `src/volume/__tests__/volumePage.test.tsx` and `volumeModel.test.ts` (test style, the CSS stub)

If the design doc and the code disagree, or the doc is unclear, **do not guess**: list the conflict in your final report and choose the safest reading
(smallest change, flag off = no change). Say which you chose.

## 2. Hard rules
- **Branch:** this work builds **on top of `feature/volume-page`** (the Volume page, dev server and feed hook must exist). Run `git status`, `git branch --show-current` and `git log --oneline -5` first.
  Expected: on `feature/volume-page`, HEAD `d8a365a` (or a later commit of the same branch), working tree clean apart from untracked files under `docs/volume/`. Create a new local branch
  `feature/heatmap-ii` from it and work there. If `feature/volume-page` is missing, or the tree has other uncommitted changes, **stop and report** instead of continuing.
- **Never** push, merge into `main`, rebase onto or force anything. A merge to `main` auto-deploys production. Commit in small logical commits on `feature/heatmap-ii` only
  (the docs/volume files that are untracked may be committed with your first commit).
- **Never commit `amplify_outputs.json`** (root or `amplify/`; both are gitignored). Do not edit or print it. Before every commit run `git status` and `git diff --cached --name-only` and check it is not staged.
- **Never print, log or copy secrets or `.env` values.** Do not print the AppSync URL or any AWS credential.
- **Never touch** the production database `in4mdatabase` or the production secrets `jcnews/access/jwt` / `jcnews/access/link-hmac`.
- Do not run `ampx`, `amplify`, `aws`, or any deploy/sandbox command. **Do not run `tests/publish-article.mjs`** (it publishes to production AppSync; Michael runs it himself).
  Your own `publish-volume.mjs` and its tests must work with no AWS credentials and must **refuse any URL that is not localhost / 127.0.0.1**.
- **Do not edit anything under `~/Documents/newsTrades`** (the detector is owned separately). You may **read** `~/Documents/newsTrades/live/alerts/*.csv`, `alerts_cum/*.jsonl` and `replay/cumvol/*` (read-only) for realistic data.
- No chart library and no new runtime dependency. Hand-built CSS (SVG only if you need it). The test script uses Node built-ins only (Node 18+ `fetch`).
- **Do not change the behaviour or markup of the existing Watchlist Heatmap** when the new optional props are absent. Do not change the Timeline, Watchlist table, Volume page or news views.
- Do not start the real detector, and do not add anything to `extra_symbols.txt` or any file outside this repo.

## 3. What to build, in order (tests at each step)

Use `node:test` via `tsx`, like the existing tests. Pure logic goes in modules without React. New volume UI tests live in `src/volume/__tests__/` so `npm run test:volume` picks them up.

### Step 1: Stripe model (design sections 3.1-3.4, 4)
`src/volume/stripeModel.ts` (pure):
- `stripeFill(ratio)` = `clamp(0.5 + log2(ratio)/4, 0, 1)`; `STRIPE_MIN = 0.25`, `STRIPE_MAX = 4` as named constants (the range is a decision Michael may change). null/NaN/<=0 -> no fill (not 0.5).
  Document in a comment that this is deliberately **not** `barFraction` from volumeModel (square root, 6x cap, 1.0x at 41%).
- `stripeInfo(feed, ticker, nowMs)` -> `{ state, fill, tier, capped, ratio, thin, asOfMs, threshold, isWatch, firstCrossed, ticks, label, tooltip }` with states
  `ok | nodata | warmup | stale | closed | offline` (rules in 3.2). Uses `feed.state.latest`, `feed.watch`, `feed.phase`, `tierOf`, `thresholdFor`, `normTicker`. Only `cumRatio`, `detectedAt`,
  `firstCrossedAt12/2/5` and `baseCumVol` are read (do not depend on `pctChange` / `dayChangePct`).
- `stripeWidth(boxW, boxH)` (5/8/10 px; 0 under 44 px wide or 28 px high) and tick visibility rules (1.0x always; flag-level tick when height >= 60; 2.0x minor tick when height >= 80).
- Exact wording for `label` (the sentence appended to the box's aria-label) and `tooltip` as in 3.4, for every state.
Tests: items 1-4 of section 5 "Tests to add".

### Step 2: The stripe element and CSS (3.1-3.4)
`src/volume/VolumeStripe.tsx` + `src/volume/stripe.css`: track, fill (grows from the bottom, 600 ms ease, none under `prefers-reduced-motion`), tick lines, cap notch (▲) when capped,
diagonal hatching for no-data/warm-up, 55% opacity when stale, dashed outline when thin, `aria-hidden`, its own `title`. Fill colour by tier from the existing `--vol-t1/t2/t3` tokens (neutral slate below 1.2x). Never red or amber.
Import `./volume.css` from the stripe CSS (or the component) so the tokens exist. Check tick-vs-fill and tick-vs-track contrast (>= 3:1) in light and dark themes with `contrastRatio` in a test.

### Step 3: Make WatchlistHeatmap accept the stripe (section 2)
In `src/WatchlistHeatmap.tsx` add the optional props `stripe?: HeatmapStripe`, `windowKey?: string` (default `'watchlistHeatmapWindow'`), `subtitle?: ReactNode` exactly as in 2 (export the `HeatmapStripe` type). When `stripe` is given:
add class `has-stripe` and `--stripe-w` to the box, render `stripe.node(...)` inside it, append `stripe.label(ticker)` to the aria-label/title, render `stripe.side(ticker)` under the ticker name in the side panel.
Add the single CSS rule to `src/watchlistViz.css`. **Before changing the component, capture its rendered markup for a fixed feed** (`renderToStaticMarkup`; ResizeObserver/layout need a stub, see how volumePage.test.tsx stubs) into a committed fixture and add the byte-identical regression test (section 5 item 5). It must pass before and after the change.

### Step 4: The screen and the nav (section 2)
- `src/volume/WatchlistHeatmapII.tsx`: wrapper taking `WatchlistVizProps` plus `volumeFeed: VolumeFeed`; builds the `stripe` object with `stripeInfo` (memoised on `volumeFeed.version` and `nowMs`), the legend line and the status line, `windowKey='watchlistHeatmap2Window'`, and renders `WatchlistHeatmap`. The side-panel block shows ratio, tier, flag level and the first-crossed times; add `VolumeSparkline` only if its props fit without changing it.
- `src/App.tsx`: lazy import only when `VOLUME_PAGE_ON` (same as `VolumePage`), view key `watchlist_heatmap2` in the union, title map ("Watchlist Heatmap II"), nav button `WATCHLIST HEATMAP II` right after WATCHLIST HEATMAP (only when the flag is on), the line ~611 check, the `right-column--narrow` check, the render branch inside `<Suspense>`. **No second volume subscription**: use the existing `volumeFeed`.
- Update `.env.example` comment for `VITE_VOLUME_PAGE`.
Tests: items 6 and 8 of section 5 (render smoke with simulated volume as in volumePage.test.tsx; flag-off build check).

### Step 5: `tests/publish-volume.mjs` (section 6.2)
Plain Node, no dependencies, no AWS. Keep the pure parts (argument parsing, batch building, ramp steps, `--set` parsing, URL guard) in a small importable module so they are unit-tested. Build batches with the exact `VolumeBatch` field names and formats of `types.ts` (ticker "XXX US", UTC ISO, null not "", `status` block with `sessionDate`, `asOf`, `session`, `universeCount`, `medianRatio`, `countAtOrAbove`),
and **verify every batch it can produce passes `validateBatch`** in a test. Options exactly as in 6.2: `--ticker/--ratio`, `--set`, `--scene spread`, `--scenario ramp|fade` with `--from --to --steps --every`, `--clear`, `--event`, `--session`, `--date`, `--news`, `--crossed-at`, `--url`, `--dry-run`, `--replay FILE --speed N` (the replay reads the detector's JSONL, `.jsonl.gz` via `node:zlib`, read-only, and
reuses the repo's existing field normaliser/validator so the detector-name alignment lives in one place; if there is none yet, map `dayChangePct -> pctChange` and report it). Output: one line per batch, counts and ticker=ratio only.
Run it against the local dev server in a real end-to-end check (dev server up with the JSON-file store, publish, `POST /getVolumeSnapshot`, see the value) and in `--dry-run`.

### Step 6: Optional, backward-compatible extras to Michael's news script
In `tests/publish-article.mjs` add ONLY optional flags `--importance N`, `--source S`, `--headline T`. Defaults and the default endpoint behaviour must stay exactly as they are (importance "2", source rules, headline).
Do not run it. Verify with `node --check` and a unit test of the argument handling if it can be done without importing the AWS SDK (otherwise only `node --check` and say so).

### Step 7: Docs
Add to `docs/volume/LOCAL_RUN.md` a section "Watchlist Heatmap II and the Saturday test" with the exact commands of design section 6.3 (dev server, UI with
`VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 VITE_ACCESS_DEV_BYPASS=1 VITE_ACCESS_DEV_BYPASS_SOURCES="Reuters,Dow Jones,DowJones,Unlicensed"`, the localStorage watchlist snippet, the news script command, the volume script commands), what to expect at each step,
and the local-vs-AWS table. State plainly that the news script publishes to **production AppSync**. No secrets in the docs.

### Step 8: Prove the flag-off app is unchanged
- `npm run test:dj && npm run test:viewer && npm run test:access && npm run test:volume` all pass.
- `npm run build` with the flag unset passes and the main CSS is byte-identical to the build before your change (build once on `feature/volume-page` first and compare; Vite chunk names may differ, compare content).
- With the flag on, `VITE_VOLUME_PAGE=true npm run build` passes.
- Run the UI per the new docs section against the local dev server with `publish-volume.mjs` and, if a browser is available to you, check the acceptance criteria 2-7 by eye; if not, say which ones are covered only by tests.

## 4. Final report
Report:
- branch name and the list of commits (`git log --oneline feature/volume-page..feature/heatmap-ii`); confirm nothing was pushed or merged, `amplify_outputs.json` was not committed, nothing under `~/Documents/newsTrades` was changed, and `publish-article.mjs` was not run;
- every test command and the build results (flag off and on), and the markup-regression result;
- what you built, mapped to the steps above and to acceptance criteria 1-9 of the design;
- what is stubbed, simplified or not verified in a browser;
- conflicts or ambiguities found (including whether `publishNewArticle` writes anything) and how you resolved them;
- what remains for the AWS phase (AppSync schema deploy, DynamoDB table, IAM publisher, SQS queue on the ticker topic, detector publisher): Heatmap II itself needs no change when the transport is swapped.
