/**
 * Who may call a publish mutation (publishVolumeBatch, publishNewArticle). Gen 2 `allow.guest()` is the IAM mode,
 * which also admits the identity pool's unauthenticated role: anyone holding the public amplify_outputs.json can
 * get those credentials. The handlers therefore also check the caller's IAM ARN against an allow-list.
 *
 * Shared by functions/volume-ingest/handler.ts (VOLUME_PUBLISHER_ARNS) and functions/news-query/handler.ts
 * (ARTICLE_PUBLISHER_ARNS). Pure: no I/O. The reason never contains the ARN or any other part of the identity.
 */
export type PublisherCheck = { ok: true } | { ok: false; reason: string }

/** Comma separated IAM user or assumed-role ARNs. */
export function parseAllowedArns(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

/**
 * Accepts only an IAM identity whose userArn exactly matches one allowed ARN. Rejects Cognito (identity pool,
 * guest or signed-in) identities always, session (Lambda authorizer) callers (they carry no userArn), and
 * everything when the allow-list is empty, unless `allowAny` (local/test switch, volume only).
 */
export function authorizePublisher(identity: unknown, allowedArns: readonly string[], allowAny = false): PublisherCheck {
  const id = (identity && typeof identity === 'object' ? identity : null) as Record<string, unknown> | null
  if (id && typeof id.cognitoIdentityPoolId === 'string' && id.cognitoIdentityPoolId) {
    return { ok: false, reason: 'identity pool (Cognito) callers may not publish' }
  }
  if (allowAny) return { ok: true }
  if (!allowedArns.length) return { ok: false, reason: 'no publisher configured (allow-list is empty)' }
  if (!id) return { ok: false, reason: 'no IAM identity' }
  const arn = typeof id.userArn === 'string' ? id.userArn : ''
  if (!arn) return { ok: false, reason: 'no IAM user ARN' }
  return allowedArns.includes(arn) ? { ok: true } : { ok: false, reason: 'caller is not an allowed publisher' }
}
