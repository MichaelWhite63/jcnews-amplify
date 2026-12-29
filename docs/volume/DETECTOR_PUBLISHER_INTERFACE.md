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
  applies its watchlist rules to those names: 1.2x / clear 1.1 and a `tick` event every minute from 09:35 (2.0x /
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

## 6. Pre-market watchlist price ticks from 07:30 ET (NPT-16, staged 2026-12-15, updated 2026-12-17)

Status: built and tested on the Mac in staging only. Nothing is live until Michael approves applying the patch and
installing the new 07:28 ET job. Until then the files are as before: ticks start at 09:45.

### What changes

- A **separate process** (bin/lv_premarket.py, started by a launchd job at 07:28 ET) appends one tick per
  **watchlist** symbol (data/extra_symbols.txt, plus the day's saved list data/watchlist_state/D.txt) per minute to
  alerts_cum/D.jsonl, from the first poll at or after **07:30:00 ET** up to and including the **09:44** minute.
  From **09:45** the detector writes the ticks exactly as today, so there is one tick per symbol per minute across the
  handover and no duplicate alertId.
- The detector keeps its 09:25 start. cross / update / clear and all volume alerting stay gated at 09:45
  (CUMVOL_START_MIN unchanged, 15).
- Price source: the Massive REST full-market snapshot /v2/snapshot/locale/us/markets/stocks/tickers, the same endpoint
  the detector polls. REST only; no WebSocket is opened. price = lastTrade.p (latest trade, extended hours included),
  or min.c when the snapshot has no lastTrade.

### New fields (added at the end of every VolumeAlert line)

| Field | Type | Pre-market ticks (07:30-09:44) | Detector events from 09:45 (cross/update/clear/tick) | spike5m |
|---|---|---|---|---|
| prevClose | number or null | previous official close, e.g. 332.67 | same (the detector's _prev_close) | null |
| session | "pre" or "rth" | "pre" before 09:30, "rth" from 09:30 | "rth" | "rth" |
| priceSource | string | "lastTrade" or "min" | "min" | "min" |
| priceAt | UTC ISO string or null | time of that trade / minute-bar close, e.g. "2026-12-16T13:29:50Z" | null | null |
| preMarketVol | integer or null | shares traded since 20:00 ET the previous evening so far, overnight trading included (snapshot min.av); from 09:30 to 09:44 the value at the last poll before 09:30 | null | null |
| preMarketChangePct | number or null | (price / prevClose - 1) x 100 | same formula as dayChangePct | null |

On pre-market ticks: cumVol, baseCumVol and cumRatio are **null** (never 0),
dayChangePct = preMarketChangePct (change vs prevClose), threshold = 1.2, onWatchlist = true,
firstCrossedAt12/2/5 = null, feed = "snapshot-premarket", alertId = D:SYM:cumVolume:tick:HH:MM:SS as for the regular ticks.
A watchlist symbol with no price in the snapshot gets no tick that minute. A symbol whose last trade is from an earlier day
still gets a tick; priceAt shows how old that price is.

Lines written before this change have none of the new fields; treat missing as null.

### Publisher / backend notes

- The publisher currently drops fields it does not list (normalize.ts), so the new fields are ignored until the
  JCNews side maps them. Extra fields do not fail validation as far as the detector side can tell; please confirm.
- price on pre-market ticks is the latest trade, while regular ticks carry the latest minute-bar close. They can differ
  by a few cents.
- The UI treats data before 09:35 as warm-up; it needs to accept session: "pre" ticks from 07:30. Ratios at or after 09:35 (`cumRatio`, `cumVol`, `baseCumVol`, `minuteEt`, `detectedAt`, `session`) start today's volume. Null-ratio 09:30-09:44 `rth` ticks stay pre-open. If the first ratios still arrive at 09:45, the UI behaves as before.

### Start time (updated Dec 17)

- The first tick minute is configurable: PREMARKET_START (env) or --start HH:MM. The production default is **07:30 ET**
  (Michael, Dec 17 06:15 ET: publish pre-market prices starting from 7:30 AM). The launchd job starts at 07:28 ET Mon-Fri and sets
  PREMARKET_START=07:30. The end stays 09:45 ET.
- 04:00 ET (the start of Massive pre-market trading) is used only for test and shadow runs.
- prevClose before the 08:30 baseline job: the previous session's day-aggs file is not on disk until then, so ticks before
  about 08:31 use the snapshot's prevDay.c. On Dec 16 at 06:55 ET, prevDay.c was the Dec 15 close for PLD, AAPL, NVDA and
  TQQQ (PLD 127.22, Massive daily close for Dec 15).
