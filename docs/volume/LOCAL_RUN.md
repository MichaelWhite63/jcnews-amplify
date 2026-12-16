# Volume page: run it locally (phase 1)

Everything here runs on the Mac. Nothing in these steps touches AWS. No `ampx`, `aws`, sandbox or deploy.
The design is in [VOLUME_PAGE_DESIGN.md](VOLUME_PAGE_DESIGN.md).

```
fake-publisher.ts ──POST /publishVolumeBatch──▶ dev-server.ts (127.0.0.1:8790) ──SSE /events──▶ UI (localhost:5173)
 (or the detector)                              │ store: DynamoDB Local :8000          ◀─POST /getVolumeSnapshot─┘
                                                │     or JSON file (fallback)
```

| Piece | File |
|---|---|
| Dev server (stand-in for AppSync `publishVolumeBatch` / `onVolumeBatch` / `getVolumeSnapshot`) | `amplify/scripts/volume/dev-server.ts` |
| Fake publisher / replay (stand-in for the detector) | `amplify/scripts/volume/fake-publisher.ts` |
| Watchlist file (stand-in for the SQS queue) | `amplify/scripts/volume/watchlist.example.txt`, or your own `watchlist.local.txt` (gitignored) |
| UI | `src/volume/`, behind `VITE_VOLUME_PAGE=true` |

Live updates use **Server-Sent Events** (`GET /events`): one-way is all the UI needs, browsers have `EventSource`
built in, and Node needs no extra package.

## 1. Store: DynamoDB Local in Docker (optional)

```bash
docker run --rm -d --name jcnews-volume-ddb -p 127.0.0.1:8000:8000 amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory -sharedDb
```

The dev server creates its table (`jcnews-volume-local`) on first start. Add `-v "$PWD/local-dev/volume/ddb:/home/dynamodblocal/data"`
and replace `-inMemory` with `-dbPath /home/dynamodblocal/data` if you want the data to survive a container restart.

**Docker not running?** Nothing to do: the dev server tries `http://127.0.0.1:8000`, says so when it gets no answer,
and falls back to a JSON file at `local-dev/volume/volume-store.json` (gitignored). The ingest and snapshot code is
the same for both (one `VolumeStore` interface). To reset the JSON store, stop the dev server and delete that file.

## 2. Start the dev server

```bash
cd ~/Documents/jcnews/Amplify/amplify
npx tsx scripts/volume/dev-server.ts                    # http://127.0.0.1:8790
```

| Variable | Default | Meaning |
|---|---|---|
| `VOLUME_STORE` | `auto` | `auto` (DynamoDB Local if it answers, else JSON), `dynamo`, `json`, `memory` |
| `VOLUME_DEV_PORT` | `8790` | Port (the access dev server uses 8787) |
| `VOLUME_DEV_ORIGIN` | `http://localhost:5173` | The only browser origin allowed (CORS). Open the UI at exactly this origin. |
| `VOLUME_DYNAMO_ENDPOINT` | `http://127.0.0.1:8000` | Must be on this machine; anything else is refused |
| `VOLUME_DYNAMO_TABLE` | `jcnews-volume-local` | |
| `VOLUME_JSON_FILE` | `local-dev/volume/volume-store.json` | |

It listens on 127.0.0.1 only, logs one line per batch (counts only, no payloads) and `GET /health` shows the store
and the number of connected UI tabs. Bad batches get HTTP 400 with the reasons.

## 3. Start the fake publisher

In a second terminal (each command runs until 16:00 simulated, or Ctrl-C):

```bash
cd ~/Documents/jcnews/Amplify/amplify
npx tsx scripts/volume/fake-publisher.ts --scenario normal  --speed 10   # 09:44 -> 16:00, one batch per simulated 15 s
npx tsx scripts/volume/fake-publisher.ts --scenario busy    --speed 10   # median ~1.3x: "market tilt" and "rel" values
npx tsx scripts/volume/fake-publisher.ts --scenario stale   --stale-after 3   # stops sending after 3 simulated minutes
npx tsx scripts/volume/fake-publisher.ts --scenario closed               # one final batch, session "closed"
npx tsx scripts/volume/fake-publisher.ts --scenario preopen --speed 20   # 09:20: pre-market, then warm-up, then live
```

Useful options: `--start 11:00` (or `--start now`) to begin mid-day, `--end 10:30`, `--speed 1` for real time,
`--date 2026-12-10`, `--size 2800`, `--once`, `--dry-run`, `--watchlist <file>`.

- **Scale:** ~2,800 names; on the normal day about 52% / 34% / 19% cross 1.2x / 1.5x / 2.0x at some point (design
  doc: 48 / 32 / 18). The first scored poll (09:45) carries ~570 crosses.
- **Detector rules emulated:** cross at 1.2x for every name, `update` on +0.5x or after 15 min, `clear` below 1.1x,
  nothing scored before 09:45, a `tick` once a minute for watchlist names, `firstCrossedAt12/2/5`, `status` with
  median and `countAtOrAbove`.
- **Spikes (`spike5m`):** by default the newest `~/Documents/newsTrades/live/alerts/*.csv` is **read** (never
  written) and replayed on the simulated date at its own ET times. `--csv <file>` picks a file,
  `--spikes generated` makes ~400 synthetic ones, `--spikes none` turns them off.
- **Watchlist file:** re-read every poll, so adding a line mid-run is like a new symbol arriving on the SQS queue.
  Names in it get ticks. A name that is on the **UI** watchlist but not in this file gets no ticks: it shows
  greyed as "no volume data" (the decided behaviour).

## 4. Start the UI

In a third terminal, from the repo root:

```bash
cd ~/Documents/jcnews/Amplify
VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 VITE_ACCESS_DEV_BYPASS=1 npm run dev
```

Open **http://localhost:5173** (not 127.0.0.1: the dev server's CORS allows exactly `http://localhost:5173`).
A **VOLUME** button appears with the other view buttons.

**Signing in locally** ([docs/access/LOCAL_TESTING.md](../access/LOCAL_TESTING.md)):
- Quickest: `VITE_ACCESS_DEV_BYPASS=1` (above). It needs `vite dev` and a localhost host. The user is
  `dev-review@localhost` unless you set `VITE_ACCESS_DEV_BYPASS_EMAIL`.
- Full flow: run the access dev exchange server and docker MySQL from LOCAL_TESTING.md section 3, start the UI with
  `VITE_ACCESS_DEV_API=http://localhost:8787 VITE_ACCESS_DATA_AUTH=iam` **plus** the two `VITE_VOLUME_*` variables,
  and open a link minted with `access-admin.ts mint`.

Either way, news is still read from the deployed API as today; only volume data comes from the local dev server.
The server watchlist (`getTickersOfInterest`) needs a real session from the deployed API: both ways above read
the API as a guest, so once the `valkey-query` guest fix is deployed the watchlist is not prefilled from Valkey
there (the browser's own `interestTickers` and your searches still work).

**Your watchlist decides the 1.2x / 2.0x threshold**: `interestTickers` in localStorage plus `getTickersOfInterest`.
Locally that list is usually empty, so set it in the DevTools console to match the watchlist file (plus one name
with no ticks):

```js
localStorage.setItem('interestTickers', JSON.stringify(
  ['AAPL US', 'NVDA US', 'TSLA US', 'MSFT US', 'AMD US', 'MEI US', 'COTY US', 'JACK US', 'QUIET US']
    .map(ticker => ({ ticker, ts: Date.now() }))))
location.reload()
```

What to check:

| Check | Expected |
|---|---|
| Tab title | `(N) JC News - AAPL`, N = watchlist names at >= 1.2x (cleared below 1.1x). No prefix when N = 0, after the `closed` scenario, and after Sign out |
| VOLUME button | Same N as a count; an unread dot when a watchlist name newly crosses while you are on another view |
| Watchlist scope | Flagged names first; names with a spike today (◆) even if below 1.2x; "Quiet (n)" collapsed and greyed; QUIET shows "no volume data" |
| Market scope | "Top 100 by ratio; N names at or above 2.0x"; rows below their threshold dimmed; ★ = your watchlist (1.2x); "Show more" up to 300 |
| Rows | Bar on a square-root scale to 6x, marks at 1.0x and at the row's threshold, ratio and ▲ count printed; arrow keys move between rows |
| Re-sort | At most every 5 s; frozen while the mouse is over the list or a row is selected ("Apply sort" appears) |
| Detail pane | Sparkline (today vs normal, shaded above normal, ◆ at spike minutes), crossed-at times, news, "Open news for X" |
| Spike feed / heatmap | Newest spikes first, click selects the ticker; heatmap collapsible, top 25 rows |
| Chips | "Vol 1.4x" beside watchlist tickers in the WATCHLIST table and beside the search box (only at or above the threshold) |
| States | `preopen`: "Market not open", then "Warming up"; `stale`: amber "Volume feed delayed" after 90 s; `closed`: "Closed. Final ratios as of …" |
| Reload | The page comes back from the snapshot, not blank |

The simulated clock can differ from the real one (for example a 09:45 replay at 8 PM). The page takes the session
phase from the detector's `status`, and staleness from when the browser last received a batch, so a replay looks
like a live day. Right after a reload in a replay, "stale" can show for a moment until the next batch arrives.

## 5. Stop everything

```bash
# Ctrl-C the UI, the fake publisher and the dev server (it flushes the JSON store on exit), then:
docker stop jcnews-volume-ddb          # only if you started DynamoDB Local
git status                             # amplify_outputs.json must not show up as staged
```

## 6. Check the flag-off build

```bash
cd ~/Documents/jcnews/Amplify
npm run test:dj && npm run test:viewer && npm run test:access && npm run test:volume
npm run build                          # VITE_VOLUME_PAGE unset (or anything but "true")
```

With the flag off there is no VOLUME button, no chips, no title prefix, and no volume request of any kind. The
main CSS is byte-identical to `main`. The build still writes the (never requested) `VolumePage` / `VolumeChip` /
`volume.css` chunk files, and the main bundle preloads one shared chunk, because Vite splits chunks before it
removes the dead lazy imports. To see the page in a production-style build, rebuild with
`VITE_VOLUME_PAGE=true npm run build`. That build has no data source until the AppSync operations exist
(sandbox phase): `VITE_VOLUME_DEV_API` only works under `vite dev`.

## Notes for the sandbox phase

Phase A (2026-12-13) built and tested everything that can be built without AWS. The steps that need AWS are in
[AWS_PHASE_B_RUNBOOK.md](AWS_PHASE_B_RUNBOOK.md); the detector side is in
[DETECTOR_PUBLISHER_INTERFACE.md](DETECTOR_PUBLISHER_INTERFACE.md).

- **Table key.** One table, partition key `VOL#<sessionDate>`, sort key `STATE#<ticker>` / `CURVE#<ticker>` /
  `SPIKE#<ticker>#<time>#<alertId>` / `STATUS`, plus `VOL#META / LATEST`. The doc's "key `sessionDate#ticker`" is
  the partition and sort key together. The date is the partition so the snapshot can rank a whole day with one Query
  (the doc's alternative, `sessionDate#ticker` as the partition, would need a Scan or a GSI for the top 300). TTL
  attribute `ttl`, 3 days. All of a day's writes go to one partition. That is fine at ~1,300 small items per poll
  (on-demand mode), but watch it in the sandbox. The table, its grant and `VOLUME_TABLE` are now in
  `amplify/volume/volumeResources.ts` (CDK assertion tests in `amplify/volume/__tests__/`).
- **DynamoDB client.** `amplify/functions/volume-ingest/dynamoHttp.ts` is a small fetch + SigV4 client (checked
  against aws4fetch in the tests) so no new package was needed. The publisher (`appsync`) and the watchlist consumer
  (`sqs`) use the same signer.
- **Who may publish.** The handler accepts `publishVolumeBatch` only from the IAM ARN in `VOLUME_PUBLISHER_ARNS`
  (the publisher user, set by `backend.ts`), and rejects identity-pool callers on all three operations. The local dev
  server does not go through the handler, so nothing changes locally. `VOLUME_ALLOW_ANY_PUBLISHER=true` is a
  local/test switch only.
- **Generated schema.** Rendered offline in the tests (`functions/volume-ingest/__tests__/generatedSchema.ts`): input
  types `VolumeStatusInput!` and `[VolumeAlertInput]`, `countAtOrAbove: AWSJSON`, `tickers: [String]`. The reads
  carry `@aws_iam @aws_lambda` (not only `@aws_lambda`): see the runbook.
- **Payload limits.** Publisher chunks stay under 200 KB (subscription limit ~240 KB); the snapshot is trimmed to
  700 KB (response limit ~1 MB). Numbers and the trade-off are in the runbook.
- **AppSync transport.** `src/volume/volumeTransport.ts` (`appsyncTransport`) is now tested with a fake Gen 2 client,
  and `src/volume/volumeClientContract.ts` checks at compile time that the generated client has both operations with
  the argument names it sends. With today's production `amplify_outputs.json` the client has no volume operations, so
  it reports "not available" and makes no call.
- **Source switch.** Under `vite dev`, `VITE_VOLUME_DEV_API` selects the dev server (`VITE_VOLUME_SOURCE` unset or
  `dev`); `VITE_VOLUME_SOURCE=appsync` forces AppSync even when it is set (rule: `src/volume/volumeSource.ts`).
  Production builds always use AppSync. Under the access bypass (`VITE_ACCESS_DEV_BYPASS=1`) an AppSync source shows
  a warning in the volume status area and the console: the bypass calls AppSync as a guest, and the volume operations
  refuse guests by design. Use the dev source there (next section).

### Detector publisher against the dev server (real detector files, no AWS)

```bash
cd ~/Documents/jcnews/Amplify/amplify
npx tsx scripts/volume/dev-server.ts                                       # terminal 1
npx tsx scripts/volume/publish-detector.ts --target dev                    # terminal 2: today's alerts_cum files
# a recorded day instead (read-only on the detector folder):
npx tsx scripts/volume/publish-detector.ts --target dev --dir ~/Documents/newsTrades/live/alerts_cum_shadow \
  --name-cum '{date}_prod_prod.jsonl' --date 2026-12-11 --from start --always-heartbeat
```

One batch per 15 s, a status-only heartbeat Mon-Fri 09:00-16:30 ET (`--always-heartbeat` for tests at other times),
one log line per target and batch with counts only. Cursors live in `local-dev/volume/publisher-state/` (gitignored),
one per target and day (`<date>.dev.json`, `<date>.appsync.json`); delete them or use `--from start` to resend a
day. A Phase A cursor `<date>.json` is used once by a target that has no cursor of its own yet (it is not deleted).

**Both targets at once** (`--target dev,appsync`, once AppSync is deployed, Phase B): the files are read once and
each batch goes to the dev server and AppSync independently. Each target has its own queue, retries, timeout, cursor
and log line (`[volume-pub] dev: ...`, `[volume-pub] appsync: ...`); a dev server that is down or slow never delays
AppSync, and the reverse. A target that was down catches up from its own queue (or its own cursor after a restart)
without resending what it already delivered; missed heartbeats are not replayed.

### Local bypass UI with live volume (the cjordan setup)

The bypass UI has no session, so it would call AppSync as a guest, and AppSync refuses guests on volume (intended).
It gets live volume from the local dev server instead; the publisher feeds both.

**Watchlist prefill after the `valkey-query` guest fix.** On load the UI asks `getTickersOfInterest` for the user's
Valkey watchlist. The bypass UI makes that call as a guest, and once the fix is deployed guests are refused: the
bypass UI then no longer prefills the user's watchlist from Valkey (it starts from the browser's own
`interestTickers` and the tickers you search). This is intended; there is no guest switch. To see a user's real
watchlist locally, open the UI with a minted access link (a real session; [docs/access/LOCAL_TESTING.md](../access/LOCAL_TESTING.md)).
The detector side does not need the UI: the SQS feed ("Watchlist feed for all users (SQS)" below) gives it every
user's names.

```bash
# terminal 1: dev server (http://127.0.0.1:8790)
cd ~/Documents/jcnews/Amplify/amplify && npx tsx scripts/volume/dev-server.ts

# terminal 2: the publisher. Before AppSync is deployed (or for local-only work):
cd ~/Documents/jcnews/Amplify/amplify && npx tsx scripts/volume/publish-detector.ts --target dev
#   once AppSync is deployed (Phase B; URL and key as in AWS_PHASE_B_RUNBOOK.md B2, never in the repo):
#   VOLUME_APPSYNC_URL=<appsync graphql url> AWS_REGION=us-east-2 npx tsx scripts/volume/publish-detector.ts --target dev,appsync
#   (or let the LaunchAgent of the runbook run it)

# terminal 3: the UI as the bypass user
cd ~/Documents/jcnews/Amplify
VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 VITE_VOLUME_SOURCE=dev \
VITE_ACCESS_DEV_BYPASS=1 VITE_ACCESS_DEV_BYPASS_EMAIL='<user email>' npm run dev
```

Open **http://localhost:5173**. As today, run `localStorage.removeItem('interestTickers')` in the DevTools console
on localhost:5173 first (then reload), so old test tickers do not mix with the user's watchlist. If the page shows
"Local access bypass: volume uses AppSync ...", the dev source is not active: check the three `VITE_VOLUME_*`
variables.

### Watchlist consumer on message files (no AWS)

```bash
cd ~/Documents/jcnews/Amplify/amplify
npx tsx scripts/volume/watchlist-consumer.ts --source files <folder of *.json SNS messages>
# writes the managed block of local-dev/volume/watchlist/extra_symbols.txt (gitignored); --out <file> to choose another
```

### Watchlist feed for all users (SQS)

The production watchlist feed. Every user's "ticker of interest" (TraFix -> subscriptionServer `initialRelevance(s)`
-> SNS topic `sendTickerFromApolloServerToAmplify`) reaches an SQS queue (`infra/volume-watchlist-queue.yaml`,
deployed by hand: [AWS_PHASE_B_RUNBOOK.md](AWS_PHASE_B_RUNBOOK.md) B3). `--source sqs` long-polls it and writes the
**union of every user's tickers for the ET day** into the managed block, so every user's names get the detector's
1.2x level, the per-minute `tick` and the day's price change, not only one customer's.

```bash
cd ~/Documents/jcnews/Amplify/amplify
# the queue URL from a mode-600 file (runbook B3.3); never paste it into chat or a log
VOLUME_WATCHLIST_QUEUE_URL='<queue-url>' npx tsx scripts/volume/watchlist-consumer.ts --source sqs
# one receive (up to 20 s), counts only, then exit:  ... --source sqs --once
# stop by itself at 16:05 ET:                         ... --source sqs --stop-at 16:05
# scratch files for a dry run:                        ... --out /tmp/watchlist-dry/extra_symbols.txt --state-dir /tmp/watchlist-dry/state
```

- **Credentials**: `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` from the environment, else the profile
  `jcnews-volume-watchlist` of `~/.aws/credentials` (`--profile NAME` for another). The reader user may only
  receive and delete on that one queue. The queue URL must be `https://sqs.<region>.amazonaws.com/<account>/<name>`
  (region us-east-2); it is never printed.
- **Messages carry user emails**; only the tickers are kept. No email is logged or written to the state or output
  file. The queue keeps messages at most 1 day (the dead-letter queue 2 days).
- **What it writes**: the same managed block and state files as the other sources (defaults
  `local-dev/volume/watchlist/extra_symbols.txt` and `local-dev/volume/watchlist-state/<date>.txt`). Bare US tickers
  only (`MU US` -> `MU`); the list only grows during the ET day and starts empty at midnight ET; a message sent before
  midnight and read after it is skipped as stale. Every message is deleted after both files are written, junk
  included (counted, not retried). A failed write deletes nothing (the queue redelivers).
- **Daily cap**: at most 1,500 symbols a day (`--max-symbols N`, `0` = no cap). The public ticker mutations take any
  email and any symbols, so a flood could otherwise grow the detector's list (and its on-the-spot baselines) without
  bound. Names beyond the cap are dropped for the day and counted.
- **Reading the log** (counts only), one line per round that received something or changed the file:
  `[volume-watch] 2026-12-14: 3 message(s), +2 symbol(s) (41 today), skipped symbols 1, ignored 1, malformed 1, stale 0, capped 0, file updated`
  (zero counts are left out). `skipped symbols` = not a US ticker; `ignored` = valid JSON that is not a ticker
  event (e.g. a subscription confirmation); `malformed` = unreadable; `stale` = sent before midnight ET;
  `delete failed N` = the queue will redeliver N (harmless). Failures: `round failed (SQS InternalError (HTTP 500));
  retry in 4 s` (back-off up to about a minute); `SQS AccessDenied (HTTP 403): stopping` = exit 2, check the key.
  On stop: one `stopped: ...` line with the day's totals.
- **Stop**: Ctrl-C (or SIGTERM; exits 0 within a second, also in the middle of a back-off), `--stop-at HH:MM`, or
  `launchctl bootout gui/$(id -u)/ai.jcnews.volume-watchlist-sqs` for the LaunchAgent
  ([watchlist-feed-sqs.plist.example](watchlist-feed-sqs.plist.example), not installed).
- **The first-day gap**: the subscriptionServer publishes a ticker only the first time a user asks for it **that
  day**, so tickers users added before the queue existed (on the cutover day) never arrive. Seed them by hand: bare
  tickers, one per line, into `<state-dir>/<YYYY-MM-DD>.txt` before the consumer starts (merged for that day only;
  unreadable lines are skipped and counted), or outside the managed block of the output file (kept until you remove
  them). Or cut over in the evening so the next morning starts clean.
- **One feed at a time**: the SQS feed replaces `--source appsync`. Never run both on the same `--out` and
  `--state-dir`. To switch on a running day, start the SQS feed on the same `--out` and `--state-dir`, then stop the
  appsync feed (runbook B3, cutover).
- **Pointing it at the detector** (`--out ~/Documents/newsTrades/live/data/extra_symbols.txt`) is Michael's decision
  with the detector owner, as for the appsync feed below.

### Watchlist feed from the customer's product watchlist (AppSync read; local/sandbox only, ending)

> **Local/sandbox only, and ending.** This feed reads ONE user's list with guest credentials. The `valkey-query` fix
> (commit "valkey-query: take the email only from the verified session, refuse guests, stop logging it") refuses
> guest callers of `getTickersOfInterest`: the email comes only from a verified browser session. From the deploy of
> that commit on, every poll against that API logs `appsync poll failed: guest calls to getTickersOfInterest are
> refused (use --source sqs)`. Use the SQS feed above for production.


The detector gives a stock a 1.2x flag level and a once-a-minute `tick` event (a gauge on Heatmap II even below 1x)
only if the stock is in its watchlist file. `--source appsync` fills that file from the customer's product watchlist:
every 60 s it runs the read-only query `getTickersOfInterest(email)`, the same call the UI makes on load, signed with
the identity pool's guest credentials (TraFix -> subscriptionServer -> Valkey `interestList:<customer-email>` ->
AppSync). No SQS queue or other new AWS resource is needed.

```bash
cd ~/Documents/jcnews/Amplify/amplify
VOLUME_WATCHLIST_EMAIL='<customer-email>' npx tsx scripts/volume/watchlist-consumer.ts --source appsync
# one poll, counts only, then exit:   ... --source appsync --once
# stop by itself at 16:05 ET:         ... --source appsync --stop-at 16:05
```

- **The email** comes from the environment only (`VOLUME_WATCHLIST_EMAIL`, or `--email-env NAME`). Put it on your
  own command line; it is never printed, logged, stored in the state files or written into the output file.
- **API**: URL, region and identity pool are read from `amplify_outputs.json` at the repo root (`--outputs PATH` for
  another). Nothing from it is printed. The URL must be an https AppSync endpoint (`--test-allow-loopback` is for
  tests with a local fake only).
- **Where it writes**: the managed block of `--out`, by default `local-dev/volume/watchlist/extra_symbols.txt`
  (gitignored, scratch), and the day set in `local-dev/volume/watchlist-state/<date>.txt`. Only bare US tickers
  (`MU US` -> `MU`); other exchanges are counted as skipped. Lines outside the block are kept; the block is rewritten
  atomically and only when it changes.
- **Timing**: the first poll runs at once, then every 60 s (`--interval S`, minimum 15). A failed call logs only the
  HTTP status or error type and backs off (2x per failure, at most 2 minutes). The detector checks the file's
  modification time every 15-second poll, so a new symbol is watched within about 15 s of being written (no restart).
- **The list only grows during the day**: a symbol that leaves the customer's list stays in the block (and in the
  detector's own day list, `data/watchlist_state/<date>.txt`) until midnight ET; then the block starts empty.
- **Pointing it at the detector** (`--out ~/Documents/newsTrades/live/data/extra_symbols.txt`) changes which names the
  live detector tracks. **That is Michael's decision**; the safe order is to run with the default `--out` first, look
  at the block, then re-run with the detector's file. Start it before 09:25 ET so the first tick (09:45) covers the
  whole list; stop it after 16:05 ET. A LaunchAgent sample (not installed) is in
  [watchlist-feed.plist.example](watchlist-feed.plist.example).

## Watchlist Heatmap II and the Saturday test

Design: [HEATMAP_II_DESIGN.md](HEATMAP_II_DESIGN.md). **WATCHLIST HEATMAP II** is the Watchlist Heatmap (news logic
unchanged) with a volume gauge **inside** each box, inset from its right, top and bottom edges, for today's volume vs
normal: **half full = 1.0x**, each doubling adds a quarter (2x = three quarters, 0.5x = one quarter), full = 4x or more
(a ▲ cap above 4x), empty with a base line below 0.25x, hatched = no volume data. The gauge is a dark track with a light
outline; the **bold white line that sticks out on both sides is 1x**, thin lines mark 0.5x and 2x, and a small notch on
the left edge marks the name's flag level (1.2x on your watchlist, 2.0x off it). Boxes at least 120 px tall label the
1x line; from 240 px tall "2x" and "4x" are labelled too. Same flag as the Volume page (`VITE_VOLUME_PAGE=true`); the
button sits right after WATCHLIST HEATMAP.

What to check by eye: the box colour shows all around the gauge (box edges and gaps look like WATCHLIST HEATMAP), the
1x line is easy to find on red and on amber, and the centred count/label and the ticker badge never sit under the gauge.

> **The news script publishes to production AppSync.** `tests/publish-article.mjs` signs `publishNewArticle` with
> your `JCNews` AWS profile and sends it to the deployed API (it writes no database row: the handler only passes the
> fields through to subscribers). Anyone with equity.jcnews.ai open whose watchlist has that ticker and whose sources
> include the article's source also sees the `[TEST]` item until they reload. The local UI sees it only because it
> also reads news from the deployed API. Everything else below is local.

### Steps

1. **Terminal 1, dev server** (Docker optional, it falls back to a JSON file):
   ```bash
   cd ~/Documents/jcnews/Amplify/amplify && npx tsx scripts/volume/dev-server.ts
   ```
2. **Terminal 2, UI** (the extra `Reuters` source is needed because the test article's source is "Reuters"; this
   variable is read only by the local bypass):
   ```bash
   cd ~/Documents/jcnews/Amplify
   VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 VITE_ACCESS_DEV_BYPASS=1 VITE_ACCESS_DEV_BYPASS_SOURCES="Reuters,Dow Jones,DowJones,Unlicensed" npm run dev
   ```
3. **Browser, http://localhost:5173** (exactly this origin). Put the test names on the local watchlist (without
   this the news article is silently ignored: the feed keeps only watchlist tickers), then reload:
   ```js
   localStorage.setItem('interestTickers', JSON.stringify(
     ['NVDA US', 'AAPL US', 'TSLA US', 'AMD US', 'MEI US', 'MSFT US', 'COTY US', 'JACK US']
       .map(ticker => ({ ticker, ts: Date.now() }))))
   location.reload()
   ```
4. **Terminal 3, news** (production, see the note above):
   ```bash
   cd ~/Documents/jcnews/Amplify
   AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "NVDA US"
   AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "AAPL US"
   AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "TSLA US" --importance 5 --headline "[TEST] Tesla medium item"
   ```
   Click **WATCHLIST HEATMAP II**: a box per ticker, red High part, glowing for 2 minutes. Stripes are **hatched**
   because no volume has been sent yet (the "no volume data" check; tooltip "No volume data yet for NVDA.").
   *Headlines matter:* the heatmap counts stories, and rows with the same headline are one story. Every article with
   the default headline is the same story (a second one for the same ticker shows as "updated 2×", not as 2), and a
   `--importance 5` article with the default headline merges into the High one, so the amber part never appears.
   Give each extra article its own `--headline`.
   **Tooltips:** send one High and one Medium article for the same ticker with different headlines
   (`AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "AAPL US" --importance 2 --headline "[TEST] Apple high tip"`
   and `... --importance 5 --headline "[TEST] Apple medium tip"`, production, Michael runs them). On WATCHLIST HEATMAP II,
   hovering the red part shows "[TEST] Apple high tip" with its time and source on a second line (and "+N more High"
   when there are more); the amber part shows the Medium headline; hovering the gauge shows the volume sentence (plus
   "Day change ..." when known). Under each count, both heatmaps write that section's newest headline instead of
   "High" / "Medium" (clamped with "…"; sections under 80 px wide, or with room for fewer than 2 lines, show the count
   only; hover for the full headline). Both show the day's price change after the ticker ("AMD ▲ +2.4%") when the
   volume feed has one (flag on); WATCHLIST HEATMAP has no gauge and no "Volume, no news" row.
5. **Terminal 4, volume** (local only, no AWS; refuses any URL that is not 127.0.0.1 / localhost):
   ```bash
   cd ~/Documents/jcnews/Amplify
   node tests/publish-volume.mjs --ticker "NVDA US" --ratio 1.5     # about two thirds, cyan, 1.2x tick just above the 1.0x line
   node tests/publish-volume.mjs --ticker "NVDA US" --ratio 1.0     # fill top exactly on the bold 1x line, slate (below the 1.2x flag)
   node tests/publish-volume.mjs --ticker "NVDA US" --ratio 0.5     # a quarter, on the thin 0.5x line
   node tests/publish-volume.mjs --ticker "NVDA US" --ratio 3       # nine tenths, teal (High)
   node tests/publish-volume.mjs --ticker "NVDA US" --ratio 12      # full, magenta (Extreme), ▲ cap, tooltip "12.0x"
   node tests/publish-volume.mjs --set "NVDA US=1.5,AAPL US=0.6,TSLA US=3,MEI US=12,AMD US=1.0"
   node tests/publish-volume.mjs --scene spread                     # 8 names from 0.3x to 9x
   node tests/publish-volume.mjs --scenario ramp --ticker "NVDA US" --from 0.5 --to 5 --steps 12 --every 5
   node tests/publish-volume.mjs --scenario fade --ticker "NVDA US" --from 3 --to 0.8 --steps 10 --every 5
   node tests/publish-volume.mjs --ticker "NVDA US" --clear
   node tests/publish-volume.mjs --replay ~/Documents/newsTrades/live/alerts_cum_shadow/2026-12-11_prod_prod.jsonl --speed 30
   ```
   Each change shows within about 2 seconds without a reload; a reload restores the gauges from the snapshot.
   **Before 9:45 AM ET** the UI shows "warming up" (nothing is scored before 9:45, even on a Saturday): add
   `--at 10:30` to stamp a market-hours time (the script prints a hint). Batches are stamped with today's ET date,
   which is what the UI expects (a Saturday is fine). `--replay` reads the file only and moves its events onto today
   (`--date` to choose another day), one batch per detector minute.
6. **Compare with the old screen.** WATCHLIST HEATMAP shows the same boxes (sizes, order, colours, windows, glow,
   side panel), with no gauges. The window choice is remembered separately for each screen.
7. **Other states.**

   | Do | Expect |
   |---|---|
   | `--ratio 0.1` | empty fill with a base line (not hatched): tracked, very quiet |
   | `--ratio 2 --session closed` | full strength, tooltip "... final as of ...", status "Volume: market closed, final ratios" |
   | stop publishing for 90 s | status "Volume: delayed, last update ...", gauges at 55% opacity |
   | a name not sent for 150 s while others are (feed time) | that gauge alone at 55% opacity, "(3 min ago)" |
   | `--ratio 3 --base 5000` | dashed outline, tooltip "Thin baseline, ratio is noisy." |
   | stop the dev server | status "Volume feed not connected" after a reload, gauges hatched |

   Click a box: the side panel adds "Volume 1.5x normal · Elevated · flag level 1.2x", first-crossed times and the
   volume curve once there are two or more points. The VOLUME count and the tab title move at 1.2x and above (existing behaviour).
8. **Stop:** Ctrl-C all terminals; `git status` must not show `amplify_outputs.json`.

Other `publish-volume.mjs` options: `--event cross|update|clear|tick` (default: cross the first time a name is at or
above 1.2x in this run, clear below 1.1x after that, tick otherwise), `--crossed-at HH:MM`, `--news`, `--url`,
`--dry-run` (prints the batch, sends nothing), `--help`.

### Volume-only tiles on Heatmap II

A watchlist name with heavy volume but no High or Medium news in the selected window has no box. Heatmap II shows it in
a **"Volume, no news"** row under the map, directly above the grey "No High or Medium news ..." line: one small neutral
grey tile per name (ticker, the same gauge as the boxes, the ratio, "No news"). The row has no heading: the gauge legend
and the "Volume: live ..." status line sit just above the tiles, under the map (they show even when there are no tiles).
Rules:

- Only names on **your** watchlist that are in the quiet line for the current window. A tile appears at **2.0x** or
  more and stays while the ratio is **1.8x** or more (so it does not flicker around 2.0x); it goes below 1.8x, on a
  `clear` event, or when the name gets High/Medium news in the window (it then gets a box with its gauge). The "showing"
  memory is per window and is lost on a reload: a name at 1.9x then needs 2.0x again.
- No tiles while the feed is connecting, offline, pre-market or warming up. Delayed (stale) and closed keep the tiles
  (stale ones at 55% opacity, "(N min ago)" in the tooltip; closed = final ratios).
- Sorted by ratio, highest first; at most 12, then "+N more" (names and ratios in its tooltip). Names in the row are
  taken out of the quiet line.
- Click a tile: outlined, and the side panel shows the volume block (ratio, tier, flag level, first-crossed times,
  curve) and "No High or Medium news ...". Click it again or click a box to clear.
- With no news at all yet, the page shows the empty map ("No High or Medium stories ...") and the row instead of
  "No activity yet this session." whenever there are tiles. WATCHLIST HEATMAP never shows the row.

Saturday steps (dev server and UI started as in steps 1-3 above; before 9:45 AM ET keep `--at 10:30`):

1. Make sure **MSFT US**, **AAPL US** and **GS US** are on the local watchlist (add `'GS US'` to the localStorage
   snippet in step 3), then reload.
2. Send volume only, no news:
   ```bash
   node tests/publish-volume.mjs --set "AAPL US=2.6,MSFT US=3.4,GS US=1.5" --at 10:30
   ```
   Expect on WATCHLIST HEATMAP II: a "Volume, no news" row with tiles **MSFT 3.4x** then **AAPL 2.6x**; **GS** stays in
   the grey "No High or Medium news ..." line; AAPL and MSFT are not in that line. WATCHLIST HEATMAP is unchanged. If no
   news has arrived at all, the row still shows under the empty map.
   (If AAPL or MSFT already has High/Medium news in the window from step 4 above, it has a box instead of a tile: pick
   the 30 min window after that news is older than 30 min, or use names without news.)
   **Day price change on the tiles.** Add `@PCT` to a `--set` pair, or `--pct N` to a `--ticker` event:
   ```bash
   node tests/publish-volume.mjs --set "AAPL US=2.6@+3.1,MSFT US=3.4@-0.8,GS US=1.5" --at 10:30
   node tests/publish-volume.mjs --ticker "AAPL US" --ratio 2.6 --pct 0 --at 10:31
   ```
   Expect: under the ratio, **MSFT** shows `▼ −0.8%` and **AAPL** `▲ +3.1%`, then `0.0%` (no arrow) after the second
   command. The text is in the tile's normal colour, not red or green (the arrow gives the direction). The tooltip and
   the side panel (click the tile) add "Day change +3.1%". A name with no day change shows nothing in that line. The tile
   keeps the newest non-null value, so a later event without `--pct` / `@PCT` (sent as null) leaves it as it was. After a
   reload the snapshot holds only each name's newest event, so if that one had no change, the change is not shown.
3. Hysteresis:
   ```bash
   node tests/publish-volume.mjs --ticker "AAPL US" --ratio 1.9 --at 10:31   # AAPL stays (above 1.8)
   node tests/publish-volume.mjs --ticker "AAPL US" --ratio 1.7 --at 10:32   # AAPL's tile goes, AAPL is back in the quiet line
   node tests/publish-volume.mjs --ticker "MSFT US" --clear --at 10:32       # or: MSFT's tile goes
   ```
4. News moves a name into the map (**Michael runs this himself; it publishes to production AppSync**, see the note above):
   ```bash
   AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "MSFT US" --headline "[TEST] Microsoft volume tile check"
   ```
   Use a unique headline. Expect: MSFT gets a box on the map with its gauge, and its tile disappears.
5. Stale: stop publishing for more than 90 s. The tiles fade with the gauges and the status line says
   "Volume: delayed ...".

### Works locally vs needs the AWS phase

| Works on the Mac now (Phase A done) | Needs AWS Phase B (Michael's go, [AWS_PHASE_B_RUNBOOK.md](AWS_PHASE_B_RUNBOOK.md)) |
|---|---|
| Heatmap II screen, stripes, tests, flag | Deploying the AppSync schema (`onVolumeBatch` / `getVolumeSnapshot` / `publishVolumeBatch`), the table and the publisher user: the code is in `backend.ts` / `amplify/volume/volumeResources.ts`, not deployed |
| Volume values from the dev server (`publish-volume.mjs`, `fake-publisher.ts`, replay) | The publisher's access key (profile `jcnews-volume-publisher`) and `--target appsync` against a real URL |
| **The detector publisher** tailing real detector files to the dev server (`publish-detector.ts --target dev`, below) | The SQS queue (`infra/volume-watchlist-queue.yaml`) and `watchlist-consumer.ts --source sqs` |
| **The watchlist consumer** on made-up message files (`watchlist-consumer.ts --source files`, below) and on the customer's product watchlist (`--source appsync`: the read-only `getTickersOfInterest` query as a guest, below; ends when the `valkey-query` guest fix is deployed) | Pointing the consumer at the detector's `data/extra_symbols.txt` (a decision with the detector owner) |
| News from `publish-article.mjs` via the **deployed** news AppSync (needs internet and the JCNews profile) | Production UI showing real volume (the flag stays off in production until then) |
| Replay of real detector output files | Checking with real guest credentials that guest IAM can neither read nor publish (`guest-auth-check.mjs`) |

Heatmap II itself does not change when the transport moves from the dev server to AppSync.

## Pre-market price ticks (NPT-16) locally

Today's pre-market prices before the open (CLAUDE_PROMPT_PREMARKET_TICKS.md): the prior session's closing volume on
screen, prices and % change live pre-market. Fixture: `tests/fixtures/premarket/2026-12-16.jsonl` (55 lines, market
data only: NVDA, AAPL, TSLA, AMD, MSFT every 5 minutes from 06:57 to 07:50 ET, copied from NPT's early shadow run of
Dec 16; feed "shadow-premarket", which nothing keys on).

```sh
# 1. Dev server with a scratch store (use another port if 8790 is taken: VOLUME_DEV_PORT=8791)
(cd amplify && VOLUME_STORE=memory npx tsx scripts/volume/dev-server.ts)

# 2. The previous session's closing volume (here Tue Dec 15), then today's pre-market ticks
node tests/publish-volume.mjs --set "NVDA US=2.4@-3.6,AAPL US=0.8@0.4,TSLA US=1.5@2.1,AMD US=1.1@-1.2,MSFT US=0.9@0.3" \
  --date 2026-12-15 --session closed --at 16:00 --event tick
node tests/publish-volume.mjs --replay tests/fixtures/premarket/2026-12-16.jsonl --speed 10000   # moved onto today

# 3. UI
VITE_VOLUME_PAGE=true VITE_HEATMAP_III=true VITE_VOLUME_DEV_API=http://localhost:8790 npm run dev
```

The status time: `tests/publish-volume.mjs --replay` stamps each batch's status with the data's own time (07:00-07:50
ET), not the clock, and moves `detectedAt` **and `priceAt`** onto today, so the batches are pre-open data whenever
you replay. (`amplify/scripts/volume/publish-detector.ts --target dev` stamps the publisher's real clock, like
production: replayed after 09:45 that status starts today's session, so use it for this only before 09:45.)

What the browser decides with its own clock: before 09:45 ET on a weekday the phase is "premarket" (the amber PRIOR
SESSION banner says "Prices are live pre-market ..."). Replayed later in the day the prices still show as
"pre-mkt 7:50" (the stored session is an earlier day), but the phase reads "offline". On a weekend a replayed pre
tick is not "today" unless you pass `--date` with that day.

Checked on Dec 16 at 07:55 ET (port 8791, memory store): the snapshot without a date returns 2026-12-16 with the five
pre rows and all six fields; with `sessionDate: 2026-12-15` the closing ratios (NVDA 2.4x). The client load path
(applySnapshot, then loadPriorSession) gives phase premarket, NVDA "Pre-market price $121.60 at 7:50 AM ET", +2.0%.
