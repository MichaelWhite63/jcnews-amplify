# JC News Amplify — Project Notes

## Ticker of Interest / Watchlist

The `interestTickers` list is persisted to `localStorage` with a 72-hour (calendar) expiry.

**Planned change**: replace the 72-hour calendar cutoff with a business-day calculation that skips weekends (Saturday and Sunday). Holidays are excluded from this logic — they are too inconsistent to maintain.

Implementation sketch (when ready):
- On save, compute expiry by calling `addBusinessDays(new Date(), 3)` and storing the expiry timestamp instead of `ts: Date.now()`
- On load, filter by `e.expiry > Date.now()` instead of `e.ts > cutoff`
- `addBusinessDays` increments day-by-day, skipping `getDay() === 0` (Sunday) and `getDay() === 6` (Saturday)

## Critical Constraints

- **Never commit the sandbox `amplify_outputs.json`** — the file is untracked and gitignored (since `f0229cf`), so `git checkout` cannot restore it: back it up before a sandbox run and **restore your backup instead** afterwards (see `docs/volume/AWS_PHASE_B_RUNBOOK.md`). The sandbox AppSync endpoint is `pqt7gbtx5vejdphzonk65k3ehm`; production is `g54zkvq6ezftzlpwy4mojsbdju`.
- **Demo branch `demo/zxyz-hardcoded` must never be merged to `main`** — it contains hardcoded ZXYZ US data for demonstration purposes only and will be removed after the demo.
- Production site: `https://equity.jcnews.ai/` — deployed automatically when `main` is pushed to GitHub.

## Browser access (feature/ui-token-access)

- UI access uses link tokens → session JWT → AppSync Lambda authorizer. See `docs/access/ARCHITECTURE.md` and `docs/access/LOCAL_TESTING.md`.
- Link tokens are stateless HMAC tokens (`amplify/functions/access-shared/linkToken.ts`, vendored byte-for-byte into subscriptionServer — change both). Never log link tokens, session JWTs or keys. Revocation = `persons.tokens_valid_after`. `persons.token` (base64 email) is legacy and must not be used for auth.
- Phase 1 keeps `allow.guest()` on reader ops (API not yet locked down); phase 2 checklist is in ARCHITECTURE.md.
