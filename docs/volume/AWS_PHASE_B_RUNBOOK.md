# Volume page: AWS Phase B runbook (Michael runs this himself)

Phase A (code, tests, local checks; commits `67112f1..` on `feature/heatmap-ii`) touched no AWS. Everything below
needs AWS. **Claude does not run any of it.** Each step needs Michael's explicit go.

`<placeholders>` stand for real values. Never paste keys, queue URLs, the AppSync URL or the API id into chat, a
ticket or a log.

## Rules

- **Production** changes only **after 6 PM ET** and only with Michael's explicit go. Pushing or merging to `main`
  **auto-deploys production** (`https://equity.jcnews.ai/`).
- Sandbox and queue work needs his go, but not the 6 PM rule.
- The detector daemons (07:15-19:00 ET, Mon-Fri) are restarted only outside those hours, with his own `sudo`.
- Never use the production access secrets (`jcnews/access/jwt`, `jcnews/access/link-hmac`) or the production
  `in4mdatabase` tables for a sandbox (see [docs/access/LOCAL_TESTING.md](../access/LOCAL_TESTING.md) section 4).

## `amplify_outputs.json`: back it up before every sandbox run

> **WARNING: `npx ampx sandbox` overwrites `amplify_outputs.json`, which holds the production config.** The file
> is untracked and gitignored (since `f0229cf`), so `git checkout` **cannot** restore it.

```bash
cd ~/Documents/jcnews/Amplify
cp amplify_outputs.json ~/amplify_outputs.prod.backup.json && chmod 600 ~/amplify_outputs.prod.backup.json
shasum -a 256 amplify_outputs.json ~/amplify_outputs.prod.backup.json     # note the hash; both lines must match
```

Start the sandbox with `--outputs-out-dir ~/jcnews-sandbox-outputs` so its outputs land **outside** the repo. Copy
that file over the root file only while testing the UI against the sandbox. Afterwards:

```bash
cp ~/amplify_outputs.prod.backup.json amplify_outputs.json
shasum -a 256 amplify_outputs.json                 # must equal the hash noted above
git status                                         # amplify_outputs.json must not appear (it is gitignored)
```

## Payload limits (what Phase A built for)

| Limit (AppSync) | Value | How the code stays under it |
|---|---|---|
| Subscription message (`onVolumeBatch` to each browser) | ~240 KB | The publisher splits each poll into chunks of **at most 200 KB** of serialised output (`chunkBatch`, `amplify/functions/volume-ingest/payloadLimits.ts`); every chunk repeats the same status. Measured: 1,300 alerts = 5 chunks, 5,000 alerts = 19 chunks, largest 199,966 bytes. |
| Request / response (`publishVolumeBatch`, `getVolumeSnapshot`) | ~1 MB | A chunk request is ~200 KB. The snapshot is trimmed to **at most 700 KB** (`fitSnapshot`): all states kept (top 300 market names + every watchlist name), spikes capped at 200 (watchlist names' spikes first), curves added by priority (watchlist first, then by ratio) while they fit. Busy-day worst case before trimming: 1.6-2.0 MB. After: ~697 KB with ~80-99 curves. |

Trade-off: after a reload, a name without a snapshot curve shows "Not enough data yet" until two live 5-minute
points arrive (~10 minutes). States, ratios, flags and the watchlist names' curves are unaffected.

## What Phase A found (read before B1)

- **The generated AppSync schema puts `@aws_iam` on the reads too.** `getVolumeSnapshot` and `onVolumeBatch` carry
  `@aws_iam @aws_lambda`, not only `@aws_lambda` (Gen 2 adds IAM to every field when IAM mode is on). Whether the
  identity pool's guest role gets through is decided by the generated auth resolver. Phase A added a handler check
  that rejects identity-pool callers on both reads (`authorizeReader`) and on publish (`authorizePublisher`).
  **B1 must verify with real guest credentials** (`guest-auth-check.mjs` below).
- **Who may publish** is enforced in the handler: the caller's IAM ARN must exactly match `VOLUME_PUBLISHER_ARNS`
  (set by `backend.ts` to the publisher user's ARN). Empty = every publish is rejected.
- The publisher user's only permission is `appsync:GraphQL` on
  `arn:aws:appsync:<region>:<account>:apis/<apiId>/types/Mutation/fields/publishVolumeBatch`.
- Status counts are **derived and partial** until the detector writes its own status line
  ([DETECTOR_PUBLISHER_INTERFACE.md](DETECTOR_PUBLISHER_INTERFACE.md)).

## B0. Review and decide

1. Read the Phase A report. Answer the open decisions (end of this file); the defaults are what Phase A built.
2. Hand [DETECTOR_PUBLISHER_INTERFACE.md](DETECTOR_PUBLISHER_INTERFACE.md) to the detector owner (News Predicting
   Trades) and agree who edits what.
3. Decide whether the watchlist consumer may write the detector's `~/Documents/newsTrades/live/data/extra_symbols.txt`
   (its own marked block only), or whether the detector reads a second file (needs a detector change).

## B1. Sandbox deploy

Personal sandbox = a separate AppSync API, Cognito, Lambdas, DynamoDB table and publisher user. Use the sandbox
secrets and scratch DB of [LOCAL_TESTING.md](../access/LOCAL_TESTING.md) section 4 steps 1-2.

```bash
cd ~/Documents/jcnews/Amplify
git switch feature/heatmap-ii && git status                 # clean
# back up amplify_outputs.json first (section above)
mkdir -p ~/jcnews-sandbox-outputs
ACCESS_DB_SECRET_NAME=jcnews/access/sandbox-db ACCESS_JWT_SECRET_NAME=jcnews/access/jwt-sandbox \
ACCESS_LINK_SECRET_NAME=jcnews/access/link-hmac-sandbox ACCESS_WAF=off \
npx ampx sandbox --profile JCNews --outputs-out-dir ~/jcnews-sandbox-outputs
```

Check (console, or read-only CLI with `--profile JCNews --region us-east-2`):

| Check | Where | Expected |
|---|---|---|
| Table | CloudFormation: nested stack `...VolumeStack...` -> Resources; DynamoDB console | on-demand, keys `pk`/`sk` (String), TTL `ttl` enabled, no streams |
| Publisher user | `...VolumeStack...` Outputs `VolumePublisherUserName`; IAM console | one user, **no access key**, one policy (`VolumePublisherAppSyncPolicy...`) with exactly `appsync:GraphQL` on `.../types/Mutation/fields/publishVolumeBatch` |
| Lambda | Lambda console, `volumeIngest` | env `VOLUME_TABLE`, `VOLUME_PUBLISHER_ARNS` (the user ARN), **no** `VOLUME_ALLOW_ANY_PUBLISHER`; role policy: `GetItem, PutItem, BatchGetItem, BatchWriteItem, Query` on the table ARN only |
| Session read | UI against the sandbox (below), signed in | VOLUME page loads (empty until B2), no error; DevTools shows `Authorization: eyJ...` on `getVolumeSnapshot` |
| Guest cannot read or publish | `node amplify/scripts/volume/guest-auth-check.mjs --outputs ~/jcnews-sandbox-outputs/amplify_outputs.json` | both lines `REJECTED`, exit code 0 |

UI against the sandbox (only while testing; restore afterwards):

```bash
cp ~/jcnews-sandbox-outputs/amplify_outputs.json amplify_outputs.json
VITE_VOLUME_PAGE=true npm run dev                 # no VITE_VOLUME_DEV_API (or set VITE_VOLUME_SOURCE=appsync)
# mint a sandbox link as in LOCAL_TESTING.md section 4 step 5, open it on http://localhost:5173
```

## B2. Publisher identity and a first publish

1. Create **one** access key for the sandbox publisher user (IAM console -> user -> Security credentials, or
   `aws iam create-access-key --profile JCNews --user-name <VolumePublisherUserName>`). Put it **only** into the shared
   credentials file under the profile `jcnews-volume-publisher`:
   ```ini
   [jcnews-volume-publisher]
   aws_access_key_id = <key id>
   aws_secret_access_key = <secret>
   ```
   `chmod 600 ~/.aws/credentials`. Never paste the key anywhere else.
2. Publish the recorded sample (read-only on the detector folder; the cursor goes to a scratch folder):
   ```bash
   cd ~/Documents/jcnews/Amplify/amplify
   export VOLUME_APPSYNC_URL="$(node -e "console.log(require(process.env.HOME + '/jcnews-sandbox-outputs/amplify_outputs.json').data.url)")"
   AWS_REGION=us-east-2 npx tsx scripts/volume/publish-detector.ts --target appsync \
     --dir ~/Documents/newsTrades/live/alerts_cum_shadow --name-cum '{date}_prod_prod.jsonl' \
     --date 2026-12-11 --from start --once --always-heartbeat --state-dir /tmp/volume-pub-b2
   unset VOLUME_APPSYNC_URL
   ```
   Expect `sent 48 alert(s) in 1 chunk(s)`. The UI (signed in, sandbox outputs) shows the names.
3. Live delivery: keep the VOLUME page open and run the same command with `--from start` and a fresh
   `--state-dir /tmp/volume-pub-b2b`; the batch must arrive without a reload.
4. Any other identity is rejected: run `guest-auth-check.mjs` again, and the publish command with
   `--profile JCNews` (any identity that is not the publisher user; no `AWS_*` env keys set): expect `last error: GraphQL: Unauthorized` (or
   `Not Authorized ...`) and `queued 48`. CloudWatch logs of `volumeIngest` show `publish rejected: caller is not an
   allowed publisher` (no ARN).

## B3. SQS queue and the all-user watchlist feed

What it does: every user's "ticker of interest" (the subscriptionServer's `initialRelevance(s)` mutations publish
`{"event":"initialRelevances","email":...,"symbols":["MU US",...]}` or `{"event":"initialRelevance","email":...,"symbol":"MU US"}`
to the SNS topic, only for tickers that are new for that user today) reaches an SQS queue. The consumer
(`--source sqs`) merges the **union of every user's tickers** for the ET day into the managed block of the file the
detector reads, so every user's names get the 1.2x threshold, the per-minute `tick` events and the day's price change.
It replaces the one-user `--source appsync` poll, which stops working once the `valkey-query` guest fix is deployed.

- **Messages contain user emails.** The queue keeps them at most **1 day**, the dead-letter queue **2 days**
  (SSE-SQS). The consumer never logs or stores an email; it keeps tickers only.
- The queue is **not** part of the Amplify backend: `infra/volume-watchlist-queue.yaml` is a hand-deployed
  CloudFormation stack. A push to `main` does not touch it.
- Topic: `arn:aws:sns:us-east-2:585768142838:sendTickerFromApolloServerToAmplify` (standard, **us-east-2**). The
  existing Lambda subscription on the topic stays as it is.
- Daily cap: 1,500 symbols (`--max-symbols N`, 0 = no cap). Anyone can call the public mutations with any email and
  symbols; names beyond the cap are dropped for the day and show as `capped N` in the log.

1. Validate and deploy the stack in us-east-2 (production; for a test use `jcnews-volume-watchlist-sandbox` and
   `EnvName=sandbox`, and delete it before deploying prod: both would subscribe to the same topic):
   ```bash
   cd ~/Documents/jcnews/Amplify
   aws cloudformation validate-template --profile JCNews --region us-east-2 \
     --template-body file://infra/volume-watchlist-queue.yaml
   aws cloudformation deploy --profile JCNews --region us-east-2 \
     --stack-name jcnews-volume-watchlist-prod --template-file infra/volume-watchlist-queue.yaml \
     --capabilities CAPABILITY_IAM \
     --parameter-overrides TopicArn=arn:aws:sns:us-east-2:585768142838:sendTickerFromApolloServerToAmplify EnvName=prod
   aws cloudformation describe-stacks --profile JCNews --region us-east-2 \
     --stack-name jcnews-volume-watchlist-prod --query "Stacks[0].Outputs[?OutputKey=='ReaderUserName'].OutputValue" --output text
   ```
   If the subscription fails, the topic's access policy must allow this account to subscribe (SNS console -> the
   topic -> Access policy).
2. Create the reader user's access key **straight into** the profile `jcnews-volume-watchlist` of
   `~/.aws/credentials`, the same way as the publisher key (B2.1): never printed, never pasted anywhere else,
   `chmod 600 ~/.aws/credentials`.
3. Keep the queue URL in a file only you can read (the LaunchAgent sample reads it from there; never paste it into
   chat or a log):
   ```bash
   mkdir -p ~/.config/jcnews && chmod 700 ~/.config/jcnews
   aws cloudformation describe-stacks --profile JCNews --region us-east-2 --stack-name jcnews-volume-watchlist-prod \
     --query "Stacks[0].Outputs[?OutputKey=='QueueUrl'].OutputValue" --output text > ~/.config/jcnews/watchlist-queue-url
   chmod 600 ~/.config/jcnews/watchlist-queue-url
   ```
4. Dry run against a **scratch** output file and state folder:
   ```bash
   cd ~/Documents/jcnews/Amplify/amplify
   VOLUME_WATCHLIST_QUEUE_URL="$(cat ~/.config/jcnews/watchlist-queue-url)" \
     npx tsx scripts/volume/watchlist-consumer.ts --source sqs --once \
     --out /tmp/watchlist-dry/extra_symbols.txt --state-dir /tmp/watchlist-dry/state
   ```
   Then run it without `--once`, search a ticker in the UI as a test user (a ticker that user has not looked at
   today) and see `+1 symbol(s)` within about 20 s. In the SQS console the queue depth returns to 0 and the DLQ
   stays empty.
5. Only then, with the detector owner, decide on `--out ~/Documents/newsTrades/live/data/extra_symbols.txt`. The
   consumer owns only its marked block; the detector re-reads the file by modification time (every 15 s), so no
   detector restart is needed.

**Cutover from `--source appsync`** (outside 07:15-19:00 ET, or with Michael's say-so), in this order:

1. Start the SQS consumer with the **same** `--out` and the **same** `--state-dir` as the running appsync feed, so
   today's already-known names carry over.
2. Stop the appsync feed (`launchctl bootout gui/$(id -u)/ai.jcnews.volume-watchlist`, or Ctrl-C) and keep its
   LaunchAgent removed. The two feeds never run at the same time on the same `--out` / `--state-dir`; the SQS one wins.
3. Merge to `main` with Michael's go. That deploys the `valkey-query` fix (guest callers of `getTickersOfInterest`
   are refused), which ends the appsync feed for production anyway.
4. Check as a signed-in user that the website still shows that user's watchlist, and that a guest call is refused.
5. From 09:45 ET check that the live detector emits `tick` events for several users' names.
6. Install the SQS LaunchAgent (`docs/volume/watchlist-feed-sqs.plist.example`).

**The first-day gap.** The subscriptionServer publishes a ticker only when it is new for that user **that day**
(Valkey `interestList:<email>`, expires at midnight). Tickers users added earlier on the cutover day, before the
queue existed, are never replayed. Either seed them by hand (bare tickers, one per line, into
`<state-dir>/<YYYY-MM-DD>.txt` before the consumer starts: merged for that day only; or outside the managed block of
the output file: kept until removed by hand), or do the cutover in the evening so the next morning starts clean.

**Rollback:** stop the consumer and delete the stack
(`aws cloudformation delete-stack --profile JCNews --region us-east-2 --stack-name jcnews-volume-watchlist-prod`).
The SNS subscription goes with the stack; the topic and its Lambda subscription are untouched. The managed block
keeps the day's names until midnight ET (or delete the block by hand). The `valkey-query` fix is rolled back on its
own by reverting its commit on `main`; the website is unaffected either way.

## B4. Sandbox soak (one market day)

1. Publisher as a **user LaunchAgent** (sample below; not installed by Phase A). Load it outside 07:15-19:00 ET.
2. Real detector files (`--dir ~/Documents/newsTrades/live/alerts_cum`, default) once the detector writes them
   (`CUMVOL_ENABLE=1`); the UI on the sandbox outputs.
3. Watch: `volumeIngest` errors and duration (CloudWatch), DynamoDB throttled requests (the table's partition is
   the session date: ~1,300 writes in the 09:45 poll), AppSync subscription count and 4xx/5xx, snapshot size and
   latency (DevTools), the publisher log (`queued`, `dropped(total)`, `last error`).
4. Afterwards: `npx ampx sandbox delete --profile JCNews`, delete the queue stack
   (`aws cloudformation delete-stack --profile JCNews --region <topic region> --stack-name jcnews-volume-watchlist-sandbox`),
   and **restore `amplify_outputs.json`** from the backup (section above).

Sample LaunchAgent (`~/Library/LaunchAgents/ai.jcnews.volume-publisher.plist`; not installed):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ai.jcnews.volume-publisher</string>
  <key>WorkingDirectory</key><string>/Users/michaelwhite/Documents/jcnews/Amplify/amplify</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/npx</string><string>tsx</string><string>scripts/volume/publish-detector.ts</string>
    <!-- dev,appsync once AppSync is deployed (the local bypass UI then gets volume from the dev server on 8790,
         which must be running); dev alone before that, or appsync alone if no dev server runs on this Mac -->
    <string>--target</string><string>dev,appsync</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin</string>
    <key>AWS_REGION</key><string>us-east-2</string>
    <!-- VOLUME_APPSYNC_URL: put the URL here (this file is local, chmod 600), never in the repo -->
    <key>VOLUME_APPSYNC_URL</key><string>&lt;appsync graphql url&gt;</string>
  </dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>8</integer><key>Minute</key><integer>55</integer></dict>
    <dict><key>Weekday</key><integer>2</integer><key>Hour</key><integer>8</integer><key>Minute</key><integer>55</integer></dict>
    <dict><key>Weekday</key><integer>3</integer><key>Hour</key><integer>8</integer><key>Minute</key><integer>55</integer></dict>
    <dict><key>Weekday</key><integer>4</integer><key>Hour</key><integer>8</integer><key>Minute</key><integer>55</integer></dict>
    <dict><key>Weekday</key><integer>5</integer><key>Hour</key><integer>8</integer><key>Minute</key><integer>55</integer></dict>
  </array>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>/Users/michaelwhite/Library/Logs/jcnews-volume-publisher.log</string>
  <key>StandardErrorPath</key><string>/Users/michaelwhite/Library/Logs/jcnews-volume-publisher.log</string>
</dict>
</plist>
```

```bash
chmod 600 ~/Library/LaunchAgents/ai.jcnews.volume-publisher.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.jcnews.volume-publisher.plist     # load (outside 07:15-19:00 ET)
launchctl bootout gui/$(id -u)/ai.jcnews.volume-publisher                                    # unload / stop
```

The publisher keeps running until stopped (it sends heartbeats only Mon-Fri 09:00-16:30 ET, so it is quiet the rest
of the time). Exit code 2 = bad configuration (launchd does not restart it then; check the log).

**Targets.** Before AppSync is deployed, the LaunchAgent runs `--target dev` (no `VOLUME_APPSYNC_URL` needed). From
B4 on it runs `--target dev,appsync`: one read of the detector files, two independent targets, each with its own
queue, retries, timeout, cursor (`<date>.dev.json`, `<date>.appsync.json` in `local-dev/volume/publisher-state/`)
and log line. The dev server being down (no local UI running) never delays or drops AppSync sends; it only adds
`[volume-pub] dev: ... last error: network ...` lines with a growing backoff (at most one try per 2 minutes) and a
bounded queue. A Phase A cursor `<date>.json` is used once by a target without its own. The local bypass UI
(cjordan setup) is in [LOCAL_RUN.md](LOCAL_RUN.md), "Local bypass UI with live volume".

## B5. Production (after 6 PM ET, Michael's explicit go, a quiet evening)

1. Merge `feature/heatmap-ii` into `main` and push. **This auto-deploys production and also ships Heatmap II and
   everything else on the branch.** `VITE_VOLUME_PAGE` stays off, so users see no volume UI.
2. After the pipeline succeeds:
   - Create the **production** publisher key into `jcnews-volume-publisher` (that profile now points at production;
     keep the sandbox key only until the sandbox is deleted, then delete it).
   - `node amplify/scripts/volume/guest-auth-check.mjs --outputs amplify_outputs.json` (the production file):
     both `REJECTED`.
   - Publish the recorded sample once (B2.2 with the production URL in `VOLUME_APPSYNC_URL`) and check CloudWatch.
   - Switch the LaunchAgent's `VOLUME_APPSYNC_URL` to production.
3. Deploy the queue stack for production and cut the watchlist feed over to it (B3: deploy, reader key, dry run,
   cutover order, first-day gap). The merge that carries the `valkey-query` guest fix (commit "valkey-query: take the
   email only from the verified session ...") ends the `--source appsync` feed in production the moment it deploys:
   follow B3's cutover order, which starts the SQS feed before that merge.
4. **Later, a separate go:** rebuild the UI with `VITE_VOLUME_PAGE=true` (Amplify Hosting env var, then a redeploy).

## B6. Keys and cleanup

- Delete the sandbox keys and stacks (`npx ampx sandbox delete --profile JCNews`; the sandbox queue stack).
- Rotate the publisher and reader keys every **90 days** (suggested): create the second key (a user may have two),
  update the profile in `~/.aws/credentials`, restart the publisher / consumer, check one successful cycle in the log,
  then deactivate and delete the old key (`aws iam update-access-key --status Inactive ...`, then
  `aws iam delete-access-key ...`).
- Pending security items (Michael's decisions, tracked as AAV-5): rotate the AppSync API key; make the public repo
  `MichaelWhite63/jcnews-amplify` private.
- Confirm `amplify_outputs.json` matches the backup hash, then delete `~/amplify_outputs.prod.backup.json`.

## B7. Lock `publishNewArticle` to the Dow Jones publisher

The `newsQuery` handler now accepts `publishNewArticle` only from the IAM ARNs in `ARTICLE_PUBLISHER_ARNS` (exact
match; identity-pool guests and browser sessions refused; **unset or empty refuses every publish**). `backend.ts`
sets it to `arn:aws:iam::<stack account>:user/programmatic-access-account` (list in
`amplify/functions/news-query/articlePublishers.ts`). `onNewArticle`, the response shape and every other field are
unchanged. The generated schema keeps `publishNewArticle` as `@aws_iam` only (no browser session can call it);
"guest vs IAM user" is not expressible in the schema, so the handler check is what separates them.

Callers found in the code audit: the Dow Jones publisher (`~/dowjones-runtime/parseDowJonesThenPublishToAmplify/lambda_function.py`,
launchd `com.dowjones.parsetoamplify`, boto3 **default** profile) and `tests/publish-article.mjs` (manual). Before
deploying, confirm in AWS:

- the default profile of the Dow Jones publisher is `programmatic-access-account`
  (`aws sts get-caller-identity` as `michaelwhite`, no `AWS_PROFILE`): the `Arn` must equal the allow-list entry;
- no other publisher exists outside the repo, e.g. a Lambda built from `docs/sns-to-appsync-lambda.md`
  (`snsToAppSync`): CloudWatch / AppSync logs of the last days, Lambda console. A role ARN would be refused; add it
  to `articlePublishers.ts` first if it is real.

1. **Deploy order.** The handler check and `ARTICLE_PUBLISHER_ARNS` are in the same commit range and the same
   deploy. Never deploy a build that has the check without the env var (it would refuse every article).
2. **Sandbox first** (B1 deploy includes it). Check the `newsQuery` Lambda env shows `ARTICLE_PUBLISHER_ARNS` with
   the resolved account. Publish one test article to the **sandbox** with `tests/publish-article.mjs`: it defaults
   to the **production** URL, so always set `APPSYNC_URL` to the sandbox URL (from
   `~/jcnews-sandbox-outputs/amplify_outputs.json`) in the same command. As `programmatic-access-account`: accepted.
   As any other identity (e.g. the volume publisher profile): `Unauthorized`; CloudWatch shows
   `publishNewArticle rejected: <reason>`, no ARN.
3. **Production** only after 6 PM ET with Michael's explicit go, and preferably **after 19:00 Mon-Fri or at the
   weekend**, when the Dow Jones publisher is stopped (`com.dowjones.parsetoamplify` runs 06:00-19:00 Mon-Fri,
   started/stopped by its `.starter` / `.stopper` daemons), so a failed check cannot lose live articles. Michael
   restarts daemons himself.
4. **Verify** during the next publishing window (from 06:00 the next weekday): a live Dow Jones article appears in
   the UI; `~/Library/Logs/DowJonesParseToAmplify/main.log` / `main.error.log` show no AppSync errors
   (`Unauthorized` would mean the ARN does not match); `newsQuery` CloudWatch shows no `publishNewArticle rejected`.
5. **Rollback.**
   - Fastest fix for a missing or wrong ARN: Lambda console -> `newsQuery` -> Configuration -> Environment variables
     -> add the ARN to `ARTICLE_PUBLISHER_ARNS` (comma separated) -> Save. Takes effect on the next invocation. The
     next deploy resets it, so add the ARN to `articlePublishers.ts` too.
   - Full rollback: revert the lock commit on `main` (or redeploy the previous build in Amplify Hosting) and let the
     pipeline redeploy. The env var alone is harmless without the check.
6. **Later (not built):** `programmatic-access-account` is a broad user. Create a dedicated article-publisher IAM
   user limited to `appsync:GraphQL` on `.../types/Mutation/fields/publishNewArticle` (like the volume publisher
   user), give the Dow Jones publisher its own profile (`AWS_PROFILE` in its plist), swap the ARN in
   `articlePublishers.ts`, deploy, then remove the old ARN.

## Rollback

- **Stop the publisher** (`launchctl bootout gui/$(id -u)/ai.jcnews.volume-publisher`, or Ctrl-C). The UI shows
  "Volume: delayed"; Heatmap II and the rest of the app keep working.
- **UI:** set `VITE_VOLUME_PAGE` back to off and rebuild.
- **Data:** the table (3-day TTL data) and the queue stack can be deleted without touching anything else. The
  table is in its own nested stack and has removal policy destroy. Deleting the queue stack also removes its SNS
  subscription (B3, Rollback).
- **Publisher access:** deactivate the publisher user's key; every publish is then rejected.

## Open decisions (defaults built in Phase A)

| # | Decision | Default built |
|---|---|---|
| 1 | How the watchlist reaches the detector | Marked block in `extra_symbols.txt` (no detector change). Alternative: a second file the detector also reads |
| 2 | Where the publisher runs | Separate user LaunchAgent on the Mac (tails the detector's files; can never block it). Alternative: a call from inside the detector |
| 3 | Status counts | Derived and partial, until the detector writes `<date>_status.jsonl` |
| 4 | Table partition | One partition per session date (one Query ranks the day). If B4 shows throttling: write-shard the partition (`VOL#<date>#<n>`, n = hash(ticker) % 4) and Query the shards in parallel |
| 5 | Long-lived IAM user keys on the Mac | Two IAM users (publisher, reader), 90-day rotation. Better later: one role assumed from a short-lived identity (phase 2 item 2 in ARCHITECTURE.md) |
| 6 | `publishNewArticle` has the same guest exposure | Built: B7 (shared `authorizePublisher`, `ARTICLE_PUBLISHER_ARNS`). Open: the dedicated article-publisher user (B7.6) |
| 7 | Watchlist feed | All users via the SQS queue (B3), daily cap 1,500 symbols, queue retention 1 day (DLQ 2 days). Open: the cap value, seeding on the cutover day, whether any guest path stays for local demos |
