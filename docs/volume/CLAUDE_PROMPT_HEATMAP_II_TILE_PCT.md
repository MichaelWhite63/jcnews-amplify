# Claude prompt: show the day's price change on Heatmap II volume-only tiles

Michael asked: "The Tick includes the day's price change but it isn't being displayed. Could it be included on the heatmap tiles?"

---

## 1. Context
- Repo /Users/michaelwhite/Documents/jcnews/Amplify, branch `feature/heatmap-ii` (head ffd5693 or later). The volume-only row is in `src/volume/VolumeOnlyRow.tsx`, `volumeOnlyModel.ts`, `volumeOnly.css`.
- The detector sends the day's price change as `dayChangePct`; the UI type calls it `pctChange` (mapping in `tests/publishVolumeLib.mjs`). The Volume page already shows it (`src/volume/VolumePage.tsx` ~line 293).
- `stripeModel.ts` currently takes cumVolume fields but explicitly not pctChange (comment ~line 203). Tiles need the newest non-null pctChange for the name, from any cumVolume event (cross, update, tick, clear).
- `tests/publish-volume.mjs` always sends `pctChange: null` today, so the Saturday test can't show it.

## 2. Hard rules
Stay on `feature/heatmap-ii`; commit locally only. No push, merge or force. No ampx, amplify or aws commands. Never run `tests/publish-article.mjs`. Never stage or commit `amplify_outputs.json`. No edits under ~/Documents/newsTrades. Watchlist Heatmap I and the flag-off build stay byte-identical (existing fixture and main-CSS check must pass).

## 3. What to build
1. **Model:** carry the latest non-null `pctChange` per name into the volume-only tile model (and the stripe model if that's the cleanest path), without changing anything Heatmap I renders.
2. **Tile:** under the ratio, show the change as `▲ +2.3%` / `▼ −1.4%` / `0.0%` with one decimal. Use the tile's neutral text colour, not red, amber or green, because red and amber mean news importance on this screen; the arrow carries the direction. If pctChange is null, show nothing (no "—" placeholder). Keep the tile's fixed size; on the smallest tile drop the arrow before truncating the number.
3. **Tooltip and side panel:** add "Day change +2.3%" to the tile tooltip and to the volume block shown when a tile is clicked.
4. **Test script:** add `--pct N` to `tests/publish-volume.mjs` (applies to `--ticker` events), and allow `--set "AAPL US=2.6@+3.1,MSFT US=3.4@-0.8"` (ratio@pct; the `@pct` part optional, existing `--set` syntax keeps working). Update `--help`.
5. **Tests:** unit tests for the model (newest non-null wins, null hides, negative/zero formatting) and a render test for the tile; then `npm run test:dj`, `test:viewer`, `test:access`, `test:volume`, `npx tsc --noEmit`, `npm run build` with the flag unset and with `VITE_VOLUME_PAGE=true`.
6. **Docs:** add the `--pct` / `@pct` example to the volume-only Saturday steps in `docs/volume/LOCAL_RUN.md`.

## 4. Final report
Commits, test and build results, the exact Saturday command to see it, and anything you changed from this spec and why.
