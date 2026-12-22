import type { Schema } from '../../data/resource';
import mysql, { type Pool } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2';
import { priorSessionCutoff, toSqlUtc } from './sessionCutoff';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { sessionIdentity } from '../access-shared/identity';
import { authorizePublisher, parseAllowedArns } from '../access-shared/publisherAuth';

type TickerNewsHandler = Schema['getTickerNews']['functionHandler'];
type IndustryHandler = Schema['getCompaniesByIndustry']['functionHandler'];

interface SecurityRow extends RowDataPacket {
  ticker: string;
  companyName: string;
  sector: string | null;
  industry: string | null;
  exchange: string | null;
}

interface NewsRow extends RowDataPacket {
  id: number;
  ticker: string;
  headline: string;
  summary: string | null;
  publishedDate: Date;
  source: string | null;
  url: string | null;
}

// ── Dow Jones story-chaining fields ──────────────────────────────────────────
// Columns exist on every news row; they are NULL on non-DJ rows (and absent from the API result then).
const DJ_COLUMNS =
  'dj_accession_number, dj_seq, dj_take_id, dj_hot, dj_corrected, dj_temp, dj_display_time, dj_codes';

// dj_display_time is stored UTC (DATETIME, no zone); the mysql2 connection returns it as a Date in the
// Lambda's local zone (UTC), same as createdAt.
const djFields = (row: any) => ({
  djAccessionNumber: row.dj_accession_number ?? null,
  djSeq:             row.dj_seq ?? null,
  djTakeId:          row.dj_take_id ?? null,
  djHot:             row.dj_hot == null ? null : !!row.dj_hot,
  djCorrected:       row.dj_corrected == null ? null : !!row.dj_corrected,
  djTemp:            row.dj_temp == null ? null : !!row.dj_temp,
  djDisplayTime:     row.dj_display_time ? new Date(row.dj_display_time).toISOString() : null,
  djCodes:           row.dj_codes ?? null,
});

// publishNewArticle: pass the optional dj fields through unchanged (undefined -> null).
const djPassthrough = (a: any) => ({
  djAccessionNumber: a.djAccessionNumber ?? null,
  djSeq:             a.djSeq ?? null,
  djTakeId:          a.djTakeId ?? null,
  djHot:             a.djHot ?? null,
  djCorrected:       a.djCorrected ?? null,
  djTemp:            a.djTemp ?? null,
  djDisplayTime:     a.djDisplayTime ?? null,
  djCodes:           a.djCodes ?? null,
});

const secretsClient = new SecretsManagerClient({ region: 'us-east-2' });

// One pool per Lambda instance, kept across warm invocations so a request does not pay for a new TCP/TLS
// connection and MySQL login. An instance serves one request at a time; 2 connections leave room for overlap.
// Keep-alive and the idle timeout drop sockets that went stale while the instance was frozen; the pool
// replaces a broken connection on the next query.
let poolPromise: Promise<Pool> | null = null;

function getPool(): Promise<Pool> {
  if (!poolPromise) {
    poolPromise = (async () => {
      const secretName = process.env.SECRET_NAME || 'in4m/rds/credentials';
      const response = await secretsClient.send(new GetSecretValueCommand({ SecretId: secretName }));
      const secret = JSON.parse(response.SecretString || '{}');
      return mysql.createPool({
        host: secret.host,
        port: Number(secret.port) || 3306,
        user: secret.username,
        password: secret.password,
        database: secret.dbname,
        connectTimeout: 10000,
        connectionLimit: 2,
        maxIdle: 2,
        idleTimeout: 60000,
        enableKeepAlive: true,
      });
    })().catch((e) => { poolPromise = null; throw e; });
  }
  return poolPromise;
}

/**
 * publishNewArticle lock: only the IAM ARNs in ARTICLE_PUBLISHER_ARNS (set in backend.ts) may publish. Fail closed
 * (unset or empty refuses every publish); identity-pool guests and browser sessions are refused. Logs the reason
 * only, never the ARN or identity. Throws 'Unauthorized'.
 */
export function checkArticlePublisher(event: any): void {
  const r = authorizePublisher(event?.identity, parseAllowedArns(process.env.ARTICLE_PUBLISHER_ARNS));
  if (!r.ok) {
    console.warn(`[news] publishNewArticle rejected: ${r.reason}`);
    throw new Error('Unauthorized');
  }
}

export const handler = async (event: any) => {
  if (event.typeName === 'Subscription' ||
      event.fieldName === 'onNewArticle' ||
      event.fieldName === 'onTickerOfInterest') {
    return null;
  }

  // Before anything else (no secret or DB access for a refused caller).
  if (event.fieldName === 'publishNewArticle') checkArticlePublisher(event);

  // No DB work for operations that do not query (and none before a refused publish, above).
  if (event.fieldName === 'publishNewArticle') return handlePublishNewArticle(event);

  // Browser sessions (Lambda authorizer): identity comes from the verified session,
  // never from client arguments. Guest-IAM callers keep the legacy behaviour (phase 1).
  const who = sessionIdentity(event);
  if (who) {
    event.arguments = { ...(event.arguments || {}) };
    if ('email' in event.arguments || event.fieldName === 'getUserProfile' || event.fieldName === 'notifyTickerOfInterest') {
      event.arguments.email = who.email;
    }
    if (event.fieldName === 'getTickerNews' || event.fieldName === 'getMacroNews' || event.fieldName === 'getStoryTakes') {
      event.arguments.allowedSources = who.allowedSources; // [] => no rows (default deny)
    }
  }

  switch (event.fieldName) {
    case 'getCompanyProfile':        return handleGetCompanyProfile(event);
    case 'getUserProfile':           return handleGetUserProfile(event);
    case 'getCompaniesByIndustry':   return handleGetCompaniesByIndustry(event);
    case 'getSecurityMeta':          return handleGetSecurityMeta(event);
    case 'getMacroNews':             return handleGetMacroNews(event);
    case 'publishNewArticle':        return handlePublishNewArticle(event);
    case 'notifyTickerOfInterest':   return handleNotifyTickerOfInterest(event);
    case 'getTickerNews':            return handleGetTickerNews(event);
    case 'getStoryTakes':            return handleGetStoryTakes(event);
    default:
      console.error('Unknown fieldName:', event.fieldName);
      throw new Error(`Unknown operation: ${event.fieldName}`);
  }
};

export const handlePublishNewArticle = (event: any) => {
  const a = event.arguments;
  return {
    id:            a.id            ?? 0,
    ticker:        a.ticker        ?? '',
    headline:      a.headline      ?? '',
    summary:       a.summary       ?? '',
    article:       a.article       ?? '',
    publishedDate: a.publishedDate ?? new Date().toISOString(),
    source:        a.source        ?? '',
    url:           a.url           ?? '',
    importance:    a.importance    ?? '',
    category:      a.category      ?? '',
    screen:        a.screen        ?? '',
    ...djPassthrough(a),
  };
};

const handleNotifyTickerOfInterest = (event: any) => {
  const { email, ticker } = event.arguments;
  return { email: email ?? '', ticker: ticker ?? '' };
};

function normalizeDepartment(name: string | null): string {
  const lower = (name || '').toLowerCase();
  if (lower.startsWith('option')) return 'options';
  if (lower.startsWith('equit'))  return 'equity';
  return 'equity';
}

const handleGetUserProfile = async (event: any) => {
  const { email } = event.arguments;
  try {
    const db = await getPool();
    const [rows] = await db.execute<any[]>(
      `SELECT p.accessList, d.name AS departmentName
       FROM   persons p
       LEFT JOIN departments d ON p.fkDepartmentId = d.id
       WHERE  p.email = ?
       LIMIT  1`,
      [email]
    );

    if (!rows.length) {
      console.warn('[news] getUserProfile: no person record');
      return { allowedSources: [], department: 'equity' };
    }

    const accessList: { Source: string; Permission: boolean }[] =
      typeof rows[0].accessList === 'string'
        ? JSON.parse(rows[0].accessList || '[]')
        : (rows[0].accessList || []);

    const allowedSources = accessList
      .filter(item => item.Permission === true)
      .map(item => item.Source);

    const department = normalizeDepartment(rows[0].departmentName ?? null);

    return { allowedSources, department };

  } catch (error) {
    console.error('Error fetching user profile:', error);
    return { allowedSources: [], department: 'equity' };
  }
};

// Keeps 0 (a real rating count), which `|| ''` would blank out.
const text = (v: unknown): string =>
  v == null ? '' : v instanceof Date ? v.toISOString() : String(v)

/**
 * True unless the GraphQL query left `security` out of its selection set. The browser's news-only reads (watchlist
 * backfill, Volume page) omit it, so the securities lookup is skipped for them. Without selection info, look it up.
 */
export function wantsSecurity(event: any): boolean {
  const list = event?.info?.selectionSetList;
  return !Array.isArray(list) || list.some((f: unknown) => f === 'security' || (typeof f === 'string' && f.startsWith('security/')));
}

const SECURITY_SQL =
  `SELECT ticker, name, exchange, sector, industry,
          earningsDate, exDivDate, exDivAmount, shortInterest, shortRatio,
          primaryExchange, avgDailyVolume,
          cusip, isin, indexes,
          marketCap, price_currency, short_interest_date, consensus_strong_buy, consensus_buy,
          consensus_hold, consensus_sell, consensus_strong_sell, price_target_mean, price_target_low,
          price_target_high, price_target_analysts, last_rating_date, last_rating_firm, last_rating_action,
          last_rating_from, last_rating_to, last_rating_target, last_rating_prior_target,
          eps_estimate_current_q, eps_estimate_next_q, eps_estimate_full_year, eps_estimate_analysts,
          revenue_estimate_current_q, revenue_estimate_next_q, revenue_estimate_full_year,
          financial_currency, eps_estimate_currency, country
   FROM securities
   WHERE ticker = ?
   LIMIT 1`;

// News since 3:30 PM ET of the prior business session (half an hour before the UI's "Before 4PM" line).
// `limit` is accepted for compatibility and not applied: every story in the window is returned.
const handleGetTickerNews = async (event: any) => {
  const { ticker, allowedSources } = event.arguments;

  try {
    const db = await getPool();
    const cutoffStr = toSqlUtc(priorSessionCutoff());
    const sourceClause = allowedSources && allowedSources.length > 0
      ? `AND source IN (${allowedSources.map(() => '?').join(', ')})`
      : '';

    // Both reads at once (the pool has two connections).
    const [securityRows, newsRows] = await Promise.all([
      wantsSecurity(event)
        ? db.execute<any[]>(SECURITY_SQL, [ticker]).then(([rows]) => rows)
        : Promise.resolve([] as any[]),
      allowedSources && allowedSources.length === 0
        ? Promise.resolve([] as any[])
        : db.query<any[]>(
            `SELECT id, ticker, title, summary, article, articleURL, source, createdAt, importance, category,
                    ${DJ_COLUMNS}
             FROM news
             WHERE ticker = ?
               AND createdAt >= ?
               ${sourceClause}
             ORDER BY createdAt DESC`,
            [ticker, cutoffStr, ...(sourceClause ? allowedSources : [])]
          ).then(([rows]) => rows),
    ]);

    const securityRow = securityRows.length > 0 ? securityRows[0] : null;

    return {
      security: securityRow ? {
        ticker: securityRow.ticker || '',
        companyName: securityRow.name || '',
        sector: securityRow.sector || '',
        industry: securityRow.industry || '',
        exchange: securityRow.exchange || '',
        earningsDate: securityRow.earningsDate || '',
        exDivDate: securityRow.exDivDate || '',
        exDivAmount: securityRow.exDivAmount || '',
        shortInterest: securityRow.shortInterest || '',
        shortRatio: securityRow.shortRatio || '',
        primaryExchange: securityRow.primaryExchange || '',
        avgDailyVolume: securityRow.avgDailyVolume || '',
        cusip: securityRow.cusip || '',
        isin: securityRow.isin || '',
        indexes: securityRow.indexes || '',
        marketCap: text(securityRow.marketCap),
        priceCurrency: text(securityRow.price_currency),
        shortInterestDate: text(securityRow.short_interest_date),
        consensusStrongBuy: text(securityRow.consensus_strong_buy),
        consensusBuy: text(securityRow.consensus_buy),
        consensusHold: text(securityRow.consensus_hold),
        consensusSell: text(securityRow.consensus_sell),
        consensusStrongSell: text(securityRow.consensus_strong_sell),
        priceTargetMean: text(securityRow.price_target_mean),
        priceTargetLow: text(securityRow.price_target_low),
        priceTargetHigh: text(securityRow.price_target_high),
        priceTargetAnalysts: text(securityRow.price_target_analysts),
        lastRatingDate: text(securityRow.last_rating_date),
        lastRatingFirm: text(securityRow.last_rating_firm),
        lastRatingAction: text(securityRow.last_rating_action),
        lastRatingFrom: text(securityRow.last_rating_from),
        lastRatingTo: text(securityRow.last_rating_to),
        lastRatingTarget: text(securityRow.last_rating_target),
        lastRatingPriorTarget: text(securityRow.last_rating_prior_target),
        epsEstimateCurrentQ: text(securityRow.eps_estimate_current_q),
        epsEstimateNextQ: text(securityRow.eps_estimate_next_q),
        epsEstimateFullYear: text(securityRow.eps_estimate_full_year),
        epsEstimateAnalysts: text(securityRow.eps_estimate_analysts),
        revenueEstimateCurrentQ: text(securityRow.revenue_estimate_current_q),
        revenueEstimateNextQ: text(securityRow.revenue_estimate_next_q),
        revenueEstimateFullYear: text(securityRow.revenue_estimate_full_year),
        financialCurrency: text(securityRow.financial_currency),
        epsEstimateCurrency: text(securityRow.eps_estimate_currency),
        country: text(securityRow.country),
      } : null,
      newsArticles: newsRows.map((article: any) => ({
        id: article.id || 0,
        ticker: article.ticker || '',
        headline: article.title || '',
        summary: article.summary || '',
        article: article.article || '',
        publishedDate: article.createdAt ? new Date(article.createdAt).toISOString() : new Date().toISOString(),
        source: article.source || '',
        url: article.articleURL || '',
        importance: article.importance || '',
        category: article.category || '',
        ...djFields(article),
      })),
    };

  } catch (error) {
    console.error('Database error:', error);
    throw new Error(`Failed to fetch ticker news: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
};

// All takes of one story, oldest first. Read-only. No date cutoff (early takes of a long-running story
// must still show). allowedSources behaves as in getTickerNews: [] => no rows, undefined => no filter.
// A story is stored once per ticker it is about; collapse to one row per take (dj_take_id), keeping the
// lowest id so the result is stable.
const handleGetStoryTakes = async (event: any) => {
  const { accessionNumber, takeId, allowedSources } = event.arguments;
  if (!accessionNumber) return [];
  if (allowedSources && allowedSources.length === 0) return [];
  try {
    const db = await getPool();
    const sourceClause = allowedSources && allowedSources.length > 0
      ? `AND source IN (${allowedSources.map(() => '?').join(', ')})`
      : '';
    // dj_take_id is "docdate:product:seq"; keep only takes of the selected take's product.
    const [docdate, product] = typeof takeId === 'string' ? takeId.split(':') : [];
    const productClause = docdate && product && /^[A-Za-z0-9]+$/.test(docdate + product)
      ? 'AND dj_take_id LIKE ?'
      : '';
    const [rows] = await db.query<any[]>(
      `SELECT id, ticker, title, summary, article, articleURL, source, createdAt, importance, category,
              ${DJ_COLUMNS}
       FROM news
       WHERE dj_accession_number = ?
         ${productClause}
         ${sourceClause}
       ORDER BY dj_seq ASC, id ASC`,
      [
        accessionNumber,
        ...(productClause ? [`${docdate}:${product}:%`] : []),
        ...(allowedSources && allowedSources.length > 0 ? allowedSources : []),
      ]
    );

    const seen = new Set<string>();
    const takes: any[] = [];
    for (const row of rows) {
      const key = row.dj_take_id ?? `id:${row.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      takes.push({
        id: row.id || 0,
        ticker: row.ticker || '',
        headline: row.title || '',
        summary: row.summary || '',
        article: row.article || '',
        publishedDate: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
        source: row.source || '',
        url: row.articleURL || '',
        importance: row.importance || '',
        category: row.category || '',
        ...djFields(row),
      });
    }
    return takes;
  } catch (error) {
    console.error('Database error:', error);
    throw new Error(`Failed to fetch story takes: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
};

export const MAX_SECURITY_META_TICKERS = 250;

/**
 * Normalize a batch of requested tickers for getSecurityMeta: trim, uppercase, deduplicate, cap at
 * MAX_SECURITY_META_TICKERS, and expand bare / " US" spellings so lookups match whichever form is stored in
 * in4mdatabase.securities.
 */
export function expandMetaTickers(
  tickers: readonly (string | null | undefined)[] | null | undefined,
  max = MAX_SECURITY_META_TICKERS,
): { requested: string[]; lookupKeys: string[] } {
  const requested: string[] = [];
  const seenReq = new Set<string>();
  const lookupKeys: string[] = [];
  const seenLookup = new Set<string>();

  for (const raw of tickers ?? []) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim().replace(/\s+/g, ' ').toUpperCase();
    if (!clean || seenReq.has(clean)) continue;
    seenReq.add(clean);
    requested.push(clean);

    const addKey = (k: string) => {
      if (!seenLookup.has(k)) {
        seenLookup.add(k);
        lookupKeys.push(k);
      }
    };
    addKey(clean);
    if (clean.endsWith(' US')) {
      const bare = clean.slice(0, -3).trim();
      if (bare) addKey(bare);
    } else if (!clean.includes(' ')) {
      addKey(clean + ' US');
    }

    if (requested.length >= max) break;
  }

  return { requested, lookupKeys };
}

const handleGetSecurityMeta = async (event: any) => {
  const { lookupKeys } = expandMetaTickers(event.arguments?.tickers);
  if (lookupKeys.length === 0) return [];
  try {
    const db = await getPool();
    const placeholders = lookupKeys.map(() => '?').join(', ');
    const [rows] = await db.query<any[]>(
      'SELECT ticker, name, sector, marketCap FROM securities WHERE ticker IN (' + placeholders + ')',
      lookupKeys
    );

    const seen = new Set<string>();
    const out: { ticker: string; companyName: string; sector: string; marketCap: string }[] = [];
    for (const row of rows) {
      const tk = String(row.ticker || '').trim();
      if (!tk) continue;
      const key = tk.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ticker: tk,
        companyName: row.name || '',
        sector: row.sector || '',
        marketCap: text(row.marketCap),
      });
    }
    return out;
  } catch (error) {
    console.error('Database error:', error);
    throw new Error('Failed to fetch security metadata: ' + (error instanceof Error ? error.message : 'Unknown error'));
  }
};

const handleGetCompaniesByIndustry = async (event: any) => {
  const { industry } = event.arguments;

  try {
    const db = await getPool();

    // Query for companies in the same industry
    const [companyRows] = await db.execute<any[]>(
      `SELECT ticker, name as companyName
       FROM securities
       WHERE industry = ?
       ORDER BY name
       LIMIT 50`,
      [industry]
    );

    return companyRows.map((company: any) => ({
      ticker: company.ticker || '',
      companyName: company.companyName || '',
    }));

  } catch (error) {
    console.error('Database error:', error);
    throw new Error(`Failed to fetch companies by industry: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
};

const handleGetMacroNews = async (event: any) => {
  const { screen, limit = 50, allowedSources } = event.arguments;

  try {
    const db = await getPool();

    let rows: any[];
    if (allowedSources && allowedSources.length === 0) {
      rows = [];
    } else if (allowedSources && allowedSources.length > 0) {
      const placeholders = allowedSources.map(() => '?').join(', ');
      [rows] = await db.query<any[]>(
        `SELECT id, screen, headline, summary, report, source, url,
                published_at, importance, category
         FROM dj_macro_news
         WHERE screen = ?
           AND source IN (${placeholders})
         ORDER BY published_at DESC
         LIMIT ?`,
        [screen, ...allowedSources, limit]
      );
    } else {
      [rows] = await db.query<any[]>(
        `SELECT id, screen, headline, summary, report, source, url,
                published_at, importance, category
         FROM dj_macro_news
         WHERE screen = ?
         ORDER BY published_at DESC
         LIMIT ?`,
        [screen, limit]
      );
    }

    return rows.map((row: any) => ({
      id:          row.id,
      screen:      row.screen,
      headline:    row.headline    || '',
      summary:     row.summary     || '',
      report:      row.report      || '',
      source:      row.source      || 'Dow Jones',
      url:         row.url         || '',
      publishedAt: row.published_at ? new Date(row.published_at).toISOString() : new Date().toISOString(),
      importance:  row.importance  ?? 5,
      category:    row.category    || '',
    }));

  } catch (error) {
    console.error('Database error:', error);
    throw new Error(`Failed to fetch macro news: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
};

const handleGetCompanyProfile = async (event: any) => {
  const { ticker } = event.arguments;

  try {
    const db = await getPool();

    const [rows] = await db.query<any[]>(
      `SELECT display_name, description, current_expectation, sensitivity_weight, theme_type, status
       FROM company_status
       WHERE ticker = ?
         AND status IN ('ACTIVE', 'FADING')
       ORDER BY sensitivity_weight DESC`,
      [ticker]
    );

    return rows.map((row: any) => ({
      display_name:       row.display_name        || '',
      description:        row.description         || '',
      expectation:        row.current_expectation || '',
      sensitivity_weight: row.sensitivity_weight   ?? 0,
      theme_type:         row.theme_type           || '',
      status:             row.status               || '',
    }));

  } catch (error) {
    console.error('Database error:', error);
    throw new Error(`Failed to fetch company profile: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
};
