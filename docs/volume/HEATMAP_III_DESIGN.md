# Watchlist Heatmap III: design

Status: built on branch `feature/heatmap-ii`, local commits only (not pushed, not deployed). Written 2026-12-15.
Inputs: [HEATMAP_II_IMPROVEMENT_REVIEW.md](HEATMAP_II_IMPROVEMENT_REVIEW.md) (sections 3 to 9) and
[HEATMAP_II_DESIGN.md](HEATMAP_II_DESIGN.md). Heatmap I and Heatmap II are unchanged.

Code: `src/volume/heatmap3/` (one lazy chunk). Tests: `src/volume/__tests__/heatmap3*.test.ts`, `heatmapIII.test.tsx`,
`heatmapIIUnchanged.test.ts`, `volumePage.test.tsx`.

## 1. Flag and nav

| Flag | Effect |
|---|---|
| `VITE_VOLUME_PAGE=true` | Volume page, Heatmap II (in production today) |
| `VITE_VOLUME_PAGE=true` and `VITE_HEATMAP_III=true` | also the **WATCHLIST HEATMAP III** button, directly under WATCHLIST HEATMAP II |

`HEATMAP_III_ON` (`src/volume/flag.ts`) is two plain comparisons with the exact value `'true'`, so a build without the
flag folds it to `false`. Heatmap III has its own flag because Heatmap II is live under `VITE_VOLUME_PAGE` alone: a
screen gated only by that flag would appear for every user at the next push to `main`. Michael sets
`VITE_HEATMAP_III=true` in the Amplify Console when ready (`.env.example` has a commented line).

View key `watchlist_heatmap3`, title "Watchlist Heatmap III" (no title row, like the other watchlist views). App passes
the same props as to Heatmap II, plus `headlineTip` (`{ headlineOf, sectionTip }` from `src/heatmapHeadlineTip.ts`):
importing that module from the lazy chunk made the bundler move the shared watchlist modules and `watchlistViz.css`
out of the main chunk (same reason Heatmap II receives `Heatmap` as a prop). `Heatmap` is accepted but not rendered:
Heatmap III draws its own map (`Hm3Map.tsx`) so that the held layout, NEW markers and palette need no change to the
shared `WatchlistHeatmap.tsx`.

## 2. What the screen shows

**Compact layout (Michael, Dec 17)**: "The 'List' is not necessary as everyone watches their own watchlist that comes
Apollo. The 'ALERTS' row is not necessary as all alerts are muted. The 'Needs attention' box should be a scrolling
'ticker' at the bottom of the page that always displays the most recent five or six High/Medium news items." The
List row, the ALERTS row and the Needs attention strip are gone; the freed height goes to the map and the side panel.

From top to bottom: pre-open banner (only before the open), legend, the map with the side column (Window 30 min /
1 hour / Session, side panel), gauge legend and status line, "Volume, no news" row, and last the one-line
**news ticker** (item 3). A visually hidden polite live region is kept. The map is always the whole Apollo watchlist,
ungrouped, as one map. The quiet-names line ("No High or Medium news in the last 30 min: PANW, MS, ...") is removed
too (Michael, Dec 17: it took too much screen space with a full watchlist; Heatmap I / II keep theirs).

Kept from Heatmap II, through its own models (not forked): box size = High + Medium story count, the volume gauge
(`stripeModel`, `VolumeStripe`), the price in the count's slot (`boxPrice.planBox`), the day change in the badge
(`heatmapBadge.badgePct`), the "Volume, no news" row (`volumeOnlyModel`, `VolumeOnlyTiles`), the status line.

### Tile

- Red / amber sections (High / Medium, Heatmap II's colours), ticker badge with the day change when it fits, the price, the headline, the gauge.
- **NEW** / "2 new" under the badge (white marker with a dark outline): stories in the window shown after the ticker was last opened.
- Bottom-left meta pill: headline age (bold while under 15 minutes) · `vol 2.4x since` · `15m 6.1x` · the day change
  when the badge has no room. Shown on tiles at least 110 x 90 px that are not
  "small" (shorter side under 70 px, the same limit below which the price and headline are not drawn).
- Tooltip (each section's title): the section's headline / time / source as in Heatmap II, plus one line "High headline
  12m ago (10:12 AM) · Vol 2.4x since 10:12 AM headline · Last 15 min 6.1x · Day change +1.2%".
- aria-label: counts, NEW count, headline age with clock time, vol since headline, last 15 min, the volume
  sentence, the price sentence, the day change (each with its time basis).
- No 2-minute glow in Heatmap III (the NEW marker replaces it).

### Side panel

Volume `2.4x` normal · tier · flag level · **today / final / delayed / Dec 14 close**; price and day change (with
"Dec 14 close" before the open); "Lead headline: High headline 12m ago (10:12 AM)"; vol since headline; last 15 min;
first crossing times; the story list. Hint with nothing selected: "Click a box or a news ticker item to list its High
and Medium stories here. Opening a box marks its stories seen. The curve (`VolumeSparkline` with its optional `news` prop)
shows a flag per story and a band from the lead headline to the last point.

## 3. Formulas, minimums, labels

Time basis on every number: "since 10:12 AM headline", "since open (pre-open news)", "Last 15 min", "today", "final",
"delayed", "prev close" / "Dec 14 close". Volume after a headline is **timing only**: no "caused", "because of",
"driven by" anywhere (tested).

**Lead story**: newest High story in the window, else newest Medium.

**Headline age**: `<1m`, `12m`, `1h 05m`, `2d`. Bold under 15 minutes (`FRESH_MS`).

**Vol since headline** (`newsVolume.ts volSinceHeadline`), from the 5-minute curve (`CurvePoint { m, cum, base }`:
`cum` = cumulative shares today at minute `m`, `base` = normal cumulative shares at `m`; linear interpolation between
points, `curveAt`):

    ratio = (cum(last) - cum(tStory)) / (base(last) - base(tStory))

| Case | Result |
|---|---|
| story before 09:30 ET (or an earlier day) | the day's cumulative ratio: "Vol 2.4x since open (pre-open news)" |
| story between 09:30 and the first curve point (about 09:45) | cum and base taken as 0 at 09:30, linear to the first point: "Vol ≈2.4x since 9:35 AM headline" |
| less than 10 minutes of curve after the story (`NEWS_MIN_ELAPSED_MIN`) | "Vol since headline: too soon" |
| no curve, or normal volume since the story under 10,000 shares (`MIN_NORMAL_SHARES`, half of THIN_BASE 20,000 because it covers a stretch of the day) | "Vol since headline: no baseline" |
| story at or after 16:00 | "Vol since headline: after the close" |
| before the open (previous-session values) | "Vol since headline: market not open yet" |

**Last 15 minutes** (`recentRatio.ts`): possible, because every curve point has both `cum` and `base`.

    ratio15 = (cum(now) - cum(now - 15)) / (base(now) - base(now - 15))

using the nearest points at or before each time. "n/a" unless: at least 4 points, now at or after 10:00 ET, two
distinct points, and a normal increment of at least 10,000 shares. After the close "now" is 16:00. Tile tag
`15m 6.1x` only when ratio15 >= 3 and above the cumulative ratio.

**News ticker** (`tickerNews.ts`, `NewsTicker.tsx`; Michael, Dec 17), replacing the Needs attention strip and its
urgency score (half-life, "Apply order", "How is this ranked?", all removed with `urgency.ts`):

- The **High/Medium stories** on the watchlist **in the selected window**, newest first by story time
  (`shownMs` of the latest update, as the tiles). Ties: High before Medium, then ticker A-Z. An item is a story, not a
  ticker: a name with two recent stories can appear twice. Low never appears. Before the open the feed holds the
  earlier session's stories and they show the same way, as on the map. No fixed count (Michael, Dec 17, second
  pass: "It is not necessary to display a specific number of article headlines. Just to display what is new."): as
  many as the line shows, cut at its right edge (at most 30 rendered).
- One line, full width, at the bottom of the page: "Latest news" fixed at the left, then per item
  `TICKER headline… 12m` (bold ticker, headline clipped at 48 characters with the full headline as the tooltip, age
  bold under 15 min) and NEW when the name has unseen stories, items separated by a neutral `--text-muted` "•".
- **Styling (Michael, Dec 17, third pass)**: no `High` / `Medium` pill; the item's text (ticker, headline, age) is
  coloured by importance instead (`hm3-ticker-high` / `hm3-ticker-mid`, the curve-flag variables): dark theme High
  `#f87171`, Medium `#fbbf24`; light theme High `#dc2626`, Medium `#b45309`, all at least 4.5:1 on `--bg-card`
  (palette test). The level stays in the accessible name. "Latest news" stays `--text-primary`, NEW keeps its badge.
  Text 0.9rem (was 0.75rem) in a 36 px line (was 30 px); the headline limit rose from 32 to 48 characters with the
  space the pill freed. No price, change or volume. The ticker is inside the block under the map that the map's height leaves free,
  so it stays on screen without scrolling the page.
- **Movement (Michael, Dec 17, second pass)**: "Scroll one slot to show the new article. ... Do not rerun articles
  through the ticker." The first version looped whenever the items overflowed, so it moved with no new news. Now the
  line stands still. When a new story arrives at the front it moves over one slot (one per new story, 0.7 s) so the
  new story comes in at the left; then it stops. Nothing loops and no story is shown twice. No movement on page load,
  on a window change, for a story leaving the window, for a late story landing behind one already shown, or under
  `prefers-reduced-motion: reduce` (`tickerNews.arrivals`). Older stories past the right edge are reached by sideways
  scrolling or Tab (no scrollbar is drawn in the 36 px line).
- Each item is a button that selects its ticker exactly like a tile (side panel, curve, NEW cleared; `aria-pressed`
  on the selected name). Accessible name "High, PLD, <headline>, 12m ago". Region label "Latest High and Medium
  news". Ticker changes are not announced. Empty: "No High or Medium news in the last 30 min." (or the hour / this
  session) in the same one-line bar.

## 4. Stable layout, NEW, live region, reduced motion

- **Held layout** (`layoutHold.ts`): positions and sizes are held while the pointer is over the map or a tile is
  selected; new data still updates every tile in place. An out-of-date layout is applied by **Apply layout (n)**
  (n = tiles that would move, resize, appear or disappear), or when the hold ends, at most every 10 s
  (`LAYOUT_MIN_MS`). A name new to the map while held goes to the **New tiles** strip at the map's bottom edge. A new
  window or map size is laid out at once.
- **NEW** (`lastSeen.ts`): per ticker, the time it was last opened (selected), in localStorage `heatmap3.lastSeen`
  (one key, pruned to today's watchlist names). A name never opened counts every story in the window as new. Opening a
  tile (or keeping it open while stories arrive, or clicking its news ticker item) clears it. There is no "Mark all
  seen" since Dec 17 (it lived on the removed ALERTS row). Other tabs
  follow through the `storage` event (the app's only BroadcastChannel is the single-tab handoff's).
- **Live region** (`aria-live="polite"`, visually hidden; `events.ts`, kept when the alerts went on Dec 17): new High
  stories and new 2.0x crossings on the watchlist, at most one announcement every 10 s, batched ("3 new High stories: AAPL, BA, PFE. 1 name newly at 2.0x
  volume: MSFT."). The first evaluation after loading only records what is there.
- **Reduced motion**: under `prefers-reduced-motion: reduce` nothing in `.hm3` animates; the news ticker does not
  move for a new story (the story just appears at the front).
  (Heatmap I/II's infinite glow in `watchlistViz.css` still has no such rule; not changed here.)

## 5. Lists (removed, Michael, Dec 17)

The client-only lists (List selector, Group by list, Edit lists, the side panel's "Lists:" checkboxes, `lists.ts`,
`ListsBar.tsx`) are removed: everyone watches their own Apollo watchlist. Old `heatmap3.lists` / `heatmap3.group` values
left in a browser's localStorage are ignored (not deleted); a user who had picked a list sees the whole watchlist.

## 6. Visual-only alerts (removed, Michael, Dec 17)

All alerts are muted at the desk, so the ALERTS row (Off / On, Mute alerts, the "Visual only" note, Mark all seen)
and the alert behaviour are removed: no alert firing, no pulsing ring on tiles (`hm3-flash`), no alert entries, no
`heatmap3.alerts` setting, no "⚑n" in the tab title (`titleOwner.setAlertPrefix` removed; the "(n)" volume prefix and
the handoff flash are unchanged). Kept: the screen-reader live region and its event detection (`events.ts`, formerly
`alerts.ts`), and the NEW markers. Still no sound anywhere (tested over the Heatmap III sources).

## 7. Before the open

`preMarket.ts` uses Heatmap II's price rule: previous-session values when the stored session is an earlier ET day, or
the phase is premarket (weekends and holidays too). Then the gauge, ratio, price, day change, last 15 min and the
side panel's ratios are the previous session's, shown in regular weight with "prev close" / "Dec 14 close", never as live;
vol since headline has no ratio; no "Volume, no news" tiles. Banner:
"Pre-market. Volume is scored from 9:45 AM ET; values shown are the Dec 14 close." (or "Market closed today. Volume
values shown are the Dec 12 close." on a weekend). Stories keep driving size, age and NEW. The Watchlist page badges
and the VOLUME nav count are not changed (pending the customer's decision).

## 8. Palette (decision 4)

**Michael, Dec 16: High and Medium use Heatmap II's colours** ("Use the same colors for High and Medium on the volume
tile boxes as is used on Heatmap II"). This replaces the indigo scale chosen on Dec 15 (High `#4338ca`, Medium
`#c7d2fe`).

- Fills and their text, from `src/watchlistViz.css` (`.viz-sec.high` / `.viz-sec.mid`), the same in both themes:
  High `#dc2626` with `#ffffff`, Medium `#f59e0b` with `#1c1206`. Used for the box sections, the legend swatches, the
  High / Medium tags (side panel; the news ticker has none since Dec 17) and the "New tiles" buttons. A test checks the hex values still
  equal watchlistViz.css.
- Curve news flags: dark theme = Heatmap II's level colours (`.lvl-high` `#f87171`, `.lvl-mid` `#fbbf24`). Light theme
  = `#dc2626` for High and amber-700 `#b45309` for Medium: `#f59e0b` is 2.15:1 on white, under 3:1 for a graphic, and
  Heatmap II has no light-theme level colours.
- Red / green values (the price move) only ever sit on the dark ticker badge or the meta pill (`#0d0f14` at 0.78, as
  on Heatmap II), never directly on a red fill: up `#4ade80`, down `#fda4af`, flat `#f0f2f8`. Direction is never
  colour alone (▲ / ▼). On dark panels up `#4ade80`, down `#fb7185` (the proposed `#e11d48` is 3.66:1 on `#181b25`);
  on light panels up `#15803d`, down `#be123c`.
- NEW: white `#ffffff` with a dark `#0d0f14` outline and text (the old yellow `#fde047` is 1.63:1 against the amber
  fill).
- Hover and selected never change the fill (Heatmap II's brightness hover dropped white-on-red under 4.5:1): a dark +
  white ring. (The alert ring and alert tag were removed with the alerts, Dec 17.)
- All Heatmap III text uses `--text-primary` (secondary is 4.44:1 on the light page).

Contrast (from `heatmap3Palette.test.ts`, `HM3_CONTRAST_TABLE=1`; text >= 4.5, graphics >= 3):

| Pair | Colours | Ratio |
|---|---|---|
| High tile text / price / prev close / headline, High tag, New tiles button | #ffffff on #dc2626 | 4.83 |
| Medium tile text / price / prev close / headline, Medium tag | #1c1206 on #f59e0b | 8.59 |
| Badge and meta pill text (over High / Medium) | #f0f2f8 on #3b1418 / #402e12 | 14.44 / 11.60 |
| Day change up on badge (High / Medium) | #4ade80 | 9.28 / 7.45 |
| Day change down on badge (High / Medium) | #fda4af | 8.55 / 6.87 |
| NEW marker | #0d0f14 on #ffffff | 19.17 |
| Dark theme text on card / page / #0d1320 | #f0f2f8 | 15.35 / 17.13 / 16.59 |
| Dark up on card / page / #0d1320 | #4ade80 | 9.86 / 11.00 / 10.65 |
| Dark down on card / page / #0d1320 | #fb7185 | 6.38 / 7.12 / 6.90 |
| Light text on card / page | #111827 | 17.74 / 16.28 |
| Light up on card / page | #15803d | 5.02 / 4.60 |
| Light down on card / page | #be123c | 6.29 / 5.77 |
| New tiles strip, Apply button | #f0f2f8 on #0d0f14 | 17.13 |
| Hover / selected ring (High / Medium) | #0d0f14 + #ffffff | 4.83 / 8.93 |
| NEW marker edge on the fills (High / Medium) | #ffffff + #0d0f14 | 4.83 / 8.93 |
| Gauge on the fills (High / Medium) | #e2e8f0 / #151923 | 3.92 / 8.18 |
| Curve flags dark (High / Medium, on card / #0d1320) | #f87171 / #fbbf24 | 6.21, 6.71 / 10.29, 11.12 |
| Curve flags light (High / Medium, on card / page) | #dc2626 / #b45309 | 4.83, 4.43 / 5.02, 4.61 |

## 9. Volume page

"Unexplained vol" is hidden (the detector never sets `newsPrior120m` on cumulative-volume events: 0 of 408,358 on
Dec 15). The page holds the watchlist stories, so a flagged name with a High or Medium story shown in the last 120
minutes now gets "News + Vol", titled "High story at 10:15 AM ET. Vol 2.4x since 10:15 AM headline." (the same rule
as item 1). "Unexplained spike" in the spike feed is unchanged (spikes carry the flag). The page's News filter and
"News first" sort still use the detector's flag.

## 10. Client-only, and the optional backend

Everything above is computed in the browser from data already delivered. Not built (needs a backend change and
Michael's approval): a pre-market price / gap and pre-market volume (Massive). Hooks ready for it: previous-session
values already go through one helper (`preMarket.ts sessionBasis`) and one tile model (`viewModel.ts tileModel`), so an
optional `premarket` field (gap %, pre-market volume ratio, as-of, source) can be added to `TileModel` and drawn in the
meta pill and the side panel when present; the pre-open banner is a single string from
`sessionBasis`.
