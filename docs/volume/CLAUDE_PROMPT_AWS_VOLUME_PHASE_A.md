# Claude Code prompt: AWS volume phase, Phase A (code, tests and local verification only)

Michael (2026-12-13): "It is time to start the AWS volume phase."
Michael's standing rule: "The new components need to be built locally on this Mac and tested before being migrated to AWS."

So this prompt is **Phase A only**: build and test everything on this Mac, commit locally, touch no AWS. Everything that
needs AWS is **Phase B** (section 6), a checklist that Michael runs himself after his own explicit go. You do not run it.

---

## 0. What exists already, and what is missing

Much of the AWS-side code was written in phase 1 ("not deployed"). Start from it. Do not rewrite it.

| Exists (commit 0502049 and later) | Where |
|---|---|
| Schema: `VolumeAlert`, `VolumeStatus`, `VolumeBatch`, `VolumeSnapshot`, `publishVolumeBatch` (guest/IAM), `onVolumeBatch` and `getVolumeSnapshot` (custom = session) | `amplify/data/resource.ts` |
| Lambda `volumeIngest` (publish, subscription no-op, snapshot), validation, batch reducer, snapshot shaping, `DynamoVolumeStore` (single table, pk `VOL#<date>`, sk `STATUS` / `STATE#<t>` / `CURVE#<t>` / `SPIKE#...`, TTL 3 days), fetch+SigV4 DynamoDB client | `amplify/functions/volume-ingest/` |
| Local dev server (publish POST, snapshot POST, SSE), fake publisher, JSON/DynamoDB-Local store | `amplify/scripts/volume/` |
| UI transports: `devTransport` and `appsyncTransport` (written, **untested**); the choice is made in `src/App.tsx` (`VOLUME_DEV_API ? devTransport : appsyncTransport`) | `src/volume/volumeTransport.ts`, `flag.ts` |
| Local test publisher incl. the detector-JSONL normaliser (dayChangePct to pctChange, "spike" to "cross", ...) | `tests/publish-volume.mjs`, `tests/publishVolumeLib.mjs` |

| Missing (this phase builds it) | |
|---|---|
| The DynamoDB table, the Lambda's table grant and `VOLUME_TABLE`: none is in `amplify/backend.ts` (and `volumeIngest` is not listed in `defineBackend`) | A3 |
| A least-privilege IAM identity for the detector's publisher, and a check in the handler that only that identity may publish | A2, A3 |
| A publisher the detector side can use (nothing publishes to AppSync yet) | A4 |
| The SQS queue on the ticker SNS topic and a consumer that turns it into the detector's watchlist file | A5, A6 |
| Proof that the real AppSync path works: GraphQL document checked against the generated schema, transport tests, payload-size limits | A2, A4, A7 |
| An explicit UI source switch and tests for it | A7 |
| Phase B runbook, detector interface doc | A9 |

## 1. Read first
1. `docs/volume/VOLUME_PAGE_DESIGN.md` (source of truth: sections 4 data contract and access, 5 and 5.1 watchlist and SQS, 6 build plan stages S and P, 8 Michael's answers) and `docs/volume/LOCAL_RUN.md` ("Notes for the sandbox phase").
2. `CLAUDE.md`, `docs/access/ARCHITECTURE.md` (note "Gen 2 generic IAM" under pitfalls and the phase 2 checklist item 2), `docs/access/LOCAL_TESTING.md` section 4 (sandbox).
3. `amplify/data/resource.ts`, `amplify/backend.ts`, everything in `amplify/functions/volume-ingest/` (including its tests), `amplify/scripts/volume/`, `src/volume/volumeTransport.ts`, `useVolumeFeed.ts`, `flag.ts`, the transport choice in `src/App.tsx`, `tests/publishVolumeLib.mjs`.
4. **Read only, never edit:** the detector's output in `~/Documents/newsTrades/live`: `CUMVOL_README.md` (Outputs, examples, Decisions of Dec 11), a few lines of `alerts_cum/*.jsonl` (for example `2026-12-11_prod_prod.jsonl`), `data/extra_symbols.txt`, `bin/lv_detector.py` (how it polls, how it reads the watchlist file). Facts you will need:
   - The detector writes **local files only**: `alerts_cum/<date>.jsonl` (cumVolume events, one VolumeAlert-like JSON per line) and, when enabled, `alerts_cum/<date>_spike5m.jsonl`. It has **no publisher and writes no status block**. Detector JSON differs from the AppSync contract: `dayChangePct` (UI: `pctChange`), spike `eventType: "spike"` (contract: `"cross"`), extra fields `threshold, feed, source, alertTimeEt, inStudyWindow`, optFlag "Y"/"N" strings. `normalizeDetectorAlert` in `tests/publishVolumeLib.mjs` already maps all of that.
   - Its watchlist is `data/extra_symbols.txt`: bare tickers one per line, `#` comments, modification time checked every 15 s poll, the day's list only grows within a day, today it holds only comment lines.
   - Watchlist names get a `tick` every minute from 09:45 ET; others get nothing below 2.0x. The UI treats 150 s without a message for a watchlist name as stale and 90 s without any batch as "Volume: delayed". **So the publisher must send a batch (possibly with zero alerts) at least every 15 s while the market session is open.**

If the design doc, the code and this prompt disagree, do not guess: choose the safest reading (smallest change, flag off unchanged), and list the conflict in your report.

## 2. Hard rules
- Run `git status`, `git branch --show-current`, `git log --oneline -5` first. Expected: branch `feature/heatmap-ii`, head `a18c3b1` or a later commit of that branch, no uncommitted changes to tracked files. If not, **stop and report**.
- **First commit this prompt file** (`docs/volume/CLAUDE_PROMPT_AWS_VOLUME_PHASE_A.md`) on its own, then the work in small logical commits.
- Stay on `feature/heatmap-ii` and commit locally only. **No push, merge, rebase or force-push.** (A push or merge to `main` auto-deploys production.)
- **No `ampx`, `amplify`, `aws`, `sam`, `cdk deploy`/`cdk synth` CLI commands**, no `npm run sandbox`. Phase A makes **no network call to AWS**, needs no AWS credentials, and does not read `~/.aws`. Unit tests inject a fake `fetch`. (CDK assertions in a plain in-memory `Stack` through `aws-cdk-lib/assertions` are fine: they are library code, not a deploy.) Docker for DynamoDB Local on 127.0.0.1 is fine.
- **Never run `tests/publish-article.mjs`** (it publishes to production AppSync).
- **Never stage or commit `amplify_outputs.json`** (root or `amplify/`). Do not edit or read it for its contents. Run `git status` and `git diff --cached --name-only` before **each** commit.
- **No edits under `~/Documents/newsTrades`** (the detector is owned by another agent). Read only. Document the interface for its owner instead (A9).
- **Never write to the MySQL database `in4mdatabase`**, and do not use the secrets `jcnews/access/jwt` or `jcnews/access/link-hmac`. Phase A needs no database and no secrets.
- **Never print, log or copy secrets**: no `.env` values, AWS keys, tokens, links, the AppSync URL or API id, and no user emails. The SNS messages contain user emails: the watchlist consumer must never log or store them (tests use made-up addresses such as `test.user@example.invalid`).
- **Watchlist Heatmap I and the flag-off build stay byte-identical** (the fixture and main-CSS regression checks in `src/volume/__tests__/heatmapRegression.test.ts` must pass). Heatmap II and the Volume page must not change visually.
- No new runtime dependency in the root app. In `amplify/` prefer what is installed (`aws-cdk-lib`, `graphql`, `@aws-amplify/data-schema`, Node built-ins, the existing SigV4 signer); if you must add a package, justify it in the report.
- All tests and both builds must pass at the end (section 5).

## 3. What to build (Phase A)

Keep logic pure and unit-tested; keep I/O thin and injectable (fetch, clock, file system).

### A1. Preflight audit (short, in the report and in the runbook)
Confirm in the existing code, and say if any is false: the table layout is what `dynamoStore.ts` says; `publishVolumeBatch` is IAM-only and the two reads are session-only (no guest) in the **generated** schema (see A2); `countAtOrAbove` (AWSJSON) goes out as a JSON string and comes back as a string that the UI accepts.

### A2. Schema and handler hardening
1. Export the `schema` constant from `amplify/data/resource.ts` (export only, no behaviour change) and write a test that renders the GraphQL SDL locally (for example `schema.transform()` from `@aws-amplify/data-schema`, no AWS) and asserts: `publishVolumeBatch` carries only the IAM directive; `onVolumeBatch` and `getVolumeSnapshot` carry only the Lambda-authorizer directive (no `@aws_iam`); the input type names and argument shapes the publisher will use exist (custom types as arguments become `...Input` types: find out the exact names and whether `countAtOrAbove` is `AWSJSON`).
2. **Who may publish.** Gen 2 `allow.guest()` also grants the identity pool's unauthenticated role on `publishVolumeBatch`, and anyone holding the public `amplify_outputs.json` can get those guest credentials (see ARCHITECTURE.md, "What remains open"). The design says the mutation is "never callable by browsers". Close that for this operation: in `handler.ts` add a pure `authorizePublisher(identity, allowedArns)` that accepts a publish only when `event.identity.userArn` (an IAM user, or an assumed-role ARN) exactly matches one entry of the env var `VOLUME_PUBLISHER_ARNS` (comma separated). **Fail closed:** unset or empty means every publish is rejected, except when the env `VOLUME_ALLOW_ANY_PUBLISHER=true` (documented as a local/test switch; never set by backend.ts). Reject Cognito identities (`cognitoIdentityPoolId` set). Log only the rejection reason, never the ARN or identity. The local dev server and the existing handler tests keep working (use the test switch or inject the check). Tests: matching user, other user, guest identity, missing identity, empty env.
3. **Payload limits** (write the numbers in the runbook): AppSync subscription messages are limited to about 240 KB, and a request/response to about 1 MB. (a) Add a pure function that splits a batch into chunks whose **serialised selection-set output** stays under 200 KB (each chunk repeats the same `status`; `alerts` split in order; the handler already tolerates repeated or older status). Use it in the publisher (A4). Test with a 1,300-alert and a 5,000-alert batch. (b) Measure the JSON size of `getVolumeSnapshot` for the realistic worst case (top 300 market names with full-day 5-minute curves, plus today's spikes) with a fixture generator. If it exceeds about 700 KB, trim in `readSnapshot` (for example curves only for the watchlist and the top 100, or fewer decimals) and keep the UI working (state the trade-off in the report). Add a test with a size assertion.
4. If the handler needs to tell AppSync-delivered events from direct calls, keep using `fieldName ?? info.fieldName` as now. Do not change what `onVolumeBatch` returns.

### A3. DynamoDB table, IAM and wiring in the Amplify backend (code only, not deployed)
Put the new resources in their own module, for example `amplify/volume/volumeResources.ts`, a CDK construct that `backend.ts` calls, so it can be tested without `ampx`:
- **Table:** on-demand, partition key `pk` (S), sort key `sk` (S), TTL attribute `ttl`, no streams, removal policy destroy (3-day data), no point-in-time recovery. Put it in its own stack (`backend.createStack('VolumeStack')`) to avoid cross-stack cycles.
- **Lambda:** add `volumeIngest` to `defineBackend` if the generated backend needs it to be reachable as `backend.volumeIngest` (check how `newsQuery` is wired and say what you found). Give it `VOLUME_TABLE` and `VOLUME_PUBLISHER_ARNS` (the publisher user's ARN, as a CDK token) as environment, and a policy limited to this one table: `dynamodb:GetItem, PutItem, BatchGetItem, BatchWriteItem, Query` on the table ARN only (no `Scan`, `DeleteItem`, `*`).
- **Publisher identity:** one IAM **user** (no explicit name; CloudFormation names it) with exactly one statement: `appsync:GraphQL` on `arn:aws:appsync:<region>:<account>:apis/<apiId>/types/Mutation/fields/publishVolumeBatch` (build the ARN from the API's id and the stack's region and account; no wildcard on the type or field). **Do not create access keys in CDK** (they would sit in the template and the state); Michael creates the key in Phase B. Output the user's name as a stack output.
- Do not change any existing resource (additive diff only; show `git diff amplify/backend.ts` is additions only). Keep the existing `ACCESS_WAF` switch behaviour.
- **Tests** (CDK `assertions` on an in-memory stack, no AWS): the table has on-demand billing, the two keys and TTL; the Lambda policy lists exactly those actions on that table; the publisher policy is the single `appsync:GraphQL` statement above; no access key resource; no `*` in any action or resource.
- `npx tsc --noEmit -p amplify` must pass. Note: do not run `ampx` or synthesise the whole backend.

### A4. Publisher: detector files to AppSync (and to the local dev server)
No detector change is needed if the publisher **tails the detector's JSONL files**. Build it in `amplify/scripts/volume/publisher/` (TypeScript, run with `npx tsx`, Node built-ins plus the repo's SigV4 signer `signPost` from `dynamoHttp.ts` or a shared copy):
1. **Input:** a directory (default `~/Documents/newsTrades/live/alerts_cum`; configurable, because the detector currently writes shadow files elsewhere) and the ET date. It follows `<date>.jsonl` and `<date>_spike5m.jsonl` as they grow (read new bytes only, tolerate a partial last line, handle the file not existing yet, switch to the new date after midnight ET). **Read-only.** It keeps a small cursor file in `local-dev/volume/publisher-state/` (gitignored; add to `.gitignore` if needed) so a restart resumes without resending the whole day. Modes: `--from end|start|saved` (default `saved` falling back to `end`).
2. **Normalise** each line to the `VolumeAlert` contract in TypeScript (port of `normalizeDetectorAlert`; add a parity test that runs the same real detector lines through both and compares; skip that test if the newsTrades sample is missing). Drop lines that fail `validateBatch` rules individually (count them, log counts only, never payloads).
3. **Batch cadence:** one batch every 15 s while the session is open or within 30 minutes of it, **also when there are no new alerts** (a status-only batch is the heartbeat). Status block: `sessionDate`, `asOf` (now), `session` (pre/open/closed from the ET clock) and the counts. The detector writes no status, so derive `countAtOrAbove`, `universeCount` from the latest ratio per ticker the publisher has seen and **mark them as partial in the doc**; if a file `alerts_cum/<date>_status.jsonl` exists (see A9, an ask to the detector owner) use its last line instead. Chunk with the A2 splitter. Dedupe by `alertId`.
4. **Targets** (`--target dev|appsync`; no default, so nothing is sent by accident):
   - `dev`: POST to the local dev server; the URL must be 127.0.0.1 or localhost (same guard as `tests/publish-volume.mjs`).
   - `appsync`: SigV4 (service `appsync`) POST of the GraphQL mutation to `VOLUME_APPSYNC_URL` (env, https only, never logged), using credentials from env (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`) or from the named profile in the shared credentials file (profile name from `--profile`, default `jcnews-volume-publisher`; a tiny parser of that one profile; a test with a temp file and fake keys). **Phase A never runs this target against a real URL.** Region from `AWS_REGION` (default `us-east-2`).
   - The GraphQL document is built from the shape in A2, with every `VolumeAlert` and `VolumeStatus` field in the selection set (it decides what subscribers receive). **Test it with `graphql`'s `validate`** against the SDL from A2, and a test that the selection set covers every field of `VolumeAlert` in `types.ts`. `countAtOrAbove` is sent as a JSON string.
5. **Reliability:** it must never block or crash the detector (it is a separate process). Retries with backoff and jitter on 5xx/429/network errors, a bounded in-memory queue (when full, drop the oldest `tick`/`update` first, never `cross`/`clear`/`spike`), a clear one-line log per batch (counts only), exit codes for a bad configuration, `SIGINT`/`SIGTERM` flush. Errors from AppSync (GraphQL `errors`) are logged by message only.
6. Add npm scripts in `amplify/package.json` (for example `volume:publish`) and unit tests in `amplify/scripts/volume/__tests__/` (they are picked up by `npm --prefix amplify run test:volume`; extend the glob if you add a folder).

### A5. Watchlist consumer: SQS to the detector's watchlist file
Build `amplify/scripts/volume/watchlist/` (TypeScript, `npx tsx`), following design section 5.1:
- Long-poll `ReceiveMessage` (20 s, up to 10 messages), parse both the SNS envelope (`Type: Notification`, `Message` is a JSON string) and raw delivery; handle `event: initialRelevances` (symbols[]) and `initialRelevance` (symbol); ignore unknown events and malformed bodies (count them). Symbols arrive as "AAPL US": store the **bare ticker** the detector expects. Symbols that are not plain US tickers (other exchange suffix, odd characters) are skipped and counted. Use no new SDK if you can: SQS speaks the AWS JSON protocol (`X-Amz-Target: AmazonSQS.ReceiveMessage`, `application/x-amz-json-1.0`) with the existing signer; if you choose `@aws-sdk/client-sqs` instead, justify it.
- **Day set:** keep the union for the current ET date; at midnight ET start a new set (matches the Valkey TTL). Persist it to `local-dev/volume/watchlist-state/<date>.txt` so a restart rebuilds it (messages not yet deleted come back from the queue anyway). Delete a message **only after** the file write succeeded. Per-user data (emails) is never stored, logged or written: only the union of symbols.
- **Output file:** `--out <path>` (default `local-dev/volume/watchlist/extra_symbols.txt`, inside the Amplify repo). The consumer owns only a marked block in that file:
  `# >>> jcnews-volume watchlist (managed by amplify/scripts/volume/watchlist; do not edit between the markers)` ... `# <<< jcnews-volume watchlist`; it keeps every other line of the file (hand-entered tickers, comments) untouched, writes atomically (temp file + rename) and only when the set changed. The detector re-reads its file by modification time every poll, so no restart is needed.
- Modes: `--source sqs` (queue URL from `VOLUME_WATCHLIST_QUEUE_URL`, never logged) and `--source files <dir>` (reads made-up SNS message files from a folder, for local tests and for Michael's dry run). Credentials as in A4 (default profile name `jcnews-volume-watchlist`).
- **Pointing it at the detector's real file** (`~/Documents/newsTrades/live/data/extra_symbols.txt`) means writing into another agent's data folder. **Do not do it in Phase A.** Document it as a Phase B decision (A9).
- Tests with a fake fetch and fake clock: envelope and raw bodies, both event types, dedupe, midnight rollover, marker block preserved around hand-entered lines, delete-after-write, no email in any log or file (assert on captured output), malformed input.

### A6. Queue infrastructure as a template (not deployed)
Create `infra/volume-watchlist-queue.yaml` (CloudFormation; new top-level `infra/` folder with a short README) with parameters `TopicArn` (the existing topic `sendTickerFromApolloServerToAmplify`, in its own region) and `EnvName`:
- a standard SQS queue (retention 14 days, long polling 20 s, SSE-SQS) and a dead-letter queue (maxReceiveCount 5);
- a queue policy that lets **only that topic** (`aws:SourceArn`) `sqs:SendMessage`;
- an `AWS::SNS::Subscription` (protocol `sqs`, raw message delivery **off**, so the consumer handles the envelope; no filter policy). The existing Lambda subscription on the topic is untouched;
- an IAM user (no explicit name) whose only policy is `sqs:ReceiveMessage, DeleteMessage, GetQueueAttributes` on that queue (the detector-side reader; no access key in the template);
- outputs: queue URL, queue ARN, user name.
Validate it in a test that parses the YAML (handle the CloudFormation tags `!Ref`, `!GetAtt`, `!Sub` with a tolerant loader or write the template in JSON-compatible YAML) and asserts the points above, including no `*` actions or resources. Note in the README: SNS and SQS are best kept in one region, so deploy the stack in the topic's region (check Michael's note on where the topic lives; do not guess), and that the SNS topic's own policy must allow the account to subscribe.

### A7. UI: explicit source switch, AppSync transport tests
1. Extract the choice made in `App.tsx` into a pure, tested function (for example `chooseVolumeSource({ dev, devApi, sourceFlag })` in `src/volume/`). Rule: under `vite dev` with `VITE_VOLUME_DEV_API` set the localhost dev server is used (**unchanged**), unless the new env `VITE_VOLUME_SOURCE=appsync` forces AppSync (so one `.env.local` can serve both); production builds always use AppSync and ignore the dev API (unchanged); with the volume flag off nothing runs (unchanged). Add `VITE_VOLUME_SOURCE` to `vite-env.d.ts` and `.env.example` with a comment. The status line or tooltip that already shows the transport kind keeps working.
2. Test `appsyncTransport` with a fake Gen 2 client: `queries.getVolumeSnapshot` (arguments passed, `authMode: 'lambda'` options passed through, null lists, `countAtOrAbove` as a JSON string), `subscriptions.onVolumeBatch` (the three payload shapes the code accepts, an invalid batch is dropped, unsubscribe works, errors reach `onError`), and "operations missing" (production outputs today) reports unavailable without a call. Also check, against the **generated** client types (`Schema`; run `npx tsc --noEmit`), that the two operations exist with the argument names the transport sends. Do not hide a type error behind `any`.
3. The `volume`-flag-off build and Heatmap I must stay byte-identical: run the existing regression checks and a flag-off `npm run build` before and after, and compare the generated asset hashes or sizes (state what you compared).

### A8. Local verification (all on this Mac, no AWS)
1. **End to end through the dev server:** start the dev server (JSON store, or DynamoDB Local if Docker answers), copy one real recorded detector file (for example `2026-12-11_prod_prod.jsonl`) into a **scratch folder outside the repo**, run the new publisher with `--target dev --from start` on it, and check `GET /health`, a `getVolumeSnapshot` POST, and that the SSE stream delivers batches. Record counts (not payloads) in the report. Also append lines to the scratch file while the publisher runs, to prove tailing and the heartbeat.
2. **Handler against DynamoDB Local** (if Docker is up): call the real `handler` for publish and snapshot with the real `DynamoVolumeStore` against 127.0.0.1:8000, including the A2 publisher check, and measure the snapshot size. If Docker is not up, say so and use the in-memory/fake-Dynamo tests only.
3. **Watchlist consumer** with `--source files` on a folder of made-up SNS messages (both shapes) and `--out` pointing at a scratch file with hand-entered lines: show the file before and after (symbols only; the made-up data has no real emails).
4. Stop everything you started (dev server, publisher, container).

### A9. Documents (in `docs/volume/`)
- `AWS_PHASE_B_RUNBOOK.md`: the Phase B checklist from section 6 below, completed with the exact commands for this repo (`<placeholders>` for ids; no real ARNs, URLs or keys), the payload limits, rollback and verification steps.
- `DETECTOR_PUBLISHER_INTERFACE.md`: for the owner of the detector (News Predicting Trades). What the publisher reads (files, names, one JSON per line, required fields, detector-vs-contract field differences), what it needs added (an optional `alerts_cum/<date>_status.jsonl` line per poll with `asOf`, `session`, `universeCount`, `medianRatio`, `countAtOrAbove`, `baselineDays`, `baselineMethod`, `thresholdFloor`), the watchlist file contract (the managed block), the restart behaviour and the open questions. **Do not send it to anyone**; it is for Michael to hand over.
- Update `docs/volume/LOCAL_RUN.md` ("Notes for the sandbox phase" and the "Works locally vs needs the AWS phase" table), `VOLUME_PAGE_DESIGN.md` (a short "Phase A done" status line in section 6), `docs/access/LOCAL_TESTING.md` (sandbox note: with volume ops, `amplify_outputs.json` handling in section 6 below), and fix the stale line in `CLAUDE.md` that says to run `git checkout amplify_outputs.json` (the file is untracked and gitignored since `f0229cf`; say "restore your backup instead"). No secrets, no real ids.

## 4. Open decisions to list in your report (decide the safest default, do not block on them)
1. How the watchlist reaches the detector: the managed block in `extra_symbols.txt` (default here), or a second file the detector also reads (needs a detector change).
2. Where the publisher runs: a user LaunchAgent on the Mac (a sample plist in the runbook, not installed), versus a call from inside the detector.
3. Status counts: derived and partial, until the detector writes its own status line.
4. Table partition design: one partition per session date (as built) holds ~1,300 writes per poll; if the sandbox shows throttling, say what to change.
5. Long-lived IAM user keys on the Mac versus an assumed role (phase 2 item in ARCHITECTURE.md).
6. The existing `publishNewArticle` has the same guest exposure; out of scope, but say whether the new `authorizePublisher` pattern should be copied there.

## 5. Tests and builds that must pass at the end
`npm run test:dj`, `npm run test:viewer`, `npm run test:access`, `npm run test:volume`, `npm --prefix amplify run test:volume`, `npx tsc --noEmit` (root and `-p amplify`), `npm run lint` if it passed before, `npm run build` with the volume flag unset, and `VITE_VOLUME_PAGE=true npm run build`. Report each result with counts. Run `git status` at the end: only intended files, no `amplify_outputs.json`.

## 6. Phase B: the checklist Michael runs himself (after his explicit go)
Claude must **not** run any of this. Write it, completed, into `docs/volume/AWS_PHASE_B_RUNBOOK.md` and copy this outline into the report.

**Rules:** Production changes only after **6 PM ET** and only with Michael's explicit go. Pushing or merging to `main` auto-deploys production. Sandbox and queue work needs his go but not the 6 PM rule. Never print keys or URLs into chat. The detector daemons (07:15-19:00 ET, Mon-Fri) are restarted only outside those hours, with his own `sudo`.

**WARNING: `npx ampx sandbox` overwrites `amplify_outputs.json`, which holds the production config.**
Before any sandbox run: copy the file outside the repo (`cp amplify_outputs.json ~/amplify_outputs.prod.backup.json && chmod 600 ~/amplify_outputs.prod.backup.json`, and note its `shasum`); prefer `--outputs-out-dir <other dir>` so the sandbox file lands elsewhere, and copy it over the root file only while testing the UI against the sandbox; afterwards restore from the backup, compare the `shasum`, and run `git status` (the file must not be staged). The file is untracked, so `git checkout` cannot restore it.

1. **B0. Review and decide.** Read Claude's Phase A report; answer the open decisions in section 4; hand `DETECTOR_PUBLISHER_INTERFACE.md` to the detector owner and agree who edits what; decide whether the detector's file `extra_symbols.txt` may be written by the consumer (marked block).
2. **B1. Sandbox deploy** (personal sandbox, separate AppSync API; `docs/access/LOCAL_TESTING.md` section 4: scratch DB and `...-sandbox` secrets, `ACCESS_WAF=off`; never the production access secrets or `in4mdatabase`): back up the outputs file (above), start the sandbox with `--profile JCNews` and the `--outputs-out-dir` option, check in the console that the table, the Lambda policy and the publisher user exist, that a session can `getVolumeSnapshot` and subscribe, and that **guest IAM cannot read and cannot publish**.
3. **B2. Publisher identity.** Create one access key for the sandbox publisher user (console or `aws iam create-access-key`), store it only in the shared credentials file under the profile `jcnews-volume-publisher` (never paste it anywhere), and publish a **synthetic** batch with `--target appsync` against the sandbox URL (set in the shell, never logged). Check the UI (pointed at the sandbox outputs) shows it live, and that a publish with any other identity is rejected.
4. **B3. SQS and the watchlist.** Deploy `infra/volume-watchlist-queue.yaml` with `aws cloudformation deploy --profile JCNews --region <topic region>` (parameters: the real `TopicArn`), after `aws cloudformation validate-template`; create the reader user's key into profile `jcnews-volume-watchlist`; add a ticker in TraFix as a test user and see the symbol arrive in the **scratch** watchlist file; only then decide on pointing `--out` at `~/Documents/newsTrades/live/data/extra_symbols.txt` (with the detector owner).
5. **B4. Sandbox soak.** One market day in the sandbox: real detector files, the publisher as a user LaunchAgent (sample plist in the runbook; load/unload outside 07:15-19:00 if it shares a window with the daemons), the UI on the sandbox outputs. Watch Lambda errors and throttling, the AppSync subscription count, snapshot size and latency. Then `npx ampx sandbox delete --profile JCNews` and restore the outputs file (above).
6. **B5. Production** (after 6 PM ET, Michael's explicit go, a quiet evening): merge `feature/heatmap-ii` into `main` and push (auto-deploys; the UI flag `VITE_VOLUME_PAGE` stays off, so nothing changes for users; note that this also ships Heatmap II and everything else on the branch). After the pipeline succeeds: create the production publisher key (profile `jcnews-volume-publisher` now points at production; keep the sandbox key until it is deleted), run a synthetic publish, verify guest read and publish are rejected, switch the publisher's `VOLUME_APPSYNC_URL`, deploy the queue stack for production, and only later (a separate go) rebuild the UI with `VITE_VOLUME_PAGE=true`.
7. **B6. Keys and cleanup.** Delete the sandbox keys and stack; rotate the publisher and reader access keys on a schedule (the runbook states the steps and the 90-day suggestion); the pending security items: rotate the AppSync API key and make the public repo `MichaelWhite63/jcnews-amplify` private (his decisions, tracked as AAV-5); confirm the backup of the production outputs file is restored and deleted.
8. **Rollback:** stop the publisher job (the UI shows "Volume: delayed" and Heatmap II keeps working); `VITE_VOLUME_PAGE` back to off and rebuild; the table and queue can be deleted without touching anything else (TTL data is 3 days).

## 7. Final report
- Branch, `git log --oneline a18c3b1..HEAD`, and the confirmation that nothing was pushed or merged and `amplify_outputs.json` was not staged.
- Files added or changed, grouped by A1-A9.
- Every test and build command with its result and counts; the byte-identical check for the flag-off build and Heatmap I (what you compared).
- A8 results: counts, sizes (snapshot, largest chunk), whether Docker/DynamoDB Local was used.
- What the generated SDL showed (auth directives, input type names) and any difference from what the code assumed.
- Findings and conflicts (including A1) and how you resolved them; the open decisions in section 4 with your default.
- Exactly what Michael must do next (Phase B pointers) and anything you could not verify without AWS.
