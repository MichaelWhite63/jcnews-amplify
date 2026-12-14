import { Cluster } from 'ioredis';
import { sessionIdentity } from '../access-shared/identity';

const VALKEY_HOST = 'clustercfg.nodebasedin4mvalkeycache.q2icyp.use2.cache.amazonaws.com';
const VALKEY_PORT = 6379;

/** The one Valkey call this function makes. ioredis' Cluster satisfies it. */
export interface InterestStore { smembers(key: string): Promise<string[]> }

function createCluster(): InterestStore {
  const c = new Cluster(
    [{ host: VALKEY_HOST, port: VALKEY_PORT }],
    {
      redisOptions: {
        tls: { rejectUnauthorized: false },
        enableReadyCheck: true,
        maxRetriesPerRequest: 3,
      },
      dnsLookup: (address, callback) => callback(null, address),
    }
  );
  c.on('error', (err) => console.error('[valkey] cluster error:', err));
  return c;
}

// Built lazily on the first call and reused across warm Lambda invocations.
let factory: () => InterestStore = createCluster;
let store: InterestStore | null = null;

function getStore(): InterestStore {
  if (!store) store = factory();
  return store;
}

/** TESTS ONLY: replace the Valkey client factory (and drop the cached client). */
export function setInterestStoreFactoryForTests(f: () => InterestStore): void {
  factory = f;
  store = null;
}

/**
 * getTickersOfInterest: the caller's own Valkey watchlist (interestList:<email>, written by the subscriptionServer).
 * The email comes ONLY from the verified browser session that the Lambda authorizer put in resolverContext; the
 * schema's `email` argument is ignored. A caller without a session identity (identity-pool guest, any IAM caller)
 * is refused with 'Unauthorized': otherwise anyone holding the public amplify_outputs.json could read any user's list.
 * Logs never carry the email, the key or an error message.
 */
export const handler = async (event: any): Promise<string[]> => {
  const who = sessionIdentity(event);
  if (!who) {
    console.warn('[valkey] getTickersOfInterest refused: no session identity');
    throw new Error('Unauthorized');
  }

  try {
    const members = await getStore().smembers(`interestList:${who.email}`);
    console.log(`[valkey] interestList -> ${members.length} tickers`);
    return members;
  } catch (err) {
    console.error(`[valkey] getTickersOfInterest error: ${err instanceof Error ? err.name : 'error'}`);
    return [];
  }
};
