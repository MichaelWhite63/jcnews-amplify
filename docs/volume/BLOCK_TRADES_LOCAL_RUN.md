# Block trades on the Watchlist Timeline: local run and operations

Blocks are prints of 25,000 shares or more on watchlist names. The Timeline shows 50,000 and up by default. The
threshold is always a share count, never a dollar amount.

The same poller also sees every smaller print on those names (Massive REST `/v3/trades` already returns the full tape).
It detects split-order clusters (kind `split`) from 100–500 share non-retail prints and publishes them on the same
BlockTrade pipeline. The UI draws those clusters as **S** marks. No extra Massive endpoint is required: the poller
already pages every trade. Split detection parameters are optional CLI flags (`--split-window` seconds, default 120;
`--split-min-prints` 20; `--split-min-shares` 25000; `--split-uniform` 0.5; `--split-min-size` 100; `--split-max-size` 500).

```
Massive REST -> poll-block-trades.ts -> dev server (8790)  or  AppSync publishBlockTrades -> Watchlist Timeline
```

## Run it locally (no key, no AWS, no network)

1. Dev server, from the repo root:

   ```
   (cd amplify && VOLUME_STORE=memory npx tsx scripts/volume/dev-server.ts)
   ```

2. Play the recorded fixture into it. Use `--target dev` only, and a scratch state folder:

   ```
   F=$PWD/tests/fixtures/block-trades/2026-12-17
   (cd amplify && npx tsx scripts/volume/poll-block-trades.ts --target dev --replay $F --date 2026-12-17 \
      --watchlist $F/watchlist.txt --state-dir /tmp/block-trades-state --once)
   ```

   Expected: `13 kept`, then `dev sent 13, not sent 0`. That makes 10 blocks: 11 prints, one of them later corrected
   (replaced) and one cancelled (removed).

   **To see them on the Timeline, play the fixture on today's date**: `--date $(TZ=America/New_York date +%F)`. The
   Timeline only asks for today's blocks. The replay moves every print to that date at the same ET time of day.

   Running it again with the same `--state-dir` sends nothing, because the cursor is saved. Add `--from start` to send
   everything again, for example after restarting a memory-store dev server.

3. UI:

   ```
   VITE_VOLUME_DEV_API=http://localhost:8790 npm run dev
   ```

   Open Watchlist Timeline. The watchlist needs NVDA, AMD and BRK/B. With an empty one, run this in the browser console
   and reload:

   ```js
   localStorage.setItem('interestTickers', JSON.stringify(['NVDA US', 'AMD US', 'BRK/B US'].map(ticker => ({ ticker, ts: Date.now() }))))
   ```

   Set Window to Session. Prints later in the day than now extend the axis to the right of the now-line.

`VITE_BLOCK_TRADES=false` turns the feature off in the UI. Anything else, or leaving it unset, leaves it on. When the
backend has no block-trade operations, or refuses them, the Timeline hides the new controls and shows news only.

## The poller

`amplify/scripts/volume/poll-block-trades.ts`; its header lists every option. In short:

- `--target dev|appsync|dev,appsync` is required. `dev` only ever sends to this machine.
- One cycle every 15 s (`--interval`, at least 5). Each `--watchlist` file is read again each cycle and never written.
  Repeat `--watchlist` to union several files (the detector list and the watchlist consumer's output). A name added
  during the day starts at 04:00 ET.
- `--include-crossed` adds today's crossed / flagged names (cumRatio ≥ 1.2, or a cross / spike). Sources:
  `--alerts-dir` (detector `alerts_cum`, the same files the volume publisher reads), `--snapshot` (a
  getVolumeSnapshot JSON file), and, with `--target dev`, the local `/getVolumeSnapshot`. The production publisher
  IAM role can only call publish mutations, so AppSync `getVolumeSnapshot` is not used. `--watchlist-cap` (default
  400) keeps watchlist-file names first, then crossed names. `--crossed-refresh` (default 180 s) is how often those
  extra names are re-read. Massive REST stays at 20 names in parallel, the same as before; 400 names is the
  design budget in TIMELINE_BLOCK_TRADES_DESIGN.md.
- `--from start` re-reads the session from 04:00 ET on that process start. Leave it off for the LaunchAgent: a
  restart then resumes the saved cursor. Delivered tradeIds are stored in `<date>.<target>.sent.json` and are not
  sent again unless the mark changed.
- `--stop-at HH:MM` (ET), SIGINT and SIGTERM all stop it the same way: one last send of up to 15 s, then exit 0. Blocks
  not delivered by then are read again at the next start.
- Exit codes: 0 done or stopped, 2 bad configuration, 1 unexpected error.
- If the backend does not have `publishBlockTrades` yet, it logs one line, keeps the blocks and tries again every
  5 minutes. With `--once` it exits 0 and leaves the cursor where it was.
- The key comes from `MASSIVE_API_KEY` in the environment. It is sent as a header and never logged.

### State files

`<state-dir>/<date>.<target>.json` (default `local-dev/volume/block-trades-state/`, gitignored): per name, the SIP time
of the last print, the ids of the prints at exactly that time, and the last price and side for the tick test. It moves
only after everything up to it was delivered. Deleting it is safe: the day is read again from 04:00 ET and the backend
ignores what it already has.

`<date>.<target>.sent.json` holds the last payload published under each tradeId, so a restart or a re-read does not
publish the same block or split again. `<date>.splits.json` keeps, per ticker, 2-minute bucket aggregates for the
split baseline plus only the last ~17 minutes of candidate prints (cluster cap 15 min + one 2-minute window). It is
no longer an all-day dump of every slice print.

### What it fills in

| Field | Rule |
|---|---|
| `tradeId` | `<date>:<ticker>:<exchange>:<trade id>`. Off-exchange prints carry the TRF too (`202-71675`), because each TRF numbers its own trades. Without a trade id: `seq<sequence number>` |
| `side` | Quote test: at or above the ask = buy, at or below the bid = sell, inside the spread = unknown (`sideMethod` stays `nbbo`). Without a usable quote (missing, over 5 minutes old, crossed or locked): tick test |
| `isDarkPool` | `trf_id` is present |
| `pctAdv` | Shares as % of the average volume of the previous 20 sessions, from Massive daily bars, asked once per name and day, only for names with a block. Null with fewer than 20 sessions |
| `correction` | SIP correction indicator 12 = `correct`; 7, 8, 10, 11 = `cancel` |

**Not checked against live Massive data** (the build had no key). Check these before the first production day:

- that quotes history reaches back to 04:00 ET for the pre-market backfill. If it does not, those blocks fall back to
  the tick test;
- that a correction or cancellation record carries the original print's trade id. If it does not, the original stays on
  the Timeline and the correction shows as a second block;
- how long the first cycle takes when it starts late in the day, since it reads every print since 04:00 ET.

## Future: sub-second real-time blocks

**The Massive REST poll may need to be replaced later with sub-second real-time blocks** (Michael, Dec 18).

- REST polling sees a print up to about 15 s late (one cycle) plus the request time.
- The candidate is TradeFlow Alert's `tfa-live`, which already holds the stocks WebSocket. It would filter `T.*` prints,
  map them to `BlockTrade` with `source = "tfa-ws"`, and forward them through SQS to `publishBlockTrades`.
- `tfa-live` runs only 09:15-16:05 ET on weekdays, so on its own it would miss 07:30-09:15 and 16:05-16:15. Either its
  hours are extended or this poller covers the edges.
- The swap is clean because the contract does not depend on the source: same fields and same `tradeId` rule (see
  `blocks/mapTrade.ts`), only `source` differs. No backend or UI change. Both can run side by side during a trial, and
  the backend keeps one block per `tradeId`.

## Scheduled run (sample only, not installed)

`docs/volume/block-trades-poller.plist.example`: Mon-Fri from 07:30 ET, ending at 16:15 ET through `--stop-at 16:15`.
That runs the same clean stop as SIGTERM, so no second "stop" job is needed. Prints from 04:00 ET are read at the start.

It starts a wrapper that you create outside the repo, `~/.local/bin/jcnews-block-trades-poller.sh` (mode 700):

```bash
#!/bin/bash
A=/Users/michaelwhite/Documents/jcnews/Amplify/amplify
f="$HOME/.config/jcnews/volume-appsync-url"     # mode 600, holds the AppSync URL
if [ ! -f "$f" ] || [ "$(stat -f %Lp "$f")" != 600 ]; then echo "[block-poll] URL file missing or not mode 600"; exit 2; fi
VOLUME_APPSYNC_URL="$(cat "$f")"; export VOLUME_APPSYNC_URL
# Export MASSIVE_API_KEY here from AWS Secrets Manager (tfa/massive, us-east-1), the way the other Massive jobs do.
# Never echo it, and never write it to a file.
[ -n "$MASSIVE_API_KEY" ] || { echo "[block-poll] no Massive key"; exit 2; }
export AWS_REGION=us-east-2
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
cd "$A" || exit 2
exec /opt/homebrew/bin/node "$A/node_modules/tsx/dist/cli.mjs" scripts/volume/poll-block-trades.ts \
  --target appsync --stop-at 16:15 \
  --watchlist /Users/michaelwhite/Documents/newsTrades/live/data/extra_symbols.txt \
  --watchlist /Users/michaelwhite/Documents/jcnews/Amplify/local-dev/volume/watchlist/extra_symbols.txt \
  --include-crossed --alerts-dir /Users/michaelwhite/Documents/newsTrades/live/alerts_cum \
  --watchlist-cap 400
```

Leave `--from start` off the wrapper. The existing `--target`, `--stop-at` and single `--watchlist` arguments still
work unchanged. Add the second `--watchlist` (consumer union), `--include-crossed` and `--alerts-dir` so names that
appear on the Volume page Watchlist scope, and names that crossed today, are polled.

The URL file name is an example: use the one the volume publisher's wrapper already reads. The poller publishes with
the volume publisher's AWS profile.

Deploy order: backend (schema, handler, and the publisher policy that allows `publishBlockTrades`), then the poller with
`--target appsync`, then the UI.
