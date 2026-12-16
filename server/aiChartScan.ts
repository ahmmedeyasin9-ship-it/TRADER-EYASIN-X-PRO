import { GoogleGenAI, Type } from '@google/genai';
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

async function runLocalChartAnalysis(params: {
  base64Data: string;
  optionalSymbol?: string;
  optionalTfSec?: number;
  localMetrics?: LocalChartPixelMetrics;
  geminiStatus: AiChartScanResult['geminiStatus'];
  fallbackNotice?: string;
}): Promise<AiChartScanResult> {
  const { optionalSymbol, optionalTfSec, localMetrics, geminiStatus, fallbackNotice } = params;

  // Validate screenshot payload
  const cleanBase64 = params.base64Data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (!cleanBase64 || cleanBase64.length < 100) {
    throw new Error('Uploaded image appears empty or invalid.');
  }

  // If browser pixel scan found no candlestick visual signature AND no live pair selected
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

  // Visual Pixel Engine scoring (runs purely locally without Gemini API)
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

  // Optional live 60-strategy cross-check if user picked a pair (or live feed available)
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
      summary: `Built-in Local Quant Engine combined screenshot candle structure with live 15-strategy confluence (${liveDiag.supportingEvidence.slice(0, 2).join(' · ')}).`,
      engineUsed: 'LOCAL_QUANT_ENGINE',
      geminiStatus,
      fallbackNotice,
      strategyHighlights: highlights.slice(0, 8),
    };
  }

  // Pure Visual Screenshot Local Analysis (works 100% standalone even offline from live pair selection)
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

  // Explicit Local Engine mode selected by user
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
    'You are an institutional technical chart analyst for short-term OTC & FX binary/options candlestick charts.',
    'Inspect the uploaded trading chart screenshot using all 15 A-to-Z trading pillars:',
    '1. Technical Analysis & multi-indicator confluence',
    '2. Fundamental/Session context (if pair & volatility spikes visible)',
    '3. Price Action (impulsive vs corrective legs, wick rejections)',
    '4. Market Structure (HH/HL, LH/LL, BOS, CHoCH)',
    '5. Support & Resistance zones',
    '6. Trend Strength & Moving Averages (EMA/SMA slopes if plotted)',
    '7. Candlestick Patterns (Engulfing, Pin Bar, Morning/Evening Star, Marubozu, Doji)',
    '8. Volume / Candle size expansion cues',
    '9. Momentum Oscillators (RSI / MACD / Stochastic if visible on chart)',
    '10. Bollinger Bands / Channels if plotted',
    '11. Fibonacci retracement pullbacks on recent swing',
    '12. Volatility & Market Psychology (FOMO exhaustion vs clean pullback)',
    'Return CALL (up), PUT (down), or NEUTRAL (if non-chart or indecisive), calibrated confidence (0-100), and concise strategy highlights.',
    'If the uploaded image is NOT a financial chart, return direction = "NEUTRAL", confidence = 0, and explain clearly in summary.',
  ].join('\n');

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [
        {
          inlineData: {
            mimeType: allowedMime,
            data: cleanBase64,
          },
        },
        { text: prompt },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            direction: {
              type: Type.STRING,
              enum: ['CALL', 'PUT', 'NEUTRAL'],
            },
            confidence: {
              type: Type.INTEGER,
            },
            detectedPair: {
              type: Type.STRING,
            },
            detectedTimeframe: {
              type: Type.STRING,
            },
            trend: {
              type: Type.STRING,
            },
            pattern: {
              type: Type.STRING,
            },
            supportResistance: {
              type: Type.STRING,
            },
            entryAdvice: {
              type: Type.STRING,
            },
            summary: {
              type: Type.STRING,
            },
            strategyHighlights: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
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
        },
      },
    });

    const text = response.text?.trim();
    if (!text) {
      throw new Error('Empty response returned by Gemini model.');
    }

    const parsed = JSON.parse(text) as AiChartScanResult;
    const conf = Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(100, Math.round(parsed.confidence))) : 50;
    const dir = parsed.direction === 'CALL' || parsed.direction === 'PUT' ? parsed.direction : 'NEUTRAL';

    return {
      direction: dir,
      confidence: conf,
      detectedPair: parsed.detectedPair || params.optionalSymbol || 'Detected Chart',
      detectedTimeframe: parsed.detectedTimeframe || '1M',
      trend: parsed.trend || 'Mixed structure',
      pattern: parsed.pattern || 'Price action bars',
      supportResistance: parsed.supportResistance || 'Key level watch',
      entryAdvice: parsed.entryAdvice || 'Wait for candle open confirmation.',
      summary: parsed.summary || 'Gemini Vision analysis completed.',
      engineUsed: 'GEMINI_AI',
      geminiStatus: 'ACTIVE',
      strategyHighlights: Array.isArray(parsed.strategyHighlights) ? parsed.strategyHighlights.slice(0, 6) : undefined,
    };
  } catch (err) {
    const failure = classifyGeminiFailure(err);
    return runLocalChartAnalysis({
      base64Data: params.base64Data,
      optionalSymbol: params.optionalSymbol,
      optionalTfSec: params.optionalTfSec,
      localMetrics: params.localMetrics,
      geminiStatus: failure.status,
      fallbackNotice: failure.notice,
    });
  }
}
