/**
 * AWS resources of the Volume page (docs/volume/AWS_PHASE_B_RUNBOOK.md). Called from backend.ts; tested with
 * aws-cdk-lib/assertions on in-memory stacks (volume/__tests__), never deployed by Phase A.
 *
 *   volumeStack (backend.createStack('VolumeStack')):
 *     - DynamoDB table: on-demand, pk/sk strings, TTL `ttl`, no streams, no PITR, destroyed with the stack (3-day data)
 *     - IAM user for the Mac publisher, no access key (created by hand in Phase B), no inline policy
 *   policyScope (the data stack, next to the API):
 *     - the publisher's only policy: appsync:GraphQL on the publishVolumeBatch, publishBlockTrades and
 *       publishSignalTrial mutation fields of this API (all use the same table, Lambda and publisher user)
 *   volumeIngest Lambda (function stack):
 *     - VOLUME_TABLE, VOLUME_PUBLISHER_ARNS (the user's ARN) and GetItem/PutItem/BatchGetItem/BatchWriteItem/Query on
 *       the table only
 *
 * Why the policy is not on the user in volumeStack: the API is in the data stack, the data stack already depends
 * on the function stack (resolvers), and the Lambda needs the user's ARN. A user that referenced the API would
 * close the cycle data -> function -> volume -> data. With the policy in the data stack every reference points
 * into volumeStack, which references nothing.
 */
import { CfnOutput, RemovalPolicy, Stack } from 'aws-cdk-lib'
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb'
import { Policy, PolicyStatement, User } from 'aws-cdk-lib/aws-iam'
import type { IFunction } from 'aws-cdk-lib/aws-lambda'
import type { Construct } from 'constructs'

export const VOLUME_TABLE_ACTIONS = [
  'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:BatchGetItem', 'dynamodb:BatchWriteItem', 'dynamodb:Query',
] as const

/** The only mutations the Mac publisher may call. */
export const PUBLISHER_FIELDS = ['publishVolumeBatch', 'publishBlockTrades', 'publishSignalTrial'] as const

export interface VolumeResourceProps {
  /** Holds the table and the publisher user. */
  volumeStack: Stack
  /** Holds the publisher's AppSync policy: the stack of the GraphQL API (backend.data.stack). */
  policyScope: Construct
  /** The GraphQL API id (backend.data.resources.graphqlApi.apiId). */
  apiId: string
  /** The volumeIngest Lambda (backend.volumeIngest.resources.lambda). */
  lambda: IFunction
  /** Sets one environment variable on the Lambda (backend.volumeIngest.addEnvironment). */
  setEnv: (key: string, value: string) => void
}

export function addVolumeResources(p: VolumeResourceProps) {
  const table = new Table(p.volumeStack, 'VolumeTable', {
    partitionKey: { name: 'pk', type: AttributeType.STRING },
    sortKey: { name: 'sk', type: AttributeType.STRING },
    billingMode: BillingMode.PAY_PER_REQUEST,
    timeToLiveAttribute: 'ttl',
    pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
    removalPolicy: RemovalPolicy.DESTROY,
  })

  const publisher = new User(p.volumeStack, 'VolumePublisher')
  new CfnOutput(p.volumeStack, 'VolumePublisherUserName', {
    value: publisher.userName,
    description: 'IAM user for the Mac volume publisher (create its access key by hand, Phase B2)',
  })

  const fieldArns = PUBLISHER_FIELDS.map(field => Stack.of(p.policyScope).formatArn({
    service: 'appsync', resource: 'apis', resourceName: `${p.apiId}/types/Mutation/fields/${field}`,
  }))
  new Policy(p.policyScope, 'VolumePublisherAppSyncPolicy', {
    users: [publisher],
    statements: [new PolicyStatement({ actions: ['appsync:GraphQL'], resources: fieldArns })],
  })

  p.lambda.addToRolePolicy(new PolicyStatement({ actions: [...VOLUME_TABLE_ACTIONS], resources: [table.tableArn] }))
  p.setEnv('VOLUME_TABLE', table.tableName)
  p.setEnv('VOLUME_PUBLISHER_ARNS', publisher.userArn)

  return { table, publisher }
}
