import type { NxeCandle, NxeMarket } from './nxeClient.ts';
import type { ScannerConfigRow, SignalCategory, SignalDirection } from './db.ts';
import { getFundamentalAssessment, warmEconomicCalendarCache } from './newsService.ts';
import { generateMarketScreenshotSvg } from './screenshot.ts';

export interface StrategyFactor {
  id: string;
  name: string;
  signal: 'CALL' | 'PUT' | 'NEUTRAL' | 'CAUTION';
  strength: number;
  summary: string;
}

export interface MarketAnalysisDiagnostics {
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
    adx14: number;
    plusDi: number;
    minusDi: number;
    macdLine: number;
    macdSignal: number;
    macdHist: number;
    rsiDivergence: 'BULLISH' | 'BEARISH' | 'NONE';
    bbUpper: number;
    bbLower: number;
    bbPercentB: number;
    bbSqueeze: boolean;
    marketStructure: 'UPTREND_HH_HL' | 'DOWNTREND_LH_LL' | 'BOS_BULLISH' | 'BOS_BEARISH' | 'CHOCH_REVERSAL' | 'CONSOLIDATION';
    fibGoldenZone: boolean;
    fibRetracePct: number;
    volumeBias: 'BUY_PRESSURE' | 'SELL_PRESSURE' | 'BALANCED';
    volumeRatio: number;
    mtfTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    psychologyState: string;
    fundamentalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    fundamentalNote: string;
    volatilityRegime: 'OPTIMAL' | 'EXPANSION' | 'SQUEEZE' | 'EXTREME_SPIKE' | 'DEAD_FLAT';
  };
  strategyMatrix: StrategyFactor[];
  supportingEvidence: string[];
  candles: NxeCandle[];
  ema9Series: number[];
  ema21Series: number[];
}

export function formatTimeframeLabel(tfSec: number): string {
  if (tfSec < 60) return `${tfSec}s`;
  if (tfSec < 3600) return `${Math.round(tfSec / 60)}m`;
  return `${Math.round(tfSec / 3600)}h`;
}

function computeEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function computeRsiSeries(closes: number[], period = 14): number[] {
  if (closes.length === 0) return [];
  if (closes.length <= period) return closes.map(() => 50);

  const out: number[] = new Array(closes.length).fill(50);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computeMacd(closes: number[]): {
  macdLine: number;
  signalLine: number;
  histogram: number;
  prevHistogram: number;
  crossedUp: boolean;
  crossedDown: boolean;
} {
  if (closes.length < 30) {
    return {
      macdLine: 0,
      signalLine: 0,
      histogram: 0,
      prevHistogram: 0,
      crossedUp: false,
      crossedDown: false,
    };
  }
  const ema12 = computeEmaSeries(closes, 12);
  const ema26 = computeEmaSeries(closes, 26);
  const macdSeries = closes.map((_, i) => ema12[i] - ema26[i]);
  const signalSeries = computeEmaSeries(macdSeries, 9);

  const n = macdSeries.length - 1;
  const macdLine = macdSeries[n] ?? 0;
  const signalLine = signalSeries[n] ?? 0;
  const histogram = macdLine - signalLine;

  const prevMacd = macdSeries[n - 1] ?? macdLine;
  const prevSignal = signalSeries[n - 1] ?? signalLine;
  const prevHistogram = prevMacd - prevSignal;

  return {
    macdLine,
    signalLine,
    histogram,
    prevHistogram,
    crossedUp: prevHistogram <= 0 && histogram > 0,
    crossedDown: prevHistogram >= 0 && histogram < 0,
  };
}

function computeStochastic(candles: NxeCandle[], kPeriod = 14, dPeriod = 3): { k: number; d: number } {
  if (candles.length < kPeriod + dPeriod) return { k: 50, d: 50 };
  const kValues: number[] = [];
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].high > highest) highest = candles[j].high;
      if (candles[j].low < lowest) lowest = candles[j].low;
    }
    const denom = highest - lowest;
    kValues.push(denom > 0 ? ((candles[i].close - lowest) / denom) * 100 : 50);
  }
  const latestK = kValues[kValues.length - 1] ?? 50;
  const recentKs = kValues.slice(-dPeriod);
  const d = recentKs.reduce((a, b) => a + b, 0) / Math.max(1, recentKs.length);
  return { k: latestK, d };
}

function computeAtrSeries(candles: NxeCandle[], period = 14): number[] {
  if (candles.length < 2) return [0];
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    const c = candles[i];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    trs.push(tr);
  }
  return computeEmaSeries(trs, period);
}

function computeAdx(candles: NxeCandle[], period = 14): { adx: number; plusDi: number; minusDi: number } {
  if (candles.length < period * 2) return { adx: 18, plusDi: 20, minusDi: 20 };
  const trs: number[] = [];
  const plusDms: number[] = [];
  const minusDms: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
    trs.push(tr);
    plusDms.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDms.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }

  const smoothTr = computeEmaSeries(trs, period);
  const smoothPlus = computeEmaSeries(plusDms, period);
  const smoothMinus = computeEmaSeries(minusDms, period);

  const dxSeries: number[] = [];
  let lastPlusDi = 20;
  let lastMinusDi = 20;

  for (let i = 0; i < smoothTr.length; i++) {
    const trVal = Math.max(1e-9, smoothTr[i]);
    const pDi = (smoothPlus[i] / trVal) * 100;
    const mDi = (smoothMinus[i] / trVal) * 100;
    const sum = Math.max(1e-9, pDi + mDi);
    dxSeries.push((Math.abs(pDi - mDi) / sum) * 100);
    lastPlusDi = pDi;
    lastMinusDi = mDi;
  }

  const adxSeries = computeEmaSeries(dxSeries, period);
  const adx = adxSeries[adxSeries.length - 1] ?? 18;
  return {
    adx: Math.min(100, Math.max(0, adx)),
    plusDi: lastPlusDi,
    minusDi: lastMinusDi,
  };
}

function detectRsiDivergence(candles: NxeCandle[], rsiSeries: number[]): 'BULLISH' | 'BEARISH' | 'NONE' {
  if (candles.length < 24 || rsiSeries.length !== candles.length) return 'NONE';
  const start = Math.max(2, candles.length - 26);
  const swingLows: Array<{ idx: number; price: number; rsi: number }> = [];
  const swingHighs: Array<{ idx: number; price: number; rsi: number }> = [];

  for (let i = start; i < candles.length - 2; i++) {
    const c = candles[i];
    if (c.low <= candles[i - 1].low && c.low <= candles[i + 1].low) {
      swingLows.push({ idx: i, price: c.low, rsi: rsiSeries[i] });
    }
    if (c.high >= candles[i - 1].high && c.high >= candles[i + 1].high) {
      swingHighs.push({ idx: i, price: c.high, rsi: rsiSeries[i] });
    }
  }

  if (swingLows.length >= 2) {
    const prev = swingLows[swingLows.length - 2];
    const last = swingLows[swingLows.length - 1];
    if (candles.length - 1 - last.idx <= 6 && last.price < prev.price && last.rsi > prev.rsi + 2.5 && last.rsi < 48) {
      return 'BULLISH';
    }
  }
  if (swingHighs.length >= 2) {
    const prev = swingHighs[swingHighs.length - 2];
    const last = swingHighs[swingHighs.length - 1];
    if (candles.length - 1 - last.idx <= 6 && last.price > prev.price && last.rsi < prev.rsi - 2.5 && last.rsi > 52) {
      return 'BEARISH';
    }
  }
  return 'NONE';
}

function detectPatterns(candles: NxeCandle[]): {
  bullishPoints: number;
  bearishPoints: number;
  label: string;
  priceActionBull: number;
  priceActionBear: number;
  priceActionNote: string;
} {
  if (candles.length < 5) {
    return {
      bullishPoints: 0,
      bearishPoints: 0,
      label: 'Insufficient candles',
      priceActionBull: 0,
      priceActionBear: 0,
      priceActionNote: 'Waiting for bars',
    };
  }
  const c3 = candles[candles.length - 4];
  const c2 = candles[candles.length - 3];
  const c1 = candles[candles.length - 2];
  const c0 = candles[candles.length - 1];

  const body0 = Math.abs(c0.close - c0.open);
  const range0 = Math.max(1e-9, c0.high - c0.low);
  const upperWick0 = c0.high - Math.max(c0.open, c0.close);
  const lowerWick0 = Math.min(c0.open, c0.close) - c0.low;
  const isBull0 = c0.close > c0.open;
  const isBear0 = c0.close < c0.open;

  const body1 = Math.abs(c1.close - c1.open);
  const range1 = Math.max(1e-9, c1.high - c1.low);
  const upperWick1 = c1.high - Math.max(c1.open, c1.close);
  const lowerWick1 = Math.min(c1.open, c1.close) - c1.low;
  const isBull1 = c1.close > c1.open;
  const isBear1 = c1.close < c1.open;

  const body2 = Math.abs(c2.close - c2.open);
  const range2 = Math.max(1e-9, c2.high - c2.low);
  const isBull2 = c2.close > c2.open;
  const isBear2 = c2.close < c2.open;

  let bullishPoints = 0;
  let bearishPoints = 0;
  let paBull = 0;
  let paBear = 0;
  const labels: string[] = [];
  const paNotes: string[] = [];

  // 1. Bullish / Bearish Engulfing
  if (isBull1 && isBear2 && c1.close > c2.open && c1.open <= c2.close && body1 > body2 * 1.05) {
    bullishPoints += 12;
    labels.push('Bullish Engulfing');
  } else if (isBear1 && isBull2 && c1.close < c2.open && c1.open >= c2.close && body1 > body2 * 1.05) {
    bearishPoints += 12;
    labels.push('Bearish Engulfing');
  }

  // 2. Morning Star / Evening Star (3-bar reversal)
  const mid2Bull = c2.open - body2 * 0.5;
  const mid2Bear = c2.open + body2 * 0.5;
  if (c3.close < c3.open && body2 / range2 < 0.35 && isBull1 && c1.close > (c3.open + c3.close) / 2) {
    bullishPoints += 11;
    labels.push('Morning Star');
  } else if (c3.close > c3.open && body2 / range2 < 0.35 && isBear1 && c1.close < (c3.open + c3.close) / 2) {
    bearishPoints += 11;
    labels.push('Evening Star');
  }

  // 3. Piercing Line / Dark Cloud Cover
  if (isBear2 && isBull1 && c1.open < c2.close && c1.close > mid2Bull && c1.close < c2.open) {
    bullishPoints += 8;
    labels.push('Piercing Line');
  } else if (isBull2 && isBear1 && c1.open > c2.close && c1.close < mid2Bear && c1.close > c2.open) {
    bearishPoints += 8;
    labels.push('Dark Cloud Cover');
  }

  // 4. Pin Bar / Hammer / Shooting Star
  if (lowerWick1 >= body1 * 1.9 && upperWick1 <= body1 * 0.75 && lowerWick1 / range1 >= 0.5) {
    bullishPoints += 11;
    paBull += 5;
    labels.push('Hammer / Pin Bar');
    paNotes.push('Buyer Wick Absorption');
  } else if (upperWick1 >= body1 * 1.9 && lowerWick1 <= body1 * 0.75 && upperWick1 / range1 >= 0.5) {
    bearishPoints += 11;
    paBear += 5;
    labels.push('Shooting Star');
    paNotes.push('Seller Wick Rejection');
  }

  // Live forming wick pressure
  if (lowerWick0 >= body0 * 1.7 && lowerWick0 / range0 >= 0.45) {
    paBull += 4;
    paNotes.push('Live Lower Wick Reject');
  } else if (upperWick0 >= body0 * 1.7 && upperWick0 / range0 >= 0.45) {
    paBear += 4;
    paNotes.push('Live Upper Wick Reject');
  }

  // 5. Three White Soldiers / Three Black Crows
  if (isBull2 && isBull1 && isBull0 && c0.close > c1.close && c1.close > c2.close && body1 / range1 > 0.45) {
    bullishPoints += 9;
    paBull += 4;
    labels.push('3 White Soldiers');
  } else if (isBear2 && isBear1 && isBear0 && c0.close < c1.close && c1.close < c2.close && body1 / range1 > 0.45) {
    bearishPoints += 9;
    paBear += 4;
    labels.push('3 Black Crows');
  }

  // 6. Strong directional candle / Marubozu / 2-bar continuation
  if (isBull1 && body1 / range1 >= 0.56) {
    bullishPoints += body1 / range1 >= 0.72 ? 8 : 6;
    paBull += 4;
    if (labels.length === 0) labels.push(body1 / range1 >= 0.72 ? 'Bullish Marubozu' : 'Strong Bullish Impulse');
    paNotes.push('Impulsive Demand Leg');
  } else if (isBear1 && body1 / range1 >= 0.56) {
    bearishPoints += body1 / range1 >= 0.72 ? 8 : 6;
    paBear += 4;
    if (labels.length === 0) labels.push(body1 / range1 >= 0.72 ? 'Bearish Marubozu' : 'Strong Bearish Impulse');
    paNotes.push('Impulsive Supply Leg');
  }

  // Breakout over prior bar high/low
  if (isBull1 && c1.close > c2.high && c0.close >= c1.open) {
    paBull += 4;
    if (paNotes.length === 0) paNotes.push('Bar High Breakout');
  } else if (isBear1 && c1.close < c2.low && c0.close <= c1.open) {
    paBear += 4;
    if (paNotes.length === 0) paNotes.push('Bar Low Breakdown');
  }

  // 7. Inside Bar Breakout
  const insidePrev = c1.high <= c2.high && c1.low >= c2.low;
  if (insidePrev && c0.close > c2.high) {
    paBull += 5;
    paNotes.push('Inside-Bar Upside Break');
  } else if (insidePrev && c0.close < c2.low) {
    paBear += 5;
    paNotes.push('Inside-Bar Downside Break');
  }

  // 8. Doji Indecision Filter
  if (body1 / range1 < 0.13 && lowerWick1 < range1 * 0.48 && upperWick1 < range1 * 0.48) {
    bullishPoints = Math.max(0, bullishPoints - 5);
    bearishPoints = Math.max(0, bearishPoints - 5);
    labels.push('Doji Indecision');
  }

  return {
    bullishPoints: Math.min(15, bullishPoints),
    bearishPoints: Math.min(15, bearishPoints),
    label: labels.length > 0 ? labels.slice(0, 2).join(' + ') : 'Standard Price Bars',
    priceActionBull: Math.min(8, paBull),
    priceActionBear: Math.min(8, paBear),
    priceActionNote: paNotes.length > 0 ? paNotes[0] : isBull0 ? 'Active Bid Stepping' : isBear0 ? 'Active Offer Stepping' : 'Balanced Orderflow',
  };
}

function analyzeMarketStructureAndFib(candles: NxeCandle[], price: number, atr: number): {
  structure: MarketAnalysisDiagnostics['indicators']['marketStructure'];
  structBull: number;
  structBear: number;
  fibBull: number;
  fibBear: number;
  fibGoldenZone: boolean;
  fibRetracePct: number;
  support: number | null;
  resistance: number | null;
  srBull: number;
  srBear: number;
  srContext: string;
} {
  const window = candles.slice(-70);
  const swingLows: Array<{ idx: number; val: number }> = [];
  const swingHighs: Array<{ idx: number; val: number }> = [];

  for (let i = 2; i < window.length - 2; i++) {
    const c = window[i];
    if (c.low <= window[i - 1].low && c.low <= window[i - 2].low && c.low <= window[i + 1].low && c.low <= window[i + 2].low) {
      swingLows.push({ idx: i, val: c.low });
    }
    if (c.high >= window[i - 1].high && c.high >= window[i - 2].high && c.high >= window[i + 1].high && c.high >= window[i + 2].high) {
      swingHighs.push({ idx: i, val: c.high });
    }
  }

  const safeAtr = Math.max(atr, price * 0.0002);

  // Cluster S/R zones to prioritize multi-touch key levels
  const supportsBelow = swingLows.filter((s) => s.val <= price + safeAtr * 0.35).sort((a, b) => b.val - a.val);
  const resistancesAbove = swingHighs.filter((s) => s.val >= price - safeAtr * 0.35).sort((a, b) => a.val - b.val);

  const support = supportsBelow[0]?.val ?? (window.length > 0 ? Math.min(...window.map((w) => w.low)) : null);
  const resistance = resistancesAbove[0]?.val ?? (window.length > 0 ? Math.max(...window.map((w) => w.high)) : null);

  let srBull = 4;
  let srBear = 4;
  const notes: string[] = [];

  if (support !== null) {
    const touches = swingLows.filter((s) => Math.abs(s.val - support) <= safeAtr * 0.45).length;
    const dist = (price - support) / safeAtr;
    if (dist >= -0.25 && dist <= 0.9) {
      srBull += touches >= 2 ? 7 : 5;
      srBear = Math.max(0, srBear - 3);
      notes.push(touches >= 2 ? `Key Multi-Touch Support (${touches}x)` : 'Near Support Zone');
    } else if (dist > 0.9 && dist <= 2.4) {
      srBull += 3;
    }
  }

  if (resistance !== null) {
    const touches = swingHighs.filter((s) => Math.abs(s.val - resistance) <= safeAtr * 0.45).length;
    const dist = (resistance - price) / safeAtr;
    if (dist >= -0.25 && dist <= 0.9) {
      srBear += touches >= 2 ? 7 : 5;
      srBull = Math.max(0, srBull - 3);
      notes.push(touches >= 2 ? `Key Multi-Touch Resistance (${touches}x)` : 'Near Resistance Zone');
    } else if (dist > 0.9 && dist <= 2.4) {
      srBear += 3;
    }
    if (dist > 1.2) srBull += 3; // Clean upside room before next resistance barrier
  } else {
    srBull += 3;
  }
  if (support !== null && (price - support) / safeAtr > 1.2) {
    srBear += 3; // Clean downside room before next support barrier
  } else if (support === null) {
    srBear += 3;
  }

  // Market Structure (HH/HL, LH/LL, BOS, CHoCH)
  let structure: MarketAnalysisDiagnostics['indicators']['marketStructure'] = 'CONSOLIDATION';
  let structBull = 0;
  let structBear = 0;

  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const h1 = swingHighs[swingHighs.length - 2].val;
    const h2 = swingHighs[swingHighs.length - 1].val;
    const l1 = swingLows[swingLows.length - 2].val;
    const l2 = swingLows[swingLows.length - 1].val;

    if (price > h2 && (price - h2) / safeAtr < 1.8) {
      structure = l2 < l1 ? 'CHOCH_REVERSAL' : 'BOS_BULLISH';
      structBull += 6;
      notes.push(structure === 'BOS_BULLISH' ? 'Bullish BOS' : 'Bullish CHoCH');
    } else if (price < l2 && (l2 - price) / safeAtr < 1.8) {
      structure = h2 > h1 ? 'CHOCH_REVERSAL' : 'BOS_BEARISH';
      structBear += 6;
      notes.push(structure === 'BOS_BEARISH' ? 'Bearish BOS' : 'Bearish CHoCH');
    } else if (h2 > h1 && l2 > l1) {
      structure = 'UPTREND_HH_HL';
      structBull += 5;
    } else if (h2 < h1 && l2 < l1) {
      structure = 'DOWNTREND_LH_LL';
      structBear += 5;
    }
  }

  // Fibonacci Retracement over recent major leg
  const recentHighObj = swingHighs[swingHighs.length - 1] ?? {
    idx: window.length - 2,
    val: Math.max(...window.slice(-30).map((c) => c.high)),
  };
  const recentLowObj = swingLows[swingLows.length - 1] ?? {
    idx: window.length - 2,
    val: Math.min(...window.slice(-30).map((c) => c.low)),
  };

  const legSpan = Math.max(1e-9, recentHighObj.val - recentLowObj.val);
  let fibBull = 0;
  let fibBear = 0;
  let fibGoldenZone = false;
  let fibRetracePct = 0;

  if (recentHighObj.idx > recentLowObj.idx) {
    // Upswing leg -> retracement down from high
    const retrace = (recentHighObj.val - price) / legSpan;
    fibRetracePct = Math.round(Math.max(0, Math.min(1.5, retrace)) * 1000) / 10;
    if (retrace >= 0.36 && retrace <= 0.65) {
      fibGoldenZone = retrace >= 0.48 && retrace <= 0.65;
      fibBull = fibGoldenZone ? 4 : 2;
      notes.push(`Fib ${Math.round(retrace * 100)}% Support`);
    }
  } else {
    // Downswing leg -> retracement up from low
    const retrace = (price - recentLowObj.val) / legSpan;
    fibRetracePct = Math.round(Math.max(0, Math.min(1.5, retrace)) * 1000) / 10;
    if (retrace >= 0.36 && retrace <= 0.65) {
      fibGoldenZone = retrace >= 0.48 && retrace <= 0.65;
      fibBear = fibGoldenZone ? 4 : 2;
      notes.push(`Fib ${Math.round(retrace * 100)}% Resist`);
    }
  }

  return {
    structure,
    structBull,
    structBear,
    fibBull,
    fibBear,
    fibGoldenZone,
    fibRetracePct,
    support,
    resistance,
    srBull: Math.min(12, srBull),
    srBear: Math.min(12, srBear),
    srContext: notes.length > 0 ? notes.slice(0, 2).join(' · ') : 'Mid-Range Clearance',
  };
}

function synthesizeHigherTimeframe(candles: NxeCandle[], factor = 3): NxeCandle[] {
  if (candles.length < factor * 10) return [];
  const out: NxeCandle[] = [];
  for (let i = 0; i + factor <= candles.length; i += factor) {
    const chunk = candles.slice(i, i + factor);
    out.push({
      time: chunk[0].time,
      open: chunk[0].open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1].close,
    });
  }
  return out;
}

function analyzeVolumeProxy(candles: NxeCandle[]): {
  bias: 'BUY_PRESSURE' | 'SELL_PRESSURE' | 'BALANCED';
  ratio: number;
  bullPoints: number;
  bearPoints: number;
  note: string;
} {
  if (candles.length < 20) {
    return { bias: 'BALANCED', ratio: 1, bullPoints: 0, bearPoints: 0, note: 'Neutral flow' };
  }
  const recent = candles.slice(-22);
  const vols = recent.map((c) => {
    const rawVol = (c as NxeCandle & { volume?: number }).volume;
    if (typeof rawVol === 'number' && rawVol > 0) return rawVol;
    const range = Math.max(1e-9, c.high - c.low);
    const bodyRatio = Math.abs(c.close - c.open) / range;
    return range * (0.4 + bodyRatio * 0.8);
  });

  const avgVol = vols.slice(0, 18).reduce((a, b) => a + b, 0) / 18;
  const lastVol = (vols[vols.length - 1] + vols[vols.length - 2]) / 2;
  const ratio = avgVol > 0 ? lastVol / avgVol : 1;

  let buyFlow = 0;
  let sellFlow = 0;
  for (let i = recent.length - 6; i < recent.length; i++) {
    const c = recent[i];
    const v = vols[i];
    if (c.close > c.open) buyFlow += v;
    else if (c.close < c.open) sellFlow += v;
  }

  const totalFlow = Math.max(1e-9, buyFlow + sellFlow);
  const netPct = ((buyFlow - sellFlow) / totalFlow) * 100;

  if (netPct >= 22 && ratio >= 0.85) {
    return {
      bias: 'BUY_PRESSURE',
      ratio,
      bullPoints: ratio >= 1.25 ? 4 : 3,
      bearPoints: 0,
      note: `Accumulation ${ratio.toFixed(2)}x (${Math.round(netPct)}% Buy)`,
    };
  }
  if (netPct <= -22 && ratio >= 0.85) {
    return {
      bias: 'SELL_PRESSURE',
      ratio,
      bullPoints: 0,
      bearPoints: ratio >= 1.25 ? 4 : 3,
      note: `Distribution ${ratio.toFixed(2)}x (${Math.round(Math.abs(netPct))}% Sell)`,
    };
  }

  return {
    bias: 'BALANCED',
    ratio,
    bullPoints: 1,
    bearPoints: 1,
    note: `Balanced activity ${ratio.toFixed(2)}x`,
  };
}

function analyzePsychology(candles: NxeCandle[], price: number, precision: number, rsi14: number, atr: number): {
  state: string;
  bullPenalty: number;
  bearPenalty: number;
  bullBoost: number;
  bearBoost: number;
} {
  const last6 = candles.slice(-6);
  let consecBull = 0;
  let consecBear = 0;
  for (let i = last6.length - 1; i >= 0; i--) {
    if (last6[i].close > last6[i].open && consecBear === 0) consecBull++;
    else if (last6[i].close < last6[i].open && consecBull === 0) consecBear++;
    else break;
  }

  // Round psychological price check (.000 / .500)
  const scale = 10 ** Math.max(0, precision - 2);
  const scaled = price * scale;
  const distToRound = Math.abs(scaled - Math.round(scaled)) / scale;
  const nearPsychLevel = atr > 0 && distToRound <= atr * 0.25;

  if (consecBull >= 5 && rsi14 >= 74) {
    return {
      state: 'FOMO Overbought Trap (Exhaustion Risk)',
      bullPenalty: 8,
      bearPenalty: 0,
      bullBoost: 0,
      bearBoost: 3,
    };
  }
  if (consecBear >= 5 && rsi14 <= 26) {
    return {
      state: 'Panic Capitulation (Bounce Watch)',
      bullPenalty: 0,
      bearPenalty: 8,
      bullBoost: 3,
      bearBoost: 0,
    };
  }

  return {
    state: nearPsychLevel ? 'Near Psychological Round Level' : 'Disciplined Crowd Sentiment',
    bullPenalty: 0,
    bearPenalty: 0,
    bullBoost: 2,
    bearBoost: 2,
  };
}

// Strategy 16: Institutional VWAP Anchor (Volume-Weighted Fair Value)
function analyzeVwapAnchor(candles: NxeCandle[], price: number, atr14: number): {
  vwap: number;
  bullPoints: number;
  bearPoints: number;
  signal: 'CALL' | 'PUT' | 'NEUTRAL';
  summary: string;
} {
  const slice = candles.slice(-30);
  if (slice.length < 10) {
    return { vwap: price, bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'VWAP warming' };
  }
  let pvSum = 0;
  let vSum = 0;
  for (const c of slice) {
    const typical = (c.high + c.low + c.close) / 3;
    const range = Math.max(1e-9, c.high - c.low);
    const weight = range * (0.5 + Math.abs(c.close - c.open) / range);
    pvSum += typical * weight;
    vSum += weight;
  }
  const vwap = vSum > 0 ? pvSum / vSum : price;
  const distAtr = atr14 > 0 ? (price - vwap) / atr14 : 0;
  const last = slice[slice.length - 1];

  if (price > vwap && (distAtr <= 0.75 || (last.low <= vwap && last.close > vwap))) {
    return {
      vwap,
      bullPoints: last.low <= vwap && last.close > vwap ? 5 : 3,
      bearPoints: 0,
      signal: 'CALL',
      summary: last.low <= vwap ? 'VWAP Bullish Reclaim' : `Above VWAP (+${distAtr.toFixed(2)} ATR)`,
    };
  }
  if (price < vwap && (distAtr >= -0.75 || (last.high >= vwap && last.close < vwap))) {
    return {
      vwap,
      bullPoints: 0,
      bearPoints: last.high >= vwap && last.close < vwap ? 5 : 3,
      signal: 'PUT',
      summary: last.high >= vwap ? 'VWAP Bearish Rejection' : `Below VWAP (${distAtr.toFixed(2)} ATR)`,
    };
  }
  return {
    vwap,
    bullPoints: price > vwap ? 2 : 0,
    bearPoints: price < vwap ? 2 : 0,
    signal: price > vwap ? 'CALL' : price < vwap ? 'PUT' : 'NEUTRAL',
    summary: `Extended vs VWAP (${distAtr.toFixed(2)} ATR)`,
  };
}

// Strategy 17: SMC Liquidity Sweep & Fair Value Gap (Stop-Hunt Reversal)
function detectLiquiditySweepAndFvg(candles: NxeCandle[], atr14: number): {
  bullPoints: number;
  bearPoints: number;
  signal: 'CALL' | 'PUT' | 'NEUTRAL';
  summary: string;
} {
  if (candles.length < 15) {
    return { bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'No liquidity sweep' };
  }
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  const c2 = candles[candles.length - 3];
  const lookback = candles.slice(-14, -2);
  const priorLow = Math.min(...lookback.map((c) => c.low));
  const priorHigh = Math.max(...lookback.map((c) => c.high));

  let bullPoints = 0;
  let bearPoints = 0;
  const notes: string[] = [];

  if ((c0.low < priorLow && c0.close > priorLow) || (c1.low < priorLow && c1.close > priorLow && c0.close >= c1.open)) {
    bullPoints += 5;
    notes.push('Sell-side Liquidity Sweep');
  }
  if ((c0.high > priorHigh && c0.close < priorHigh) || (c1.high > priorHigh && c1.close < priorHigh && c0.close <= c1.open)) {
    bearPoints += 5;
    notes.push('Buy-side Liquidity Sweep');
  }

  // Bullish or Bearish Fair Value Gap (FVG) reaction
  if (c2 && atr14 > 0) {
    if (c0.low > c2.high && c0.low - c2.high >= atr14 * 0.12 && c0.close > c0.open) {
      bullPoints += 3;
      notes.push('Bullish FVG Imbalance');
    }
    if (c0.high < c2.low && c2.low - c0.high >= atr14 * 0.12 && c0.close < c0.open) {
      bearPoints += 3;
      notes.push('Bearish FVG Imbalance');
    }
  }

  const signal = bullPoints > bearPoints ? 'CALL' : bearPoints > bullPoints ? 'PUT' : 'NEUTRAL';
  return {
    bullPoints,
    bearPoints,
    signal,
    summary: notes.length > 0 ? notes.join(' · ') : 'Balanced Orderflow',
  };
}

// Strategy 18: EMA9/21 Trend Pullback Sniper (High-Win-Rate Binary Continuation)
function analyzeEmaPullbackSniper(
  candles: NxeCandle[],
  ema9: number,
  ema21: number,
  ema50: number,
  atr14: number,
): {
  bullPoints: number;
  bearPoints: number;
  signal: 'CALL' | 'PUT' | 'NEUTRAL';
  summary: string;
} {
  if (candles.length < 4) {
    return { bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'Waiting pullback' };
  }
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  const tol = atr14 * 0.25;

  if (ema9 > ema21 && ema21 >= ema50 * 0.9995) {
    const touchedRibbon = c0.low <= ema9 + tol || c1.low <= ema9 + tol || c1.low <= ema21 + tol;
    if (touchedRibbon && c0.close > c0.open && c0.close > ema9) {
      return {
        bullPoints: 6,
        bearPoints: 0,
        signal: 'CALL',
        summary: 'EMA9/21 Bullish Pullback Sniper',
      };
    }
    if (c0.close > ema9 && c0.close > c0.open) {
      return { bullPoints: 3, bearPoints: 0, signal: 'CALL', summary: 'Aligned above EMA9 Ribbon' };
    }
  }

  if (ema9 < ema21 && ema21 <= ema50 * 1.0005) {
    const touchedRibbon = c0.high >= ema9 - tol || c1.high >= ema9 - tol || c1.high >= ema21 - tol;
    if (touchedRibbon && c0.close < c0.open && c0.close < ema9) {
      return {
        bullPoints: 0,
        bearPoints: 6,
        signal: 'PUT',
        summary: 'EMA9/21 Bearish Pullback Sniper',
      };
    }
    if (c0.close < ema9 && c0.close < c0.open) {
      return { bullPoints: 0, bearPoints: 3, signal: 'PUT', summary: 'Aligned below EMA9 Ribbon' };
    }
  }

  return { bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'No clean EMA pullback' };
}

// Strategy 19: CCI(20) + Williams %R(14) Dual-Oscillator Confirmation
function computeCciAndWilliamsR(candles: NxeCandle[]): {
  cci: number;
  willR: number;
  bullPoints: number;
  bearPoints: number;
  signal: 'CALL' | 'PUT' | 'NEUTRAL';
  summary: string;
} {
  if (candles.length < 22) {
    return { cci: 0, willR: -50, bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'CCI/W%R neutral' };
  }
  const cciSlice = candles.slice(-20);
  const tps = cciSlice.map((c) => (c.high + c.low + c.close) / 3);
  const smaTp = tps.reduce((a, b) => a + b, 0) / tps.length;
  const meanDev = tps.reduce((s, v) => s + Math.abs(v - smaTp), 0) / tps.length;
  const cci = meanDev > 0 ? (tps[tps.length - 1] - smaTp) / (0.015 * meanDev) : 0;

  const wrSlice = candles.slice(-14);
  const hh = Math.max(...wrSlice.map((c) => c.high));
  const ll = Math.min(...wrSlice.map((c) => c.low));
  const curClose = candles[candles.length - 1].close;
  const willR = hh - ll > 0 ? ((hh - curClose) / (hh - ll)) * -100 : -50;

  let bullPoints = 0;
  let bearPoints = 0;
  if (cci > 20 && cci < 165 && willR > -75 && willR < -12) bullPoints = 4;
  else if (cci < -100 && willR < -80) bullPoints = 2; // oversold turn watch

  if (cci < -20 && cci > -165 && willR < -25 && willR > -88) bearPoints = 4;
  else if (cci > 100 && willR > -20) bearPoints = 2; // overbought turn watch

  const signal = bullPoints > bearPoints ? 'CALL' : bearPoints > bullPoints ? 'PUT' : 'NEUTRAL';
  return {
    cci,
    willR,
    bullPoints,
    bearPoints,
    signal,
    summary: `CCI ${cci.toFixed(0)} · %R ${willR.toFixed(0)}`,
  };
}

// Strategy 20: Heikin-Ashi Momentum Flow & Close Conviction
function analyzeHeikinAshiFlow(candles: NxeCandle[]): {
  bullPoints: number;
  bearPoints: number;
  signal: 'CALL' | 'PUT' | 'NEUTRAL';
  summary: string;
} {
  if (candles.length < 6) {
    return { bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'HA neutral' };
  }
  const slice = candles.slice(-8);
  const ha: Array<{ open: number; close: number; high: number; low: number }> = [];
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen = i === 0 ? (c.open + c.close) / 2 : (ha[i - 1].open + ha[i - 1].close) / 2;
    ha.push({
      open: haOpen,
      close: haClose,
      high: Math.max(c.high, haOpen, haClose),
      low: Math.min(c.low, haOpen, haClose),
    });
  }
  const last = ha[ha.length - 1];
  const prev = ha[ha.length - 2];
  const c0 = slice[slice.length - 1];
  const range0 = Math.max(1e-9, c0.high - c0.low);
  const closePos = (c0.close - c0.low) / range0;

  if (last.close > last.open && prev.close > prev.open && closePos >= 0.58) {
    const noLowerWick = last.open - last.low <= (last.close - last.open) * 0.25;
    return {
      bullPoints: noLowerWick ? 4 : 3,
      bearPoints: 0,
      signal: 'CALL',
      summary: noLowerWick ? 'Strong HA Bullish Trend (No Lower Wick)' : 'HA Bullish Momentum Flow',
    };
  }
  if (last.close < last.open && prev.close < prev.open && closePos <= 0.42) {
    const noUpperWick = last.high - last.open <= (last.open - last.close) * 0.25;
    return {
      bullPoints: 0,
      bearPoints: noUpperWick ? 4 : 3,
      signal: 'PUT',
      summary: noUpperWick ? 'Strong HA Bearish Trend (No Upper Wick)' : 'HA Bearish Momentum Flow',
    };
  }
  return { bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'HA Transition / Indecision' };
}

export function analyzeMarketCandles(params: {
  market: NxeMarket;
  candles: NxeCandle[];
  precision: number;
  currentPrice: number;
  tfSec: number;
  config: ScannerConfigRow;
  higherTfCandles?: NxeCandle[];
}): MarketAnalysisDiagnostics {
  const { market, candles, precision, currentPrice, tfSec, config, higherTfCandles } = params;
  const tfLabel = formatTimeframeLabel(tfSec);
  const nowSec = Math.floor(Date.now() / 1000);

  // Trigger async background calendar refresh if stale so Fundamental Analysis stays warm
  warmEconomicCalendarCache();

  // 1. Data Completeness
  let validBars = 0;
  let nonFlatBars = 0;
  let monotonicGaps = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const validNums =
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.open > 0 &&
      c.high >= Math.max(c.open, c.close) &&
      c.low <= Math.min(c.open, c.close);
    if (validNums) validBars += 1;
    if (c.high > c.low) nonFlatBars += 1;
    if (i > 0 && c.time > candles[i - 1].time && c.time - candles[i - 1].time <= tfSec * 3) {
      monotonicGaps += 1;
    }
  }
  const barRatio = candles.length > 0 ? validBars / candles.length : 0;
  const continuityRatio = candles.length > 1 ? monotonicGaps / (candles.length - 1) : 0;
  const nonFlatRatio = candles.length > 0 ? nonFlatBars / candles.length : 0;
  const completenessPct = Math.round((barRatio * 0.5 + continuityRatio * 0.3 + nonFlatRatio * 0.2) * 100);
  const completenessValid = candles.length >= config.min_candles && completenessPct >= 88;

  // 2. Freshness
  const latestCandle = candles[candles.length - 1];
  const latestCandleTime = latestCandle ? latestCandle.time : 0;
  const lagSeconds = latestCandleTime > 0 ? Math.max(0, nowSec - latestCandleTime) : 99999;
  const maxAllowedLag = Math.round(tfSec * config.max_staleness_multiplier + 20);
  const fresh = latestCandleTime > 0 && lagSeconds <= maxAllowedLag;

  const price = currentPrice > 0 ? currentPrice : latestCandle?.close ?? 0;

  // 3. Moving Average Ribbon (EMA9, EMA21, EMA50) + ADX(14) Trend Strength
  const closes = candles.map((c) => c.close);
  const ema9Series = computeEmaSeries(closes, 9);
  const ema21Series = computeEmaSeries(closes, 21);
  const ema50Series = computeEmaSeries(closes, 50);

  const ema9 = ema9Series[ema9Series.length - 1] ?? price;
  const ema21 = ema21Series[ema21Series.length - 1] ?? price;
  const ema50 = ema50Series[ema50Series.length - 1] ?? price;
  const ema21Prev = ema21Series[Math.max(0, ema21Series.length - 6)] ?? ema21;
  const adxInfo = computeAdx(candles, 14);

  let trendBull = 0;
  let trendBear = 0;
  let trendBias: 'BULLISH' | 'BEARISH' | 'RANGING' = 'RANGING';

  if (ema9 > ema21 && ema21 > ema50) {
    trendBull += 13;
    trendBias = 'BULLISH';
  } else if (ema9 > ema21) {
    trendBull += 8;
    trendBias = 'BULLISH';
  }

  if (ema9 < ema21 && ema21 < ema50) {
    trendBear += 13;
    trendBias = 'BEARISH';
  } else if (ema9 < ema21) {
    trendBear += 8;
    trendBias = 'BEARISH';
  }

  if (price > ema9 && ema21 > ema21Prev) trendBull += 4;
  if (price < ema9 && ema21 < ema21Prev) trendBear += 4;

  // ADX Directional Strength Boost
  if (adxInfo.adx >= 20) {
    if (adxInfo.plusDi > adxInfo.minusDi + 3) trendBull += 4;
    else if (adxInfo.minusDi > adxInfo.plusDi + 3) trendBear += 4;
  }

  // 4. Multi-Timeframe (MTF) Analysis (provided HTF or synthesized 3x HTF)
  const effectiveHtf =
    higherTfCandles && higherTfCandles.length >= 20 ? higherTfCandles : synthesizeHigherTimeframe(candles, 3);
  let mtfTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (effectiveHtf.length >= 12) {
    const hCloses = effectiveHtf.map((c) => c.close);
    const hEma9 = computeEmaSeries(hCloses, 9);
    const hEma21 = computeEmaSeries(hCloses, 21);
    const h9 = hEma9[hEma9.length - 1];
    const h21 = hEma21[hEma21.length - 1];
    if (h9 > h21) {
      mtfTrend = 'BULLISH';
      trendBull += 4;
    } else if (h9 < h21) {
      mtfTrend = 'BEARISH';
      trendBear += 4;
    }
  }
  trendBull = Math.min(25, trendBull);
  trendBear = Math.min(25, trendBear);

  // 5. Candlestick Patterns & Price Action
  const pattern = detectPatterns(candles);
  const patternBull = Math.min(20, pattern.bullishPoints + pattern.priceActionBull);
  const patternBear = Math.min(20, pattern.bearishPoints + pattern.priceActionBear);

  // 6. Momentum: RSI(14) + Divergence + MACD(12,26,9) + Stochastic + ROC5
  const rsiSeries = computeRsiSeries(closes, 14);
  const rsi14 = rsiSeries[rsiSeries.length - 1] ?? 50;
  const rsiDivergence = detectRsiDivergence(candles, rsiSeries);
  const macd = computeMacd(closes);
  const stoch = computeStochastic(candles, 14, 3);
  const prev5 = closes[Math.max(0, closes.length - 6)] ?? price;
  const roc5Pct = prev5 > 0 ? ((price - prev5) / prev5) * 100 : 0;

  let momBull = 0;
  let momBear = 0;

  if (rsi14 >= 50 && rsi14 <= 72) momBull += 8;
  else if (rsi14 > 72 && rsi14 <= 78) momBull += 4;
  else if (rsi14 <= 50 && rsi14 >= 28) momBear += 8;
  else if (rsi14 < 28 && rsi14 >= 22) momBear += 4;

  if (rsiDivergence === 'BULLISH') momBull += 6;
  if (rsiDivergence === 'BEARISH') momBear += 6;

  if (macd.crossedUp || (macd.histogram > 0 && macd.histogram >= macd.prevHistogram)) {
    momBull += macd.crossedUp ? 6 : 5;
  } else if (macd.crossedDown || (macd.histogram < 0 && macd.histogram <= macd.prevHistogram)) {
    momBear += macd.crossedDown ? 6 : 5;
  }

  if (stoch.k > stoch.d && stoch.k < 82) momBull += 4;
  if (stoch.k < stoch.d && stoch.k > 18) momBear += 4;
  if (roc5Pct > 0.005) momBull += 2;
  if (roc5Pct < -0.005) momBear += 2;

  momBull = Math.min(20, momBull);
  momBear = Math.min(20, momBear);

  // 7. Volatility (ATR14) & Bollinger Bands (20,2)
  const atrSeries = computeAtrSeries(candles, 14);
  const atr14 = atrSeries[atrSeries.length - 1] ?? 0;
  const medianAtrWindow = atrSeries.slice(-30).slice().sort((a, b) => a - b);
  const medianAtr = medianAtrWindow[Math.floor(medianAtrWindow.length / 2)] || atr14 || 1e-9;
  const atrRatio = medianAtr > 0 ? atr14 / medianAtr : 1;

  const bbSlice = closes.slice(-20);
  const bbMean = bbSlice.reduce((a, b) => a + b, 0) / Math.max(1, bbSlice.length);
  const bbStd = Math.sqrt(bbSlice.reduce((s, v) => s + (v - bbMean) ** 2, 0) / Math.max(1, bbSlice.length));
  const bbUpper = bbMean + bbStd * 2;
  const bbLower = bbMean - bbStd * 2;
  const bbWidthPct = bbMean > 0 ? ((bbStd * 4) / bbMean) * 100 : 0;
  const bbSpan = Math.max(1e-9, bbUpper - bbLower);
  const bbPercentB = (price - bbLower) / bbSpan;
  const bbSqueeze = bbWidthPct > 0 && bbWidthPct < 0.14;

  let volatilityRegime: MarketAnalysisDiagnostics['indicators']['volatilityRegime'] = 'OPTIMAL';
  let volBaseScore = 7;
  if (atr14 <= 0 || atrRatio < 0.35) {
    volatilityRegime = 'DEAD_FLAT';
    volBaseScore = 1;
  } else if (atrRatio > 2.6) {
    volatilityRegime = 'EXTREME_SPIKE';
    volBaseScore = 1;
  } else if (bbSqueeze) {
    volatilityRegime = 'SQUEEZE';
    volBaseScore = 5;
  } else if (atrRatio >= 0.65 && atrRatio <= 1.85) {
    volatilityRegime = 'OPTIMAL';
    volBaseScore = 7;
  } else {
    volatilityRegime = 'EXPANSION';
    volBaseScore = 5;
  }

  // 8. Market Structure + Support & Resistance + Fibonacci + Bollinger Confluence
  const srFib = analyzeMarketStructureAndFib(candles, price, atr14);
  let bbBull = 0;
  let bbBear = 0;
  if (bbPercentB <= 0.22 && price >= bbLower - atr14 * 0.3) bbBull += 3;
  else if (bbPercentB >= 0.52 && bbPercentB <= 0.85 && trendBias === 'BULLISH') bbBull += 2;
  if (bbPercentB >= 0.78 && price <= bbUpper + atr14 * 0.3) bbBear += 3;
  else if (bbPercentB <= 0.48 && bbPercentB >= 0.15 && trendBias === 'BEARISH') bbBear += 2;

  const srTotalBull = Math.min(20, srFib.srBull + srFib.structBull + srFib.fibBull + bbBull);
  const srTotalBear = Math.min(20, srFib.srBear + srFib.structBear + srFib.fibBear + bbBear);

  // 9. Volume Analysis + Market Psychology + Fundamental News Bias
  const volProxy = analyzeVolumeProxy(candles);
  const psych = analyzePsychology(candles, price, precision, rsi14, atr14);
  const fundamental = getFundamentalAssessment(market.symbol, market.marketType);

  const volPsychFundBull = Math.max(
    0,
    Math.min(15, volProxy.bullPoints + Math.round(fundamental.bullPoints / 2) + psych.bullBoost - psych.bullPenalty) +
      Math.round(volBaseScore * 0.65),
  );
  const volPsychFundBear = Math.max(
    0,
    Math.min(15, volProxy.bearPoints + Math.round(fundamental.bearPoints / 2) + psych.bearBoost - psych.bearPenalty) +
      Math.round(volBaseScore * 0.65),
  );

  // 9.5 Strategies 16-20: Institutional VWAP, SMC Liquidity Sweep/FVG, EMA Pullback Sniper, CCI+%R, Heikin-Ashi Flow
  const vwapRes = analyzeVwapAnchor(candles, price, atr14);
  const smcRes = detectLiquiditySweepAndFvg(candles, atr14);
  const sniperRes = analyzeEmaPullbackSniper(candles, ema9, ema21, ema50, atr14);
  const cciWrRes = computeCciAndWilliamsR(candles);
  const haRes = analyzeHeikinAshiFlow(candles);

  const instBull = Math.min(18, vwapRes.bullPoints + smcRes.bullPoints + sniperRes.bullPoints + cciWrRes.bullPoints + haRes.bullPoints);
  const instBear = Math.min(18, vwapRes.bearPoints + smcRes.bearPoints + sniperRes.bearPoints + cciWrRes.bearPoints + haRes.bearPoints);

  // Trend + Momentum + Institutional alignment calibration bonus
  const bullAlignmentBonus = trendBull >= 10 && momBull >= 10 && instBull >= 6 ? 4 : 0;
  const bearAlignmentBonus = trendBear >= 10 && momBear >= 10 && instBear >= 6 ? 4 : 0;

  const bullRaw = trendBull + patternBull + momBull + srTotalBull + Math.min(15, volPsychFundBull) + instBull + bullAlignmentBonus;
  const bearRaw = trendBear + patternBear + momBear + srTotalBear + Math.min(15, volPsychFundBear) + instBear + bearAlignmentBonus;

  const payoutPenalty = market.payout < config.min_payout ? Math.min(20, (config.min_payout - market.payout) * 1.5) : 0;
  const qualityPenalty = (!fresh ? 25 : 0) + (!completenessValid ? 25 : 0) + (fundamental.highImpactWindow ? 18 : 0);

  // 10. Anti-Exhaustion, 3-Bar Pullback, Counter-Wick Trap, S/R Wall & Chop Accuracy Filters
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  const c2 = candles[candles.length - 3];
  let bullTrapPenalty = 0;
  let bearTrapPenalty = 0;
  const accuracyNotes: string[] = [];

  if (c0 && c1 && atr14 > 0) {
    const r0 = Math.max(1e-9, c0.high - c0.low);
    const b0 = Math.abs(c0.close - c0.open);
    const uWick0 = c0.high - Math.max(c0.open, c0.close);
    const lWick0 = Math.min(c0.open, c0.close) - c0.low;
    const r1 = Math.max(1e-9, c1.high - c1.low);
    const b1 = Math.abs(c1.close - c1.open);
    const uWick1 = c1.high - Math.max(c1.open, c1.close);
    const lWick1 = Math.min(c1.open, c1.close) - c1.low;

    // Upper-wick rejection or oversized green spike hurts CALL continuation
    if (
      (c0.close > c0.open && b0 > atr14 * 2.15) ||
      uWick0 > Math.max(b0 * 1.4, r0 * 0.48) ||
      uWick1 > Math.max(b1 * 1.5, r1 * 0.5)
    ) {
      bullTrapPenalty += 8;
      accuracyNotes.push('Upper-wick/exhaustion guard (-CALL)');
    }

    // Lower-wick rejection or oversized red spike hurts PUT continuation
    if (
      (c0.close < c0.open && b0 > atr14 * 2.15) ||
      lWick0 > Math.max(b0 * 1.4, r0 * 0.48) ||
      lWick1 > Math.max(b1 * 1.5, r1 * 0.5)
    ) {
      bearTrapPenalty += 8;
      accuracyNotes.push('Lower-wick/exhaustion guard (-PUT)');
    }

    // 3-candle same-direction exhaustion & overextension pullback guard (prevents 4th-bar bounce losses)
    if (c2) {
      const threeBull = c0.close > c0.open && c1.close > c1.open && c2.close > c2.open;
      const threeBear = c0.close < c0.open && c1.close < c1.open && c2.close < c2.open;
      if (threeBull && (price > ema9 + atr14 * 0.85 || (b0 < b1 * 0.72 && rsi14 >= 60))) {
        bullTrapPenalty += 7;
        accuracyNotes.push('3-bar bullish extension pullback guard (-CALL)');
      }
      if (threeBear && (price < ema9 - atr14 * 0.85 || (b0 < b1 * 0.72 && rsi14 <= 40))) {
        bearTrapPenalty += 7;
        accuracyNotes.push('3-bar bearish extension bounce guard (-PUT)');
      }
    }
  }

  // S/R wall + structure guard: avoid shorting directly into multi-touch support or buying directly into resistance
  const srLower = srFib.srContext.toLowerCase();
  if (srLower.includes('support') && !srLower.includes('bearish bos')) {
    if (srFib.structure === 'UPTREND_HH_HL') {
      bearTrapPenalty += 9;
    } else if (srLower.includes('multi-touch support')) {
      bearTrapPenalty += 6;
    }
  }
  if (srLower.includes('resistance') && !srLower.includes('bullish bos')) {
    if (srFib.structure === 'DOWNTREND_LH_LL') {
      bullTrapPenalty += 9;
    } else if (srLower.includes('multi-touch resistance')) {
      bullTrapPenalty += 6;
    }
  }

  // Tangled sideways chop guard
  const emaTangled = atr14 > 0 && Math.abs(ema9 - ema21) < atr14 * 0.11 && adxInfo.adx < 17;
  const chopPenalty = emaTangled ? 7 : 0;

  // Counter-HTF guard unless backed by strong RSI Divergence
  if (mtfTrend === 'BEARISH' && ema21 < ema50 && rsiDivergence !== 'BULLISH') {
    bullTrapPenalty += 6;
  }
  if (mtfTrend === 'BULLISH' && ema21 > ema50 && rsiDivergence !== 'BEARISH') {
    bearTrapPenalty += 6;
  }

  const bullScore = Math.max(0, Math.min(100, Math.round(bullRaw - payoutPenalty - qualityPenalty - bullTrapPenalty - chopPenalty)));
  const bearScore = Math.max(0, Math.min(100, Math.round(bearRaw - payoutPenalty - qualityPenalty - bearTrapPenalty - chopPenalty)));

  const directionalMargin = Math.abs(bullScore - bearScore);
  const direction: SignalDirection | 'NEUTRAL' =
    directionalMargin < 8 ? 'NEUTRAL' : bullScore > bearScore ? 'CALL' : 'PUT';

  const bestScore = Math.max(bullScore, bearScore);
  const isCall = direction === 'CALL';

  const breakdown = {
    trendScore: isCall ? trendBull : trendBear,
    patternScore: isCall ? patternBull : patternBear,
    momentumScore: isCall ? momBull : momBear,
    supportResistanceScore: isCall ? srTotalBull : srTotalBear,
    volatilityScore: Math.min(15, isCall ? volPsychFundBull : volPsychFundBear),
    payoutPenalty: Math.round(payoutPenalty),
    qualityPenalty: qualityPenalty + chopPenalty + (isCall ? bullTrapPenalty : bearTrapPenalty),
  };

  // Quality Gates
  const rejectionReasons: string[] = [];
  if (!fresh) rejectionReasons.push(`Stale market data (${lagSeconds}s lag > ${maxAllowedLag}s limit)`);
  if (!completenessValid) {
    rejectionReasons.push(`Incomplete candle history (${candles.length}/${config.min_candles} bars, ${completenessPct}% valid)`);
  }
  if (fundamental.highImpactWindow) {
    rejectionReasons.push(`High-impact news blackout: ${fundamental.summary}`);
  }
  if (market.payout < config.min_payout) {
    rejectionReasons.push(`Payout ${market.payout}% below ${config.min_payout}% minimum`);
  }
  if (direction === 'NEUTRAL') {
    rejectionReasons.push(`Directional conflict (CALL ${bullScore} vs PUT ${bearScore})`);
  }
  if (bestScore < config.min_score) {
    rejectionReasons.push(`Calibrated score ${bestScore} below ${config.min_score} threshold`);
  }
  if (atrRatio > 2.8) {
    rejectionReasons.push(`Excessive volatility spike (ATR ratio ${atrRatio.toFixed(2)}x)`);
  }
  if (volatilityRegime === 'DEAD_FLAT') {
    rejectionReasons.push('Dead-flat low volatility chop detected');
  }
  if (emaTangled) {
    rejectionReasons.push('Sideways EMA tangle chop filtered for higher accuracy');
  }

  const qualified = rejectionReasons.length === 0;
  const category: SignalCategory = bestScore >= config.sure_shot_min_score ? 'SURE_SHOT' : 'STANDARD';

  // Full 20-Strategy A-to-Z Diagnostic Matrix
  const strategyMatrix: StrategyFactor[] = [
    {
      id: 'technical',
      name: '1. Technical Confluence',
      signal: direction,
      strength: bestScore,
      summary: `Unified 20-strategy score ${bestScore}/100 (Edge +${directionalMargin})`,
    },
    {
      id: 'fundamental',
      name: '2. Fundamental & News',
      signal: fundamental.highImpactWindow
        ? 'CAUTION'
        : fundamental.bias === 'BULLISH'
          ? 'CALL'
          : fundamental.bias === 'BEARISH'
            ? 'PUT'
            : 'NEUTRAL',
      strength: fundamental.highImpactWindow ? 15 : fundamental.bias === 'NEUTRAL' ? 50 : 80,
      summary: fundamental.summary,
    },
    {
      id: 'price_action',
      name: '3. Price Action',
      signal: pattern.priceActionBull > pattern.priceActionBear ? 'CALL' : pattern.priceActionBear > pattern.priceActionBull ? 'PUT' : 'NEUTRAL',
      strength: Math.min(100, Math.max(pattern.priceActionBull, pattern.priceActionBear) * 16),
      summary: pattern.priceActionNote,
    },
    {
      id: 'market_structure',
      name: '4. Market Structure',
      signal: srFib.structBull > srFib.structBear ? 'CALL' : srFib.structBear > srFib.structBull ? 'PUT' : 'NEUTRAL',
      strength: srFib.structure === 'CONSOLIDATION' ? 40 : 85,
      summary: srFib.structure.replace(/_/g, ' '),
    },
    {
      id: 'support_resistance',
      name: '5. Support & Resistance',
      signal: srFib.srBull > srFib.srBear ? 'CALL' : srFib.srBear > srFib.srBull ? 'PUT' : 'NEUTRAL',
      strength: Math.min(100, Math.max(srFib.srBull, srFib.srBear) * 8),
      summary: srFib.srContext,
    },
    {
      id: 'trend_adx',
      name: '6. Trend & ADX(14)',
      signal: adxInfo.adx < 16 ? 'CAUTION' : adxInfo.plusDi > adxInfo.minusDi ? 'CALL' : 'PUT',
      strength: Math.round(Math.min(100, adxInfo.adx * 2.5)),
      summary: `ADX ${adxInfo.adx.toFixed(1)} · +DI ${adxInfo.plusDi.toFixed(1)} / -DI ${adxInfo.minusDi.toFixed(1)}`,
    },
    {
      id: 'candlestick',
      name: '7. Candlestick Patterns',
      signal: pattern.bullishPoints > pattern.bearishPoints ? 'CALL' : pattern.bearishPoints > pattern.bullishPoints ? 'PUT' : 'NEUTRAL',
      strength: Math.min(100, Math.max(pattern.bullishPoints, pattern.bearishPoints) * 7),
      summary: pattern.label,
    },
    {
      id: 'volume',
      name: '8. Volume & Tick Flow',
      signal: volProxy.bias === 'BUY_PRESSURE' ? 'CALL' : volProxy.bias === 'SELL_PRESSURE' ? 'PUT' : 'NEUTRAL',
      strength: Math.min(100, Math.round(volProxy.ratio * 65)),
      summary: volProxy.note,
    },
    {
      id: 'rsi_macd',
      name: '9. RSI(14) & MACD',
      signal:
        rsiDivergence === 'BULLISH' || (rsi14 >= 52 && macd.histogram > 0)
          ? 'CALL'
          : rsiDivergence === 'BEARISH' || (rsi14 <= 48 && macd.histogram < 0)
            ? 'PUT'
            : 'NEUTRAL',
      strength: Math.round(Math.abs(rsi14 - 50) * 2.5 + (macd.crossedUp || macd.crossedDown ? 35 : 15)),
      summary: `RSI ${rsi14.toFixed(1)}${rsiDivergence !== 'NONE' ? ` (${rsiDivergence} Div)` : ''} · MACD Hist ${macd.histogram >= 0 ? '+' : ''}${macd.histogram.toFixed(precision)}`,
    },
    {
      id: 'moving_averages',
      name: '10. Moving Avg (9/21/50)',
      signal: ema9 > ema21 && ema21 > ema50 ? 'CALL' : ema9 < ema21 && ema21 < ema50 ? 'PUT' : ema9 > ema21 ? 'CALL' : 'PUT',
      strength: ema9 > ema21 && ema21 > ema50 ? 92 : ema9 < ema21 && ema21 < ema50 ? 92 : 64,
      summary: ema9 > ema21 && ema21 > ema50 ? 'Golden Ribbon Bullish' : ema9 < ema21 && ema21 < ema50 ? 'Death Ribbon Bearish' : 'EMA 9/21 Crossover Zone',
    },
    {
      id: 'bollinger',
      name: '11. Bollinger Bands',
      signal: bbBull > bbBear ? 'CALL' : bbBear > bbBull ? 'PUT' : bbSqueeze ? 'CAUTION' : 'NEUTRAL',
      strength: Math.round(Math.min(100, Math.abs(bbPercentB - 0.5) * 160)),
      summary: `%B ${(bbPercentB * 100).toFixed(0)}% · Width ${bbWidthPct.toFixed(3)}%${bbSqueeze ? ' (Squeeze)' : ''}`,
    },
    {
      id: 'fibonacci',
      name: '12. Fibonacci Levels',
      signal: srFib.fibBull > srFib.fibBear ? 'CALL' : srFib.fibBear > srFib.fibBull ? 'PUT' : 'NEUTRAL',
      strength: srFib.fibGoldenZone ? 88 : srFib.fibBull > 0 || srFib.fibBear > 0 ? 68 : 40,
      summary: `${srFib.fibRetracePct.toFixed(1)}% Retrace${srFib.fibGoldenZone ? ' (Golden Zone)' : ''}`,
    },
    {
      id: 'volatility',
      name: '13. Volatility (ATR)',
      signal: volatilityRegime === 'EXTREME_SPIKE' || volatilityRegime === 'DEAD_FLAT' ? 'CAUTION' : direction,
      strength: volatilityRegime === 'OPTIMAL' ? 88 : volatilityRegime === 'EXPANSION' ? 70 : 30,
      summary: `${volatilityRegime} (${atrRatio.toFixed(2)}x median ATR)`,
    },
    {
      id: 'mtf',
      name: '14. Multi-Timeframe (MTF)',
      signal: mtfTrend === 'BULLISH' ? 'CALL' : mtfTrend === 'BEARISH' ? 'PUT' : 'NEUTRAL',
      strength: mtfTrend === 'NEUTRAL' ? 40 : 85,
      summary: `HTF Trend: ${mtfTrend}`,
    },
    {
      id: 'psychology',
      name: '15. Market Psychology',
      signal: psych.bullPenalty > 0 || psych.bearPenalty > 0 ? 'CAUTION' : direction,
      strength: psych.bullPenalty > 0 || psych.bearPenalty > 0 ? 25 : 80,
      summary: psych.state,
    },
    {
      id: 'vwap_anchor',
      name: '16. VWAP Institutional Anchor',
      signal: vwapRes.signal,
      strength: vwapRes.bullPoints >= 5 || vwapRes.bearPoints >= 5 ? 88 : vwapRes.signal === 'NEUTRAL' ? 40 : 72,
      summary: vwapRes.summary,
    },
    {
      id: 'smc_liquidity',
      name: '17. Liquidity Sweep & FVG',
      signal: smcRes.signal,
      strength: smcRes.bullPoints >= 5 || smcRes.bearPoints >= 5 ? 90 : smcRes.signal === 'NEUTRAL' ? 40 : 74,
      summary: smcRes.summary,
    },
    {
      id: 'ema_pullback_sniper',
      name: '18. EMA Pullback Sniper',
      signal: sniperRes.signal,
      strength: sniperRes.bullPoints >= 6 || sniperRes.bearPoints >= 6 ? 92 : sniperRes.signal === 'NEUTRAL' ? 40 : 72,
      summary: sniperRes.summary,
    },
    {
      id: 'cci_williams',
      name: '19. CCI(20) + Williams %R',
      signal: cciWrRes.signal,
      strength: cciWrRes.bullPoints >= 4 || cciWrRes.bearPoints >= 4 ? 82 : 48,
      summary: cciWrRes.summary,
    },
    {
      id: 'heikin_ashi',
      name: '20. Heikin-Ashi Flow',
      signal: haRes.signal,
      strength: haRes.bullPoints >= 4 || haRes.bearPoints >= 4 ? 88 : haRes.signal === 'NEUTRAL' ? 42 : 74,
      summary: haRes.summary,
    },
  ];

  const supportingEvidence: string[] = [];
  if (direction !== 'NEUTRAL') {
    supportingEvidence.push(`Structure & Trend: ${srFib.structure.replace(/_/g, ' ')} · MTF ${mtfTrend} · ADX ${adxInfo.adx.toFixed(1)}`);
    supportingEvidence.push(`Candlestick & PA: ${pattern.label} · ${pattern.priceActionNote}`);
    supportingEvidence.push(`RSI & MACD: RSI(14) ${rsi14.toFixed(1)}${rsiDivergence !== 'NONE' ? ` [${rsiDivergence} DIV]` : ''} · MACD ${macd.histogram >= 0 ? '+' : ''}${macd.histogram.toFixed(precision)} · ${cciWrRes.summary}`);
    supportingEvidence.push(`Sniper & SMC: ${sniperRes.summary} · ${smcRes.summary} · ${vwapRes.summary}`);
    supportingEvidence.push(`S/R & Fib: ${srFib.srContext}${srFib.fibGoldenZone ? ` · Fib ${srFib.fibRetracePct}% Golden Zone` : ''} · ${haRes.summary}`);
    supportingEvidence.push(`Macro & Psych: ${fundamental.summary} · ${psych.state}`);
  }

  return {
    symbol: market.symbol,
    name: market.name,
    marketType: market.marketType,
    payout: market.payout,
    price,
    precision,
    timeframeSec: tfSec,
    timeframeLabel: tfLabel,
    direction,
    score: bestScore,
    directionalMargin,
    category,
    qualified,
    rejectionReasons,
    freshness: {
      fresh,
      lagSeconds,
      latestCandleTime,
    },
    completeness: {
      candleCount: candles.length,
      completenessPct,
      valid: completenessValid,
    },
    breakdown,
    indicators: {
      trendBias,
      ema9,
      ema21,
      ema50,
      rsi14,
      stochK: stoch.k,
      stochD: stoch.d,
      atr14,
      atrRatio,
      bbWidthPct,
      patternDetected: pattern.label,
      supportLevel: srFib.support,
      resistanceLevel: srFib.resistance,
      srContext: srFib.srContext,
      roc5Pct,
      adx14: adxInfo.adx,
      plusDi: adxInfo.plusDi,
      minusDi: adxInfo.minusDi,
      macdLine: macd.macdLine,
      macdSignal: macd.signalLine,
      macdHist: macd.histogram,
      rsiDivergence,
      bbUpper,
      bbLower,
      bbPercentB,
      bbSqueeze,
      marketStructure: srFib.structure,
      fibGoldenZone: srFib.fibGoldenZone,
      fibRetracePct: srFib.fibRetracePct,
      volumeBias: volProxy.bias,
      volumeRatio: volProxy.ratio,
      mtfTrend,
      psychologyState: psych.state,
      fundamentalBias: fundamental.bias,
      fundamentalNote: fundamental.summary,
      volatilityRegime,
    },
    strategyMatrix,
    supportingEvidence,
    candles: candles.slice(-60),
    ema9Series: ema9Series.slice(-60),
    ema21Series: ema21Series.slice(-60),
  };
}

export function buildSignalScreenshot(analysis: MarketAnalysisDiagnostics, signalId: string, timestampSec: number): string {
  if (analysis.direction === 'NEUTRAL') return '';
  return generateMarketScreenshotSvg({
    symbol: analysis.symbol,
    marketName: analysis.name,
    direction: analysis.direction,
    timeframeLabel: analysis.timeframeLabel,
    price: analysis.price,
    precision: analysis.precision,
    payout: analysis.payout,
    score: analysis.score,
    category: analysis.category,
    candles: analysis.candles,
    ema9: analysis.ema9Series,
    ema21: analysis.ema21Series,
    supportLevel: analysis.indicators.supportLevel,
    resistanceLevel: analysis.indicators.resistanceLevel,
    timestampSec,
    signalId,
  });
}
