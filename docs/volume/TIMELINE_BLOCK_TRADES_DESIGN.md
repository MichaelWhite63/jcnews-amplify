# Watchlist Timeline with block trades: design

Status: design only, **all decisions finalized** (Michael, Dec 18). Nothing built, committed or deployed.
Written 2026-12-18, updated 2026-12-18 with the finalized UI choices (section 8).
Inputs: Michael's email of Dec 17, 11:11 AM ET ("News will still be displayed as dots. Block trades can be an X"),
the design Page "Watchlist Timeline with block trades", and Michael's decisions of Dec 18 (sections 3, 5 and 8).

Code today: the Timeline is `src/WatchlistTimeline.tsx` with `src/watchlistViz.ts` and `src/watchlistViz.css`.
No block-trade code exists yet.

## 1. Goal

Show block trades on the Watchlist Timeline next to the news, on the same ticker lanes and the same time axis, so a
trader can see **when** a block printed relative to a headline:

- a block **before** a headline: possible positioning ahead of the news;
- a block **right after** a headline: institutional reaction;
- a block with **no news** on that ticker: unexplained institutional flow.

Timing only: no "caused", "because of" or "driven by" anywhere.

## 2. What the screen shows

From top to bottom: the toolbar, the legend, the lanes with the time axis, and the detail panel.

### Toolbar

| Control | Options | Notes |
|---|---|---|
| Window | 30 min / 1 hour / Session | unchanged, saved per view as today |
| Show | All / High + Med / High | unchanged news importance filter |
| Layers | All / News only / Blocks only | new |
| Min block | All blocks / ≥ 25k sh / **≥ 50k sh (default)** / ≥ 100k sh / ≥ 250k sh | new, share count only |
| Sort | — | removed: lanes are always newest first |

### Lanes and marks

- **News stays as dots**, unchanged: High 14 px `#f87171`, Medium 11 px `#fbbf24`, Low 8 px indigo
  (`#818cf8`); the 2-minute new glow and the selected ring stay.
- **Block trades are a diagonal X coloured by buy/sell direction** (Michael, Dec 18):

| Side | Dark theme | Light theme | Meaning |
|---|---|---|---|
| Buy | `#22c55e` | `#16a34a` | buyer-initiated, at or above the ask |
| Sell | `#f43f5e` | `#dc2626` | seller-initiated, at or below the bid |
| Unknown | `#94a3b8` | `#64748b` | midpoint, or side cannot be classified |

  A red sell X is told apart from a red High-news dot by its shape (diagonal X, not a circle) and by the crisp halo
  in the lane colour drawn around every X. The side is also written in words in the tooltip and the detail panel.
- **X size scales with share count** (Michael, Dec 18: shares, not dollars), in four steps:

| Shares | X size |
|---|---|
| under 50,000 (only with "All blocks" or "≥ 25k sh") | 11 px |
| 50,000 – 99,999 | 14 px |
| 100,000 – 249,999 | 17 px |
| 250,000 and up | 20 px |

- **Dark pool** (finalized, Michael, Dec 18): a **dashed X** means a dark-pool print (off-exchange, FINRA ADF / TRF);
  a **solid X** means every other (lit) block.
- **Overlap**: every X has a halo in the lane colour so it stays legible over gridlines and dots. An X in the same
  minute as a news dot on its lane is nudged 9 px up so both marks stay visible.
- **Hover** (finalized, Michael, Dec 18): hovering **any X or news dot** shows its details in a tooltip.
- **Hover tooltip**, news dot: ticker, time, importance, headline, source.
- **Hover tooltip**, block X: ticker, time (ET), buy/sell side and how it was classified (`sideMethod`), shares, price, notional (shown as information only), venue and
  lit / dark pool, condition codes, % of average daily volume, and timing against the nearest headline on that
  ticker ("5m before High headline", "Same minute as High headline", "+4m after High headline", or
  "No news on this ticker today"). Hovering a mark lists every event on that lane within about 2.5 minutes in one
  tooltip, so clustered marks can be told apart and clicked.
- **Legend** adds: green solid X = Buy, lit; green dashed X = Buy, dark pool; red X = Sell (dashed = dark pool);
  gray X = midpoint / unknown side; "X size = shares".

### Detail panel

**Finalized (Michael, Dec 18): the detail panel stays on the right, as in the mockup.** Clicking a dot, an X or a
ticker name opens a **right-hand panel** (like Heatmap III's side panel) with that
ticker's headlines and block prints in one list, newest first; block items carry the X and a left rule in the
block's buy/sell colour, with the side written out.
Selecting a dot still shows the story; selecting an X shows the block's details. Today the Timeline opens the story
**below** the lanes; it moves to the right-hand panel.

**Finalized (Michael, Dec 18): a ticker with block trades but no news gets its own lane**, labelled
"No news — blocks only", on by default.

## 3. Threshold rule (Michael, Dec 18)

**Default block threshold: `size >= 50,000 shares`. It is strictly a number of shares, not a dollar amount.**

- The producer stores every print with `size >= 25,000` so the lower UI filters ("All blocks", "≥ 25k sh") have
  something to show; the UI default filter is ≥ 50,000 shares.
- Notional (`size × price`) is carried and shown in the tooltip, but never decides what counts as a block or how
  big the X is.

## 4. Source-agnostic `BlockTrade` event and backend contract

The UI and the Amplify backend only know `BlockTrade`. They never depend on where a block came from, so the
producer can be swapped (section 6) with **zero UI or backend schema changes**.

| Field | Type | Meaning |
|---|---|---|
| `tradeId` | string | Stable event ID and dedupe key: `<sessionDate>:<ticker>:<exchange>:<sequence or source trade id>`. The same print delivered twice, or by two producers during a switch-over, has the same `tradeId`. |
| `ticker` | string | Lane, in the watchlist form used by `VolumeAlert.ticker` ("XXX US") |
| `timestamp` | AWSDateTime (UTC) | SIP time of the print; position on the time axis |
| `size` | float | Shares (float, since sizes can be fractional and AppSync Int is 32-bit) |
| `price` | float | Print price |
| `notional` | float | `size × price`, information only |
| `exchange` | integer | Exchange ID of the print (Massive / SIP exchange ID) |
| `isDarkPool` | boolean | Reported off-exchange through a FINRA trade reporting facility |
| `conditions` | integer array | Condition codes, so the UI can flag late or special prints |
| `pctAdv` | float, nullable | `size` as % of 20-day average daily volume; null when no baseline |
| `source` | string | `"massive-rest"` now, `"tfa-ws"` later (others possible). For diagnostics only; the UI does not branch on it. |
| `session` | string | `'pre'` (04:00–09:30 ET) / `'rth'` / `'post'` (16:00–20:00 ET) |
| `side` | string | `'buy'` / `'sell'` / `'unknown'` (midpoint or not classifiable); sets the X colour |
| `sideMethod` | string, optional | `'nbbo'` / `'tick'` / `'unknown'`: how `side` was classified; shown in the tooltip |
| `correction` | string, nullable | `'cancel'` / `'correct'` when a later message busts or corrects the print; the UI removes or replaces by `tradeId` |

Backend shape, following the volume page (`publishVolumeBatch` / `onVolumeBatch` / `getVolumeSnapshot`):

- `publishBlockTrades(sessionDate, blocks: [BlockTrade])`: producer-only mutation (not callable by browsers),
  stores by `tradeId` (a repeat is a no-op) and fans out.
- `onBlockTrades`: subscription for new blocks, same access rule as the volume subscription (signed-in viewers, no guests).
- `getBlockTrades(sessionDate, tickers)`: today's stored blocks for the viewer's watchlist, for page load and reconnect.
- Only prints of watchlist names are stored; retention is one session, like the volume day data.

## 5. Ingestion Phase 1: Option B, Massive REST `/v3/trades/{ticker}` (Michael, Dec 18)

**Michael, Dec 18: "Start with option B."** Option B is a poller on Michael's Mac that reads Massive REST trades.

- **Why B**: Michael's Massive plan is paid and real-time with unlimited REST; REST costs nothing extra in AWS or
  EC2; it works pre-market through after-hours; and it is decoupled from TradeFlow Alert's EC2 schedule
  (weekdays 09:15–16:05 ET). The account's single stocks WebSocket is already used by TradeFlow Alert and the
  detector, so a new consumer must use REST.
- **Scope**: the union of the watchlist names the volume feed already knows (the watchlist consumer's list), so every
  viewer's names are covered. Ticker form is mapped to Massive symbols the same way the price code does.
- **Polling cadence**: one cycle every 15 s, one request per ticker per cycle (follow `next_url` pages when a ticker
  has more than `limit` trades, using `limit=50000`). About 400 names is about 1,600 requests a minute, within the
  unlimited REST plan.
- **Cursoring**: per ticker, remember the last SIP timestamp seen and request `timestamp.gt=<last>`, `order=asc`,
  `sort=timestamp`. Keep `tradeId`s seen at the cursor timestamp so prints that share a timestamp are not lost or
  repeated. Cursors are saved per day; after a restart the poller resumes from them. On the first run of the day it
  starts at 04:00 ET so the pre-market is covered.
- **Filtering**: keep `size >= 25,000` (section 3); drop prints whose conditions mark them as not a regular trade for
  block purposes only if Michael agrees; otherwise keep them and pass `conditions` through. Map `trf_id` present to
  `isDarkPool = true`. Set `source = "massive-rest"`.
- **Buy/sell side** (section 9): the poller classifies each kept print and sets `side` and `sideMethod`.
- **Delivery**: publish kept prints to AppSync with `publishBlockTrades`, the same way the volume publisher sends
  detector events.
- **Schedule**: its own LaunchAgent pair on the Mac, Mon–Fri **07:30–16:15 ET**, alongside the volume publisher
  (start job at 07:30, stop job with a clean `SIGTERM` at 16:15, `KeepAlive` only inside the window). Prints from
  04:00 to 07:30 ET are backfilled at start through the cursor.
- **Key**: the Massive key is read at runtime from AWS Secrets Manager (`tfa/massive`, us-east-1), like the other
  Massive jobs; never written to config, logs or the repo.
- **Cost**: $0 extra AWS or EC2.

## 6. Future upgrade path: sub-second real-time blocks

**The Massive REST poll may need to be replaced later with sub-second real-time blocks** (Michael, Dec 18: "put in
the documentation that the Massive REST poll may need to be replaced with the sub-second real-time blocks").

- **Why**: REST polling sees a print up to one poll cycle (about 15 s) plus request time after it happens. During a
  fast tape, a trader comparing a block with a headline may want the block on screen within a second.
- **Candidate replacement**: TradeFlow Alert's `tfa-live` already holds the stocks WebSocket. It could filter
  `T.*` prints with `size >= 50,000` (or `>= 25,000` to keep the lower UI filters), map each to `BlockTrade` with
  `source = "tfa-ws"`, and forward it through SQS to the AppSync `publishBlockTrades` mutation.
- **Caveat today**: `tfa-live` runs on EC2 only on weekdays **09:15–16:05 ET**, so on its own it would miss
  07:30–09:15 and 16:05–16:15. Either its hours would be extended, or the REST poller would cover the edges.
- **Why the swap is clean**: both producers write the same `BlockTrade` shape with the same `tradeId` rule. The UI
  and backend schema do not change; only the producer and its `source` value do. During a trial both can run side by
  side, and dedupe by `tradeId` keeps one X per print, which also lets the two be compared for latency.

## 7. Build status

Nothing here is built. All design decisions are finalized (section 8); implementation still waits for Michael's
go-ahead to build.

## 8. Decisions (all finalized, Michael, Dec 18)

| Decision | Final choice |
|---|---|
| Block threshold | ≥ 50,000 shares, strictly a share count, not a dollar amount (section 3) |
| Data source | Option B: poll Massive REST `/v3/trades/{ticker}`, with the section 6 note that it may need to be replaced by sub-second real-time blocks |
| X colour | By buy/sell direction: green buy, red/rose sell, slate gray midpoint/unknown |
| Dark pool cue | Dashed X for dark-pool prints, solid X for all other (lit) blocks |
| Block-only lanes | Shown by default for tickers with block trades but no news |
| Hover | Hovering any X or news dot shows its details in a tooltip |
| Detail panel | On the right, as in the mockup |

No UI questions remain open.

## 9. Buy/sell direction

The producer classifies each block and writes `side` and `sideMethod`; the UI only colours by `side`.

**Option B (Massive REST `/v3/trades/{ticker}`):**

1. **NBBO quote test (preferred, `sideMethod = "nbbo"`):** for each kept block, read the prevailing NBBO from Massive
   REST quotes (`/v3/quotes/{ticker}`, latest quote at or before the trade's SIP timestamp). Price at or above the ask:
   `buy`. Price at or below the bid: `sell`. Price strictly between bid and ask: `unknown`. Blocks are rare (prints of
   25,000 shares and up), so this adds few quote requests. Whether the plan's quotes history is deep enough for the
   pre-market backfill should be checked during the build.
2. **Tick test (fallback, `sideMethod = "tick"`):** if no usable quote exists (missing, stale, or crossed/locked), compare
   the price with the previous trade of the same ticker: higher = `buy`, lower = `sell`; unchanged = the previous
   trade's side, or `unknown` if there is none.
3. **Unknown (`sideMethod = "unknown"`):** if neither test can classify the print, `side = "unknown"` and the X is slate gray.

Late-reported or special-condition prints keep their `conditions`, and the tooltip shows them, because their quote
at report time may not be the quote when they traded.

**Later, if the real-time path (section 6) is adopted:** TradeFlow Alert's `tfa-live` already receives live quotes
(`Q.<sym>`) on its roughly 308-symbol universe, so it can run the NBBO test on the live quote at the print without
extra requests. It writes the same `side` / `sideMethod` fields, so the UI does not change. Names outside that
universe would fall back to the tick test or `unknown`.
