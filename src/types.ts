export type MembershipPlan = 'NONE' | 'WEEKLY' | 'MONTHLY';
export type MembershipStatus = 'NONE' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';
export type SignalDirection = 'CALL' | 'PUT';
export type SignalMode = 'AUTO' | 'MANUAL' | 'FUTURE';
export type SignalCategory = 'STANDARD' | 'SURE_SHOT';
export type SignalStatus =
  | 'PENDING_VERIFICATION'
  | 'ACCURATE'
  | 'UNSUCCESSFUL'
  | 'DRAW'
  | 'MTG_1_ACCURATE';

export interface UserProfile {
  telegram_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  photo_url: string | null;
  created_at: number;
  last_seen_at: number;
  membership_plan: MembershipPlan;
  membership_status: MembershipStatus;
  membership_expires_at: number | null;
  suspended_reason: string | null;
  preferred_lang?: string | null;
  preferred_tf?: number | null;
  preferred_market_filter?: string | null;
  preferred_mtg?: number | null;
  gemini_enabled?: number | null;
  isAdmin?: boolean;
}

export interface DailySignalQuota {
  isPaid: boolean;
  isSuspended: boolean;
  liveUsedToday: number;
  liveLimit: number | null;
  liveRemaining: number | null;
  futureUsedToday: number;
  futureLimit: number | null;
  futureRemaining: number | null;
  resetsAtUtc: number;
}

export interface UserStats {
  totalSignals: number;
  verifiedAccurate: number;
  verifiedUnsuccessful: number;
  drawSignals: number;
  pendingSignals: number;
  accuracyPct: number | null;
  directAccuracyPct: number | null;
  mtg1Total: number;
  mtg1Accurate: number;
  mtg1Unsuccessful: number;
  mtg1AccuracyPct: number | null;
  sureShotTotal: number;
  sureShotAccurate: number;
  sureShotDirectAccurate: number;
  sureShotUnsuccessful: number;
  sureShotDraw: number;
  sureShotAccuracyPct: number | null;
  aiScansCount: number;
}

export interface PaymentRecord {
  id: number;
  telegram_id: string;
  username?: string | null;
  first_name?: string | null;
  plan: 'WEEKLY' | 'MONTHLY';
  amount_usd: number;
  duration_days: number;
  provider: string;
  reference_code: string | null;
  notes: string | null;
  status: 'PENDING_VERIFICATION' | 'ACTIVATED' | 'EXTENDED' | 'REJECTED';
  created_at: number;
  processed_at: number | null;
  processed_by: string | null;
}

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface MarketInfo {
  symbol: string;
  name: string;
  payout: number;
  category: string;
  marketType: 'OTC' | 'REAL';
}

export interface MarketDiagnostics {
  symbol: string;
  name: string;
  marketType: 'OTC' | 'REAL';
  payout: number;
  price: number;
  precision: number;
  timeframeSec: number;
  timeframeLabel: string;
  direction: SignalDirection | 'NEUTRAL';
  score: number;
  directionalMargin: number;
  category: SignalCategory;
  qualified: boolean;
  rejectionReasons: string[];
  freshness: {
    fresh: boolean;
    lagSeconds: number;
    latestCandleTime: number;
  };
  completeness: {
    candleCount: number;
    completenessPct: number;
    valid: boolean;
  };
  breakdown: {
    trendScore: number;
    patternScore: number;
    momentumScore: number;
    supportResistanceScore: number;
    volatilityScore: number;
    payoutPenalty: number;
    qualityPenalty: number;
  };
  indicators: {
    trendBias: 'BULLISH' | 'BEARISH' | 'RANGING';
    ema9: number;
    ema21: number;
    ema50: number;
    rsi14: number;
    stochK: number;
    stochD: number;
    atr14: number;
    atrRatio: number;
    bbWidthPct: number;
    patternDetected: string;
    supportLevel: number | null;
    resistanceLevel: number | null;
    srContext: string;
    roc5Pct: number;
    adx14?: number;
    plusDi?: number;
    minusDi?: number;
    macdLine?: number;
    macdSignal?: number;
    macdHist?: number;
    rsiDivergence?: 'BULLISH' | 'BEARISH' | 'NONE';
    bbUpper?: number;
    bbLower?: number;
    bbPercentB?: number;
    bbSqueeze?: boolean;
    marketStructure?: string;
    fibGoldenZone?: boolean;
    fibRetracePct?: number;
    volumeBias?: string;
    volumeRatio?: number;
    mtfTrend?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    psychologyState?: string;
    fundamentalBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    fundamentalNote?: string;
    volatilityRegime?: string;
    totalStrategies?: number;
    agreedStrategies?: number;
    opposingStrategies?: number;
    consensusPct?: number;
    choppinessIndex?: number;
    kaufmanEr?: number;
    hurstExponent?: number;
    selfAuditWinRate?: number | null;
    otcTrapRisk?: 'LOW' | 'MEDIUM' | 'HIGH';
    mtfConfirmed?: boolean;
    geminiVerified?: boolean;
    geminiModel?: string;
    geminiVerdict?: 'CALL' | 'PUT' | 'NEUTRAL';
    geminiNote?: string;
  };
  strategyMatrix?: Array<{
    id: string;
    name: string;
    signal: 'CALL' | 'PUT' | 'NEUTRAL' | 'CAUTION';
    strength: number;
    summary: string;
  }>;
  supportingEvidence: string[];
}

export interface SignalRecord {
  id: string;
  telegram_id: string;
  mode: SignalMode;
  market_symbol: string;
  market_name: string;
  market_type: 'OTC' | 'REAL';
  direction: SignalDirection;
  timeframe_sec: number;
  timeframe_label: string;
  reference_price: number;
  precision: number;
  payout: number;
  score: number;
  category: SignalCategory;
  indicators_json: string;
  screenshot_svg: string;
  entry_candle_time: number;
  expiry_candle_time: number;
  status: SignalStatus;
  settlement_price: number | null;
  mtg_1_used: number;
  mtg_1_price: number | null;
  verified_at: number | null;
  created_at: number;
}

export interface ScanResponse {
  ok: boolean;
  status: 'SIGNAL_FOUND' | 'NO_VALID_SIGNAL';
  scannedCount?: number;
  qualifiedCount?: number;
  higherTimeframeLabel?: string;
  entryCandleTime?: number;
  serverTimeSec?: number;
  selectedSignal: MarketDiagnostics | null;
  screenshotSvg: string | null;
  candles?: CandlePoint[];
  ema9Series?: number[];
  ema21Series?: number[];
  signalRecord?: SignalRecord | null;
  quota?: DailySignalQuota;
  candidates?: MarketDiagnostics[];
  reason?: string;
}

export interface LiveCandlesResponse {
  ok: true;
  market: MarketInfo;
  timeframeSec: number;
  timeframeLabel: string;
  precision: number;
  price: number;
  remainingSec: number;
  serverTimeSec?: number;
  candleEndSec?: number;
  fresh: boolean;
  lagSeconds: number;
  candles: CandlePoint[];
  ema9Series: number[];
  ema21Series: number[];
  supportLevel: number | null;
  resistanceLevel: number | null;
}

export interface EconomicNewsItem {
  id: string;
  title: string;
  currency: string;
  countryCode: string;
  flag: string;
  impact: 'High' | 'Medium' | 'Low';
  timestampMs: number;
  timeLabel: string;
  dateKey: string;
  dateHeading: string;
  previous: string;
  forecast: string;
  actual: string;
  outlook: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  outlookNote: string;
}

export interface EconomicCalendarResponse {
  ok: true;
  updatedAt: number;
  source: string;
  nextHighImpact: EconomicNewsItem | null;
  events: EconomicNewsItem[];
  unavailableReason?: string;
}

export interface LocalChartPixelMetrics {
  looksLikeChart: boolean;
  width: number;
  height: number;
  bullPixelRatio: number;
  bearPixelRatio: number;
  recentBullRatio: number;
  recentBearRatio: number;
  slopeDirection: 'UP' | 'DOWN' | 'FLAT';
  slopeStrength: number;
  upperWickDensity: number;
  lowerWickDensity: number;
  volatilitySpread: number;
  dominantTheme: 'DARK' | 'LIGHT';
}

export interface AiChartScanResult {
  direction: 'CALL' | 'PUT' | 'NEUTRAL';
  confidence: number;
  detectedPair: string;
  detectedTimeframe: string;
  trend: string;
  pattern: string;
  supportResistance: string;
  entryAdvice: string;
  summary: string;
  engineUsed: 'GEMINI_AI' | 'LOCAL_QUANT_ENGINE';
  modelUsed?: string;
  geminiStatus: 'ACTIVE' | 'QUOTA_EXCEEDED' | 'NOT_CONFIGURED' | 'LOCAL_SELECTED' | 'FALLBACK_ERROR';
  fallbackNotice?: string;
  strategyHighlights?: string[];
}

export interface GeminiDiagnosticSnapshot {
  configured: boolean;
  globalEnabled?: boolean;
  poolSize?: number;
  activePoolCount?: number;
  keyStatus: 'CONFIGURED' | 'MISSING' | 'PLACEHOLDER_OR_INVALID';
  primaryModel: string;
  fallbackModel: string;
  lastCheckOk: boolean | null;
  lastModelUsed: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastCheckedAt: number | null;
}

export interface FutureBatchEntry {
  symbol: string;
  name: string;
  displayPair: string;
  direction: 'CALL' | 'PUT';
  entryTimeSec: number;
  entryTimeBd: string;
  inMinutes: number;
  score: number;
  payout: number;
  timeframeLabel: string;
}

export interface FutureBatchResponse {
  ok: true;
  status: 'SIGNAL_FOUND' | 'NO_VALID_SIGNAL';
  scannedCount?: number;
  timeframeLabel?: string;
  generatedAt?: number;
  serverTimeSec?: number;
  gapMode?: 'TIGHT' | 'BALANCED' | 'WIDE';
  activeList: FutureBatchEntry[];
  quota?: DailySignalQuota;
  reason?: string;
}

export interface CheckedListRow {
  pair: string;
  time: string;
  direction: 'CALL' | 'PUT';
  outcome: 'WIN' | 'MTG_WIN' | 'LOSS' | 'DRAW' | 'PENDING' | 'NOT_FOUND' | 'OUT_OF_RANGE';
  entryPrice?: string;
  closePrice?: string;
  note: string;
}

export interface CheckListResponse {
  ok: true;
  summary: {
    totalParsed: number;
    wins: number;
    mtgWins: number;
    losses: number;
    draws: number;
    winRatePct: number | null;
  };
  results: CheckedListRow[];
}

export interface PublicConfig {
  brand: string;
  developer: string;
  nxeConfigured: boolean;
  geminiConfigured?: boolean;
  gemini?: GeminiDiagnosticSnapshot;
  freeLimits?: {
    LIVE: number;
    FUTURE: number;
  };
  plans: {
    WEEKLY: { id: 'WEEKLY'; name: string; priceUsd: number; durationDays: number };
    MONTHLY: { id: 'MONTHLY'; name: string; priceUsd: number; durationDays: number };
  };
  scannerConfig: {
    minScore: number;
    sureShotMinScore: number;
    minPayout: number;
    minCandles: number;
    allowMtg1: boolean;
    otcStrictMode?: boolean;
    lossCooldownMin?: number;
    paymentGatewayMode: string;
  };
}

export interface ScannerConfigFull {
  id: number;
  min_score: number;
  sure_shot_min_score: number;
  min_payout: number;
  min_candles: number;
  max_staleness_multiplier: number;
  allow_mtg1: number;
  otc_strict_mode: number;
  loss_cooldown_min: number;
  gemini_enabled?: number;
  payment_gateway_mode: string;
  updated_at: number;
}

export interface AdminUserItem extends UserProfile {
  stats: UserStats;
}

export interface SignalChannelItem {
  chat_id: string;
  username: string | null;
  title: string;
  chat_type: string;
  added_by_tg_id: string | null;
  is_admin: number;
  enabled: number;
  tf_sec: number;
  market_filter: 'ALL' | 'OTC' | 'REAL';
  interval_min: number;
  allow_mtg: number;
  post_results: number;
  last_signal_at: number | null;
  last_symbol: string | null;
  signals_sent: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface BotEmojiSlotMeta {
  slot: string;
  label: string;
  usedIn?: string;
  defaultFallback: string;
  matchFallbacks?: string[];
}

export type BotMessageCategory = 'BRAND' | 'BUTTONS' | 'SIGNALS' | 'RESULTS' | 'TOOLS' | 'PLANS';

export interface BotMessageTemplateItem {
  key: string;
  category: BotMessageCategory;
  label: string;
  description: string;
  placeholders: string[];
  defaultEn: string;
  defaultBn: string;
  text_en: string;
  text_bn: string;
  isCustomized: boolean;
  updated_at: number | null;
}

