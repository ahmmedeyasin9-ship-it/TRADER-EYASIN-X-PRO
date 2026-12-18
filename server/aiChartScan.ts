import { GoogleGenAI } from '@google/genai';
import { analyzeMarketCandles, type MarketAnalysisDiagnostics } from './analyzer.ts';
import { getScannerConfig } from './db.ts';
import { fetchCandles, fetchMarkets, isNxeConfigured } from './nxeClient.ts';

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
  primaryModel: 'gemini-3.5-flash-lite';
  fallbackModel: 'gemini-4-hydrogen';
  lastCheckOk: boolean | null;
  lastModelUsed: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastCheckedAt: number | null;
}

const PLACEHOLDER_KEYS = new Set([
  'MY_GEMINI_API_KEY',
  'YOUR_GEMINI_API_KEY',
  'GEMINI_API_KEY',
  'REPLACE_ME',
  'NONE',
  'NULL',
  'UNDEFINED',
]);

function isValidKeyCandidate(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  if (
    PLACEHOLDER_KEYS.has(upper) ||
    trimmed.startsWith('<') ||
    trimmed.includes('YOUR_') ||
    trimmed.includes('MY_GEMINI') ||
    trimmed.length < 15
  ) {
    return false;
  }
  return true;
}

const keyCooldownUntilMs = new Map<string, number>();

function inspectGeminiKeyPool(): {
  keys: string[];
  hasAnyRawValue: boolean;
  keyStatus: GeminiDiagnosticSnapshot['keyStatus'];
} {
  const candidates: string[] = [];
  let hasAnyRawValue = false;

  const pushRaw = (val: string | undefined) => {
    if (!val) return;
    const parts = val
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      hasAnyRawValue = true;
      if (isValidKeyCandidate(part) && !candidates.includes(part)) {
        candidates.push(part);
      }
    }
  };

  pushRaw(process.env.GEMINI_API_KEY);
  pushRaw(process.env.GEMINI_API_KEYS);
  for (let i = 1; i <= 10; i++) {
    pushRaw(process.env[`GEMINI_API_KEY_${i}`]);
  }

  if (candidates.length === 0) {
    return {
      keys: [],
      hasAnyRawValue,
      keyStatus: hasAnyRawValue ? 'PLACEHOLDER_OR_INVALID' : 'MISSING',
    };
  }
  return {
    keys: candidates,
    hasAnyRawValue,
    keyStatus: 'CONFIGURED',
  };
}

function getOrderedFailoverKeys(): {
  orderedKeys: string[];
  totalKeys: number;
  healthyCount: number;
  keyStatus: GeminiDiagnosticSnapshot['keyStatus'];
} {
  const { keys, keyStatus } = inspectGeminiKeyPool();
  const now = Date.now();
  const healthy = keys.filter((k) => now >= (keyCooldownUntilMs.get(k) || 0));
  const cooled = keys.filter((k) => now < (keyCooldownUntilMs.get(k) || 0));
  return {
    orderedKeys: [...healthy, ...cooled],
    totalKeys: keys.length,
    healthyCount: healthy.length,
    keyStatus,
  };
}

export function isGeminiConfigured(): boolean {
  return inspectGeminiKeyPool().keyStatus === 'CONFIGURED';
}

const lastGeminiDiagnostic: {
  lastCheckOk: boolean | null;
  lastModelUsed: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastCheckedAt: number | null;
} = {
  lastCheckOk: null,
  lastModelUsed: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  lastCheckedAt: null,
};

export function getGeminiDiagnostics(): GeminiDiagnosticSnapshot {
  const { totalKeys, healthyCount, keyStatus } = getOrderedFailoverKeys();
  const globalEnabled = getScannerConfig().gemini_enabled === 1;
  return {
    configured: keyStatus === 'CONFIGURED',
    globalEnabled,
    poolSize: totalKeys,
    activePoolCount: healthyCount,
    keyStatus,
    primaryModel: 'gemini-3.5-flash-lite',
    fallbackModel: 'gemini-4-hydrogen',
    ...lastGeminiDiagnostic,
  };
}

function sanitizeErrorMessage(err: unknown): { code: string; message: string } {
  const rawStatus =
    typeof err === 'object' && err !== null && 'status' in err
      ? String((err as { status?: unknown }).status ?? '')
      : '';
  const rawMsg = err instanceof Error ? err.message : String(err || 'Unknown Gemini error');
  const redacted = rawMsg
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);

  const lower = redacted.toLowerCase();
  let code = rawStatus || 'ERROR';
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
    code = '429_QUOTA';
  } else if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('401') || lower.includes('403') || lower.includes('unauthenticated')) {
    code = rawStatus === '403' ? '403_FORBIDDEN' : '401_INVALID_KEY';
  } else if (lower.includes('timeout') || lower.includes('aborted') || lower.includes('etimedout')) {
    code = 'TIMEOUT';
  } else if (lower.includes('400') || lower.includes('invalid_argument')) {
    code = '400_BAD_REQUEST';
  } else if (lower.includes('404') || lower.includes('not_found')) {
    code = '404_MODEL_NOT_FOUND';
  } else if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand') || lower.includes('overloaded')) {
    code = '503_UNAVAILABLE';
  }

  return { code, message: redacted || 'Unknown Gemini API error' };
}

function classifyGeminiFailure(err: unknown): {
  status: AiChartScanResult['geminiStatus'];
  notice: string;
} {
  const { code, message } = sanitizeErrorMessage(err);

  if (code === '429_QUOTA') {
    return {
      status: 'QUOTA_EXCEEDED',
      notice: `Gemini API rate/quota limit reached (429) — switched to Built-in Local Quant Engine. (${message})`,
    };
  }
  if (code === '401_INVALID_KEY' || code === '403_FORBIDDEN') {
    return {
      status: 'FALLBACK_ERROR',
      notice: `Gemini API key invalid or unauthorized (${code}) — check GEMINI_API_KEY in Settings > Secrets or Render Environment. (${message})`,
    };
  }
  if (code === 'TIMEOUT') {
    return {
      status: 'FALLBACK_ERROR',
      notice: 'Gemini Vision timed out waiting for response — switched to Built-in Local Quant Engine.',
    };
  }
  if (code === '400_BAD_REQUEST') {
    return {
      status: 'FALLBACK_ERROR',
      notice: `Gemini Vision rejected image/request (${message}) — switched to Built-in Local Quant Engine.`,
    };
  }
  return {
    status: 'FALLBACK_ERROR',
    notice: `Gemini Vision error (${code}: ${message}) — switched to Built-in Local Quant Engine.`,
  };
}

function isQuotaError(err: unknown): boolean {
  const { code } = sanitizeErrorMessage(err);
  return code === '429_QUOTA';
}

function isTransientError(err: unknown): boolean {
  const { code } = sanitizeErrorMessage(err);
  return code === '503_UNAVAILABLE' || code === 'TIMEOUT' || code === 'ERROR';
}

async function runLocalChartAnalysis(params: {
  base64Data: string;
  optionalSymbol?: string;
  optionalTfSec?: number;
  localMetrics?: LocalChartPixelMetrics;
  geminiStatus: AiChartScanResult['geminiStatus'];
  fallbackNotice?: string;
}): Promise<AiChartScanResult> {
  const { optionalSymbol, optionalTfSec, localMetrics, geminiStatus, fallbackNotice } = params;

  const cleanBase64 = params.base64Data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (!cleanBase64 || cleanBase64.length < 100) {
    throw new Error('Uploaded image appears empty or invalid.');
  }

  if (localMetrics && !localMetrics.looksLikeChart && !optionalSymbol) {
    return {
      direction: 'NEUTRAL',
      confidence: 0,
      detectedPair: 'Non-Chart Image',
      detectedTimeframe: 'N/A',
      trend: 'No candlestick grid detected',
      pattern: 'Unrecognized image',
      supportResistance: 'None detected',
      entryAdvice: 'Upload a clear candlestick trading chart screenshot (or select the pair above).',
      summary: 'Built-in Local Engine could not detect green/red candlestick bars in this image.',
      engineUsed: 'LOCAL_QUANT_ENGINE',
      geminiStatus,
      fallbackNotice,
      strategyHighlights: ['Visual Candle Filter: No candlestick cluster detected'],
    };
  }

  let visualBull = 0;
  let visualBear = 0;
  const highlights: string[] = [];

  if (localMetrics) {
    const recentDiff = localMetrics.recentBullRatio - localMetrics.recentBearRatio;
    if (recentDiff > 0.08) visualBull += 28;
    else if (recentDiff < -0.08) visualBear += 28;
    else if (localMetrics.bullPixelRatio > localMetrics.bearPixelRatio + 0.05) visualBull += 14;
    else if (localMetrics.bearPixelRatio > localMetrics.bullPixelRatio + 0.05) visualBear += 14;

    if (localMetrics.slopeDirection === 'UP') {
      visualBull += Math.round(22 * Math.min(1, localMetrics.slopeStrength));
      highlights.push(`Visual Slope: Uptrend trajectory (${Math.round(localMetrics.slopeStrength * 100)}%)`);
    } else if (localMetrics.slopeDirection === 'DOWN') {
      visualBear += Math.round(22 * Math.min(1, localMetrics.slopeStrength));
      highlights.push(`Visual Slope: Downtrend trajectory (${Math.round(localMetrics.slopeStrength * 100)}%)`);
    } else {
      highlights.push('Visual Slope: Sideways consolidation range');
    }

    if (localMetrics.lowerWickDensity > localMetrics.upperWickDensity + 0.12) {
      visualBull += 12;
      highlights.push('Price Action: Lower-wick buyer rejection detected');
    } else if (localMetrics.upperWickDensity > localMetrics.lowerWickDensity + 0.12) {
      visualBear += 12;
      highlights.push('Price Action: Upper-wick seller rejection detected');
    }
  }

  let liveDiag = null;
  if (optionalSymbol && isNxeConfigured()) {
    try {
      const tfSec = optionalTfSec && [30, 60, 120, 300, 900].includes(optionalTfSec) ? optionalTfSec : 60;
      const higherTf = tfSec >= 900 ? 3600 : tfSec >= 300 ? 900 : 300;
      const { markets } = await fetchMarkets();
      const market = markets.find((m) => m.symbol === optionalSymbol);
      if (market) {
        const [candleResp, htfResp] = await Promise.all([
          fetchCandles(market.symbol, tfSec, 150),
          fetchCandles(market.symbol, higherTf, 70).catch(() => null),
        ]);
        liveDiag = analyzeMarketCandles({
          market,
          candles: candleResp.candles,
          precision: candleResp.precision,
          currentPrice: candleResp.price,
          tfSec,
          config: getScannerConfig(),
          higherTfCandles: htfResp?.candles,
        });
      }
    } catch {
      // ignore transient live feed failure and continue with visual local analysis
    }
  }

  if (liveDiag) {
    if (liveDiag.direction === 'CALL') visualBull += Math.round(liveDiag.score * 0.6);
    else if (liveDiag.direction === 'PUT') visualBear += Math.round(liveDiag.score * 0.6);

    for (const s of liveDiag.strategyMatrix.slice(0, 6)) {
      highlights.push(`${s.name}: ${s.summary}`);
    }

    const combinedDir: 'CALL' | 'PUT' | 'NEUTRAL' =
      Math.abs(visualBull - visualBear) < 6
        ? liveDiag.direction
        : visualBull > visualBear
          ? 'CALL'
          : 'PUT';

    const conf = Math.max(
      45,
      Math.min(96, Math.round(liveDiag.score * 0.7 + Math.abs(visualBull - visualBear) * 0.45)),
    );

    return {
      direction: combinedDir,
      confidence: conf,
      detectedPair: liveDiag.name,
      detectedTimeframe: liveDiag.timeframeLabel.toUpperCase(),
      trend: `${liveDiag.indicators.trendBias} · ADX ${liveDiag.indicators.adx14.toFixed(1)} · MTF ${liveDiag.indicators.mtfTrend}`,
      pattern: `${liveDiag.indicators.patternDetected} · ${liveDiag.indicators.marketStructure.replace(/_/g, ' ')}`,
      supportResistance: `${liveDiag.indicators.srContext}${liveDiag.indicators.fibGoldenZone ? ` · Fib ${liveDiag.indicators.fibRetracePct}%` : ''}`,
      entryAdvice:
        combinedDir === 'NEUTRAL'
          ? 'Wait for clearer BOS / candle confirmation before entering.'
          : `Enter ${combinedDir} at next ${liveDiag.timeframeLabel.toUpperCase()} candle open (${liveDiag.indicators.psychologyState}).`,
      summary: `Built-in Local Quant Engine combined chart structure with live 60-strategy confluence (${liveDiag.supportingEvidence.slice(0, 2).join(' · ')}).`,
      engineUsed: 'LOCAL_QUANT_ENGINE',
      geminiStatus,
      fallbackNotice,
      strategyHighlights: highlights.slice(0, 8),
    };
  }

  const diff = Math.abs(visualBull - visualBear);
  const direction: 'CALL' | 'PUT' | 'NEUTRAL' =
    diff < 8 ? 'NEUTRAL' : visualBull > visualBear ? 'CALL' : 'PUT';
  const confidence =
    direction === 'NEUTRAL'
      ? Math.max(35, Math.min(55, 42 + diff))
      : Math.max(58, Math.min(89, 55 + Math.round(diff * 0.65)));

  const trendText =
    localMetrics?.slopeDirection === 'UP'
      ? 'Bullish rising candle progression'
      : localMetrics?.slopeDirection === 'DOWN'
        ? 'Bearish descending candle progression'
        : 'Sideways / range-bound structure';

  const patternText =
    localMetrics && localMetrics.lowerWickDensity > localMetrics.upperWickDensity + 0.1
      ? 'Lower-Wick Buyer Absorption'
      : localMetrics && localMetrics.upperWickDensity > localMetrics.lowerWickDensity + 0.1
        ? 'Upper-Wick Seller Rejection'
        : direction === 'CALL'
          ? 'Right-Side Bullish Candle Dominance'
          : direction === 'PUT'
            ? 'Right-Side Bearish Candle Dominance'
            : localMetrics
              ? 'Balanced / Mixed Candles'
              : 'Visual Vision Fallback (No Pair Hint)';

  const srText =
    localMetrics && localMetrics.volatilitySpread > 0.55
      ? 'Wide volatility swing bounds — watch nearest high/low rejection'
      : localMetrics
        ? 'Tight range compression — watch breakout edge'
        : 'Add pair name in caption (e.g. EURUSD_OTC) or use Mini App AI Scan';

  return {
    direction,
    confidence,
    detectedPair: optionalSymbol || 'Chart Screenshot',
    detectedTimeframe: optionalTfSec ? `${Math.round(optionalTfSec / 60)}M` : 'Chart TF',
    trend: trendText,
    pattern: patternText,
    supportResistance: srText,
    entryAdvice:
      direction === 'NEUTRAL'
        ? localMetrics
          ? 'Mixed visual pressure — wait for a strong engulfing or S/R breakout candle.'
          : 'Gemini Vision was unavailable for this photo. Send photo with pair name in caption (e.g. EURUSD_OTC) or use Mini App AI Scan.'
        : `Prepare ${direction} on next candle open; confirm no Doji hesitation or major news spike.`,
    summary:
      direction === 'NEUTRAL'
        ? localMetrics
          ? 'Built-in Local Engine scanned candle color density, price trajectory, and wick structure; buyers and sellers are currently balanced.'
          : 'Gemini Vision API did not complete for this screenshot and no pair hint was provided in the caption for live 60-strategy lookup.'
        : `Built-in Local Engine detected ${direction === 'CALL' ? 'bullish' : 'bearish'} recent candle control, aligned slope momentum, and wick confirmation.`,
    engineUsed: 'LOCAL_QUANT_ENGINE',
    geminiStatus,
    fallbackNotice,
    strategyHighlights:
      highlights.length > 0
        ? highlights
        : ['Visual Candle Density Scan', 'Price Trajectory Slope', 'Wick Rejection Check'],
  };
}

const CHART_SCAN_SCHEMA = {
  type: 'object',
  properties: {
    direction: {
      type: 'string',
      enum: ['CALL', 'PUT', 'NEUTRAL'],
    },
    confidence: {
      type: 'integer',
    },
    detectedPair: {
      type: 'string',
    },
    detectedTimeframe: {
      type: 'string',
    },
    trend: {
      type: 'string',
    },
    pattern: {
      type: 'string',
    },
    supportResistance: {
      type: 'string',
    },
    entryAdvice: {
      type: 'string',
    },
    summary: {
      type: 'string',
    },
    strategyHighlights: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: [
    'direction',
    'confidence',
    'detectedPair',
    'detectedTimeframe',
    'trend',
    'pattern',
    'supportResistance',
    'entryAdvice',
    'summary',
  ],
};

type SupportedVisionModel = 'gemini-3.5-flash-lite' | 'gemini-4-hydrogen';

const modelCooldownUntilMs: Record<SupportedVisionModel, number> = {
  'gemini-3.5-flash-lite': 0,
  'gemini-4-hydrogen': 0,
};

function normalizeImageMime(mimeType: string): 'image/png' | 'image/jpeg' | 'image/webp' {
  const lower = (mimeType || '').toLowerCase().trim();
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'image/jpeg';
  if (lower === 'image/webp') return 'image/webp';
  return 'image/png';
}

function extractInteractionJsonText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    steps?: Array<{ type?: string; text?: string; content?: Array<{ type?: string; text?: string }> }>;
    outputs?: Array<{ type?: string; text?: string; content?: Array<{ type?: string; text?: string }> }>;
  };

  let raw = typeof obj.output_text === 'string' ? obj.output_text.trim() : '';
  if (!raw && Array.isArray(obj.steps)) {
    const chunks: string[] = [];
    for (const step of obj.steps) {
      if (step?.type && step.type !== 'model_output') continue;
      if (typeof step?.text === 'string') {
        chunks.push(step.text);
      } else if (Array.isArray(step?.content)) {
        for (const part of step.content) {
          if (typeof part?.text === 'string') chunks.push(part.text);
        }
      }
    }
    raw = chunks.join('\n').trim();
  }
  if (!raw && Array.isArray(obj.outputs)) {
    const chunks: string[] = [];
    for (const item of obj.outputs) {
      if (typeof item?.text === 'string') {
        chunks.push(item.text);
      } else if (Array.isArray(item?.content)) {
        for (const part of item.content) {
          if (typeof part?.text === 'string') chunks.push(part.text);
        }
      }
    }
    raw = chunks.join('\n').trim();
  }

  if (!raw) return '';
  const fenceStripped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (fenceStripped.startsWith('{') && fenceStripped.endsWith('}')) {
    return fenceStripped;
  }
  const firstBrace = fenceStripped.indexOf('{');
  const lastBrace = fenceStripped.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return fenceStripped.slice(firstBrace, lastBrace + 1);
  }
  return fenceStripped;
}

function createGeminiClient(apiKey: string, timeoutMs = 45000): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function invokeGeminiVisionChartScan(params: {
  ai: GoogleGenAI;
  model: SupportedVisionModel;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  cleanBase64: string;
  prompt: string;
}): Promise<AiChartScanResult> {
  const { ai, model, mimeType, cleanBase64, prompt } = params;
  const timeoutMs = model === 'gemini-3.5-flash-lite' ? 35000 : 35000;

  const interaction = await ai.interactions.create(
    {
      model,
      system_instruction:
        'You are an institutional binary/FX technical chart analyst. Respond ONLY with strict valid JSON matching the requested schema.',
      input: [
        {
          type: 'image',
          mime_type: mimeType,
          data: cleanBase64,
        },
        {
          type: 'text',
          text: prompt,
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CHART_SCAN_SCHEMA,
      },
      store: false,
    },
    { timeout: timeoutMs },
  );

  const text = extractInteractionJsonText(interaction);
  if (!text) {
    throw new Error(`Empty response returned by ${model}.`);
  }

  const parsed = JSON.parse(text) as AiChartScanResult;
  const conf = Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(100, Math.round(parsed.confidence))) : 50;
  const dir = parsed.direction === 'CALL' || parsed.direction === 'PUT' ? parsed.direction : 'NEUTRAL';

  lastGeminiDiagnostic.lastCheckOk = true;
  lastGeminiDiagnostic.lastModelUsed = model;
  lastGeminiDiagnostic.lastErrorCode = null;
  lastGeminiDiagnostic.lastErrorMessage = null;
  lastGeminiDiagnostic.lastCheckedAt = Date.now();

  return {
    direction: dir,
    confidence: conf,
    detectedPair: parsed.detectedPair || 'Detected Chart',
    detectedTimeframe: parsed.detectedTimeframe || '1M',
    trend: parsed.trend || 'Mixed structure',
    pattern: parsed.pattern || 'Price action bars',
    supportResistance: parsed.supportResistance || 'Key level watch',
    entryAdvice: parsed.entryAdvice || 'Wait for candle open confirmation.',
    summary: parsed.summary || 'Gemini Vision analysis completed.',
    engineUsed: 'GEMINI_AI',
    modelUsed: model,
    geminiStatus: 'ACTIVE',
    strategyHighlights: Array.isArray(parsed.strategyHighlights) ? parsed.strategyHighlights.slice(0, 6) : undefined,
  };
}

export async function testGeminiConnection(): Promise<{
  ok: boolean;
  configured: boolean;
  poolSize: number;
  workingKeysCount: number;
  keyStatus: GeminiDiagnosticSnapshot['keyStatus'];
  model?: string;
  latencyMs?: number;
  errorCode?: string;
  message: string;
  replyPreview?: string;
}> {
  const { keys, keyStatus } = inspectGeminiKeyPool();
  if (keys.length === 0) {
    const msg =
      keyStatus === 'PLACEHOLDER_OR_INVALID'
        ? 'GEMINI_API_KEY is still set to a placeholder/invalid value. Set real Gemini key(s) in Settings > Secrets or Render Env.'
        : 'GEMINI_API_KEY is missing. Add primary/failover keys in Settings > Secrets or Render Env.';
    lastGeminiDiagnostic.lastCheckOk = false;
    lastGeminiDiagnostic.lastErrorCode = keyStatus;
    lastGeminiDiagnostic.lastErrorMessage = msg;
    lastGeminiDiagnostic.lastCheckedAt = Date.now();
    return {
      ok: false,
      configured: false,
      poolSize: 0,
      workingKeysCount: 0,
      keyStatus,
      errorCode: keyStatus,
      message: msg,
    };
  }

  let workingKeysCount = 0;
  let firstSuccess: { keyIndex: number; model: string; latencyMs: number; reply: string } | null = null;
  let lastErr: unknown = null;

  for (let idx = 0; idx < keys.length; idx++) {
    const apiKey = keys[idx];
    const ai = createGeminiClient(apiKey, 16000);
    const models: SupportedVisionModel[] = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'];

    let keyPassed = false;
    for (const model of models) {
      const startedAt = Date.now();
      try {
        const interaction = await ai.interactions.create(
          {
            model,
            input: 'Reply with ONLY the two words: GEMINI OK',
            store: false,
          },
          { timeout: model === 'gemini-3.5-flash-lite' ? 15000 : 25000 },
        );
        const reply = (extractInteractionJsonText(interaction) || interaction.output_text || 'OK').trim().slice(0, 80);
        keyCooldownUntilMs.delete(apiKey);
        workingKeysCount++;
        keyPassed = true;
        if (!firstSuccess) {
          firstSuccess = {
            keyIndex: idx + 1,
            model,
            latencyMs: Date.now() - startedAt,
            reply,
          };
        }
        break;
      } catch (err) {
        lastErr = err;
        const { code, message } = sanitizeErrorMessage(err);
        console.error(`[Gemini Test] Key #${idx + 1} ${model} failed (${code}): ${message}`);
        if (code === '401_INVALID_KEY' || code === '403_FORBIDDEN') {
          keyCooldownUntilMs.set(apiKey, Date.now() + 10 * 60 * 1000);
          break;
        }
      }
    }
    if (!keyPassed && lastErr && isQuotaError(lastErr)) {
      keyCooldownUntilMs.set(apiKey, Date.now() + 90 * 1000);
    }
  }

  if (firstSuccess) {
    lastGeminiDiagnostic.lastCheckOk = true;
    lastGeminiDiagnostic.lastModelUsed = firstSuccess.model;
    lastGeminiDiagnostic.lastErrorCode = null;
    lastGeminiDiagnostic.lastErrorMessage = null;
    lastGeminiDiagnostic.lastCheckedAt = Date.now();
    const poolSummary =
      keys.length > 1
        ? ` · Failover Pool: ${workingKeysCount}/${keys.length} Keys Active (Primary #${firstSuccess.keyIndex})`
        : '';
    return {
      ok: true,
      configured: true,
      poolSize: keys.length,
      workingKeysCount,
      keyStatus,
      model: firstSuccess.model,
      latencyMs: firstSuccess.latencyMs,
      message: `Connected to ${firstSuccess.model} (${firstSuccess.latencyMs}ms)${poolSummary}.`,
      replyPreview: firstSuccess.reply,
    };
  }

  const { code, message } = sanitizeErrorMessage(lastErr);
  lastGeminiDiagnostic.lastCheckOk = false;
  lastGeminiDiagnostic.lastErrorCode = code;
  lastGeminiDiagnostic.lastErrorMessage = message;
  lastGeminiDiagnostic.lastCheckedAt = Date.now();
  return {
    ok: false,
    configured: true,
    poolSize: keys.length,
    workingKeysCount: 0,
    keyStatus,
    errorCode: code,
    message: `${code} (0/${keys.length} keys active): ${message}`,
  };
}

export async function analyzeChartScreenshotWithFallback(params: {
  base64Data: string;
  mimeType: string;
  engineMode?: 'AUTO' | 'LOCAL';
  geminiEnabled?: boolean;
  optionalSymbol?: string;
  optionalTfSec?: number;
  localMetrics?: LocalChartPixelMetrics;
}): Promise<AiChartScanResult> {
  const cleanBase64 = params.base64Data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  if (!cleanBase64 || cleanBase64.length < 100) {
    throw new Error('Uploaded image appears empty or invalid.');
  }

  const globalAllowed = getScannerConfig().gemini_enabled === 1;
  const userAllowed = params.geminiEnabled !== false;
  if (params.engineMode === 'LOCAL' || !globalAllowed || !userAllowed) {
    return runLocalChartAnalysis({
      base64Data: cleanBase64,
      optionalSymbol: params.optionalSymbol,
      optionalTfSec: params.optionalTfSec,
      localMetrics: params.localMetrics,
      geminiStatus: 'LOCAL_SELECTED',
      fallbackNotice:
        !globalAllowed || !userAllowed
          ? 'Gemini AI is OFF in Settings — running Built-in 75-Strategy Local Engine.'
          : undefined,
    });
  }

  const { orderedKeys, keyStatus } = getOrderedFailoverKeys();
  if (orderedKeys.length === 0) {
    const notice =
      keyStatus === 'PLACEHOLDER_OR_INVALID'
        ? 'GEMINI_API_KEY is a placeholder/invalid string — update GEMINI_API_KEY in Secrets / Render env. Running Built-in Local Quant Engine.'
        : 'GEMINI_API_KEY is not set — add it in Secrets / Render env. Running Built-in Local Quant Engine.';
    lastGeminiDiagnostic.lastCheckOk = false;
    lastGeminiDiagnostic.lastErrorCode = keyStatus;
    lastGeminiDiagnostic.lastErrorMessage = notice;
    lastGeminiDiagnostic.lastCheckedAt = Date.now();
    return runLocalChartAnalysis({
      base64Data: cleanBase64,
      optionalSymbol: params.optionalSymbol,
      optionalTfSec: params.optionalTfSec,
      localMetrics: params.localMetrics,
      geminiStatus: 'NOT_CONFIGURED',
      fallbackNotice: notice,
    });
  }

  const allowedMime = normalizeImageMime(params.mimeType);
  const prompt = [
    'Analyze this short-term OTC & FX binary candlestick chart screenshot across multi-strategy price action pillars:',
    '1. Market Structure (HH/HL, LH/LL, BOS, CHoCH)',
    '2. Support & Resistance zones and round-number traps',
    '3. Trend Strength & Moving Averages (EMA/SMA slopes if plotted)',
    '4. Candlestick Patterns (Engulfing, Pin Bar, Morning/Evening Star, Marubozu, Doji, wick absorption)',
    '5. Momentum Oscillators (RSI / MACD / Stochastic / Bollinger Bands if visible)',
    '6. OTC Exhaustion vs Clean Continuation setup',
    params.optionalSymbol ? `Target asset hint: ${params.optionalSymbol}.` : '',
    'Return CALL (up), PUT (down), or NEUTRAL (if non-chart or indecisive), calibrated confidence (0-100), and concise strategy highlights.',
    'If the uploaded image is NOT a financial chart, return direction = "NEUTRAL", confidence = 0, and explain clearly in summary.',
  ]
    .filter(Boolean)
    .join('\n');

  const now = Date.now();
  const candidates: SupportedVisionModel[] = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'];
  const activeModels = candidates.filter((m) => now >= modelCooldownUntilMs[m]);
  const modelsToTry: SupportedVisionModel[] =
    activeModels.length > 0 ? activeModels : ['gemini-3.5-flash-lite'];

  let lastError: unknown = null;
  for (let keyIdx = 0; keyIdx < orderedKeys.length; keyIdx++) {
    const apiKey = orderedKeys[keyIdx];
    const ai = createGeminiClient(apiKey, 45000);

    for (const model of modelsToTry) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const result = await invokeGeminiVisionChartScan({
            ai,
            model,
            mimeType: allowedMime,
            cleanBase64,
            prompt,
          });
          modelCooldownUntilMs[model] = 0;
          keyCooldownUntilMs.delete(apiKey);
          if (params.optionalSymbol && result.detectedPair === 'Detected Chart') {
            result.detectedPair = params.optionalSymbol;
          }
          return result;
        } catch (err) {
          lastError = err;
          const { code, message } = sanitizeErrorMessage(err);
          console.error(`[Gemini AI Scan] Key #${keyIdx + 1} ${model} attempt ${attempt + 1} failed (${code}): ${message}`);

          if (attempt === 0 && model === 'gemini-3.5-flash-lite' && isTransientError(err)) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }

          if (code === '401_INVALID_KEY' || code === '403_FORBIDDEN') {
            keyCooldownUntilMs.set(apiKey, Date.now() + 10 * 60 * 1000);
            break;
          }
          if (isQuotaError(err)) {
            keyCooldownUntilMs.set(apiKey, Date.now() + 90 * 1000);
            if (orderedKeys.length > 1) break;
            modelCooldownUntilMs[model] = Date.now() + (model === 'gemini-4-hydrogen' ? 2 * 60 * 1000 : 30 * 1000);
          } else if (isTransientError(err) && model === 'gemini-4-hydrogen') {
            modelCooldownUntilMs[model] = Date.now() + 90 * 1000;
          }
          break;
        }
      }
      const { code } = sanitizeErrorMessage(lastError);
      if (code === '401_INVALID_KEY' || code === '403_FORBIDDEN' || (orderedKeys.length > 1 && code === '429_QUOTA')) {
        break;
      }
    }
  }

  const { code, message } = sanitizeErrorMessage(lastError);
  lastGeminiDiagnostic.lastCheckOk = false;
  lastGeminiDiagnostic.lastErrorCode = code;
  lastGeminiDiagnostic.lastErrorMessage = message;
  lastGeminiDiagnostic.lastCheckedAt = Date.now();

  const failure = classifyGeminiFailure(lastError);
  return runLocalChartAnalysis({
    base64Data: cleanBase64,
    optionalSymbol: params.optionalSymbol,
    optionalTfSec: params.optionalTfSec,
    localMetrics: params.localMetrics,
    geminiStatus: failure.status,
    fallbackNotice: failure.notice,
  });
}

const LIVE_SIGNAL_SCHEMA = {
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: ['CALL', 'PUT', 'NEUTRAL'],
    },
    agreeWithQuant: {
      type: 'boolean',
    },
    confidenceDelta: {
      type: 'integer',
    },
    keyInsight: {
      type: 'string',
    },
  },
  required: ['verdict', 'agreeWithQuant', 'confidenceDelta', 'keyInsight'],
};

export async function verifyLiveSignalWithGemini(
  analysis: MarketAnalysisDiagnostics,
  mode: 'AUTO' | 'MANUAL' | 'FUTURE' = 'AUTO',
  options?: { geminiEnabled?: boolean },
): Promise<{ usedGemini: boolean; model?: string; note?: string; contradicted?: boolean }> {
  if (!analysis || analysis.direction === 'NEUTRAL') {
    return { usedGemini: false };
  }

  const globalAllowed = getScannerConfig().gemini_enabled === 1;
  const userAllowed = options?.geminiEnabled !== false;
  if (!globalAllowed || !userAllowed) {
    return { usedGemini: false };
  }

  const { orderedKeys } = getOrderedFailoverKeys();
  if (orderedKeys.length === 0) {
    return { usedGemini: false };
  }

  const now = Date.now();
  const candidates: SupportedVisionModel[] = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'];
  const activeModels = candidates.filter((m) => now >= modelCooldownUntilMs[m]);
  const modelsToTry: SupportedVisionModel[] =
    activeModels.length > 0 ? activeModels : ['gemini-3.5-flash-lite'];

  const recentCandles = analysis.candles.slice(-12).map((c, idx) => ({
    i: idx + 1,
    o: Number(c.open.toFixed(analysis.precision)),
    h: Number(c.high.toFixed(analysis.precision)),
    l: Number(c.low.toFixed(analysis.precision)),
    c: Number(c.close.toFixed(analysis.precision)),
  }));

  const prompt = [
    `Mode: ${mode} | Asset: ${analysis.name} (${analysis.marketType}) | TF: ${analysis.timeframeLabel.toUpperCase()} | Payout: ${analysis.payout}%`,
    `Quant Signal: ${analysis.direction} | Score: ${analysis.score}/100 | Consensus: ${analysis.indicators.agreedStrategies}/${analysis.indicators.totalStrategies} (${analysis.indicators.consensusPct}%)`,
    `Indicators: Trend=${analysis.indicators.trendBias}, MTF=${analysis.indicators.mtfTrend}, Structure=${analysis.indicators.marketStructure}, Pattern=${analysis.indicators.patternDetected}`,
    `Oscillators: RSI14=${analysis.indicators.rsi14.toFixed(1)}, ADX14=${analysis.indicators.adx14.toFixed(1)}, MACD_Hist=${analysis.indicators.macdHist.toFixed(6)}, BB%B=${analysis.indicators.bbPercentB.toFixed(2)}, ATR_Ratio=${analysis.indicators.atrRatio.toFixed(2)}`,
    `Levels: Support=${analysis.indicators.supportLevel?.toFixed(analysis.precision) ?? 'N/A'}, Resistance=${analysis.indicators.resistanceLevel?.toFixed(analysis.precision) ?? 'N/A'}, OTC_Trap=${analysis.indicators.otcTrapRisk}`,
    `Last 12 OHLC Bars (oldest->newest): ${JSON.stringify(recentCandles)}`,
    'Verify whether price action + OHLC sequence supports the Quant Signal. Give confidenceDelta (-5 to +5) and a concise <=68 char keyInsight.',
  ].join('\n');

  for (let keyIdx = 0; keyIdx < orderedKeys.length; keyIdx++) {
    const apiKey = orderedKeys[keyIdx];
    const ai = createGeminiClient(apiKey, 10000);

    for (const model of modelsToTry) {
      try {
        const interaction = await ai.interactions.create(
          {
            model,
            system_instruction:
              'You are a high-frequency FX/OTC quantitative AI validator. Respond ONLY with strict JSON matching the schema.',
            input: prompt,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: LIVE_SIGNAL_SCHEMA,
            },
            store: false,
          },
          { timeout: model === 'gemini-3.5-flash-lite' ? 8500 : 10000 },
        );

        const text = extractInteractionJsonText(interaction);
        if (!text) {
          throw new Error(`Empty live verification output from ${model}`);
        }

        const parsed = JSON.parse(text) as {
          verdict?: 'CALL' | 'PUT' | 'NEUTRAL';
          agreeWithQuant?: boolean;
          confidenceDelta?: number;
          keyInsight?: string;
        };

        const verdict: 'CALL' | 'PUT' | 'NEUTRAL' =
          parsed.verdict === 'CALL' || parsed.verdict === 'PUT' ? parsed.verdict : 'NEUTRAL';
        const rawDelta = Number.isFinite(parsed.confidenceDelta) ? Number(parsed.confidenceDelta) : 0;
        const clampedDelta = Math.max(-5, Math.min(5, Math.round(rawDelta)));
        const aligned = verdict === analysis.direction && parsed.agreeWithQuant !== false;
        const contradicted = verdict !== 'NEUTRAL' && verdict !== analysis.direction && parsed.agreeWithQuant === false;
        const effectiveDelta = aligned ? Math.max(0, clampedDelta) : Math.min(0, clampedDelta || -3);

        const cleanInsight = (parsed.keyInsight || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 72) || (aligned ? `Gemini confirms ${analysis.direction} momentum` : `Gemini caution: mixed candle follow-through`);

        analysis.score = Math.max(10, Math.min(99, analysis.score + effectiveDelta));
        analysis.indicators.geminiVerified = true;
        analysis.indicators.geminiModel = model;
        analysis.indicators.geminiVerdict = verdict;
        analysis.indicators.geminiNote = cleanInsight;
        analysis.supportingEvidence = [
          `✨ Gemini AI (${verdict}): ${cleanInsight}`,
          ...analysis.supportingEvidence,
        ].slice(0, 8);

        modelCooldownUntilMs[model] = 0;
        keyCooldownUntilMs.delete(apiKey);
        lastGeminiDiagnostic.lastCheckOk = true;
        lastGeminiDiagnostic.lastModelUsed = model;
        lastGeminiDiagnostic.lastErrorCode = null;
        lastGeminiDiagnostic.lastErrorMessage = null;
        lastGeminiDiagnostic.lastCheckedAt = Date.now();

        return { usedGemini: true, model, note: cleanInsight, contradicted };
      } catch (err) {
        const { code, message } = sanitizeErrorMessage(err);
        console.error(`[Gemini Live Signal] Key #${keyIdx + 1} ${model} failed (${code}): ${message}`);
        if (code === '401_INVALID_KEY' || code === '403_FORBIDDEN') {
          keyCooldownUntilMs.set(apiKey, Date.now() + 10 * 60 * 1000);
          break;
        }
        if (isQuotaError(err)) {
          keyCooldownUntilMs.set(apiKey, Date.now() + 90 * 1000);
          if (orderedKeys.length > 1) break;
          modelCooldownUntilMs[model] = Date.now() + (model === 'gemini-4-hydrogen' ? 2 * 60 * 1000 : 30 * 1000);
        } else if (isTransientError(err) && model === 'gemini-4-hydrogen') {
          modelCooldownUntilMs[model] = Date.now() + 90 * 1000;
        }
      }
    }
  }

  return { usedGemini: false };
}
