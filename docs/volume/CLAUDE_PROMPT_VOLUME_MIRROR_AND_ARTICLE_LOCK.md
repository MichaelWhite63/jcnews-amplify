# Claude Code prompt: local volume mirror for the cjordan bypass UI, and lock publishNewArticle

Michael (2026-12-13) asked why the local cjordan setup loses volume in AWS mode, and to resolve the article-publish lock as well.

Background:
- The local dev UI can run with \`VITE_ACCESS_DEV_BYPASS=1\` and \`VITE_ACCESS_DEV_BYPASS_EMAIL=<customer-email>\`. That bypass has no session, so it calls AppSync as an anonymous **guest**.
- Phase A (67112f1..05b3c84) made the volume handler **refuse guest callers** on the volume reads and on \`publishVolumeBatch\`. That refusal is intended and **must stay exactly as it is**. The fix is to feed the bypass UI from the local dev server instead.
- \`publishNewArticle\` has the same guest exposure that \`publishVolumeBatch\` had before Phase A. It must be locked the same way, **without cutting off live Dow Jones news**.

This prompt is **code, tests, docs and local verification only**. Anything that touches AWS is a runbook step that Michael runs himself after his own explicit go.

---

## 1. Read first
1. \`docs/volume/CLAUDE_PROMPT_AWS_VOLUME_PHASE_A.md\` (what Phase A built), \`docs/volume/AWS_PHASE_B_RUNBOOK.md\`, \`docs/volume/LOCAL_RUN.md\`, \`docs/volume/DETECTOR_PUBLISHER_INTERFACE.md\`.
2. Publisher: \`amplify/scripts/volume/publish-detector.ts\` and \`amplify/scripts/volume/publisher/\` (\`publisher.ts\`, \`targets.ts\`, \`tail.ts\`, \`queue.ts\`, \`credentials.ts\`, ...), and its tests in \`amplify/scripts/volume/__tests__/\`.
3. UI source choice: \`src/volume/volumeSource.ts\`, \`src/volume/flag.ts\`, \`src/vite-env.d.ts\`, \`.env.example\`, the bypass in \`src/access/AccessProvider.tsx\`.
4. Article publish: \`amplify/data/resource.ts\` (\`publishNewArticle\`: \`.authorization((allow) => [allow.guest()])\`; \`onNewArticle\` subscription: guest + custom), \`amplify/functions/news-query/handler.ts\` (\`handlePublishNewArticle\` only echoes its arguments back; AppSync delivers that result to \`onNewArticle\` subscribers), \`amplify/functions/volume-ingest/handler.ts\` (the Phase A allow-list and guest refusal to copy the pattern from), \`amplify/functions/volume-ingest/resource.ts\`, \`amplify/functions/news-query/resource.ts\`, \`amplify/backend.ts\`, \`amplify/volume/volumeResources.ts\`.
5. **Read only, never edit:** the live Dow Jones publisher \`/Users/michaelwhite/dowjones-runtime/parseDowJonesThenPublishToAmplify/lambda_function.py\` (runs as launchd \`com.dowjones.parsetoamplify\`). It POSTs the \`PublishNewArticle\` mutation signed with SigV4 (\`requests_aws4auth\`, service \`appsync\`) using \`boto3.session.Session().get_credentials()\`, i.e. the default credentials of the account that runs the daemon.
6. If the code, the docs and this prompt disagree, do not guess: choose the safest reading (smallest change, live news unbroken, flag-off build unchanged) and list the conflict in your report.

## 2. Hard rules
- Run \`git status\`, \`git branch --show-current\`, \`git log --oneline -10\` first. Expected: branch \`feature/heatmap-ii\`, head \`05b3c84\` or a later commit of that branch, no uncommitted changes to tracked files. If not, **stop and report**.
- **First commit this prompt file** (\`docs/volume/CLAUDE_PROMPT_VOLUME_MIRROR_AND_ARTICLE_LOCK.md\`) on its own, then the work in small logical commits.
- Stay on \`feature/heatmap-ii\` and commit locally only. **No push, merge, rebase or force-push.** (A push or merge to \`main\` auto-deploys production.)
- **No \`ampx\`, \`amplify\`, \`aws\`, \`sam\`, \`cdk deploy\`/\`cdk synth\` CLI commands**, no \`npm run sandbox\`. No network call to AWS, no AWS credentials, do not read \`~/.aws\`. Unit tests inject a fake \`fetch\`. (CDK assertions in an in-memory \`Stack\` through \`aws-cdk-lib/assertions\` are fine.)
- **Never run \`tests/publish-article.mjs\`** (it publishes to production AppSync). Reading it is fine.
- **Never stage or commit \`amplify_outputs.json\`** (root or \`amplify/\`). Do not edit it or read it for its contents. Run \`git status\` and \`git diff --cached --name-only\` before **each** commit.
- **No edits under \`~/Documents/newsTrades\` or \`~/dowjones-runtime\`** (read only). Do not start, stop or reload any launchd job or daemon.
- **Never write to the MySQL database \`in4mdatabase\`**, and do not use the secrets \`jcnews/access/jwt\` or \`jcnews/access/link-hmac\`.
- **Never print, log or copy secrets**: no \`.env\` values, AWS keys, tokens, signed links, the AppSync URL or API id, and no user emails in logs.
- **Watchlist Heatmap I and the flag-off build stay byte-identical** (\`src/volume/__tests__/heatmapRegression.test.ts\` and the asset comparison from Phase A). Heatmap II and the Volume page must not change visually.
- Do not weaken any Phase A volume check (the publisher allow-list, the guest refusal on volume reads, fail-closed when unset).
- All tests and both builds must pass at the end (section 5).

## 3. Fix 1: local volume mirror

Goal: the detector publisher sends each batch to **both** the local dev server and AppSync, so the local bypass UI (cjordan) gets live volume from \`localhost\` while AppSync, with its guest refusal, serves the real signed-in UI.

1. **Several targets at once.** \`publish-detector.ts\` accepts \`--target\` as a comma-separated list, for example \`--target dev,appsync\` (also \`dev\` or \`appsync\` alone, exactly as today; no default). Reject unknown or repeated names with the existing bad-configuration exit code.
   - Each target has its **own cursor** (for example separate state files per target under \`local-dev/volume/publisher-state/\`, gitignored), its **own retry/backoff and bounded queue**, and its own log line. Decide how a target's cursor relates to the shared tail (the files are read once; each target tracks how far it has sent) and describe it in the report.
   - **Failure isolation:** a dev-server outage (down, slow, errors) never delays, blocks or drops sends to AppSync, and the reverse. Send to the targets independently (no \`await\` of one target inside the other's path; per-target timeouts). One target failing must not stop the process or the other target. A target that was down catches up from its own cursor when it comes back, without resending what it already delivered and without duplicating heartbeats wildly.
   - Migration: an existing single-target cursor from Phase A keeps working (or is migrated once) so a restart does not resend the whole day. Say what you did.
2. **Bypass UI uses the dev source.** The bypass UI is started with \`VITE_VOLUME_PAGE=true VITE_VOLUME_DEV_API=http://localhost:8790 VITE_VOLUME_SOURCE=dev\` (plus the access bypass flags). Make sure \`chooseVolumeSource\` returns the dev source for that combination.
3. **Default or warning under the bypass.** When \`import.meta.env.DEV\` and \`VITE_ACCESS_DEV_BYPASS=1\`:
   - if \`VITE_VOLUME_SOURCE\` is unset and \`VITE_VOLUME_DEV_API\` is set, default to the **dev** source;
   - if the result would be AppSync (explicit \`VITE_VOLUME_SOURCE=appsync\`, or no dev API), keep the choice but show a **clear warning** in the volume status area (and \`console.warn\`) that the local bypass signs in as a guest and AppSync refuses guests on volume, so use the dev source. No email in the warning.
   - Without the bypass, behaviour is unchanged. Production builds ignore all of this (unchanged). Keep the logic pure in \`volumeSource.ts\` and tested.
4. **Docs.** Update \`docs/volume/LOCAL_RUN.md\`, \`docs/volume/AWS_PHASE_B_RUNBOOK.md\` and the sample publisher LaunchAgent in the runbook so the cjordan local setup gets live volume:
   - the cjordan start command (the flags above; remind that \`localStorage.removeItem('interestTickers')\` on localhost:5173 avoids mixing old test tickers, as today);
   - the dev server on localhost:8790 and the publisher with \`--target dev,appsync\` (for local-only work \`--target dev\`);
   - the LaunchAgent sample runs \`--target dev,appsync\` once AppSync is deployed, \`--target dev\` before that.
5. **Tests:** target-list parsing; per-target cursors and restart; one target failing/hanging while the other keeps sending (fake fetch, fake clock); catch-up after a target recovers; the bypass default and warning cases; unchanged cases without the bypass; flag-off unchanged.

## 4. Fix 2: lock publishNewArticle

Facts (verified 2026-12-13):
- The live Dow Jones publisher signs with SigV4 using boto3's default credentials, which resolve to \`arn:aws:iam::585768142838:user/programmatic-access-account\`. \`tests/publish-article.mjs\` (\`AWS_PROFILE=JCNews\`) uses the same user. **The allow-list must contain that ARN, or live news stops.**
- A quick search found \`publishNewArticle\` used by code only in that Dow Jones publisher and \`tests/publish-article.mjs\`; other matches were docs and the schema/handler. No match in \`/Users/michaelwhite/Documents/jcnews/AWS_Lambda\`. Confirm this yourself.

Build:
1. **Caller audit (read only).** Search this repo, the other repos and the \`AWS_Lambda\` folders under \`/Users/michaelwhite/Documents/jcnews\`, and \`~/dowjones-runtime\`, for \`publishNewArticle\` / \`PublishNewArticle\`. List every caller and how it authenticates. Also check whether any browser code calls it. If you find a caller that is not an IAM caller with that user, **do not lock in a way that breaks it**; report it.
2. **Allow-list.** In \`news-query/handler.ts\`, before \`handlePublishNewArticle\` runs, accept the call only when the caller's IAM ARN (\`event.identity.userArn\`) exactly matches an entry of the new env var \`ARTICLE_PUBLISHER_ARNS\` (comma separated). **Fail closed:** unset or empty refuses every publish. Refuse guest identity-pool callers (\`cognitoIdentityPoolId\` set) and session/Lambda-authorizer callers. Reuse the Phase A \`authorizePublisher\` logic (share it rather than copy, if that is a small change) and do not change the volume handler's behaviour. Log only the rejection reason, never the ARN or identity. Do not check the subscription path (\`onNewArticle\`): the handler's early return for subscriptions stays as it is.
3. **Unchanged:** the subscription and notify flow (\`onNewArticle\` delivery to the UI), the response shape of \`publishNewArticle\` (every field, including the dj* fields), the argument list, and \`notifyTickerOfInterest\` and every other field in \`news-query\`.
4. **Environment.** Set \`ARTICLE_PUBLISHER_ARNS\` on the \`newsQuery\` Lambda in backend code to \`arn:aws:iam::585768142838:user/programmatic-access-account\` (built from the stack account, or a literal; justify). Additive diff only in \`backend.ts\` and resources. If a Lambda-only or IAM-only schema rule for \`publishNewArticle\` is impossible or would break the UI or the subscription because of the generated directives, **do not force it**: keep the handler check, and report what the generated SDL shows (render it locally as in Phase A2).
5. **Tests:** the allowed ARN is accepted and returns the unchanged shape; another IAM user is refused; a guest identity is refused; an unset or empty allow-list refuses everything; a subscription event is untouched. Add a generated-SDL test for \`publishNewArticle\` and \`onNewArticle\` directives.
6. **Runbook.** Add a Phase B step to \`docs/volume/AWS_PHASE_B_RUNBOOK.md\`:
   - deploy order: never deploy the lock to production before \`ARTICLE_PUBLISHER_ARNS\` is set in the same deploy;
   - sandbox first: check that the allowed user can publish and that a guest is refused;
   - production only after 6 PM ET with Michael's explicit go, and preferably outside 06:00-19:00 Mon-Fri when the Dow Jones publisher is stopped, so a failed check cannot lose live articles (note the daemon hours; Michael restarts daemons himself);
   - verification after deploy: during the next publishing window, confirm a live Dow Jones article arrives in the UI and the publisher log shows no AppSync errors;
   - **rollback:** revert the lock commit (or redeploy the previous version) and redeploy; also state how to add a missing ARN to \`ARTICLE_PUBLISHER_ARNS\` as the fastest fix.
7. **Later step (list, do not build):** \`programmatic-access-account\` is a broad user. A dedicated article-publisher IAM user, limited to \`publishNewArticle\` like the volume publisher user, is recommended later, with the Dow Jones publisher then pointed at its profile. Only build it if it is trivial and purely additive, and say so.

## 5. Tests and builds that must pass at the end
\`npm run test:dj\`, \`npm run test:viewer\`, \`npm run test:access\`, \`npm run test:volume\`, \`npm --prefix amplify run test:volume\`, any news-query tests, \`npx tsc --noEmit\` (root and \`-p amplify\`), \`npm run lint\` if it passed before, \`npm run build\` with the volume flag unset, and \`VITE_VOLUME_PAGE=true npm run build\`. Report each result with counts. Compare the flag-off and flag-on build assets with the Phase A result (byte-identical for flag off and Heatmap I).

Local verification: start the dev server on localhost, run the publisher on a **scratch copy** of a recorded detector file (for example from \`~/Documents/newsTrades/live/alerts_cum_shadow/\`, read only) with \`--target dev\`, and show the SSE stream gets batches. Simulate a second target with a fake/unreachable local endpoint only (never AppSync) to show isolation. Stop everything you started.

## 6. Final report
- Branch, \`git log --oneline 05b3c84..HEAD\`, confirmation that nothing was pushed or merged and \`amplify_outputs.json\` was not staged.
- Files added or changed, grouped by fix.
- Every test and build command with its result; the byte-identical check.
- Fix 1: how per-target cursors work, the migration, the bypass default/warning behaviour, local verification results.
- Fix 2: the caller audit list, what the generated SDL shows for \`publishNewArticle\`/\`onNewArticle\`, how the env var is set, confirmation that the response shape and subscription flow are unchanged.
- Findings, conflicts, open decisions, and exactly what Michael must do next (runbook pointers), including anything that can only be checked in AWS.
