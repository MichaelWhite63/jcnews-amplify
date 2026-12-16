/**
 * The publishVolumeBatch GraphQL document the publisher sends to AppSync. Its selection set decides what every
 * onVolumeBatch subscriber receives, so it lists every VolumeStatus and VolumeAlert field. Checked against the
 * generated AppSync schema (graphql `validate`) in scripts/volume/__tests__/publisher.test.ts.
 *
 * Generated input types (amplify/data/resource.ts -> Amplify transformer): VolumeStatusInput!, [VolumeAlertInput].
 * countAtOrAbove is AWSJSON: it goes out as a JSON string.
 */
import type { VolumeAlert, VolumeBatch, VolumeStatus } from '../../../functions/volume-ingest/types'

export const ALERT_FIELDS = [
  'alertId', 'alertKind', 'eventType', 'ticker', 'onWatchlist', 'detectedAt', 'minuteEt',
  'cumVol', 'baseCumVol', 'cumRatio', 'price', 'pctChange', 'firstCrossedAt12', 'firstCrossedAt2', 'firstCrossedAt5',
  'newsPrior120m', 'newsHeadline', 'newsAt',
  'volMult', 'moveMult', 'ret5ExcessPct', 'ret5RawPct', 'vol5', 'baseVol5', 'strict10', 'optFlag', 'optDtdRatio', 'optContractsDtd',
  // Pre-market price ticks (NPT-16). The schema must define these before a publisher with them is started.
  'prevClose', 'session', 'priceSource', 'priceAt', 'preMarketVol', 'preMarketChangePct',
] as const satisfies readonly (keyof VolumeAlert)[]

export const STATUS_FIELDS = [
  'sessionDate', 'asOf', 'session', 'universeCount', 'medianRatio', 'countAtOrAbove', 'baselineDays', 'baselineMethod',
  'thresholdFloor',
] as const satisfies readonly (keyof VolumeStatus)[]

// Compile-time completeness: adding a field to VolumeAlert / VolumeStatus without listing it here fails `tsc`.
type Missing<T, L extends readonly unknown[]> = Exclude<keyof T, L[number]>
const alertFieldsComplete: Missing<VolumeAlert, typeof ALERT_FIELDS> extends never ? true : never = true
const statusFieldsComplete: Missing<VolumeStatus, typeof STATUS_FIELDS> extends never ? true : never = true
void alertFieldsComplete
void statusFieldsComplete

export const PUBLISH_MUTATION = `mutation PublishVolumeBatch($status: VolumeStatusInput!, $alerts: [VolumeAlertInput]) {
  publishVolumeBatch(status: $status, alerts: $alerts) {
    status { ${STATUS_FIELDS.join(' ')} }
    alerts { ${ALERT_FIELDS.join(' ')} }
  }
}`

/** GraphQL variables for one chunk: AWSJSON as a string, only the contract fields (nothing extra reaches AppSync). */
export function publishVariables(b: VolumeBatch): { status: Record<string, unknown>; alerts: Record<string, unknown>[] } {
  const status: Record<string, unknown> = {}
  for (const k of STATUS_FIELDS) status[k] = b.status[k] ?? null
  status.countAtOrAbove = b.status.countAtOrAbove ? JSON.stringify(b.status.countAtOrAbove) : null
  const alerts = b.alerts.map(a => {
    const o: Record<string, unknown> = {}
    for (const k of ALERT_FIELDS) o[k] = a[k] ?? null
    return o
  })
  return { status, alerts }
}

export const publishBody = (b: VolumeBatch): string =>
  JSON.stringify({ query: PUBLISH_MUTATION, operationName: 'PublishVolumeBatch', variables: publishVariables(b) })
