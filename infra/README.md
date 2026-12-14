# infra/

CloudFormation templates for AWS pieces that live **outside** the Amplify backend. Nothing here is deployed
automatically: a push to `main` does not touch these stacks. They are deployed by hand, with Michael's go, as
described in [docs/volume/AWS_PHASE_B_RUNBOOK.md](../docs/volume/AWS_PHASE_B_RUNBOOK.md).

| Template | What | Deployed by |
|---|---|---|
| `volume-watchlist-queue.yaml` | SQS queue + dead-letter queue subscribed to the ticker-of-interest SNS topic (`sendTickerFromApolloServerToAmplify`), a queue policy that lets only that topic send, and a read-only IAM user (no access key) for the Mac watchlist consumer (`amplify/scripts/volume/watchlist-consumer.ts`) | Phase B3 (`aws cloudformation deploy`) |

Notes for `volume-watchlist-queue.yaml`:

- **What it is for:** the all-user watchlist feed. Every user's ticker-of-interest messages reach the queue; the
  consumer (`--source sqs`) merges the union of the day's symbols into the detector's watchlist file. It replaces
  the one-user `--source appsync` poll.
- **Region:** **us-east-2**, the topic's region. The topic is
  `arn:aws:sns:us-east-2:585768142838:sendTickerFromApolloServerToAmplify` (standard topic; the subscriptionServer's
  `SNSWriter.ts` publishes to it from us-east-2). Stacks: `jcnews-volume-watchlist-prod` (`EnvName=prod`) and, for a
  test, `jcnews-volume-watchlist-sandbox` (`EnvName=sandbox`). Both subscribe to the same topic, so do not leave
  both running.
- **Topic policy:** the subscription is created by this stack, so the SNS topic's own access policy must allow this
  account to subscribe (the default topic policy allows the owner account). The existing Lambda subscription on the
  topic is not touched.
- **Raw message delivery is off:** the consumer receives the SNS envelope and reads `Message` and `Timestamp` from it.
- **Messages contain user emails.** The queue keeps them **at most 1 day** (86400 s), the dead-letter queue **2 days**
  (172800 s), encrypted with SQS-managed keys. Only today's messages are useful (the consumer skips older ones as
  stale). The consumer never logs or stores an email; it keeps only the union of symbols.
- **Rollback:** delete the stack. Its SNS subscription goes with it; the topic and its existing Lambda subscription
  are untouched.
- **No access key** is created by the template (it would sit in the stack state). Create it by hand into the
  `jcnews-volume-watchlist` profile of the shared credentials file.
- The file is JSON-compatible YAML (long-form intrinsics) so the tests can parse it without a YAML library:
  `amplify/volume/__tests__/watchlistQueueTemplate.test.ts`. The tests do not call AWS: check it with
  `aws cloudformation validate-template` before deploying (runbook B3.1).
