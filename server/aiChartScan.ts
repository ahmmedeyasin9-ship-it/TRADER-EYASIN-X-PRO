import { GoogleGenAI } from '@google/genai';
import { analyzeMarketCandles } from './analyzer.ts';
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

export function isGeminiConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY || '').trim());
}

function classifyGeminiFailure(err: unknown): {
  status: AiChartScanResult['geminiStatus'];
  notice: string;
} {
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();

  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
    return {
      status: 'QUOTA_EXCEEDED',
      notice: 'Gemini API quota limit reached — automatically switched to Built-in Local Quant Engine so analysis continues nonstop.',
    };
  }
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('401') || lower.includes('403')) {
    return {
      status: 'FALLBACK_ERROR',
      notice: 'Gemini API key unavailable/invalid — automatically switched to Built-in Local Quant Engine.',
    };
  }
  return {
    status: 'FALLBACK_ERROR',
    notice: 'Gemini API temporarily busy — automatically switched to Built-in Local Quant Engine.',
  };
}

function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('503') ||
    lower.includes('502') ||
    lower.includes('500') ||
    lower.includes('high demand') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('timeout') ||
    lower.includes('econnreset')
  );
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
      summary: `Built-in Local Quant Engine combined screenshot candle structure with live 60-strategy confluence (${liveDiag.supportingEvidence.slice(0, 2).join(' · ')}).`,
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
            : 'Balanced / Mixed Candles';

  const srText =
    localMetrics && localMetrics.volatilitySpread > 0.55
      ? 'Wide volatility swing bounds — watch nearest high/low rejection'
      : 'Tight range compression — watch breakout edge';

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
        ? 'Mixed visual pressure — wait for a strong engulfing or S/R breakout candle.'
        : `Prepare ${direction} on next candle open; confirm no Doji hesitation or major news spike.`,
    summary:
      direction === 'NEUTRAL'
        ? 'Built-in Local Engine scanned candle color density, price trajectory, and wick structure; buyers and sellers are currently balanced.'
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

let hydrogenHighDemandUntilMs = 0;

async function invokeGeminiVisionChartScan(params: {
  ai: GoogleGenAI;
  model: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
  mimeType: string;
  cleanBase64: string;
  prompt: string;
}): Promise<AiChartScanResult> {
  const { ai, model, mimeType, cleanBase64, prompt } = params;
  const timeoutMs = model === 'gemini-4-hydrogen' ? 9500 : 18000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const callPromise = ai.interactions.create({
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
    ...(model === 'gemini-4-hydrogen' ? { generation_config: { thinking_level: 'low' as const } } : {}),
    store: false,
  });

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${model} timeout after ${timeoutMs}ms (503 high demand)`));
    }, timeoutMs);
  });

  const interaction = await Promise.race([callPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error(`Empty response returned by ${model}.`);
  }

  const parsed = JSON.parse(text) as AiChartScanResult;
  const conf = Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(100, Math.round(parsed.confidence))) : 50;
  const dir = parsed.direction === 'CALL' || parsed.direction === 'PUT' ? parsed.direction : 'NEUTRAL';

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

export async function analyzeChartScreenshotWithFallback(params: {
  base64Data: string;
  mimeType: string;
  engineMode?: 'AUTO' | 'LOCAL';
  optionalSymbol?: string;
  optionalTfSec?: number;
  localMetrics?: LocalChartPixelMetrics;
}): Promise<AiChartScanResult> {
  const cleanBase64 = params.base64Data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (!cleanBase64 || cleanBase64.length < 100) {
    throw new Error('Uploaded image appears empty or invalid.');
  }

  if (params.engineMode === 'LOCAL') {
    return runLocalChartAnalysis({
      base64Data: params.base64Data,
      optionalSymbol: params.optionalSymbol,
      optionalTfSec: params.optionalTfSec,
      localMetrics: params.localMetrics,
      geminiStatus: 'LOCAL_SELECTED',
    });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return runLocalChartAnalysis({
      base64Data: params.base64Data,
      optionalSymbol: params.optionalSymbol,
      optionalTfSec: params.optionalTfSec,
      localMetrics: params.localMetrics,
      geminiStatus: 'NOT_CONFIGURED',
      fallbackNotice: 'Gemini API key is not set — running Built-in Local Quant Engine seamlessly.',
    });
  }

  const allowedMime = ['image/png', 'image/jpeg', 'image/webp'].includes(params.mimeType)
    ? params.mimeType
    : 'image/png';

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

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
  const models: Array<'gemini-4-hydrogen' | 'gemini-3.5-flash-lite'> =
    now < hydrogenHighDemandUntilMs
      ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
      : ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];

  let lastError: unknown = null;
  for (const model of models) {
    try {
      const result = await invokeGeminiVisionChartScan({
        ai,
        model,
        mimeType: allowedMime,
        cleanBase64,
        prompt,
      });
      if (params.optionalSymbol && result.detectedPair === 'Detected Chart') {
        result.detectedPair = params.optionalSymbol;
      }
      return result;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err || '');
      if (model === 'gemini-4-hydrogen' && isRetryableGeminiError(err)) {
        // Remember brief 503 high-demand window for 2 minutes so next scan doesn't stall
        hydrogenHighDemandUntilMs = Date.now() + 2 * 60 * 1000;
      }
      if (/api_key_invalid|permission_denied|401|403/i.test(msg)) {
        break;
      }
    }
  }

  const failure = classifyGeminiFailure(lastError);
  return runLocalChartAnalysis({
    base64Data: params.base64Data,
    optionalSymbol: params.optionalSymbol,
    optionalTfSec: params.optionalTfSec,
    localMetrics: params.localMetrics,
    geminiStatus: failure.status,
    fallbackNotice: failure.notice,
  });
}
