# infra/

CloudFormation templates for AWS pieces that live **outside** the Amplify backend. Nothing here is deployed
automatically: a push to `main` does not touch these stacks. They are deployed by hand, with Michael's go, as
described in [docs/volume/AWS_PHASE_B_RUNBOOK.md](../docs/volume/AWS_PHASE_B_RUNBOOK.md).

| Template | What | Deployed by |
|---|---|---|
| `volume-watchlist-queue.yaml` | SQS queue + dead-letter queue subscribed to the ticker-of-interest SNS topic (`sendTickerFromApolloServerToAmplify`), a queue policy that lets only that topic send, and a read-only IAM user (no access key) for the Mac watchlist consumer (`amplify/scripts/volume/watchlist-consumer.ts`) | Phase B3 (`aws cloudformation deploy`) |

Notes for `volume-watchlist-queue.yaml`:

- **Region:** deploy the stack in the **topic's region**. SNS and SQS are best kept in one region (a cross-region
  subscription needs extra settings). The notes in `subscriptionServer` (`TICKER_OF_INTEREST_DESIGN.md` section 6.3 and
  `copilot/arm-server/manifest.yml`) put the topic in **us-east-2**; confirm in the SNS console before deploying.
- **Topic policy:** the subscription is created by this stack, so the SNS topic's own access policy must allow this
  account to subscribe (the default topic policy allows the owner account). The existing Lambda subscription on the
  topic is not touched.
- **Raw message delivery is off:** the consumer receives the SNS envelope and reads `Message` and `Timestamp` from it.
- **Messages contain user emails.** The queue keeps them up to 14 days (encrypted with SQS-managed keys); the consumer
  never logs or stores them, and keeps only the union of symbols.
- **No access key** is created by the template (it would sit in the stack state). Create it by hand into the
  `jcnews-volume-watchlist` profile of the shared credentials file.
- The file is JSON-compatible YAML (long-form intrinsics) so the tests can parse it without a YAML library:
  `amplify/volume/__tests__/watchlistQueueTemplate.test.ts`. Check it with `aws cloudformation validate-template`
  before deploying (Phase B).
