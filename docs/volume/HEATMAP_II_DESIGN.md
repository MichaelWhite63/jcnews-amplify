# Watchlist Heatmap II: design

Status: design only (nothing built). Written 2026-12-11 for Michael White. Build prompt for Claude Code:
[CLAUDE_PROMPT_HEATMAP_II.md](CLAUDE_PROMPT_HEATMAP_II.md). Depends on the Volume page work on branch
`feature/volume-page` (HEAD d8a365a at the time of writing, not pushed, not deployed).

**Removed 2026-12-18**, replaced by Watchlist Heatmap III: [HEATMAP_III_DESIGN.md](HEATMAP_III_DESIGN.md). Kept for the
gauge's design (section 3), which Heatmap III still uses.

## 0. What Michael asked for (his words)

> Add a new screen that adds volume to the watchlist heatmap. Call the new screen "watchlist heatmap II". Keep the
> heatmap logic the same for news. To the news blocks add a thin vertical stripe on the right side that is the
> current day volume. The 1.0x volume the stripe will be half full. Scale the volume amount up or down from the 1.0x.
>
> Create test capability as tomorrow is Saturday and there will not be any news or trading. I can use a script to
> manually send news (`AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "NVDA US"`).

Decisions already made that this design keeps: watchlist threshold 1.2x, non-watchlist 2.0x (clear levels 1.1x / 1.8x);
tiers Elevated 1.2-2x, High 2-5x, Extreme >= 5x on the cyan-to-magenta ramp (red/amber stay reserved for news
importance); hand-built CSS/SVG, no chart library; volume data reaches the UI only through AppSync (production) or the
local dev server (now); the volume AppSync pieces are NOT deployed and everything is built and tested on the Mac first.

## 1. Findings that shape the design

1. **State of the branch.** `feature/volume-page` is checked out in the working tree, HEAD d8a365a "Volume: show every take in ticker news",
   about a dozen commits ahead of f0229cf (the volume work) and already merged with current main (1d86373 = origin/main, PR #13).
   Working tree is clean except two untracked docs (VOLUME_PAGE_DESIGN.md, CLAUDE_PROMPT_VOLUME_BUILD.md). It contains
   the schema, dev server (`amplify/scripts/volume/dev-server.ts`, SSE + snapshot), fake publisher, the pure model
   (`src/volume/volumeModel.ts`), the App-level feed hook (`useVolumeFeed`), the Volume page and the `VITE_VOLUME_PAGE` flag.
   `WatchlistHeatmap.tsx` and `watchlistViz.ts` are identical on the branch and on main.
2. **The volume feed already exists at App level.** `useVolumeFeed` is called once in `App.tsx` (inert unless the flag is on) and exposes
   `state.latest: Map<'AAPL US', VolumeAlert>` with `cumRatio`, `firstCrossedAt12/2/5`, `baseCumVol`, `detectedAt`, plus `phase` and `version`.
   Heatmap II needs **no new subscription and no new request**. It reads the same feed the Volume page and the tab title use.
3. **"News block" = one box per ticker** (not one per story). Boxes are laid out by `squarify` from High+Medium story counts and
   are split into a red High part and an amber Medium part. The stripe goes on the right edge of that box.
4. **Existing volume bar scale does not satisfy "1.0x = half".** The Volume page rows use a square-root scale to 6x, which puts 1.0x at 41% and
   1.2x at 45%. The stripe therefore needs its own scale function (section 3), named and documented so nobody reuses `barFraction` for it.
5. **The news script publishes to production AppSync** (section 7.1). The local UI reads news from the deployed API, so one local screen
   shows production news plus local volume. That works; it just has two sources, and the test plan says so plainly.
6. **Gotchas that would silently break Saturday's test** (all handled in section 7): (a) the heatmap only receives news for tickers on the viewer's
   watchlist; (b) `publish-article.mjs` sends source "Reuters" when no `--screen` is given, and the local dev bypass only allows
   "Unlicensed,DowJones,Dow Jones", so the article is dropped unless the bypass source list is widened; (c) `data/extra_symbols.txt` for the real detector is still empty, so
   real watchlist names get no ticks yet (this does not matter for local testing, which uses the fake publisher / script).

## 2. The screen

**Name and place.** Nav button **WATCHLIST HEATMAP II**, directly after WATCHLIST HEATMAP in the button row. View key `watchlist_heatmap2`,
page title "Watchlist Heatmap II". The existing WATCHLIST HEATMAP is untouched and keeps working with the flag on or off.

**Feature flag.** Same flag as the Volume page, `VITE_VOLUME_PAGE=true` (default off, exact value only). One flag, because the screen is useless without the
volume feed and it keeps the "flag off = build identical to main" guarantee. With the flag off: no button, no stripe code in the main bundle,
no volume request. (A second flag was considered and rejected: two flags that must both be on is more to forget.)

**Reuse, not fork.** The news logic (windows 30 min / 1 hour / session, `heatmapCounts`, `squarify`, High/Medium sections, glow for news in the last
2 minutes, click-for-stories side panel, "no news" footer) stays in `WatchlistHeatmap.tsx`. That component gets **one optional prop**:

```ts
interface HeatmapStripe {
  /** Room in px the gauge takes from the box's right edge (0 = no gauge); the centred count is kept clear of it. */
  width(boxW: number, boxH: number): number
  /** The stripe element for a ticker (absolute-positioned, aria-hidden). */
  node(ticker: string, boxW: number, boxH: number): ReactNode
  /** Extra words for the box's aria-label / title, e.g. "volume 1.5x normal, Elevated". '' = nothing. */
  label(ticker: string): string
  /** Optional block under the ticker name in the side panel (ratio, first-crossed times). */
  side?(ticker: string): ReactNode
}
```

and optional `windowKey?: string` (so II remembers its own window; default is today's key) and `subtitle?: ReactNode` (II adds a legend line).
**When `stripe` is not passed the component renders exactly the markup it renders today** (a test pins this). The wrapper
`src/volume/WatchlistHeatmapII.tsx` builds the `stripe` object from the volume feed and is loaded with `React.lazy` only when the flag is on
(same pattern as `VolumePage`), so the flag-off main bundle and main CSS are unchanged.

**Layout** (revised after Michael's first test: the edge stripe read as the border between two boxes). The box keeps its size and its red/amber area keeps
its full size. The gauge sits **inside** the coloured area, inset from its right, top and bottom edges (3.3), so the box colour shows on all four sides of
the gauge and the box edges and gaps look exactly like Watchlist Heatmap I. Only the centred count/label is shifted left, by the room the gauge takes
(`HeatmapStripe.width`), so it never sits under the gauge; on boxes too narrow for the ticker badge and the gauge side by side, the gauge starts below the badge.
Box areas are still decided by news counts only. Volume never changes a box's size, order or colour.

**Legend / status line** (II only), under the existing legend: a mini gauge sample (with its bold 1x line) plus "Volume gauge (inside each box) = today's
volume vs normal for this time of day. The bold line is 1x (normal). Half full = 1x, three quarters = 2x, full = 4x or more." and a feed status: "Volume: live, updated 10:41 AM ET" /
"Volume: warming up (scored from 9:45 AM ET)" / "Volume: market closed, final ratios" / "Volume: delayed, last update 10:38 AM ET" / "Volume feed not connected".

## 3. The volume gauge (was "the stripe")

### 3.1 Scale (recommendation: log2, centred on 1.0x, range 0.25x to 4x)

```
fill = clamp( 0.5 + log2(ratio) / 4 , 0, 1 )
```

| Volume vs normal | Stripe fill | Meaning |
|---|---|---|
| 0.25x or less | 0% (empty) | a quarter of normal or less |
| 0.5x | 25% | half of normal |
| 0.7x | 37% | |
| **1.0x** | **50%** | exactly normal: half full |
| 1.2x | 57% | watchlist alert level |
| 1.5x | 65% | |
| 2.0x | 75% | non-watchlist alert level |
| 3.0x | 90% | |
| 4x or more | 100% (capped) | |

**Why log2 and not linear.** Michael said "scale up or down from 1.0x". Volume ratios are multiplicative: twice normal and half of normal are equally unusual,
and log2 gives them equal distance from the middle (75% and 25%). A linear scale with 1.0x at half puts 2.0x at the very top, so 1.2x, 2x, 5x and 30x all
end up in the same last few pixels and you cannot tell "a bit busy" from "wildly busy". Square-root (the Volume page's scale) cannot put 1.0x at half.
The 4x top is a deliberate choice: the interesting watchlist range is 1.2x to 4x, and a thin stripe has only about 100 to 300 px of height, so giving that range the upper half uses the pixels where decisions are made.
Range 8x was tried on paper: 1.2x would sit at 54%, only 4 points above the midline, which is not visible on a short box.

**Above the top (> 4x).** The fill is 100% and a small "cap" notch (a lighter 3 px cap with a ▲) sits at the top of the gauge so "4x+" reads differently from "exactly 4x" (exactly 4x is full with no ▲).
The real number is always in the tooltip and the side panel (e.g. "34.9x"). Optionally an "Extreme" outline in magenta when >= 5x.

**Below the bottom (< 0.25x).** Empty fill but a visible 1 px base line so it reads as "tracked, very quiet" and not as "no data".

### 3.2 Colour, ruler, states

- **Track.** A dark, solid track (`#151923`) with a 1 px light outline (`#e2e8f0`) and 3 px corner radius, in both themes: the gauge always sits on the
  news red or amber, which do not change with the theme, so a light track would vanish on amber.
- **Fill colour by tier**, the Volume page's ramp in its dark-theme values (tier 0 slate `#94a3b8`, Elevated `#67e8f9`, High `#06b6d4`, Extreme `#e879f9`):
  below 1.2x a neutral slate (so a quiet name does not look alerted). The ramp never uses red or amber, which belong to the news sections.
  Tier is `tierOf(ratio)` from volumeModel (the same function the chips and Volume page use), so the gauge and the Volume page can never disagree.
- **Ruler** at 0.5x, 1x, 2x and 4x (25%, 50%, 75%, 100%):
  - **1.0x, the reference:** a bold 3 px white line that extends 4 px beyond both sides of the track, with a 1 px dark halo (`#0d0f14`) so it shows over the
    track, every fill colour, and the red/amber around the gauge. Always drawn when the gauge has data, even on the smallest box.
  - **0.5x and 2x:** thin 1 px lines across the track only (light over the track, dark over the fill). Hidden when the track is shorter than 40 px.
  - **4x** is the top of the track.
  - **Labels** to the left of the gauge, inside the box: "1x" when the box is at least 120 px tall; "2x" and "4x" too from 240 px tall. 10 px semi-bold
    white text with a dark text-shadow so it reads on red and amber. No labels on boxes narrower than 100 px or on shorter boxes (the bold 1x line stays).
- **Flag level** (1.2x if the ticker is on the viewer's watchlist, 2.0x if not; `thresholdFor(isWatch).on`): a small white notch (triangle, dark drop shadow)
  on the track's left edge, not a full line, so it cannot be confused with 1x. Hidden when the track is shorter than 90 px (it would touch the 1x line).
- **No volume data** (no entry for the ticker, `cumRatio` null, feed not connected, or nothing scored yet): hatched track (dark and slate stripes, still solid
  on red/amber), no fill, no ruler. Never a half-full gauge, because half-full means "exactly normal". Tooltip says which reason applies (below).
- **Thin baseline** (`baseCumVol < 20,000`, the model's THIN_BASE): fill is drawn but the outline is dashed and "thin, ratio is noisy" is in the tooltip.
- **Freshness.** Watchlist names tick about once a minute. If the ticker's latest event is more than 150 s older than the feed's latest poll, or the feed phase is
  `stale`, the gauge is drawn at 55% opacity and the tooltip says "as of 10:38 AM ET (3 min ago)".
  After the close (phase `closed`) the gauge keeps the final ratio at full opacity and the tooltip says "final". Before 9:45 AM ET: hatched, "Volume is scored from 9:45 AM ET".
- **Motion.** The fill height eases over 600 ms when a new value arrives (the one-per-second flush already limits churn). `prefers-reduced-motion`: no transition.

### 3.3 Geometry

All of it is computed by `gaugeGeom(boxW, boxH, tickerLength)` in `src/volume/stripeModel.ts`.

| | Rule |
|---|---|
| Gauge width | 8 px up to 80 px box width, 10 px up to 140 px, 14 px wider. No gauge on boxes 44 px wide or less, or 28 px tall or less (where the ticker badge is dropped). |
| Inset | From the coloured area's right, top and bottom edges: `round(min(boxW, boxH) / 12)`, clamped to 4..12 px (12 px from a 144 px box). Raised from 8 px after Michael's second look. |
| Below the badge | When the ticker badge and the gauge would overlap side by side, the gauge starts 4 px below the badge, if that still leaves a 24 px track. |
| Labels | "1x" from 120 px box height (track ≥ 60 px); "1x", "2x", "4x" from 240 px (track ≥ 150 px); none under 100 px box width. |
| Room kept clear | inset + gauge width + 4 px (1x line) + 4 px gap, + 18 px with labels. The centred count/label is shifted left by half of it (the right-most section in a row layout, every section in a column layout). |

Fill grows from the bottom like a gauge. Plain absolutely-positioned spans (track, fill, ruler, notch, labels); no SVG needed.

### 3.4 Tooltip and accessibility

The stripe itself is `aria-hidden` (the box is a single button). The **box's aria-label and title are extended** with the volume sentence so keyboard and screen-reader users get it and nothing is colour-only:

- `NVDA: 2 High, 1 Medium. Volume 1.5x normal, Elevated (watchlist flag 1.2x), first at or above 1.2x at 10:12 AM ET, as of 10:41 AM ET.`
- `MEI: 1 High. Volume 34.9x normal, Extreme (gauge full at 4x and above), as of 12:58 PM ET.`
- `TSLA: 1 Medium. Volume 0.6x normal.` (no alert wording below the flag level)
- `AMD: 1 High. No volume data yet for AMD.` / `Volume is scored from 9:45 AM ET.` / `Volume feed not connected.` / `Not tracked: below 2.0x or not on the volume watchlist.`

Hovering the gauge shows the same volume sentence on its own (the gauge has its own `title`). Tier is also in words ("Elevated / High / Extreme"), never colour alone, and position + ruler carry the magnitude without colour.
Contrast, checked with the existing `contrastRatio` helper (>= 3:1, non-text UI minimum): ruler lines vs fill and vs track; fill vs track; the 1x line (or its halo)
vs the track, every fill colour, the news red and the news amber; the track (or its outline) vs red and amber.
The side panel (box selected) adds: **Volume 1.5x normal · Elevated · first ≥ 1.2x at 10:12 AM ET** (and ≥ 2x / ≥ 5x times when they exist) and, if `VolumeSparkline` fits, today's curve vs normal.

### 3.5 Day price change on the boxes (2026-12-14)

Every news box with a known day change shows it once, as "▲ +1.2%" / "▼ −8.7%" / "0.0%" (the one shared formatter, `heatmapBadge.ts`
`dayChangeBadgeText`). **Where** (`src/volume/boxDayChange.ts`, one pure rule): after the ticker in the badge when `badgePct` has room
(unchanged); otherwise in a small pill with the badge's dark background (`rgba(13,15,20,0.78)`), 8 px from the box's **bottom-left corner**;
when the corner is taken, just **under the badge** (4 px below it); otherwise nowhere. A pill spot is used only when the pill (12-13 px bold,
width estimated at 0.62 em per character + 6 px padding each side) stays inside the box, starts at least 4 px below the badge, ends at least
4 px left of the gauge's room, and, on boxes that draw counts (min(w, h) >= 70), clears by 4 px the centred count of every section it
overlaps horizontally. Headlines are kept clear through the optional `HeatmapStripe.box` hook: sections the pill reaches are shrunk by the
same amount top and bottom before `fitHeadline` runs, so the shared fitting code is unchanged. Boxes with no ticker badge (w <= 44 or
h <= 28) never get a pill. **No data** (no cumVolume event today, a null ratio, warm-up before 9:45 ET, offline): nothing, no dash and no
"0.0%", as on the tiles; the box aria-label keeps "Day change +2.4%." when known, so the pill is `aria-hidden` and has no pointer events.
Stale / closed: the last known change, not faded (as before).
**Colours** (`src/volume/dayChange.css`, `DAY_CHANGE_COLORS`; the arrow stays, so colour is never the only signal): up `#86efac`, down
`#fca5a5`, flat `#f0f2f8`, on the pill and on the badge's change text (now full opacity in Heatmap II). WCAG contrast on the pill/badge
background over the High red / Medium amber: up 11.5 / 9.3, down 8.5 / 6.8, flat 14.4 / 11.6 (still >= 6.1 with the hover/glow brightening).
The "Volume, no news" tiles colour the change the same way: dark theme the same colours on `#13161e` (12.9 / 9.5 / 16.2); light theme
`#166534` / `#b91c1c` / `#111827` on `#eceef4` (6.2 / 5.6 / 15.3). Watchlist Heatmap I never gets the `vdc-*` classes or the pill.

### 3.6 Price on the boxes, in place of the story count (2026-12-15)

The box size already says how many High + Medium stories there are, so Heatmap II no longer draws the count; each news box shows the
stock's **last price** once, "$123.45" / "$1,234.50" (`src/volume/boxPrice.ts` `fmtPrice`), in the count's slot (same height and font
size rule) of the box's **largest section** (a tie goes to High, or to the equal Medium section when the price only fits there). The other
section of a split box shows its headline only. Box sizes, order, colours and the fitted headlines are unchanged (the fitting still reserves
the count's height); the box aria-label keeps "2 High, 1 Medium" and adds "Price $123.45." / "Previous close $123.45." / "Price $123.45,
delayed.". The price shrinks to fit left of the gauge (and right of the ticker badge when it stands alone); below 12 px it is a dash.
Small boxes (min(w, h) < 70) still draw nothing. **Source**: the `price` of the ticker's newest cumVolume event in the App-level volume feed
(`state.latest`; no new request): about once a minute for watchlist names that tick (from 9:45 ET), otherwise the last cross / update /
clear, which can be hours old. Not tied to the ratio, unlike the day change. **Dash "–"** when there is no record or the price is null /
not > 0: names with no volume record today (never crossed 2.0x, not yet ticking) have no price anywhere in the client. **Labelling**
(`priceFor`): the stored session is an earlier day than today (ET) or the phase is premarket (also weekends, and 9:30 until today's first
data): dimmed with a small "prev close" label above it (dropped when it would leave the section or touch the badge; the day-change pill
keeps clear of it); feed delayed (stale) or offline with today's data: dimmed, no label; live, warm-up and closed today: normal. "Dimmed"
is a regular weight instead of bold: the colour stays the section's (white on red 4.83:1, `#1c1206` on amber 8.59:1), because any lighter
white on `#dc2626` falls under 4.5:1. Today's first batch resets `state.latest`, so the previous close turns into a dash until each
name's first event. Watchlist Heatmap I keeps its counts (the optional `HeatmapBoxExtra.count` hook is absent there).

### 3.7 Live feed recovery without a reload (2026-12-15)

A page opened at 07:30 on 2026-12-15 showed no volume after 09:45 until it was reloaded. The publisher and AppSync
were fine; the Mac slept 07:56:39-07:57:50 and the page's subscription never came back. The AppSync transport
only reported a subscription error, never resubscribed, never asked for a reload after Amplify reconnected, and
nothing noticed a silent stream. `src/volume/feedSupervisor.ts` now owns the subscription for `useVolumeFeed`:

- **Error**: the transport reports the stream closed (`onClosed`); resubscribe after 5, 10, 20, 40 s, then every
  60 s in market hours (doubling up to 15 min outside them).
- **Amplify reconnect**: `Connected` after `ConnectionDisrupted` (Hub `api` channel) asks for a snapshot reload.
- **Watchdog**: weekdays 09:25-16:05 ET, no batch for 2 min means resubscribe; the wait doubles after each silent
  attempt (2, 4, 8, 15 min) and resets when a batch arrives. Heartbeats every 15 s keep it quiet while live.
- **Wake**: a 5 s timer more than 30 s late on a visible page means a sleep: resubscribe at once.
- **Reload guard**: recovery only marks a reload as needed; the snapshot is fetched once the stream is proven
  back (first batch or the reconnect signal), at most once a minute.

Traffic: nothing while batches arrive. A reconnect is a few KB; a recovery reload is one snapshot (at most about
0.7 MB, `SNAPSHOT_BUDGET_BYTES`), less than one minute of live batches (about 0.8-1 MB). A silent weekday (holiday,
publisher stopped) costs about 30 reconnects and no snapshot. Tests: `feedSupervisor.test.ts` (07:30 page, sleep,
volume at 09:45) and `volumeTransport.test.ts`.

## 4. Data flow

```
detector / fake publisher / publish-volume.mjs
      │  publishVolumeBatch (dev server now, AppSync later)
      ▼
 store ──getVolumeSnapshot (once on load / reconnect)──┐
      └──onVolumeBatch (live, buffered 1 s)────────────┤
                                                       ▼
                                      useVolumeFeed (App level, already built)
                                         state.latest: Map<ticker, VolumeAlert>, phase, version
                                                       │
                              WatchlistHeatmapII (lazy) ── stripe object ──▶ WatchlistHeatmap (news logic unchanged)
```

- **Value per ticker:** `state.latest.get(normTicker(ticker)).cumRatio`: the newest cumVolume event of any type (cross, update, clear or tick all carry the current ratio;
  `mergeLatest` already keeps the newest by time). `spike5m` events carry no cumRatio and are ignored by the stripe.
- **Load and live:** snapshot on load, live batches after, exactly as the hook already does (subscribe first, buffer, snapshot, replay). Heatmap II re-renders on `feed.version` only; the stripe lookup is a Map read per visible box (at most a few dozen).
- **Which tickers have data:** watchlist names the detector knows (data/extra_symbols.txt in production; the watchlist file or `publish-volume.mjs` locally) get a tick about once a minute from 09:45 ET.
  Non-watchlist names only appear when they cross 2.0x. The heatmap's boxes are drawn from the viewer's watchlist news, so in practice every box has a tick source **if the detector's list includes it**.
  A watchlist name that is missing from the detector's list shows the hatched "no volume data" stripe: a deliberate, visible signal, not a bug (and the same rule the Volume page uses).
  The snapshot request already asks for every watchlist ticker (`transport.snapshot({ tickers: watch })`).
- **Thresholds** use the **viewer's** watchlist (`feed.watch`), not the event's `onWatchlist` (informational only), as decided earlier.
- **Field names.** The stripe reads only `cumRatio` (plus `detectedAt`, `firstCrossedAt12/2/5`, `baseCumVol`), which the detector and the branch agree on. The one known
  mismatch (detector `dayChangePct` vs branch `pctChange`; spike `eventType` "spike") is being fixed by the separate alignment prompt and does not touch the stripe.
- **Nothing here needs AWS today.** Locally the transport is the dev server. In the later AWS phase only the transport changes (AppSync `onVolumeBatch` / `getVolumeSnapshot`); Heatmap II does not change.

## 5. Files to add / change

| File | Change |
|---|---|
| `src/volume/stripeModel.ts` (new) | Pure functions: `stripeFill(ratio)`, `STRIPE_MIN/MAX/CAP`, `stripeInfo(feed, ticker)` -> { fill, tier, capped, state: 'ok'\|'nodata'\|'warmup'\|'stale'\|'closed'\|'offline', thin, asOfMs, ticks[], threshold, label, tooltip }, `stripeWidth(boxW)`, tick visibility rules. No React. |
| `src/volume/VolumeStripe.tsx` + `src/volume/stripe.css` (new) | The stripe element and its CSS (uses the `--vol-*` tokens; CSS imports volume.css so the tokens exist). |
| `src/volume/WatchlistHeatmapII.tsx` (new) | Wrapper: builds the `stripe` prop and legend/status from `VolumeFeed`, renders `WatchlistHeatmap`. |
| `src/WatchlistHeatmap.tsx` | Add optional `stripe`, `windowKey`, `subtitle` props; no change in behaviour or markup when absent. |
| `src/watchlistViz.css` | One rule: `.viz-box.has-stripe .viz-secs { right: calc(2px + var(--stripe-w) + 3px) }` (only matches when the class is present). |
| `src/App.tsx` | Lazy import (flag-gated, like VolumePage), `'watchlist_heatmap2'` in the `activeView` union, title map, nav button list (after WATCHLIST HEATMAP, flag-gated like VOLUME), the line-611 view check, and the `right-column--narrow` check, plus the render branch passing `feed={interestFeed} … volumeFeed={volumeFeed}`. |
| `tests/publish-volume.mjs` (new) | The weekend volume script (section 6). Plain Node 18+, no AWS, no dependencies. |
| `tests/publish-article.mjs` | **Optional, backward compatible**: add `--importance N`, `--source S` and `--headline T` flags. Defaults stay exactly as today. Michael's command line works unchanged. |
| `docs/volume/LOCAL_RUN.md` | New section "Heatmap II and the Saturday test" (section 7 of this doc, as commands). |
| `.env.example` | Comment on the existing VITE_VOLUME_PAGE line: also enables Watchlist Heatmap II. |

**Tests to add** (`node:test` via tsx, run by `npm run test:volume`):
1. `stripeFill`: 0.25 -> 0, 0.5 -> 0.25, 1 -> 0.5 exactly, 2 -> 0.75, 4 -> 1, 34.9 -> 1 (capped, flag set), 0.1 -> 0, null/NaN/0/negative -> no fill; monotonic over a sweep; symmetric (fill(2x) - 0.5 == 0.5 - fill(0.5x)).
2. Tier/threshold wiring: stripe tier equals `tierOf`; flag-level tick is 1.2 for a watchlist name and 2.0 for another; 1.0x tick always at 50%.
3. `stripeInfo` states: no entry -> nodata; `cumRatio` null -> nodata; before scoring -> warmup; stale phase and old event -> reduced; closed -> final; thin base flagged; tooltip strings for each (snapshot-style assertions).
4. Tick hiding by stripe height; `stripeWidth` buckets; no stripe on tiny boxes.
5. **Regression:** `renderToStaticMarkup(<WatchlistHeatmap …/>)` without `stripe` is byte-identical to the markup captured from main's component for a fixed feed (fixture committed with the test).
6. Render smoke: Heatmap II with simulated volume (`buildUniverse/DetectorSim` from fakeModel, like volumePage.test.tsx) renders a stripe per box, `has-stripe` class, the extended aria-label, and the hatched state for a ticker with no data.
7. `tests/publish-volume.mjs` helpers (batch building, argument parsing, loopback-only URL guard, ramp steps, `--set` parsing) as `tests/__tests__/publishVolume.test.mjs` or a pure `tests/publishVolumeLib.mjs`.
8. Flag-off check: `VITE_VOLUME_PAGE` unset: no HEATMAP II button, main CSS byte-identical to before this change, `npm run build` passes.

## 6. Weekend test capability

### 6.1 News (Michael's existing script, no change needed)

`tests/publish-article.mjs` signs a `publishNewArticle` mutation with IAM SigV4 (profile from `AWS_PROFILE=JCNews`, region us-east-2). **It targets production AppSync**: the endpoint is hard-coded in the script
as the default (override with `APPSYNC_URL`). It is Michael's own script and the mutation only fans the article out to live subscribers (the handler passes the fields through; Claude should confirm
by reading `amplify/functions/news-query/handler.ts` that it writes no database row). So running it on Saturday is fine, with two honest consequences:
(1) anyone with equity.jcnews.ai open whose watchlist contains that ticker and whose allowed sources include the article's source will also see the "[TEST] Breaking: Market moves on Fed commentary" item until they reload;
(2) the local UI sees it only because the local UI also subscribes to the deployed AppSync for news ("news and the server watchlist are still read from the deployed API; only volume data comes from the local dev server", LOCAL_RUN.md).
What it sends: ticker as given, source "Reuters" (or "Dow Jones" with `--screen`), **importance "2" = High (red)**, category MKTS, `publishedDate` = now.
Limitations for this test: every test story is High, so the amber Medium part never appears (hence the optional `--importance` flag, `--importance 5` = Medium); and the article is dropped by the local UI unless the source is allowed and the ticker is on the local watchlist (steps below).

### 6.2 Volume: `tests/publish-volume.mjs` (new, local only)

Plain Node script that builds a valid `VolumeBatch` (same field names as `types.ts`; `cumVol` derived from ratio and a base) and POSTs it to the **local dev server**
(default `http://127.0.0.1:8790/publishVolumeBatch`). It uses no AWS credentials and **refuses any URL that is not 127.0.0.1 / localhost** (so it can never hit AppSync by mistake).

```
node tests/publish-volume.mjs --ticker "NVDA US" --ratio 1.5            # one tick: NVDA at 1.5x (stripe 65%, cyan)
node tests/publish-volume.mjs --set "NVDA US=1.5,AAPL US=0.6,TSLA US=3,MEI US=12,AMD US=1.0"   # several names in one batch
node tests/publish-volume.mjs --scene spread                             # preset: 8 names from 0.3x to 9x, to eyeball the whole scale
node tests/publish-volume.mjs --scenario ramp --ticker "NVDA US" --from 0.5 --to 5 --steps 12 --every 5   # ratio steps up every 5 s (fill climbs, tier colours change, cross at 1.2x)
node tests/publish-volume.mjs --scenario fade --ticker "NVDA US" --from 3 --to 0.8 --steps 10 --every 5   # comes back down, clears below 1.1x
node tests/publish-volume.mjs --ticker "NVDA US" --clear                 # a clear event (ratio below 1.1x)
node tests/publish-volume.mjs --replay ~/Documents/newsTrades/live/alerts_cum/2026-12-11.jsonl --speed 30   # demo/replay (read-only)
```

Options: `--event cross|update|clear|tick` (default: `cross` the first time a ticker is >= 1.2x in this run, `tick` after, `clear` below 1.1x), `--session open|closed|pre` (default open; `closed` shows the final-ratio state),
`--date YYYY-MM-DD` (default today ET; **Saturday is fine**, the UI takes the session date from the batch), `--url`, `--dry-run` (print the batch, send nothing),
`--news` (sets `newsPrior120m` true), `--crossed-at HH:MM` (sets firstCrossedAt12/2/5 consistently with the ratio; default: now for the levels the ratio has reached).
Output: one line per batch, counts and ticker=ratio only. **Replay:** reads the detector's own `alerts_cum/<date>.jsonl` (already in VolumeAlert shape) or a gzipped replay file, **read-only**, groups lines by detector minute, and sends one batch per simulated minute at `--speed`;
it runs each line through the same field normaliser the dev server uses (so the detector/branch name alignment is applied in one place). Replaying a real day gives Michael a realistic day of ticks for his own watchlist names without waiting for Monday.
For a whole simulated market (2,800 names, spikes from the real alerts CSV, tick-per-minute for watchlist names) the existing `fake-publisher.ts` remains the tool; `publish-volume.mjs` is the hands-on "I choose the number" tool.

### 6.3 Saturday, step by step

Nothing here touches AWS except the news script, which is the one Michael already uses. Docker is optional (the dev server falls back to a JSON file).

1. **Terminal 1, dev server.** `cd ~/Documents/jcnews/Amplify/amplify && npx tsx scripts/volume/dev-server.ts` (optional first: the DynamoDB Local `docker run` line in LOCAL_RUN.md).
2. **Terminal 2, UI.** From the repo root:
   `VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 VITE_ACCESS_DEV_BYPASS=1 VITE_ACCESS_DEV_BYPASS_SOURCES="Reuters,Dow Jones,DowJones,Unlicensed" npm run dev`
   (the extra source is needed because the test article's source is "Reuters"; this variable is read only by the local bypass).
3. **Browser, http://localhost:5173** (exactly this origin). In DevTools console put the test names on the local watchlist, then reload:
   `localStorage.setItem('interestTickers', JSON.stringify(['NVDA US','AAPL US','TSLA US','AMD US','MEI US'].map(ticker => ({ ticker, ts: Date.now() })))); location.reload()`
   Without this the news script's article is silently ignored (the feed only keeps watchlist tickers).
4. **Terminal 3, news.** `cd ~/Documents/jcnews/Amplify; AWS_PROFILE=JCNews node tests/publish-article.mjs --ticker "NVDA US"` (repeat for AAPL US, TSLA US ...; with the optional flag `--importance 5` for amber).
   Click **WATCHLIST HEATMAP II**: an NVDA box appears with red High part, glowing for 2 minutes. Its stripe is **hatched** because no volume has been sent yet. That is the "no volume data" check.
5. **Terminal 4, volume.** `node tests/publish-volume.mjs --ticker "NVDA US" --ratio 1.5` -> NVDA's stripe fills to about two thirds, cyan, with the 1.0x line at half and a small 1.2x tick just above it; tooltip reads "Volume 1.5x normal, Elevated ...".
   Then `--ratio 1.0` (exactly half), `--ratio 0.5` (a quarter), `--ratio 3` (nine tenths, teal), `--ratio 12` (full, magenta, cap notch, tooltip "12.0x"). Or `--scene spread` once, or `--scenario ramp` to watch it climb.
6. **Compare with the old screen.** Click WATCHLIST HEATMAP: identical boxes, no stripes. Switch back and forth; windows (30 min / 1 hour / session) behave the same on both.
7. **Other states.** `--session closed` -> "final" wording; stop the dev server or all publishing for 3 minutes -> stripes fade and the status line says delayed; `--ratio 0.1` -> empty fill with base line (not hatched). Tab title and the VOLUME count move with ratio 1.2x and above too (existing behaviour).
8. **Stop:** Ctrl-C all terminals; `git status` must not show `amplify_outputs.json`.

**Works locally vs needs the later AWS phase.**

| Works on the Mac now | Needs the later AWS phase (Michael's go) |
|---|---|
| Heatmap II screen, stripes, tests, flag | AppSync schema deploy (onVolumeBatch / getVolumeSnapshot / publishVolumeBatch) |
| Volume values from dev server (publish-volume.mjs, fake-publisher, replay) | DynamoDB table, IAM publisher for the detector |
| News from Michael's script via the **deployed** news AppSync (needs internet and the JCNews AWS profile) | SQS queue on the ticker topic so real watchlists reach the detector |
| Replay of real detector output files | Production UI showing real volume (the flag stays off in production until then) |

If Michael would rather not publish a test article to production at all, a **local news injector** is the follow-up (not part of this build): the dev server relays a `news` SSE event that a dev-only hook feeds into the same handler as `onNewArticle`.
It needs a small refactor of the subscription handler in App.tsx, so it is left as an explicit option rather than silently included.

## 7. Acceptance criteria

1. With `VITE_VOLUME_PAGE` unset: no WATCHLIST HEATMAP II button, no new request, main CSS and the existing heatmap markup byte-identical to before; `npm run test:dj && test:viewer && test:access && test:volume` and `npm run build` pass.
2. With the flag on, WATCHLIST HEATMAP II shows the same boxes (same sizes, order, colours, windows, glow, side panel, quiet list) as WATCHLIST HEATMAP for the same feed. Only the right-edge stripes, a legend line and the volume sentence differ.
3. Stripe fill: 1.0x exactly half; 2x three quarters; 0.5x one quarter; 4x or more full with a cap notch; below 0.25x empty with a base line. Verified by the unit tests and by eye with `--scene spread`.
4. Colours: tier ramp cyan to magenta, neutral below 1.2x, never red or amber. Ticks at 1.0x, the name's flag level and 2.0x (hidden when too short). Contrast checked in both themes.
5. No volume data, warm-up, delayed, closed and thin-baseline are visibly different from "1.0x" and from each other, with matching tooltip/aria text.
6. Every box's aria-label includes the volume sentence; the stripe is not the only carrier of the information.
7. A published volume change appears within about 2 seconds (one flush) without reload; a page reload restores stripes from the snapshot.
8. `publish-volume.mjs` works with no AWS credentials, refuses non-local URLs, and `--dry-run` prints without sending. `publish-article.mjs` still works unchanged with Michael's command line.
9. Nothing pushed, merged or deployed; `amplify_outputs.json` not staged; nothing under `~/Documents/newsTrades` modified.

## 8. Open points (defaults chosen; Michael can overrule)

- **Range 0.25x to 4x** (chosen) vs 0.125x to 8x. Easy to change: two constants in `stripeModel.ts`.
- **Stocks with volume but no news** do not appear on this screen (boxes come from news). They stay on the Volume page. A "volume-only" strip could be added later.
  **Now covered for watchlist names:** a "Volume, no news" row of grey tiles under the map shows watchlist names at 2.0x or more
  (kept down to 1.8x) with no High or Medium news in the window, with the same gauge and the ratio; they leave the quiet line.
  Non-watchlist names still appear only on the Volume page. See LOCAL_RUN.md, "Volume-only tiles on Heatmap II".
- **Window for the volume** is always "today so far"; the 30 min / 1 hour / session control only changes the news counts.
- **Ratio text on the box** is not drawn (the stripe is meant to be thin and glanceable); the number lives in the tooltip and side panel. A "show ratios" toggle is a small later addition.
