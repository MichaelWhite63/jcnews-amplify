# Usage dashboard

Admin-only view of who is using equity.jcnews.ai and which screens they open. Tracking is asynchronous and never blocks the news UI. Usage is stored in a dedicated DynamoDB table, not in the production MySQL database `in4mdatabase`.

## What is recorded

When a signed-in user opens a screen, and whenever they switch screens, the browser sends a small `open` event. Direct links (`?view=timeline`, `?view=volume`, and the other aliases in `src/viewer/urlView.ts`) and single-tab handoff both change the active screen, so they are recorded the same way.

While the tab is **visible**, the browser sends a `time` event every 60 seconds with the visible milliseconds since the last flush. Remaining time is flushed on screen change, when the tab is hidden, and on `pagehide` where the browser allows it. Hidden tabs do not accumulate time.

The client never sends a user id or email. The `usageQuery` Lambda reads identity from the AppSync Lambda authorizer (`resolverContext`) on the existing secure-link session.

Not recorded: access tokens, session tokens, signed URLs, article contents, tickers.

Events expire after **90 days** (DynamoDB TTL).

## Admin access

There is no existing admin role. Access is a server-side allowlist:

| Variable | Where | Meaning |
|---|---|---|
| `USAGE_ADMIN_EMAILS` | Amplify Hosting environment variable (backend build) | Comma-separated emails. Unset or empty = **nobody** is an admin. |

The dashboard query refuses every caller who is not on that list. The Usage menu item is hidden unless `getUsageAccess` returns `admin: true`. Guessing `?view=usage` does not grant access.

Do not put real emails in git.

### Grant yourself access (Michael)

1. Open the Amplify console for the JCNews app that serves `equity.jcnews.ai`.
2. Open **Hosting → Environment variables** (the same place as `SIGNAL_TRIAL_VIEWERS`).
3. Add `USAGE_ADMIN_EMAILS` with your sign-in email, for example `USAGE_ADMIN_EMAILS=you@example.com`. Use the email on your JCNews person record, lower case is fine.
4. Redeploy the **backend** so `usageQuery` picks up the variable (Amplify pipeline deploy of the branch, or a rebuild of `main` after merge). A frontend-only rebuild is not enough.
5. Sign in with your usual vendor link and open **Usage** from the view menu.

To add another admin, append their email with a comma. To revoke everyone, clear the variable and redeploy the backend.

## Local preview (no AWS)

From the repo root, with dependencies installed:

```bash
npx vite --port 5173
```

Then open [http://localhost:5173/usage-preview.html](http://localhost:5173/usage-preview.html).

The page shows **sample data** labeled “Sample data — not live usage.” It does not call AppSync, DynamoDB, or MySQL. Sample users use `@example.com` addresses.

Optional: `VITE_USAGE_SAMPLE=1 VITE_ACCESS_DEV_BYPASS=1 npm run dev` marks the in-app Usage screen as admin and loads the same sample data. The standalone preview page is enough to review the dashboard.

## Deploy

Do **not** push to `main` until the change is reviewed. Pushing to `main` auto-deploys production.

After the pull request is merged:

1. In Amplify Hosting environment variables, set `USAGE_ADMIN_EMAILS` (see above). Leave it empty until you are ready to grant access.
2. Let the Amplify pipeline build `main` (`npx ampx pipeline-deploy` runs in `amplify.yml`). That creates:
   - Lambda `usageQuery`
   - DynamoDB table in `UsageStack` (on-demand, TTL attribute `ttl`)
   - AppSync operations `recordUsageEvent`, `getUsageAccess`, `getUsageDashboard` (session auth only)
3. Confirm the site still loads news. Tracking failures are ignored by the UI.
4. Sign in as an allowlisted admin and open **Usage**. Pick a date range and click **Refresh**. Data is loaded only then.

Sandbox (optional, not required for this PR): set `USAGE_ADMIN_EMAILS` in the sandbox shell, then run the usual sandbox deploy. This repository’s agent instructions forbid running `ampx` / `aws` against real AWS from this change.

## Architecture

```
Browser (session JWT)
  → recordUsageEvent / getUsageAccess / getUsageDashboard   [authMode lambda]
    → λ usageQuery
         identity ← authorizer resolverContext
         admin    ← USAGE_ADMIN_EMAILS
         store    → DynamoDB UsageTable (DAY#ET-date / USER#personId, 90-day TTL)
```

The Volume table, news subscriptions, and RDS are unchanged.

## Tests

```bash
npm run test:usage
```

Covers screen tracking, visibility / hidden-tab time, verified session identity, and admin authorization.
