# Detector ↔ volume publisher interface

For the owner of the detector (`~/Documents/newsTrades/live`, News Predicting Trades). Michael hands this over;
nothing here asks for a change before you agree to it.

The JC News side adds two **separate processes** on the Mac. Neither imports detector code and neither can block it:

| Process | Reads | Writes |
|---|---|---|
| **Publisher** `amplify/scripts/volume/publish-detector.ts` | your `alerts_cum/` JSONL files (**read-only**) | AppSync (or the local dev server); its own cursor in the Amplify repo (`local-dev/volume/publisher-state/`) |
| **Watchlist consumer** `amplify/scripts/volume/watchlist-consumer.ts` | the SQS queue on the ticker-of-interest topic, or (`--source appsync`) the customer's product watchlist through the read-only AppSync query `getTickersOfInterest` | one marked block in a watchlist file (see below); its own day file in the Amplify repo |

## 1. What the publisher reads (no change needed)

- Folder: `alerts_cum/` (configurable with `--dir`; the shadow runs write to other folders).
- Files for ET date `D` (YYYY-MM-DD): `D.jsonl` (cumVolume events) and `D_spike5m.jsonl` (spike5m events, when
  `CUMVOL_ENABLE=1`). Templates are configurable (`--name-cum`, `--name-spike`).
- **One JSON object per line**, appended. The publisher reads only new complete lines (a partial last line waits for
  its newline), tolerates a missing file, and starts over if a file shrinks. It switches to the next date's files at
  midnight ET.
- Required per line: `alertId` (unique per day; the publisher dedupes on it), `alertKind`, `eventType`, `ticker`,
  `detectedAt` (UTC, `Z`). Everything else as today.
- Differences from the AppSync contract, all mapped by the publisher (`normalize.ts`, the same rules as
  `tests/publishVolumeLib.mjs`):

| Detector writes | Contract | Mapping |
|---|---|---|
| `dayChangePct` | `pctChange` | copied when `pctChange` is empty |
| spike5m `eventType: "spike"` | `"cross"` | renamed |
| `optFlag` `"Y"` / `"N"` | Boolean | `"Y"/"y"/"true"` = true, `"N"/"n"/"false"` = false |
| bare ticker (if any) | `"XXX US"` | `" US"` added |
| `minuteEt` missing | Int | from `alertTimeEt` (`HH:MM`), else from `detectedAt` |
| `threshold`, `feed`, `source`, `alertTimeEt`, `inStudyWindow` | (none) | dropped |
| `""` | `null` | converted |

- A line that fails validation is dropped on its own (counted in the publisher's log, never printed).

## 2. What the publisher would like added (optional)

The detector writes no status block today, so the publisher **derives** the batch status from the lines it has
seen: `universeCount` = names seen today, `countAtOrAbove` = names whose **latest** ratio is at or above 1.2 / 1.5 / 2.0,
`medianRatio` = null. These are **partial**: names the detector never wrote an event for are missing. Also, the
heartbeat comes from the publisher, so a stopped detector is not visible until watchlist ticks go stale.

**Ask:** once per poll (every 15 s), append one line to `alerts_cum/D_status.jsonl`:

```json
{"asOf":"2026-12-11T15:42:15Z","session":"open","universeCount":2812,"medianRatio":1.08,"countAtOrAbove":{"1.2":1349,"1.5":900,"2.0":506},"baselineDays":20,"baselineMethod":"median","thresholdFloor":1.2}
```

`asOf` = UTC time of the poll; `session` = `pre` | `open` | `closed`; `countAtOrAbove` over the whole universe;
`thresholdFloor` = the lowest cross threshold (1.2). When the file exists, the publisher uses its last valid line
instead of the derived numbers (the `asOf` then shows when the detector last polled). Nothing else changes.

## 3. The watchlist file

- Default today: the consumer writes **inside the Amplify repo** (`local-dev/volume/watchlist/extra_symbols.txt`),
  not into your folder. Pointing it at `data/extra_symbols.txt` is a **Phase B decision** made with you.
- If it does write `data/extra_symbols.txt`, it owns **only** this block and keeps every other line as it is
  (your hand-entered tickers and comments):
  ```
  # >>> jcnews-volume watchlist (managed by amplify/scripts/volume/watchlist; do not edit between the markers)
  # 2026-12-11: union of today's watchlists (symbols only)
  AAPL
  NVDA
  # <<< jcnews-volume watchlist
  ```
- Bare US tickers, one per line, `#` lines are comments. That matches `lv_cumvol._norm` / `extra_symbols()`.
  Symbols from other exchanges or with unusual characters are skipped.
- The file is replaced atomically (temp file + rename) and only when the block changes. Your detector re-reads it
  by modification time every poll, so no restart is needed.
- The block holds the union of today's users' lists (ET date). At midnight ET the block is emptied; your detector's
  own day list (`data/watchlist_state/D.txt`) keeps the day's symbols as before.
- **The production source: every user's watchlist from the SQS queue** (`--source sqs`). Each user's ticker of
  interest (TraFix -> subscriptionServer -> SNS topic `sendTickerFromApolloServerToAmplify`) lands in an SQS queue;
  the consumer merges the **union of all users' tickers** for the ET day into the block above. The detector then
  applies its watchlist rules to those names: 1.2x / clear 1.1 and a `tick` event every minute from 09:45 (2.0x /
  clear 1.8 for everyone else), within ~15 s of the file change.
  - **Tickers only, emails never stored.** The queue messages carry the user's email; the consumer reads only the
    symbols. No email reaches the file, the state files or the log.
  - **Cap:** at most 1,500 symbols a day by default (`--max-symbols N`, 0 = no cap). Anyone can call the public
    ticker mutations with any symbols; past the cap, names are dropped for the day and counted (`capped N` in the
    log), so your detector never gets an unbounded list of names to baseline.
  - **The first-day gap:** a ticker is published only the first time a user asks for it that day. On the day the
    queue goes live, tickers users added before it existed do not arrive; Michael seeds them by hand (or the switch
    is made in the evening). From the next day on the list is complete.
  ```
  cd ~/Documents/jcnews/Amplify/amplify
  VOLUME_WATCHLIST_QUEUE_URL='<queue-url>' npx tsx scripts/volume/watchlist-consumer.ts --source sqs \
    --out ~/Documents/newsTrades/live/data/extra_symbols.txt      # only after Michael decides; default --out is scratch
  ```
  Details: [LOCAL_RUN.md](LOCAL_RUN.md), "Watchlist feed for all users (SQS)"; deployment:
  [AWS_PHASE_B_RUNBOOK.md](AWS_PHASE_B_RUNBOOK.md) B3.
- **The one-user AppSync source** (`--source appsync`, local/sandbox only, ending): polls ONE user's product
  watchlist with the read-only query `getTickersOfInterest(email)` as a guest. The `valkey-query` fix refuses guest
  callers, so it stops working against production once that fix is deployed; the SQS source replaces it. The two
  never run at the same time on the same file.
- **Alternative** (needs a detector change): the consumer writes a separate file (for example
  `data/extra_symbols.jcnews.txt`) and the detector reads both. Tell Michael which you prefer.

## 4. Restart behaviour

- **Publisher restart:** it resumes from its saved cursor (`--from saved`, the default), so nothing is resent. Alerts
  that were read but not yet sent when it stopped are re-read from the file. With no cursor it starts at the end of
  the file and counts what is already there as sent. With several targets (`--target dev,appsync`) each target has
  its own cursor (`<date>.<target>.json`) and resumes from it; the files are still read once.
- **Detector restart:** no effect on the publisher: it keeps tailing the same files. If the detector rewrites a
  file shorter than before, the publisher starts that file over and its `alertId` dedupe drops the repeats.
- **Consumer restart:** it rebuilds the day's set from its own day file; messages not yet deleted come back from
  the queue (kept up to 14 days; a message sent before midnight ET is ignored).

## 5. Open questions for you

1. Can the detector write `D_status.jsonl` (section 2)? Any fields you would add or rename?
2. Marked block in `data/extra_symbols.txt`, or a second file (section 3)?
3. Will `alerts_cum/` stay the production folder, and `D.jsonl` / `D_spike5m.jsonl` the names?
4. Is `alertId` guaranteed unique per day across both files (the README says yes)?
5. Can a file ever be rewritten during the day (not only appended)? The publisher copes, but it should be rare.
