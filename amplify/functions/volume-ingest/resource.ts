import { defineFunction } from '@aws-amplify/backend';

/**
 * Volume page: publishVolumeBatch / onVolumeBatch / getVolumeSnapshot (docs/volume/VOLUME_PAGE_DESIGN.md 4.4).
 * Not in the VPC (DynamoDB needs none). VOLUME_TABLE and the table grant are added in the sandbox phase.
 */
export const volumeIngest = defineFunction({
  name: 'volumeIngest',
  entry: './handler.ts',
  timeoutSeconds: 30,
  memoryMB: 512,
});
