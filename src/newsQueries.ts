// News reads for the UI, sent as explicit GraphQL documents so the selection sets leave out the
// Dow Jones fields the UI never shows (djCodes, djTemp). The generated Gen 2 client always selects
// every field of NewsArticle for custom queries and subscriptions and ignores any selectionSet option,
// so these calls go through the raw GraphQL client instead. The backend schema is unchanged:
// publishNewArticle still accepts djCodes / djTemp from the live Dow Jones publishers.
//
// Results use the same shape as the generated client ({ data, errors }); GraphQL errors resolve with
// data null, other failures reject.
import { generateClient as generateApiClient } from 'aws-amplify/api'

const api = generateApiClient()

type AuthOpts = { authMode?: 'lambda' | 'iam' | 'identityPool' | 'userPool' | 'apiKey' | 'oidc' | 'none'; authToken?: string }
type GraphQLErrorLike = { message: string }
type Result<T> = { data: T | null; errors?: GraphQLErrorLike[] }

/** Every NewsArticle field except djCodes and djTemp. */
const NEWS_ARTICLE_FIELDS = [
  'id', 'ticker', 'headline', 'summary', 'article', 'publishedDate', 'source', 'url', 'importance',
  'category', 'screen',
  'djAccessionNumber', 'djSeq', 'djTakeId', 'djHot', 'djCorrected', 'djDisplayTime',
].join('\n    ')

const SECURITY_FIELDS = [
  'ticker', 'companyName', 'sector', 'industry', 'exchange', 'earningsDate', 'exDivDate', 'exDivAmount',
  'shortInterest', 'shortRatio', 'primaryExchange', 'avgDailyVolume', 'cusip', 'isin', 'indexes',
  'marketCap', 'priceCurrency', 'shortInterestDate', 'consensusStrongBuy', 'consensusBuy', 'consensusHold',
  'consensusSell', 'consensusStrongSell', 'priceTargetMean', 'priceTargetLow', 'priceTargetHigh',
  'priceTargetAnalysts', 'lastRatingDate', 'lastRatingFirm', 'lastRatingAction', 'lastRatingFrom',
  'lastRatingTo', 'lastRatingTarget', 'lastRatingPriorTarget', 'epsEstimateCurrentQ', 'epsEstimateNextQ',
  'epsEstimateFullYear', 'epsEstimateAnalysts', 'revenueEstimateCurrentQ', 'revenueEstimateNextQ',
  'revenueEstimateFullYear', 'financialCurrency', 'epsEstimateCurrency', 'country',
].join('\n      ')

export const GET_TICKER_NEWS =
  'query GetTickerNews($ticker: String!, $limit: Int, $allowedSources: [String]) {\n' +
  '  getTickerNews(ticker: $ticker, limit: $limit, allowedSources: $allowedSources) {\n' +
  '    security {\n      ' + SECURITY_FIELDS + '\n    }\n' +
  '    newsArticles {\n      ' + NEWS_ARTICLE_FIELDS + '\n    }\n' +
  '  }\n}'

/** Same query without `security`: the Lambda then skips the securities lookup (watchlist backfill, Volume page). */
export const GET_TICKER_NEWS_ONLY =
  'query GetTickerNewsOnly($ticker: String!, $limit: Int, $allowedSources: [String]) {\n' +
  '  getTickerNews(ticker: $ticker, limit: $limit, allowedSources: $allowedSources) {\n' +
  '    newsArticles {\n      ' + NEWS_ARTICLE_FIELDS + '\n    }\n' +
  '  }\n}'

export const GET_STORY_TAKES =
  'query GetStoryTakes($accessionNumber: String!, $takeId: String, $allowedSources: [String]) {\n' +
  '  getStoryTakes(accessionNumber: $accessionNumber, takeId: $takeId, allowedSources: $allowedSources) {\n    ' +
  NEWS_ARTICLE_FIELDS + '\n  }\n}'

export const ON_NEW_ARTICLE =
  'subscription OnNewArticle {\n  onNewArticle {\n    ' + NEWS_ARTICLE_FIELDS + '\n  }\n}'

async function run<T>(query: string, variables: Record<string, unknown>, auth: AuthOpts, field: string): Promise<Result<T>> {
  try {
    const res: any = await api.graphql({ query, variables, ...auth })
    return { data: (res?.data?.[field] ?? null) as T | null, ...(res?.errors ? { errors: res.errors } : {}) }
  } catch (e: any) {
    if (e?.errors) return { data: null, errors: e.errors }
    throw e
  }
}

export function getTickerNews<T = any>(
  args: { ticker: string; limit?: number; allowedSources?: string[] },
  auth: AuthOpts,
): Promise<Result<T>> {
  return run<T>(GET_TICKER_NEWS, { ...args }, auth, 'getTickerNews')
}

/** News rows only (`security` is null): for callers that never show the security card. */
export function getTickerNewsOnly<T = any>(
  args: { ticker: string; limit?: number; allowedSources?: string[] },
  auth: AuthOpts,
): Promise<Result<T>> {
  return run<T>(GET_TICKER_NEWS_ONLY, { ...args }, auth, 'getTickerNews')
}

export function getStoryTakes<T = any>(
  args: { accessionNumber: string; takeId?: string; allowedSources?: string[] },
  auth: AuthOpts,
): Promise<Result<T[]>> {
  return run<T[]>(GET_STORY_TAKES, { ...args }, auth, 'getStoryTakes')
}

/** Observable of raw subscription events ({ data: { onNewArticle } }), which App.tsx already unwraps. */
export function onNewArticle(auth: AuthOpts): { subscribe: (observer: any) => { unsubscribe?: () => void } } {
  return api.graphql({ query: ON_NEW_ARTICLE, ...auth }) as any
}
