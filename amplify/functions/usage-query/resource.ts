import { defineFunction } from '@aws-amplify/backend';

/**
 * Usage tracking: recordUsageEvent / getUsageAccess / getUsageDashboard.
 * Not in the VPC (DynamoDB needs none). USAGE_TABLE and the table grant come from
 * amplify/usage/usageResources.ts. USAGE_ADMIN_EMAILS is set in backend.ts from the deploy environment.
 */
export const usageQuery = defineFunction({
  name: 'usageQuery',
  entry: './handler.ts',
  timeoutSeconds: 20,
  memoryMB: 256,
});
