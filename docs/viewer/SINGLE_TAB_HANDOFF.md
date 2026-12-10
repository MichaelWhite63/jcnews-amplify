# Single news tab handoff (flag `VITE_SINGLE_TAB_HANDOFF`, off by default)

TraFix opens every news link in a new browser tab. When the flag is on, a new tab passes its ticker to the
existing JC News tab and closes itself. Only the exact value `true` turns it on. When it's missing or has any
other value, the app behaves as before: `main.tsx` renders exactly the same tree and nothing in `src/viewer/` runs.

Code: `src/viewer/handoff.ts` (logic), `src/viewer/HandedOffScreen.tsx`, `src/viewer/tickerSearch.ts`
(the Search button path, shared), `src/main.tsx` (wiring). Tests: `npm run test:viewer`.

## How it works

1. `main.tsx` calls `startHandoff()` before `AccessProvider` mounts.
2. `navigator.locks.request('jcnews-viewer-main', {ifAvailable: true})`:
   - **Lock acquired** → this is the MAIN tab. It holds the lock for the life of the tab and listens on
     `BroadcastChannel('jcnews-viewer')`.
   - **Lock not available** → this is a NEW tab.
3. The NEW tab decides what to do from the URL and the stored session (`jcnews.access.v1`):

| Case | What happens |
|---|---|
| `?ticker=` missing or malformed | Normal tab |
| Token present, nothing stored | Normal tab, today's sign-in |
| Token for the stored person, session has more than 300 s left (`isSamePersonWithFreshSession`) | Today's bootstrap: removes the token from the URL with `replaceState` and adopts the stored session with **no exchange**. Then hand off and close |
| Token for the stored person, session stale or expired | Today's bootstrap **exchanges the token in this tab** and writes the session. The MAIN tab adopts it through `onStorageChanged`. Then hand off and close |
| Token for a different person | Normal tab, no handoff, today's sign-in |
| No token, stored session fresh | Hand off and close (the tab would use that same session anyway) |
| Exchange fails, link is invalid, or today's code silently keeps an old session | No close; today's screen (error, reopen link or app) |

4. Handoff: post `{type: 'ticker', ticker, nonce}` (never the token) and wait up to 250 ms for `{type: 'ack', nonce}`.
   - **Ack** → `window.close()`. If the tab is still open 400 ms later, show "Opened in your existing JCNews tab —
     you can close this tab." The **Use this tab instead** button sets a per-tab `sessionStorage` marker and calls
     `location.reload()`. The token has already been removed from the URL, so the reloaded tab signs in from the
     stored session. That session was confirmed fresh just before the handoff, and the token is never reused.
   - **No ack** (the MAIN tab is gone, or not signed in yet) → continue as a normal tab. The session from step 3
     is reused, so there is no second exchange.
5. MAIN tab, on a valid `ticker` message (duplicate nonces and malformed messages are ignored): run the Search
   path (`applyTickerSearch` → `setTicker`, `setSearchTicker`, `fetchTickerNews`, which switches back to the news
   view), send the ack, set the address bar to `?ticker=…` with `replaceState`, and flash the tab title. The main tab
   acks only once App is mounted (that is, signed in).

History rule (Chrome): a tab opened from outside the browser can call `window.close()` only while
`history.length === 1`. This path uses only `history.replaceState`. It never uses `pushState`,
`location.assign`, `location.href` or hash changes, and the button is a `<button>`, not an `<a href="#">`.

If `navigator.locks` or `BroadcastChannel` is missing, the result is `disabled` and the app renders as before.

## Known issue in AccessProvider (affects all users, flag on or off)

The mount effect in `AccessProvider` has deps `[controller, started]` and calls `setStarted(true)`. The re-run
that follows runs the cleanup, which **removes** the `storage`, `visibilitychange` and `online` listeners, and then
returns early. So today `onStorageChanged` and the refresh when the tab becomes visible never run. With the flag
on, `AccessProvider` gets `syncAcrossTabs` and attaches its own `storage` listener, so the MAIN tab adopts a
session that a NEW tab wrote. The flag-off path was left unchanged on purpose; fix the general bug separately.

## Local check

Use the existing local access set-up (`docs/access/LOCAL_TESTING.md` §2–3: docker MySQL plus the local exchange
dev-server, with a locally generated secret in `local-dev/access.env`). Never use the production secrets.

```bash
# Terminal A: local exchange server (http://127.0.0.1:8787)
docker compose -f local-dev/docker-compose.yml up -d
set -a; source local-dev/access.env; set +a
cd amplify && npx tsx scripts/access/dev-server.ts

# Terminal B: UI with the flag on (http://localhost:5173)
VITE_SINGLE_TAB_HANDOFF=true VITE_ACCESS_DEV_API=http://localhost:8787 VITE_ACCESS_DATA_AUTH=iam npm run dev

# Terminal C: generate a link (prints a http://localhost:5173/?ticker=…&token=… URL)
set -a; source local-dev/access.env; set +a
cd amplify && npx tsx scripts/access/access-admin.ts mint --email alice.equity@example.com --ticker "AAPL US"
```

Chrome must be the default browser (plain `open` uses the default). Use plain `open`, not `open -a`, which can
drop everything after `&`.

1. Open the generated link: `open '<printed URL>'`. This tab becomes MAIN (AAPL).
2. Simulate a TraFix click without a token: `open 'http://localhost:5173/?ticker=MSFT+US'`.
   The new tab closes. The MAIN tab switches to MSFT, its title flashes `● MSFT US – new`, and the address bar
   shows `?ticker=MSFT+US`. You'll need to switch to the MAIN tab yourself; a page can't bring itself to the front.
3. Generate another link for alice with `--ticker "NVDA US"` and `open` it. Same result, with no `/exchangeToken`
   call in terminal A.
4. Stale session: in the MAIN tab's DevTools, set `sessionExp` in `jcnews.access.v1` to a value about 200 s from
   now, then open a fresh alice link. Terminal A logs one `/exchangeToken` from the new tab. The new tab closes and
   the MAIN tab's `session` changes.
5. Different person: generate a link for `oscar.options@example.com` and open it. The new tab stays open and signs
   in as Oscar (today's behaviour). The shared storage now holds Oscar's session, so the MAIN tab adopts it too.
6. Exchange failure: stop terminal A, make the session stale as in step 4, and open a fresh link. The tab stays
   open and shows today's "Can't connect" screen.
7. Several at once: `for t in AAPL MSFT NVDA; do open "http://localhost:5173/?ticker=$t+US"; done`. Exactly one tab
   stays MAIN. Close the MAIN tab; the next `open` becomes MAIN.
8. Click a link inside Chrome instead (then `history.length` can be 2): the close is blocked and you see the
   "Opened in your existing JCNews tab" screen. **Use this tab instead** reloads it as a normal tab.
9. Flag off: restart terminal B without `VITE_SINGLE_TAB_HANDOFF`. Every `open` gives its own tab, as today.

There is no Playwright or e2e setup in this repo, so the two-tab check is manual (above). The logic is covered by
unit tests with an in-memory lock and channel.
