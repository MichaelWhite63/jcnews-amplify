/**
 * TEST ONLY: renders the GraphQL schema that AppSync would get, fully offline.
 *
 *   transformSdl: `schema.transform()` from @aws-amplify/data-schema (Amplify directives such as @auth, @function)
 *   appsyncSdl:   the Amplify GraphQL transformer's output (@aws_iam / @aws_lambda), produced by the same
 *                 AmplifyGraphqlApi construct that `ampx` uses, in a plain in-memory CDK App with dummy Lambdas.
 *                 Nothing is deployed or synthesised to AWS; the schema file lands in temp folders that are removed.
 *
 * The authorization modes mirror amplify/data/resource.ts (IAM default + Lambda authorizer).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App, Duration, Stack } from 'aws-cdk-lib'
import { Code, Function as LambdaFn, Runtime } from 'aws-cdk-lib/aws-lambda'
import { AmplifyGraphqlApi, AmplifyGraphqlDefinition } from '@aws-amplify/graphql-api-construct'
import { buildSchema, type GraphQLSchema } from 'graphql'
import { schema } from '../../../data/resource'

let cached: { transformSdl: string; appsyncSdl: string } | null = null

export function generatedSchema(): { transformSdl: string; appsyncSdl: string } {
  if (cached) return cached
  const transformSdl: string = (schema as any).transform().schema
  const outdir = mkdtempSync(join(tmpdir(), 'volume-sdl-'))
  const log = console.log
  const warn = console.warn
  // The transformer writes its assets to fresh "transformer-assets-*" folders in the OS temp dir: remove ours.
  const tempAssets = () => new Set(readdirSync(tmpdir()).filter(n => n.startsWith('transformer-assets-')))
  const before = tempAssets()
  try {
    // The transformer prints one advisory line per root-type @auth field; keep test output readable.
    console.log = () => {}
    console.warn = () => {}
    const app = new App({ outdir })
    const st = new Stack(app, 'SdlOnly', { env: { account: '111111111111', region: 'us-east-2' } })
    const fn = (id: string) => new LambdaFn(st, id, {
      runtime: Runtime.NODEJS_20_X, handler: 'index.handler', code: Code.fromInline('exports.handler = async () => null'),
    })
    const functionNameMap: Record<string, LambdaFn> = {}
    for (const m of transformSdl.matchAll(/@function\(name: "(\w+)"\)/g)) functionNameMap[m[1]] ??= fn(m[1])
    const api = new AmplifyGraphqlApi(st, 'Api', {
      definition: AmplifyGraphqlDefinition.fromString(transformSdl),
      authorizationModes: {
        defaultAuthorizationMode: 'AWS_IAM',
        iamConfig: { enableIamAuthorizationMode: true },
        lambdaConfig: { function: fn('Authorizer'), ttl: Duration.seconds(300) },
      },
      functionNameMap,
    })
    const cfnSchema: any = api.resources.cfnResources.cfnGraphqlSchema
    st.resolve(cfnSchema.definitionS3Location) // makes the transformer write its schema asset
    const asset: any = st.node.findAll().find((c: any) => c.node.id === 'schema' && typeof c.assetPath === 'string')
    if (!asset) throw new Error('generated schema asset not found')
    const staged = join(outdir, asset.assetPath)
    const file = [staged, join(staged, 'schema.graphql')].find(p => { try { return readFileSync(p) && true } catch { return false } })
    if (!file) throw new Error('generated schema file not found')
    const appsyncSdl = readFileSync(file, 'utf8')
    cached = { transformSdl, appsyncSdl }
    return cached
  } finally {
    console.log = log
    console.warn = warn
    rmSync(outdir, { recursive: true, force: true })
    for (const n of tempAssets()) if (!before.has(n)) rmSync(join(tmpdir(), n), { recursive: true, force: true })
  }
}

const AWS_SCALARS = ['AWSDate', 'AWSTime', 'AWSDateTime', 'AWSTimestamp', 'AWSEmail', 'AWSJSON', 'AWSURL', 'AWSPhone', 'AWSIPAddress']
const AWS_DIRECTIVES = [
  'directive @aws_iam on OBJECT | FIELD_DEFINITION',
  'directive @aws_lambda on OBJECT | FIELD_DEFINITION',
  'directive @aws_api_key on OBJECT | FIELD_DEFINITION',
  'directive @aws_cognito_user_pools(cognito_groups: [String]) on OBJECT | FIELD_DEFINITION',
  'directive @aws_oidc on OBJECT | FIELD_DEFINITION',
  'directive @aws_subscribe(mutations: [String]) on FIELD_DEFINITION',
]

/** The AppSync SDL as a graphql-js schema (AWS scalars and directives declared), for `validate`. */
export function appsyncGraphqlSchema(): GraphQLSchema {
  const { appsyncSdl } = generatedSchema()
  const declared = new Set([...appsyncSdl.matchAll(/^scalar (\w+)/gm)].map(m => m[1]))
  const prelude = [...AWS_SCALARS.filter(s => !declared.has(s)).map(s => `scalar ${s}`), ...AWS_DIRECTIVES].join('\n')
  return buildSchema(`${prelude}\n${appsyncSdl}`)
}
