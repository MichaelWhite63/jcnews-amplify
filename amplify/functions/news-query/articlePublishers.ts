/**
 * IAM principals allowed to call publishNewArticle (ARTICLE_PUBLISHER_ARNS on the newsQuery Lambda, set in
 * backend.ts). Today only the live Dow Jones publisher's credentials: the IAM user programmatic-access-account
 * (boto3 default credentials of the launchd job com.dowjones.parsetoamplify; tests/publish-article.mjs uses the
 * same user via AWS_PROFILE=JCNews).
 *
 * The ARN is built from the deploying stack's account (a CDK token), so the sandbox and production stacks in the
 * same account get the same user without repeating the account id. Add an ARN here to admit another publisher;
 * the fastest emergency fix is editing the Lambda's ARTICLE_PUBLISHER_ARNS in the console (the next deploy then
 * resets it to this list, so add it here too). See docs/volume/AWS_PHASE_B_RUNBOOK.md, "B7".
 */
export const ARTICLE_PUBLISHER_USERS = ['programmatic-access-account'] as const

export function articlePublisherArns(account: string): string {
  return ARTICLE_PUBLISHER_USERS.map(u => `arn:aws:iam::${account}:user/${u}`).join(',')
}
