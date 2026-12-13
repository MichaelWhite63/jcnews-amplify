/**
 * TYPE CHECK ONLY (never imported at runtime): the generated Gen 2 client (Schema from amplify/data/resource.ts)
 * has the two volume operations, with the argument names appsyncTransport sends. `npx tsc --noEmit` fails if the
 * schema and the transport drift apart.
 */
import type { generateClient } from 'aws-amplify/data'
import type { Schema } from '../../amplify/data/resource'

type Client = ReturnType<typeof generateClient<Schema>>
type SnapshotArgs = NonNullable<Parameters<Client['queries']['getVolumeSnapshot']>[0]>
type SubscribeOptions = Parameters<Client['subscriptions']['onVolumeBatch']>[0]

/** What appsyncTransport.snapshot passes: { tickers, scope, sessionDate } plus { authMode: 'lambda', authToken }. */
export const _snapshotArgs: SnapshotArgs = { tickers: ['AAPL US'], scope: null, sessionDate: null }
export const _snapshotOptions: Parameters<Client['queries']['getVolumeSnapshot']>[1] = { authMode: 'lambda', authToken: 'x' }
/** What appsyncTransport.subscribe passes: only the auth options. */
export const _subscribeOptions: SubscribeOptions = { authMode: 'lambda', authToken: 'x' }
/** Every argument name the transport sends exists on the generated query. */
export type _ArgNames = keyof SnapshotArgs extends infer K ? ('tickers' | 'scope' | 'sessionDate' extends K ? true : never) : never
export const _argNamesOk: _ArgNames = true
