/**
 * PHASE B ONLY (talks to a DEPLOYED AppSync API; never run in Phase A).
 * Checks that the identity pool's GUEST credentials (what any holder of amplify_outputs.json can get) can neither
 * publish volume batches nor read the volume snapshot. Prints outcomes only: never the URL, ids or credentials.
 *
 *   node amplify/scripts/volume/guest-auth-check.mjs --outputs ~/jcnews-sandbox-outputs/amplify_outputs.json
 *
 * --outputs is required, so the target API is always chosen explicitly (sandbox first, production in B5).
 * The publish attempt is a status-only batch for 2000-01-01 (harmless even if it were accepted; TTL removes it).
 * Expect: both attempts REJECTED. Exit code 0 = both rejected, 1 = something got through, 2 = setup problem.
 */
import { readFileSync } from 'node:fs';
import { AwsClient } from 'aws4fetch';
import { CognitoIdentityClient, GetIdCommand, GetCredentialsForIdentityCommand } from '@aws-sdk/client-cognito-identity';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const file = arg('outputs');
if (!file) { console.error('--outputs <path to the amplify_outputs.json of the API to check> is required'); process.exit(2); }

let outputs;
try { outputs = JSON.parse(readFileSync(file, 'utf8')); } catch { console.error('cannot read the outputs file'); process.exit(2); }
const region = outputs?.auth?.aws_region;
const url = outputs?.data?.url;
const pool = outputs?.auth?.identity_pool_id;
if (!region || !url || !pool) { console.error('the outputs file has no auth.aws_region / data.url / auth.identity_pool_id'); process.exit(2); }

const cog = new CognitoIdentityClient({ region });
const { IdentityId } = await cog.send(new GetIdCommand({ IdentityPoolId: pool }));
const { Credentials } = await cog.send(new GetCredentialsForIdentityCommand({ IdentityId }));
const aws = new AwsClient({
  accessKeyId: Credentials.AccessKeyId, secretAccessKey: Credentials.SecretKey,
  sessionToken: Credentials.SessionToken, service: 'appsync', region,
});

async function attempt(label, query, variables) {
  const res = await aws.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  let j = null;
  try { j = await res.json(); } catch { /* not JSON */ }
  const errs = Array.isArray(j?.errors) ? j.errors.map((e) => e.errorType || e.message || 'error') : [];
  const rejected = res.status === 401 || res.status === 403 || errs.length > 0;
  const why = errs.length ? errs.map((e) => String(e).slice(0, 80)).join('; ') : `HTTP ${res.status}`;
  console.log(`${label}: ${rejected ? 'REJECTED' : 'ALLOWED (!)'} (${why})`);
  return rejected;
}

const publish = await attempt('guest publishVolumeBatch',
  'mutation($s: VolumeStatusInput!) { publishVolumeBatch(status: $s, alerts: []) { status { sessionDate } } }',
  { s: { sessionDate: '2000-01-01', asOf: '2000-01-01T00:00:00Z', session: 'closed' } });
const read = await attempt('guest getVolumeSnapshot',
  'query { getVolumeSnapshot(tickers: []) { sessionDate } }', {});
console.log('guest onVolumeBatch: check in the AppSync console (Queries, IAM) or with the UI signed out; the handler rejects identity-pool subscribers');
process.exit(publish && read ? 0 : 1);
