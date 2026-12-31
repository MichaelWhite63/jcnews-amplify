import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { newsQuery } from '../functions/news-query/resource';
import { valkeyQuery } from '../functions/valkey-query/resource';
import { accessExchange } from '../functions/access-exchange/resource';
import { accessAuthorizer } from '../functions/access-authorizer/resource';
import { volumeIngest } from '../functions/volume-ingest/resource';
import { usageQuery } from '../functions/usage-query/resource';
import { parseDuration } from '../functions/access-shared/config';

/**
 * Phase 1 (browser UI access): reader operations accept BOTH the legacy guest IAM mode
 * and the new Lambda-authorizer session ('custom'). The UI now only uses 'custom'.
 * Phase 2 removes allow.guest() from reader ops (see docs/access/ARCHITECTURE.md).
 */

export const schema = a.schema({
  // ── Browser access (phase 1) ───────────────────────────────────────────────
  AccessSession: a.customType({
    status:             a.string().required(),   // 'ok' | 'invalid'
    session:            a.string(),               // HS256 JWT, send as authToken (authMode 'lambda')
    sessionExpiresAt:   a.integer(),              // epoch seconds
    email:              a.string(),
    allowedSources:     a.string().array(),
    department:         a.string(),
    linkToken:          a.string(),               // set only when the link token was rotated
    linkTokenExpiresAt: a.integer(),              // epoch seconds
    rotated:            a.boolean(),
  }),

  // Pre-login: callable with guest IAM credentials; rate limited by WAF (backend.ts).
  exchangeToken: a
    .mutation()
    .arguments({ token: a.string().required() })
    .returns(a.ref('AccessSession'))
    .authorization((allow) => [allow.guest()])
    .handler(a.handler.function(accessExchange)),

  TickerInterest: a.customType({
    email:  a.string(),
    ticker: a.string(),
  }),

  notifyTickerOfInterest: a
    .mutation()
    .arguments({
      email:  a.string().required(),
      ticker: a.string().required(),
    })
    .returns(a.ref('TickerInterest'))
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  onTickerOfInterest: a
    .subscription()
    .for(a.ref('notifyTickerOfInterest'))
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  NewsArticle: a.customType({
    id: a.integer(),
    ticker: a.string(),
    headline: a.string(),
    summary: a.string(),
    article: a.string(),
    publishedDate: a.datetime(),
    source: a.string(),
    url: a.string(),
    importance: a.string(),
    category: a.string(),
    screen: a.string(),
    // Dow Jones story chaining (null/absent on non-DJ rows)
    djAccessionNumber: a.string(),
    djSeq:             a.integer(),
    djTakeId:          a.string(),
    djHot:             a.boolean(),
    djCorrected:       a.boolean(),
    djTemp:            a.boolean(),
    djDisplayTime:     a.datetime(),
    djCodes:           a.string(),
  }),

  Security: a.customType({
    ticker: a.string(),
    companyName: a.string(),
    sector: a.string(),
    industry: a.string(),
    exchange: a.string(),
    earningsDate: a.string(),
    exDivDate: a.string(),
    exDivAmount: a.string(),
    shortInterest: a.string(),
    shortRatio: a.string(),
    primaryExchange: a.string(),
    avgDailyVolume: a.string(),
    cusip: a.string(),
    isin: a.string(),
    indexes: a.string(),
    // Analyst / market rows on the security card (blank when unknown)
    marketCap: a.string(),
    priceCurrency: a.string(),
    shortInterestDate: a.string(),
    consensusStrongBuy: a.string(),
    consensusBuy: a.string(),
    consensusHold: a.string(),
    consensusSell: a.string(),
    consensusStrongSell: a.string(),
    priceTargetMean: a.string(),
    priceTargetLow: a.string(),
    priceTargetHigh: a.string(),
    priceTargetAnalysts: a.string(),
    lastRatingDate: a.string(),
    lastRatingFirm: a.string(),
    lastRatingAction: a.string(),
    lastRatingFrom: a.string(),
    lastRatingTo: a.string(),
    lastRatingTarget: a.string(),
    lastRatingPriorTarget: a.string(),
    epsEstimateCurrentQ: a.string(),
    epsEstimateNextQ: a.string(),
    epsEstimateFullYear: a.string(),
    epsEstimateAnalysts: a.string(),
    revenueEstimateCurrentQ: a.string(),
    revenueEstimateNextQ: a.string(),
    revenueEstimateFullYear: a.string(),
    financialCurrency: a.string(),
    epsEstimateCurrency: a.string(),
    country: a.string(),
  }),

  TickerNewsData: a.customType({
    security: a.ref('Security'),
    newsArticles: a.ref('NewsArticle').array(),
  }),

  RelatedCompany: a.customType({
    ticker: a.string(),
    companyName: a.string(),
  }),

  MacroNewsArticle: a.customType({
    id: a.integer(),
    screen: a.string(),
    headline: a.string(),
    summary: a.string(),
    report: a.string(),
    source: a.string(),
    url: a.string(),
    publishedAt: a.datetime(),
    importance: a.integer(),
    category: a.string(),
  }),

  CompanyTheme: a.customType({
    display_name: a.string(),
    description: a.string(),
    expectation: a.string(),
    sensitivity_weight: a.float(),
    theme_type: a.string(),
    status: a.string(),
  }),


  UserProfile: a.customType({
    allowedSources: a.string().array(),
    department:     a.string(),
  }),

  getUserProfile: a
    .query()
    .arguments({ email: a.string().required() })
    .returns(a.ref('UserProfile'))
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  getTickerNews: a
    .query()
    .arguments({
      ticker:         a.string().required(),
      limit:          a.integer(),
      allowedSources: a.string().array(),
    })
    .returns(a.ref('TickerNewsData'))
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(
      a.handler.function(newsQuery)
    ),

  // All takes of one Dow Jones story (one row per take, deduped across tickers), oldest first.
  getStoryTakes: a
    .query()
    .arguments({
      accessionNumber: a.string().required(),
      // Any take id of the story ("docdate:product:seq"). Accession numbers are only unique within a
      // Dow Jones product (an SN and a DN story can share one), so the chain is limited to its product.
      takeId:          a.string(),
      allowedSources:  a.string().array(),
    })
    .returns(a.ref('NewsArticle').array())
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  getCompaniesByIndustry: a
    .query()
    .arguments({
      industry: a.string().required(),
    })
    .returns(a.ref('RelatedCompany').array())
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(
      a.handler.function(newsQuery)
    ),

  SecurityMeta: a.customType({
    ticker:      a.string(),
    companyName: a.string(),
    sector:      a.string(),
    marketCap:   a.string(),
  }),

  getSecurityMeta: a
    .query()
    .arguments({
      tickers: a.string().array().required(),
    })
    .returns(a.ref('SecurityMeta').array())
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(
      a.handler.function(newsQuery)
    ),

  getMacroNews: a
    .query()
    .arguments({
      screen:         a.string().required(),
      limit:          a.integer(),
      allowedSources: a.string().array(),
    })
    .returns(a.ref('MacroNewsArticle').array())
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  getCompanyProfile: a
    .query()
    .arguments({ ticker: a.string().required() })
    .returns(a.ref('CompanyTheme').array())
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  publishNewArticle: a
    .mutation()
    .arguments({
      id:            a.integer(),
      ticker:        a.string().required(),
      headline:      a.string(),
      summary:       a.string(),
      article:       a.string(),
      source:        a.string(),
      url:           a.string(),
      importance:    a.string(),
      category:      a.string(),
      publishedDate: a.datetime(),
      screen:        a.string(),
      djAccessionNumber: a.string(),
      djSeq:             a.integer(),
      djTakeId:          a.string(),
      djHot:             a.boolean(),
      djCorrected:       a.boolean(),
      djTemp:            a.boolean(),
      djDisplayTime:     a.datetime(),
      djCodes:           a.string(),
    })
    .returns(a.ref('NewsArticle'))
    .authorization((allow) => [allow.guest()])
    .handler(a.handler.function(newsQuery)),

  onNewArticle: a
    .subscription()
    .for(a.ref('publishNewArticle'))
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(newsQuery)),

  getTickersOfInterest: a
    .query()
    .arguments({ email: a.string().required() })
    .returns(a.string().array())
    .authorization((allow) => [allow.guest(), allow.custom()])
    .handler(a.handler.function(valkeyQuery)),

  // ── Volume page (docs/volume/VOLUME_PAGE_DESIGN.md section 4) ─────────────
  // One VolumeAlert type for both alert kinds. Empty values are null, never "". Volumes are Float
  // (AppSync Int is 32-bit). Times are AWSDateTime in UTC. The UI is behind VITE_VOLUME_PAGE (default off).
  VolumeAlert: a.customType({
    alertId:          a.string().required(),
    alertKind:        a.string().required(),   // 'spike5m' | 'cumVolume'
    eventType:        a.string().required(),   // 'cross' | 'update' | 'clear' | 'tick' (spike5m: 'cross')
    ticker:           a.string().required(),   // "XXX US"
    onWatchlist:      a.boolean(),             // informational only; the UI applies the viewer's own watchlist
    detectedAt:       a.datetime().required(),
    minuteEt:         a.integer(),             // minutes since 00:00 ET
    // cumVolume
    cumVol:           a.float(),
    baseCumVol:       a.float(),
    cumRatio:         a.float(),
    price:            a.float(),
    pctChange:        a.float(),
    firstCrossedAt12: a.datetime(),
    firstCrossedAt2:  a.datetime(),
    firstCrossedAt5:  a.datetime(),
    // news (both kinds)
    newsPrior120m:    a.boolean(),
    newsHeadline:     a.string(),
    newsAt:           a.datetime(),
    // spike5m
    volMult:          a.float(),
    moveMult:         a.float(),
    ret5ExcessPct:    a.float(),
    ret5RawPct:       a.float(),
    vol5:             a.float(),
    baseVol5:         a.float(),
    strict10:         a.boolean(),
    optFlag:          a.boolean(),
    optDtdRatio:      a.float(),
    optContractsDtd:  a.float(),
    // pre-market price ticks (NPT-16, DETECTOR_PUBLISHER_INTERFACE.md section 6); null on older rows
    prevClose:          a.float(),
    session:            a.string(),        // 'pre' | 'rth' (per alert; not VolumeStatus.session)
    priceSource:        a.string(),        // 'lastTrade' | 'min'
    priceAt:            a.datetime(),
    preMarketVol:       a.float(),
    preMarketChangePct: a.float(),
  }),

  VolumeStatus: a.customType({
    sessionDate:    a.date().required(),
    asOf:           a.datetime().required(),
    session:        a.string().required(),     // 'pre' | 'open' | 'closed'
    universeCount:  a.integer(),
    medianRatio:    a.float(),
    countAtOrAbove: a.json(),                  // { "1.2": n, "1.5": n, "2.0": n } (keys are not GraphQL names)
    baselineDays:   a.integer(),
    baselineMethod: a.string(),
    thresholdFloor: a.float(),
  }),

  VolumeBatch: a.customType({
    status: a.ref('VolumeStatus'),
    alerts: a.ref('VolumeAlert').array(),
  }),

  VolumeCurvePoint: a.customType({
    m:    a.integer(),                         // minutes since 00:00 ET, 5-minute points
    cum:  a.float(),
    base: a.float(),
  }),

  VolumeCurve: a.customType({
    ticker: a.string(),
    points: a.ref('VolumeCurvePoint').array(),
  }),

  VolumeSnapshot: a.customType({
    sessionDate: a.date(),
    status:      a.ref('VolumeStatus'),
    latest:      a.ref('VolumeAlert').array(),  // latest cumVolume alert per ticker
    curves:      a.ref('VolumeCurve').array(),
    spikes:      a.ref('VolumeAlert').array(),  // today's spike5m alerts, newest first
  }),

  // Detector -> AppSync, one batch per 15 s poll. IAM only (like publishNewArticle); never callable by browsers.
  publishVolumeBatch: a
    .mutation()
    .arguments({
      status: a.ref('VolumeStatus').required(),
      alerts: a.ref('VolumeAlert').array(),
    })
    .returns(a.ref('VolumeBatch'))
    .authorization((allow) => [allow.guest()])
    .handler(a.handler.function(volumeIngest)),

  // Reads: session auth only (Lambda authorizer), no guest IAM, no per-user allow-list (section 4.2).
  onVolumeBatch: a
    .subscription()
    .for(a.ref('publishVolumeBatch'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(volumeIngest)),

  getVolumeSnapshot: a
    .query()
    .arguments({
      scope:       a.string(),                 // 'watchlist' = only `tickers`; otherwise plus the top market names
      tickers:     a.string().array(),
      sessionDate: a.date(),
    })
    .returns(a.ref('VolumeSnapshot'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(volumeIngest)),

  // ── Block trades on the Watchlist Timeline (functions/volume-ingest/blockTrades.ts) ──
  // Source-agnostic: `source` is for diagnostics only. `size` is shares (Float: AppSync Int is 32-bit).
  BlockTrade: a.customType({
    tradeId:    a.string().required(),         // "<sessionDate>:<ticker>:<exchange>:<sequence>", the dedupe key
    ticker:     a.string().required(),         // "XXX US"
    timestamp:  a.datetime().required(),       // SIP time of the print (UTC)
    size:       a.float().required(),
    price:      a.float().required(),
    notional:   a.float(),                     // information only
    exchange:   a.integer(),
    isDarkPool: a.boolean(),                   // reported through a FINRA TRF
    conditions: a.integer().array(),
    pctAdv:     a.float(),                     // % of the 20-day average daily volume
    source:     a.string(),
    session:    a.string(),                    // 'pre' | 'rth' | 'post'
    side:       a.string(),                    // 'buy' | 'sell' | 'unknown'
    sideMethod: a.string(),                    // 'nbbo' | 'tick' | 'unknown'
    correction: a.string(),                    // 'cancel' | 'correct'
    kind:       a.string(),                    // 'block' | 'split' (absent = block)
    windowStart: a.datetime(),                 // split cluster: first candidate print
    windowEnd:  a.datetime(),                  // split cluster: last candidate print
    printCount: a.integer(),                   // split cluster: candidate print count
    commonSize: a.float(),                     // split cluster: most common print size
    commonPct:  a.float(),                     // split cluster: % of prints at commonSize
  }),

  BlockTradeBatch: a.customType({
    sessionDate: a.date(),
    blocks:      a.ref('BlockTrade').array(),
  }),

  // Producer -> AppSync. IAM only, and the handler checks the caller's ARN (like publishVolumeBatch).
  publishBlockTrades: a
    .mutation()
    .arguments({
      sessionDate: a.date().required(),
      blocks:      a.ref('BlockTrade').array(),
    })
    .returns(a.ref('BlockTradeBatch'))
    .authorization((allow) => [allow.guest()])
    .handler(a.handler.function(volumeIngest)),

  onBlockTrades: a
    .subscription()
    .for(a.ref('publishBlockTrades'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(volumeIngest)),

  getBlockTrades: a
    .query()
    .arguments({
      sessionDate: a.date(),
      tickers:     a.string().array(),
    })
    .returns(a.ref('BlockTradeBatch'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(volumeIngest)),

  // ── Signal trial (functions/volume-ingest/signalTrial.ts): one JSON document per session, not shown to traders ──
  SignalTrialAck: a.customType({
    sessionDate: a.date(),
    stored:      a.boolean(),
  }),

  SignalTrialResult: a.customType({
    allowed:     a.boolean().required(),       // false: this person is not in SIGNAL_TRIAL_VIEWERS; the UI shows nothing
    sessionDate: a.date(),
    doc:         a.json(),
  }),

  // Mac -> AppSync. IAM only, and the handler checks the caller's ARN (like publishVolumeBatch).
  publishSignalTrial: a
    .mutation()
    .arguments({ sessionDate: a.date().required(), doc: a.json().required() })
    .returns(a.ref('SignalTrialAck'))
    .authorization((allow) => [allow.guest()])
    .handler(a.handler.function(volumeIngest)),

  getSignalTrial: a
    .query()
    .arguments({ sessionDate: a.date() })
    .returns(a.ref('SignalTrialResult'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(volumeIngest)),

  // ── Usage tracking (docs/usage/USAGE_DASHBOARD.md). Session identity only; admin allowlist on the dashboard. ──
  UsageAck: a.customType({
    ok: a.boolean().required(),
  }),

  UsageAccess: a.customType({
    admin: a.boolean().required(),
  }),

  UsageScreenStat: a.customType({
    screen:    a.string().required(),
    opens:     a.integer().required(),
    visibleMs: a.float().required(),
    lastAt:    a.float(),
  }),

  UsageUser: a.customType({
    personId:  a.integer().required(),
    email:     a.string().required(),
    lastAt:    a.float().required(),
    opens:     a.integer().required(),
    visibleMs: a.float().required(),
    screens:   a.ref('UsageScreenStat').array(),
  }),

  UsageScreenTotal: a.customType({
    screen:    a.string().required(),
    opens:     a.integer().required(),
    visibleMs: a.float().required(),
    users:     a.integer().required(),
  }),

  UsageDashboard: a.customType({
    from:        a.string().required(),
    to:          a.string().required(),
    generatedAt: a.float().required(),
    users:       a.ref('UsageUser').array(),
    screens:     a.ref('UsageScreenTotal').array(),
  }),

  recordUsageEvent: a
    .mutation()
    .arguments({
      eventId:   a.string().required(),
      screen:    a.string().required(),
      kind:      a.string().required(),
      visibleMs: a.float(),
    })
    .returns(a.ref('UsageAck'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(usageQuery)),

  getUsageAccess: a
    .query()
    .returns(a.ref('UsageAccess'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(usageQuery)),

  getUsageDashboard: a
    .query()
    .arguments({
      from: a.string(),
      to:   a.string(),
    })
    .returns(a.ref('UsageDashboard'))
    .authorization((allow) => [allow.custom()])
    .handler(a.handler.function(usageQuery)),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'iam',
    lambdaAuthorizationMode: {
      function: accessAuthorizer,
      timeToLiveInSeconds: parseDuration(process.env.ACCESS_AUTHORIZER_CACHE_TTL, 300),
    },
  },
});
