/**
 * DynamoDB table for usage tracking. Called from backend.ts. Tested with in-memory CDK stacks; never deployed
 * by unit tests.
 *
 *   usageStack: on-demand table, pk/sk strings, TTL `ttl`, no streams, no PITR
 *   usageQuery Lambda: USAGE_TABLE and GetItem/PutItem/UpdateItem/Query on that table only
 */
import { RemovalPolicy } from 'aws-cdk-lib'
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb'
import { PolicyStatement } from 'aws-cdk-lib/aws-iam'
import type { IFunction } from 'aws-cdk-lib/aws-lambda'
import type { Stack } from 'aws-cdk-lib'

export const USAGE_TABLE_ACTIONS = [
  'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Query',
] as const

export interface UsageResourceProps {
  usageStack: Stack
  lambda: IFunction
  setEnv: (key: string, value: string) => void
}

export function addUsageResources(p: UsageResourceProps) {
  const table = new Table(p.usageStack, 'UsageTable', {
    partitionKey: { name: 'pk', type: AttributeType.STRING },
    sortKey: { name: 'sk', type: AttributeType.STRING },
    billingMode: BillingMode.PAY_PER_REQUEST,
    timeToLiveAttribute: 'ttl',
    pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
    removalPolicy: RemovalPolicy.DESTROY,
  })

  p.lambda.addToRolePolicy(new PolicyStatement({ actions: [...USAGE_TABLE_ACTIONS], resources: [table.tableArn] }))
  p.setEnv('USAGE_TABLE', table.tableName)
  return { table }
}
