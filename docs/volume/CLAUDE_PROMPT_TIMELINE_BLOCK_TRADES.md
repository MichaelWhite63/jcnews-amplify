# Claude prompt: Watchlist Timeline with block trades (backend, Massive REST poller, Timeline UI)

Michael, Thu Dec 17 2026, 11:11 AM ET: "News will still be displayed as dots. Block trades can be an X."
Michael, Fri Dec 18 2026: default block threshold **≥ 50,000 shares**, "a number of shares. Not a dollar amount.";
"Start with option B" (poll Massive REST), "put in the documentation that the Massive REST poll may need to be
replaced with the sub-second real-time blocks."; X coloured by buy/sell direction; dashed X for dark-pool prints,
solid for all other blocks; a lane for tickers with block trades but no news; hover on an X or a news dot shows the
details; the news/detail panel on the right, as in the mockup.

The spec is docs/volume/TIMELINE_BLOCK_TRADES_DESIGN.md (untracked; read it in full, do not edit or stage it). All
design decisions there are final (section 8). This prompt turns it into three local commits.

## Goal
Show block trades on the Watchlist Timeline next to the news, on the same ticker lanes and the same time axis, so a
trader can see **when** a block printed relative to a headline (before it, right after it, or with no news on that
ticker). Timing only: never write "caused", "because of" or "driven by" anywhere in the UI or docs.

Three parts, three commits:
1. Backend: source-agnostic BlockTrade contract, publish / subscribe / read operations, dev-server support, tests.
2. Producer: Option B poller of Massive REST /v3/trades (and /v3/quotes for the side), publisher, fixture, docs, plist sample.
3. UI: X marks, tooltips, new controls, block-only lanes, right-hand detail panel on the Watchlist Timeline.

## Where things stand (verify each file:line before changing anything)
**Working tree (read first).** feature/heatmap-ii is at 75484f2. The working tree has **other people's uncommitted
work in progress**: staged deletions of Heatmap II files (src/WatchlistHeatmap.tsx, src/volume/WatchlistHeatmapII.tsx
and their tests/fixtures) and unstaged edits in ~47 files, including src/App.tsx, src/watchlistViz.css,
src/vite-env.d.ts, docs/volume/LOCAL_RUN.md and tests/publish-volume.mjs. Leave all of it exactly as it is: do not
revert, stash, unstage, re-stage or commit it. Commit with explicit paths only (git commit --only <paths>), never
"git commit -a" or "git add -A". Prefer new files over editing shared files that already carry uncommitted edits
(put Timeline block CSS in a new file, not src/watchlistViz.css). If you must edit a file that already has
uncommitted changes, say so in the report and stage only your own hunks (git add -p) or explain why that was not
possible.

**Timeline UI today**
- src/WatchlistTimeline.tsx (181 lines): default export WatchlistTimeline (:67) with props feed, nowMs, watching,
  displayTicker, renderStory (WatchlistVizProps :33-40). Segmented control (:18-30), WINDOWS / FILTERS / SORTS
  (:10-12), useSavedWindow('watchlistTimelineWindow') (:46-57, :68), EmptyFeed (:59-65). Window maths :82-90, lanes
  buildLanes(feed, { startMs, filter, sort }) :93, selection by row id :94-96. Toolbar :100-106, legend :107-113.
  Lanes :115-154: header row with viz-axis and "Latest headline"; each lane is viz-tk | viz-track (grid, now-line,
  dot buttons viz-dot-btn with title + aria-label) | viz-latest headline button. The story panel is **below** the
  lanes: viz-detail :156-171, hint :172-174.
- Rendered by src/App.tsx:862-869 (activeView === 'watchlist_timeline') with feed={interestFeed}. displayTicker
  strips " US" (App.tsx:686). The volume feed lives at App level (App.tsx:162-168) and is inert when
  VITE_VOLUME_PAGE is off; the Timeline itself is not behind that flag.
- src/watchlistViz.ts: levelOf :13-17, shownMs :23, Lane/LaneDot :27-41, buildLanes :43-67 (only tickers with news
  get a lane), timeTicks :70-77.
- src/watchlistViz.css: dots :16-20 (High 14px #f87171, Medium 11px #fbbf24, Low 8px var(--accent-hover)), ring and
  pulse :21-26; lanes grid 88px / track / latest :31; viz-track :43; viz-dot-btn 28px hit area :47; story panel
  under the timeline :50-56; heatmap side panel viz-side / viz-side-col :68-70 (the right-hand panel style to
  follow). The light theme is :root.light (src/index.css:36) / prefers-color-scheme (src/index.css:69).
- Tests: src/__tests__/watchlistViz.test.ts (run by npm run test:dj). There is no Timeline render test today.
- Bundle note: src/volume/heatmap3/headlineTip.ts:1-6 explains that a static import from a lazy chunk moved the
  shared watchlist modules (djStory, watchlistViz, WatchlistTimeline, watchlistViz.css) between chunks. Keep the
  block-trade UI imported the same way the Timeline is imported today, and check the build output chunk names.

**Backend today (volume operations to mirror)**
- amplify/data/resource.ts: VolumeAlert :243-282 (ticker "XXX US", times AWSDateTime UTC, volumes Float because
  AppSync Int is 32-bit), VolumeBatch :296-299, VolumeSnapshot :312-318. publishVolumeBatch :320-329 is IAM
  (allow.guest() in Gen 2 terms) with handler volumeIngest; onVolumeBatch :332-336 and getVolumeSnapshot :338-347
  are allow.custom() only (session via the Lambda authorizer). Auth modes :352-361.
- amplify/functions/volume-ingest/handler.ts: field dispatch :65-66; authorizeReader :51-57 rejects identity-pool
  (guest / Cognito) callers; publisherCheck :59 uses authorizePublisher against VOLUME_PUBLISHER_ARNS and fails
  closed. resource.ts of the function, dynamoStore.ts (pk "VOL#<date>", sk per kind, TTL 3 days :21-22), store.ts,
  service.ts, volumeCore.ts (validation, etParts), payloadLimits.ts (subscription ~240 KB, request/response ~1 MB).
- amplify/volume/volumeResources.ts: the DynamoDB table, lambda grant, and the Mac publisher's AppSync policy, which
  is scoped to .../types/Mutation/fields/publishVolumeBatch only (:9). A new mutation needs that field added to the
  policy (CDK, additive) — note it for the deploy, do not run anything.
- Tests: amplify/functions/volume-ingest/__tests__/schema.test.ts with generatedSchema.ts (renders the AppSync SDL
  offline), publisherAuth.test.ts, volumeCore.test.ts, store.test.ts, preMarket.test.ts, payloadLimits.test.ts.

**Local dev server and publisher today**
- amplify/scripts/volume/dev-server.ts: port 8790, VOLUME_STORE auto|dynamo|json|memory, SIGINT/SIGTERM exit.
- amplify/scripts/volume/devServerApp.ts: POST /publishVolumeBatch, POST /getVolumeSnapshot, SSE GET /events
  ("batch" events), GET /health; uses the same validate / ingest / read functions as the Lambda.
- amplify/scripts/volume/publish-detector.ts: --target dev|appsync|dev,appsync (required), --date, --from, --url,
  --profile (default jcnews-volume-publisher), --interval, --state-dir (default local-dev/volume/publisher-state,
  gitignored), --once; per-target cursor files <state-dir>/<date>.<target>.json; SIGINT/SIGTERM do one last send
  and exit 0; exit 2 bad configuration. publisher/targets.ts: dev posts to /publishVolumeBatch on loopback only;
  appsync signs with SigV4 (aws4fetch). publisher/credentials.ts resolves env keys or a profile, never logs values.
  publisher/graphqlDoc.ts lists the contract fields with a compile-time completeness check.
- amplify/scripts/volume/guest-auth-check.mjs: Phase B only, checks with guest credentials that publish and read
  are rejected; --outputs required; prints outcomes only.
- Watchlist file: the detector's ~/Documents/newsTrades/live/data/extra_symbols.txt holds **bare** symbols (AAPL),
  one per line, "#" comments and a managed block; the local scratch copy is
  local-dev/volume/watchlist/extra_symbols.txt (gitignored). News rows and VolumeAlert use "XXX US".
- Tests: amplify/scripts/volume/__tests__/devServer.test.ts, publisher.test.ts, publisherTargets.test.ts,
  watchlist.test.ts. Fixtures: tests/fixtures/premarket/2026-12-16.jsonl.
- The production volume publisher LaunchAgent (ai.jcnews.volume-publisher, wrapper
  ~/.local/bin/jcnews-volume-publisher.sh) refuses to start while any process matching
  'scripts/volume/publish-detector\.ts' is running. Name the new poller so it can never match that pattern, and do
  not touch that wrapper or agent.

## Design to implement (from TIMELINE_BLOCK_TRADES_DESIGN.md)

### BlockTrade contract (design section 4) — source-agnostic
| Field | Type | Meaning |
|---|---|---|
| tradeId | string, required | "<sessionDate>:<ticker>:<exchange>:<sequence or source trade id>"; dedupe key |
| ticker | string, required | "XXX US" form |
| timestamp | AWSDateTime, required | SIP time of the print (UTC) |
| size | Float, required | shares |
| price | Float, required | print price |
| notional | Float | size × price, information only |
| exchange | Int | SIP exchange id |
| isDarkPool | Boolean | reported off-exchange through a FINRA TRF |
| conditions | Int array | condition codes |
| pctAdv | Float, nullable | size as % of 20-day ADV; null when no baseline |
| source | String | "massive-rest" now, "tfa-ws" later; diagnostics only, the UI never branches on it |
| session | String | 'pre' (04:00-09:30 ET) / 'rth' / 'post' (16:00-20:00 ET) |
| side | String | 'buy' / 'sell' / 'unknown' |
| sideMethod | String, nullable | 'nbbo' / 'tick' / 'unknown' |
| correction | String, nullable | 'cancel' / 'correct' |

Operations: publishBlockTrades(sessionDate, blocks: [BlockTrade]) (producer only), onBlockTrades (subscription,
session only, no guests), getBlockTrades(sessionDate, tickers) (session only). Store by tradeId; a repeat is a
no-op; only watchlist names; retention one session like the volume data.

### Threshold (design section 3)
Producer keeps size >= 25,000 shares; UI default filter >= 50,000 shares. Strictly shares, never dollars. Notional is
shown but never decides what is a block or how big the X is.

### Marks, tooltips, controls, panel (design sections 2 and 8)
- News dots unchanged (sizes, colours, 2-minute glow, selected ring).
- X colour by side: buy #22c55e dark / #16a34a light; sell #f43f5e dark / #dc2626 light; unknown #94a3b8 dark /
  #64748b light. Dashed X = dark pool, solid X = lit. Size by shares: < 50,000 → 11 px; 50,000-99,999 → 14 px;
  100,000-249,999 → 17 px; 250,000+ → 20 px. Every X has a halo in the lane colour; an X in the same minute as a news
  dot on its lane is moved 9 px up.
- Hover tooltip on any X or news dot; marks on the same lane within about 2.5 minutes are listed together, each
  clickable. News dot: ticker, time, importance, headline, source. Block X: ticker, time ET, side and sideMethod,
  shares, price, notional (information only), venue and lit / dark pool, condition codes, % of ADV, and timing
  against the nearest headline on that ticker ("5m before High headline", "Same minute as High headline",
  "+4m after High headline", "No news on this ticker today").
- Toolbar: Window (unchanged), Show (unchanged news filter), Layers All / News only / Blocks only, Min block
  All blocks / ≥ 25k sh / ≥ 50k sh (default) / ≥ 100k sh / ≥ 250k sh, Sort (unchanged), Block-only rows Show / Hide
  (default Show).
- Legend adds: green solid X = Buy, lit; green dashed X = Buy, dark pool; red X = Sell (dashed = dark pool); gray X =
  midpoint / unknown side; "X size = shares".
- Right-hand detail panel replaces the panel below the lanes: clicking a dot, an X or a ticker name opens it with
  that ticker's headlines and blocks in one list, newest first; block items carry the X and a left rule in the
  block's side colour, with the side written out. Selecting a dot shows the story (renderStory); selecting an X shows
  the block's details.
- Block-only lanes: tickers with blocks (after the Min block filter) but no news get a lane labelled
  "No news — blocks only", shown by default.

### Buy/sell side (design section 9), done by the producer
1. NBBO test (sideMethod "nbbo"): latest quote at or before the trade's SIP timestamp from /v3/quotes/{ticker}.
   Price >= ask → buy; price <= bid → sell; strictly between → unknown.
2. Tick test (sideMethod "tick") when the quote is missing, stale, crossed or locked: price above the previous trade
   of the same ticker → buy, below → sell, equal → the previous trade's side, or unknown if none.
3. Otherwise side "unknown", sideMethod "unknown".
Late or special-condition prints keep their conditions.

## Commit 1: backend schema, validation, dev server
1. amplify/data/resource.ts: add custom types BlockTrade (fields above) and BlockTradeBatch
   { sessionDate, blocks } (and a getBlockTrades result type if needed, e.g. { sessionDate, blocks }). Add
   publishBlockTrades (IAM, handler volumeIngest, like publishVolumeBatch), onBlockTrades .for(publishBlockTrades)
   (allow.custom()), getBlockTrades(sessionDate, tickers) (allow.custom()). Additive only; do not change any
   existing type or operation.
2. Pure validation / normalization module, e.g. amplify/functions/volume-ingest/blockTrades.ts: validate each block
   (required fields, finite numbers, size > 0, UTC ISO timestamp, ticker normalised to "XXX US", side in
   buy/sell/unknown, session in pre/rth/post, correction null/cancel/correct); drop invalid blocks with a counted
   reason instead of rejecting the whole batch; ignore unknown fields; compute notional if missing; normalise
   fractional seconds and +00:00 like the volume code. A block with size < 25,000 is not stored (count it).
3. Store: keep blocks per session keyed by tradeId (e.g. pk "BLK#<date>", sk "BLK#<ticker>#<time>#<tradeId>"), in
   the memory store and the DynamoDB store, with the same TTL. Apply corrections by tradeId: cancel removes the
   block, correct replaces it. getBlockTrades returns the session's blocks for the requested tickers, time order,
   and the newest stored session when no date is given only if that matches getVolumeSnapshot's rule (check it).
4. Handler: dispatch the three new fields with the same publisher and reader checks as the volume fields.
5. Dev server (devServerApp.ts): POST /publishBlockTrades, POST /getBlockTrades, and SSE "blocks" events on
   /events for new blocks. Existing routes and volume behaviour unchanged.
6. guest-auth-check.mjs: add guest publishBlockTrades and guest getBlockTrades attempts (harmless 2000-01-01 data),
   both expected REJECTED. Do not run it (it talks to a deployed API).
7. amplify/volume/volumeResources.ts: add the publishBlockTrades field to the publisher's AppSync policy
   (additive). If the block store needs anything else (e.g. table access is already granted), say so.
8. Tests: validation (good block, missing fields, bad side, size < 25,000, unknown fields ignored), dedupe by
   tradeId, corrections, ticker filtering, handler auth (publisher allowed only for the configured ARN; guests
   refused on read and subscribe), schema test for the new fields' auth directives and input type names, dev-server
   round trip (publish blocks, read them back, SSE event received).

## Commit 2: Option B Massive REST poller and publisher (amplify/scripts/volume/)
1. New entry script, e.g. amplify/scripts/volume/poll-block-trades.ts, with helper modules in a new folder
   amplify/scripts/volume/blocks/ (client, cursor, filter, side, targets, state). Do not modify
   publish-detector.ts or its modules except to import shared, side-effect-free helpers (credentials, target list).
2. Header comment of the entry script: say that this is the Phase 1 producer (Option B), that **the Massive REST
   poll may need to be replaced later with sub-second real-time blocks** (such as TradeFlow Alert's tfa-live T.*
   WebSocket stream forwarded through SQS/AppSync), and that the BlockTrade contract is source-agnostic (same
   fields, same tradeId rule, only source differs) so the swap needs no backend or UI change; dedupe by tradeId lets
   both producers run side by side during a trial.
3. Watchlist: read the watchlist file read-only (--watchlist PATH; default the local scratch file
   local-dev/volume/watchlist/extra_symbols.txt; the detector file may be passed explicitly but is only read).
   Skip "#" lines and blanks, upper-case, dedupe, re-read each cycle so names added during the day are picked up
   (new names start at 04:00 ET of the session). Map bare symbols to Massive symbols for requests and to "XXX US"
   for BlockTrade.ticker. Never write anything under ~/Documents/newsTrades.
4. Polling: one cycle every --interval seconds (default 15, min 5). Per ticker GET /v3/trades/{ticker} with
   timestamp.gt=<last SIP timestamp>, order=asc, sort=timestamp, limit=50000, following next_url pages. Cursors per
   ticker: last SIP timestamp plus the trade ids seen at that timestamp, saved per session date and per target in
   --state-dir (default local-dev/volume/block-trades-state, gitignored). After a restart resume from the saved
   cursor; first run of the day starts at 04:00 ET. --from start|saved like the publisher if useful.
   Handle 429 / 5xx / timeouts with bounded back-off; one ticker failing never stops the others.
5. Filter: keep size >= 25,000 shares (constant MIN_STORED_SHARES = 25000). Keep prints with special conditions and
   pass conditions through. isDarkPool = true when trf_id is present. source = "massive-rest". session from the ET
   time of the print. pctAdv = size / 20-day ADV × 100 when an ADV is available (e.g. from the volume baseline or
   a cached daily aggregates lookup), else null; say which you chose.
6. Side: as in section 9 above, with /v3/quotes/{ticker} only for kept blocks (timestamp.lte=<trade SIP time>,
   order=desc, limit=1). Cache quotes. Note in the report whether quotes history covered the pre-market backfill
   (you cannot call Massive yourself if no key is available; then say it was not checked).
7. Key: read MASSIVE_API_KEY from the environment at runtime. Production will supply it from AWS Secrets Manager
   (tfa/massive, us-east-1) through a wrapper outside the repo, like the volume publisher wrapper supplies its URL
   from a mode-600 file. Never hardcode, print or log the key or request URLs that contain it (send it as an
   Authorization: Bearer header, and strip apiKey from any next_url before logging). Tests use a fake fetch and a
   fake key; tests never read secrets or the network.
8. Delivery: --target dev|appsync|dev,appsync, required, same meaning as publish-detector.ts; dev posts to
   POST /publishBlockTrades on loopback only; appsync sends the publishBlockTrades mutation signed with SigV4 using
   publisher/credentials.ts and VOLUME_APPSYNC_URL. Per-target queues, retries and cursors, so one target down never
   blocks the other. Split batches to stay under the payload limits. If the target answers that the field does not
   exist (backend not deployed yet), log one clear line and keep running / exit cleanly without crashing; say how.
9. Options: --target, --watchlist, --date YYYY-MM-DD, --from, --url, --profile, --interval, --state-dir, --once
   (one cycle, then exit), --stop-at HH:MM (exit 0 at that ET time), and a replay mode --replay FILE that reads a
   recorded fixture of trades/quotes instead of calling Massive (for local testing without a key).
   SIGINT/SIGTERM: finish or abandon in-flight sends within a bound, save cursors, exit 0. Exit codes 0 / 2 / 1 as
   the publisher.
10. Fixture: tests/fixtures/block-trades/<date>/ with small recorded-style trades and quotes for a few names
    (include prints under 25k, 25k-50k, 50k-100k, 100k-250k, 250k+, a dark-pool print with trf_id, a midpoint
    print, a print with no quote, two prints sharing a timestamp, a correction). Market data only, no keys, no URLs
    with keys, no emails.
11. Docs: new docs/volume/BLOCK_TRADES_LOCAL_RUN.md with the local steps (dev server, replay into --target dev,
    UI), the options, the state files, and a section "Future: sub-second real-time blocks" with the note above
    (design section 6: REST sees a print up to about 15 s late; tfa-live runs only 09:15-16:05 ET on weekdays, so
    on its own it would miss 07:30-09:15 and 16:05-16:15; the contract makes the swap clean). Do not edit
    docs/volume/LOCAL_RUN.md (it has uncommitted edits); link to the new doc from the report instead.
12. Sample LaunchAgent: docs/volume/block-trades-poller.plist.example (and a stop job if the pattern needs one),
    Mon-Fri start 07:30 ET, clean SIGTERM stop 16:15 ET, KeepAlive only on non-zero exit, logs under
    ~/Library/Logs. Mark it SAMPLE ONLY, NOT INSTALLED. No secrets in it. Do not install or load anything.
13. Tests (amplify/scripts/volume/__tests__/blockTrades*.test.ts): size filter at 24,999 / 25,000; dark pool from
    trf_id; tradeId format and dedupe across shared timestamps; cursor resume; paging through next_url; NBBO buy /
    sell / midpoint; tick-test fallback incl. unchanged price; unknown; ticker mapping bare ↔ "XXX US" ↔ Massive;
    target selection and the "field not found" degrade; SIGTERM path exits 0; replay of the fixture produces the
    expected blocks; logs never contain the key.

## Commit 3: Watchlist Timeline UI
1. Data: a block-trade feed hook/module, e.g. src/volume/timeline/blockTradesFeed.ts + useBlockTrades.ts, that
   loads getBlockTrades for the viewer's watchlist tickers on open and subscribes to onBlockTrades (AppSync,
   session authMode 'lambda'), or the dev server (POST /getBlockTrades, SSE "blocks") when VITE_VOLUME_DEV_API is
   set under vite dev, following src/volume/volumeTransport.ts. Apply corrections by tradeId. Optional flag
   VITE_BLOCK_TRADES (only "false" turns it off, or only "true" turns it on — choose and document).
2. Graceful fallback: if the operations are not in the deployed schema / amplify_outputs.json yet, or a call fails
   or is refused, the Timeline renders exactly as today plus the new controls hidden or disabled, with no error
   banner and no console spam. Detect missing operations without a static dependency on regenerated outputs
   (e.g. check the client method exists, and treat a GraphQL "field undefined" error as unavailable). Test it.
3. Pure model, e.g. src/volume/timeline/blockModel.ts: filter by window, layers and min block; X size step; side
   colour class; dashed/solid; overlap detection (same lane, same minute as a news dot); cluster grouping within
   2.5 minutes; timing text against the nearest headline; block-only lanes; merged lane ordering for Sort; the
   right-panel mixed stream newest first. Ticker matching between news rows and blocks must handle "XXX US".
4. Rendering in src/WatchlistTimeline.tsx (or a child component in src/volume/timeline/): X marks as buttons with
   aria-label such as "NVDA, 10:42 AM ET, buy block, 120,000 shares at $…, dark pool"; news dot aria-labels kept;
   tooltips on hover and keyboard focus, dismissed with Escape; clicking an X selects it and opens the panel.
   Keep the existing dot behaviour (selection ring, glow, story selection) intact.
5. Right-hand panel replaces the panel below the lanes. Clicking a ticker name in the lane opens that ticker's
   stream. Close button. On narrow screens the panel may stack below; say what you did.
6. Toolbar and legend as specified; save Layers, Min block and Block-only rows per view in localStorage like the
   window, with defaults All / ≥ 50k sh / Show.
7. CSS in a new file (e.g. src/volume/timeline/timelineBlocks.css) using theme variables; X colours per theme as
   above; dashed strokes for dark pool; halo in the lane colour; WCAG-readable in both themes.
8. Empty states: no news but blocks exist → show block-only lanes rather than EmptyFeed (unless Layers is News
   only). Keep "No activity yet this session." when there is neither.
9. Tests: model tests for every rule above; render tests (like src/volume/__tests__/heatmapIII.test.tsx, via the
   cssStub loader used by npm run test:volume — put UI tests where the right test script picks them up, or add
   them to test:dj and say so) for: dots unchanged, X colour/size/dash classes, overlap offset, tooltip content,
   controls and defaults, block-only lane and its toggle, right panel content, fallback when blocks are
   unavailable. Existing Timeline / watchlistViz tests must still pass.

## Local test path
1. (cd amplify && VOLUME_STORE=memory npx tsx scripts/volume/dev-server.ts)
2. (cd amplify && npx tsx scripts/volume/poll-block-trades.ts --target dev --replay ../tests/fixtures/block-trades/<date> --date <date> --watchlist <file> --state-dir <scratch dir> --once)
   --target dev only, never appsync. Use a scratch state dir.
3. UI: VITE_VOLUME_DEV_API=http://localhost:8790 npm run dev, open Watchlist Timeline. Document in
   docs/volume/BLOCK_TRADES_LOCAL_RUN.md. Do not start anything that calls Massive or AWS.

## Deploy notes (for the report, not for you to do)
- Backend first (schema + handler + publisher policy for publishBlockTrades), then start the poller with
  --target appsync, then the UI. Only after Michael's explicit go; nothing is deployed by you.
- Before the backend deploy, the new UI must look and work as today.

## Rules (standard)
- Stay on feature/heatmap-ii, commit locally only. No push, merge, force-push or rebase.
- Leave the existing staged and unstaged work in the tree untouched; commit with explicit paths only.
- Stage only files created or changed for this task. Never stage amplify_outputs.json, the untracked
  docs/volume/CLAUDE_PROMPT_* files, docs/volume/TIMELINE_BLOCK_TRADES_DESIGN.md,
  docs/volume/DETECTOR_PUBLISHER_INTERFACE.md, or docs/volume/watchlist-feed-sqs.plist.example. The new
  docs/volume/block-trades-poller.plist.example and docs/volume/BLOCK_TRADES_LOCAL_RUN.md are yours: commit them.
- No ampx, amplify or aws commands. Never run tests/publish-article.mjs. Never run guest-auth-check.mjs.
- No edits under ~/Documents/newsTrades or ~/dowjones-runtime. Do not touch running processes, LaunchAgents or
  their wrappers.
- Never write to the production database. Never print secrets, API keys, URLs or the customer's email (use
  <customer-email>).
- Do not touch Heatmap I, Heatmap II, Heatmap III, the Volume page or the Watchlist page.
- npm run test:volume, npm run test:dj, npm run test:viewer, the new block-trade tests, npm run build and
  VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true npm run build must all pass.

## Report
End with a concise report: the three commit hashes; files changed per commit; how the backend stores, dedupes and
corrects blocks and how guests are refused; how the poller cursors, filters, classifies the side and reads the key;
whether quotes history for the pre-market was checked; how the UI falls back when blocks are unavailable; the
local replay steps and what you saw (or that you did not check in a browser); test counts; build results; any file
you touched that already had uncommitted changes; and anything left open.
