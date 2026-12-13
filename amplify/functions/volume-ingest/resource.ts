import { defineFunction } from '@aws-amplify/backend';

/**
 * Volume page: publishVolumeBatch / onVolumeBatch / getVolumeSnapshot (docs/volume/VOLUME_PAGE_DESIGN.md 4.4).
 * Not in the VPC (DynamoDB needs none). VOLUME_TABLE, VOLUME_PUBLISHER_ARNS and the table grant come from
 * amplify/volume/volumeResources.ts (called in backend.ts).
 */
export const volumeIngest = defineFunction({
  name: 'volumeIngest',
  entry: './handler.ts',
  timeoutSeconds: 30,
  memoryMB: 512,
});
