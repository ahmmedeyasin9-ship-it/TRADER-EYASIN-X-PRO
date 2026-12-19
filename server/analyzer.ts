import type { NxeCandle, NxeMarket } from './nxeClient.ts';
import type { ScannerConfigRow, SignalCategory, SignalDirection } from './db.ts';
import { getEconomicCalendar, getFundamentalAssessment, warmEconomicCalendarCache } from './newsService.ts';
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
    totalStrategies: number;
    agreedStrategies: number;
    opposingStrategies: number;
    consensusPct: number;
    choppinessIndex: number;
    kaufmanEr: number;
    hurstExponent: number;
    selfAuditWinRate: number | null;
    otcTrapRisk: 'LOW' | 'MEDIUM' | 'HIGH';
    mtfConfirmed: boolean;
    geminiVerified?: boolean;
    geminiModel?: string;
    geminiVerdict?: 'CALL' | 'PUT' | 'NEUTRAL';
    geminiNote?: string;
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

export function getHigherTimeframeSec(tfSec: number): number {
  if (tfSec <= 30) return 180;
  if (tfSec <= 60) return 300;
  if (tfSec <= 120) return 300;
  if (tfSec <= 300) return 900;
  if (tfSec <= 900) return 3600;
  return 3600;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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

function computeSmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    const denom = Math.min(i + 1, period);
    out.push(sum / denom);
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
  prev2Histogram: number;
  crossedUp: boolean;
  crossedDown: boolean;
} {
  if (closes.length < 30) {
    return {
      macdLine: 0,
      signalLine: 0,
      histogram: 0,
      prevHistogram: 0,
      prev2Histogram: 0,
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
  const prev2Histogram = (macdSeries[n - 2] ?? prevMacd) - (signalSeries[n - 2] ?? prevSignal);

  return {
    macdLine,
    signalLine,
    histogram,
    prevHistogram,
    prev2Histogram,
    crossedUp: prevHistogram <= 0 && histogram > 0,
    crossedDown: prevHistogram >= 0 && histogram < 0,
  };
}

function computeStochastic(candles: NxeCandle[], kPeriod = 14, dPeriod = 3): { k: number; d: number; prevK: number } {
  if (candles.length < kPeriod + dPeriod) return { k: 50, d: 50, prevK: 50 };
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
  const prevK = kValues[kValues.length - 2] ?? latestK;
  const recentKs = kValues.slice(-dPeriod);
  const d = recentKs.reduce((a, b) => a + b, 0) / Math.max(1, recentKs.length);
  return { k: latestK, d, prevK };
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
    adx: clamp(adx, 0, 100),
    plusDi: lastPlusDi,
    minusDi: lastMinusDi,
  };
}

function detectRsiDivergence(candles: NxeCandle[], rsiSeries: number[]): 'BULLISH' | 'BEARISH' | 'NONE' {
  if (candles.length < 24 || rsiSeries.length !== candles.length) return 'NONE';
  const start = Math.max(2, candles.length - 28);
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

  if (isBull1 && isBear2 && c1.close > c2.open && c1.open <= c2.close && body1 > body2 * 1.05) {
    bullishPoints += 12;
    labels.push('Bullish Engulfing');
  } else if (isBear1 && isBull2 && c1.close < c2.open && c1.open >= c2.close && body1 > body2 * 1.05) {
    bearishPoints += 12;
    labels.push('Bearish Engulfing');
  }

  const mid2Bull = c2.open - body2 * 0.5;
  const mid2Bear = c2.open + body2 * 0.5;
  if (c3.close < c3.open && body2 / range2 < 0.35 && isBull1 && c1.close > (c3.open + c3.close) / 2) {
    bullishPoints += 11;
    labels.push('Morning Star');
  } else if (c3.close > c3.open && body2 / range2 < 0.35 && isBear1 && c1.close < (c3.open + c3.close) / 2) {
    bearishPoints += 11;
    labels.push('Evening Star');
  }

  if (isBear2 && isBull1 && c1.open < c2.close && c1.close > mid2Bull && c1.close < c2.open) {
    bullishPoints += 8;
    labels.push('Piercing Line');
  } else if (isBull2 && isBear1 && c1.open > c2.close && c1.close < mid2Bear && c1.close > c2.open) {
    bearishPoints += 8;
    labels.push('Dark Cloud Cover');
  }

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

  if (lowerWick0 >= body0 * 1.7 && lowerWick0 / range0 >= 0.45) {
    paBull += 4;
    paNotes.push('Live Lower Wick Reject');
  } else if (upperWick0 >= body0 * 1.7 && upperWick0 / range0 >= 0.45) {
    paBear += 4;
    paNotes.push('Live Upper Wick Reject');
  }

  if (isBull2 && isBull1 && isBull0 && c0.close > c1.close && c1.close > c2.close && body1 / range1 > 0.45) {
    bullishPoints += 9;
    paBull += 4;
    labels.push('3 White Soldiers');
  } else if (isBear2 && isBear1 && isBear0 && c0.close < c1.close && c1.close < c2.close && body1 / range1 > 0.45) {
    bearishPoints += 9;
    paBear += 4;
    labels.push('3 Black Crows');
  }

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

  if (isBull1 && c1.close > c2.high && c0.close >= c1.open) {
    paBull += 4;
    if (paNotes.length === 0) paNotes.push('Bar High Breakout');
  } else if (isBear1 && c1.close < c2.low && c0.close <= c1.open) {
    paBear += 4;
    if (paNotes.length === 0) paNotes.push('Bar Low Breakdown');
  }

  const insidePrev = c1.high <= c2.high && c1.low >= c2.low;
  if (insidePrev && c0.close > c2.high) {
    paBull += 5;
    paNotes.push('Inside-Bar Upside Break');
  } else if (insidePrev && c0.close < c2.low) {
    paBear += 5;
    paNotes.push('Inside-Bar Downside Break');
  }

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
  swingHighs: Array<{ idx: number; val: number }>;
  swingLows: Array<{ idx: number; val: number }>;
} {
  const window = candles.slice(-90);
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
    if (dist > 1.2) srBull += 3;
  } else {
    srBull += 3;
  }
  if (support !== null && (price - support) / safeAtr > 1.2) {
    srBear += 3;
  } else if (support === null) {
    srBear += 3;
  }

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
    const retrace = (recentHighObj.val - price) / legSpan;
    fibRetracePct = Math.round(clamp(retrace, 0, 1.5) * 1000) / 10;
    if (retrace >= 0.36 && retrace <= 0.65) {
      fibGoldenZone = retrace >= 0.48 && retrace <= 0.65;
      fibBull = fibGoldenZone ? 4 : 2;
      notes.push(`Fib ${Math.round(retrace * 100)}% Support`);
    }
  } else {
    const retrace = (price - recentLowObj.val) / legSpan;
    fibRetracePct = Math.round(clamp(retrace, 0, 1.5) * 1000) / 10;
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
    swingHighs,
    swingLows,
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

function getBarVolumeProxy(c: NxeCandle): number {
  const rawVol = (c as NxeCandle & { volume?: number }).volume;
  if (typeof rawVol === 'number' && rawVol > 0) return rawVol;
  const range = Math.max(1e-9, c.high - c.low);
  const bodyRatio = Math.abs(c.close - c.open) / range;
  return range * (0.4 + bodyRatio * 0.8);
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
  const vols = recent.map(getBarVolumeProxy);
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
  nearRoundLevel: boolean;
  roundPrice: number;
} {
  const last6 = candles.slice(-6);
  let consecBull = 0;
  let consecBear = 0;
  for (let i = last6.length - 1; i >= 0; i--) {
    if (last6[i].close > last6[i].open && consecBear === 0) consecBull++;
    else if (last6[i].close < last6[i].open && consecBull === 0) consecBear++;
    else break;
  }

  const scale = 10 ** Math.max(0, precision - 2);
  const scaled = price * scale;
  const roundPrice = Math.round(scaled) / scale;
  const distToRound = Math.abs(scaled - Math.round(scaled)) / scale;
  const nearRoundLevel = atr > 0 && distToRound <= atr * 0.28;

  if (consecBull >= 5 && rsi14 >= 72) {
    return {
      state: 'FOMO Overbought Trap (Exhaustion Risk)',
      bullPenalty: 9,
      bearPenalty: 0,
      bullBoost: 0,
      bearBoost: 3,
      nearRoundLevel,
      roundPrice,
    };
  }
  if (consecBear >= 5 && rsi14 <= 28) {
    return {
      state: 'Panic Capitulation (Bounce Watch)',
      bullPenalty: 0,
      bearPenalty: 9,
      bullBoost: 3,
      bearBoost: 0,
      nearRoundLevel,
      roundPrice,
    };
  }

  return {
    state: nearRoundLevel ? 'Near Psychological Round Level' : 'Disciplined Crowd Sentiment',
    bullPenalty: 0,
    bearPenalty: 0,
    bullBoost: 2,
    bearBoost: 2,
    nearRoundLevel,
    roundPrice,
  };
}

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
    const weight = getBarVolumeProxy(c);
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
      return { bullPoints: 6, bearPoints: 0, signal: 'CALL', summary: 'EMA9/21 Bullish Pullback Sniper' };
    }
    if (c0.close > ema9 && c0.close > c0.open) {
      return { bullPoints: 3, bearPoints: 0, signal: 'CALL', summary: 'Aligned above EMA9 Ribbon' };
    }
  }

  if (ema9 < ema21 && ema21 <= ema50 * 1.0005) {
    const touchedRibbon = c0.high >= ema9 - tol || c1.high >= ema9 - tol || c1.high >= ema21 - tol;
    if (touchedRibbon && c0.close < c0.open && c0.close < ema9) {
      return { bullPoints: 0, bearPoints: 6, signal: 'PUT', summary: 'EMA9/21 Bearish Pullback Sniper' };
    }
    if (c0.close < ema9 && c0.close < c0.open) {
      return { bullPoints: 0, bearPoints: 3, signal: 'PUT', summary: 'Aligned below EMA9 Ribbon' };
    }
  }

  return { bullPoints: 0, bearPoints: 0, signal: 'NEUTRAL', summary: 'No clean EMA pullback' };
}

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
  else if (cci < -100 && willR < -80) bullPoints = 2;

  if (cci < -20 && cci > -165 && willR < -25 && willR > -88) bearPoints = 4;
  else if (cci > 100 && willR > -20) bearPoints = 2;

  const signal = bullPoints > bearPoints ? 'CALL' : bearPoints > bullPoints ? 'PUT' : 'NEUTRAL';
  return { cci, willR, bullPoints, bearPoints, signal, summary: `CCI ${cci.toFixed(0)} · %R ${willR.toFixed(0)}` };
}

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

// ============================================================================
// STRATEGIES 21-60: INSTITUTIONAL, STATISTICAL & OTC-ALGORITHM QUANT SYSTEMS
// ============================================================================

function computeIchimoku(candles: NxeCandle[], price: number): StrategyFactor {
  if (candles.length < 52) {
    return { id: 'ichimoku', name: '21. Ichimoku Kumo Cloud', signal: 'NEUTRAL', strength: 45, summary: 'Cloud warming' };
  }
  const midHL = (slice: NxeCandle[]) => (Math.max(...slice.map((c) => c.high)) + Math.min(...slice.map((c) => c.low))) / 2;
  const tenkan = midHL(candles.slice(-9));
  const kijun = midHL(candles.slice(-26));
  const spanA = (tenkan + kijun) / 2;
  const spanB = midHL(candles.slice(-52));
  const cloudTop = Math.max(spanA, spanB);
  const cloudBottom = Math.min(spanA, spanB);

  if (price > cloudTop && tenkan >= kijun) {
    return { id: 'ichimoku', name: '21. Ichimoku Kumo Cloud', signal: 'CALL', strength: 88, summary: 'Above Kumo · Bullish TK Cross' };
  }
  if (price < cloudBottom && tenkan <= kijun) {
    return { id: 'ichimoku', name: '21. Ichimoku Kumo Cloud', signal: 'PUT', strength: 88, summary: 'Below Kumo · Bearish TK Cross' };
  }
  if (price >= cloudBottom && price <= cloudTop) {
    return { id: 'ichimoku', name: '21. Ichimoku Kumo Cloud', signal: 'CAUTION', strength: 35, summary: 'Inside Kumo Cloud (Chop Risk)' };
  }
  return {
    id: 'ichimoku',
    name: '21. Ichimoku Kumo Cloud',
    signal: tenkan > kijun ? 'CALL' : 'PUT',
    strength: 62,
    summary: tenkan > kijun ? 'TK Bullish Bias' : 'TK Bearish Bias',
  };
}

function computeSupertrend(candles: NxeCandle[], atrPeriod = 10, mult = 3.0): StrategyFactor {
  if (candles.length < atrPeriod + 8) {
    return { id: 'supertrend', name: '22. Supertrend ATR(10,3)', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const atr = computeAtrSeries(candles, atrPeriod);
  let upperBand = 0;
  let lowerBand = 0;
  let bull = true;
  let prevBull = true;

  for (let i = 1; i < candles.length; i++) {
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const rawUpper = hl2 + mult * atr[i];
    const rawLower = hl2 - mult * atr[i];
    upperBand = i === 1 || rawUpper < upperBand || candles[i - 1].close > upperBand ? rawUpper : upperBand;
    lowerBand = i === 1 || rawLower > lowerBand || candles[i - 1].close < lowerBand ? rawLower : lowerBand;
    prevBull = bull;
    if (bull && candles[i].close < lowerBand) bull = false;
    else if (!bull && candles[i].close > upperBand) bull = true;
  }

  const flipped = bull !== prevBull;
  return {
    id: 'supertrend',
    name: '22. Supertrend ATR(10,3)',
    signal: bull ? 'CALL' : 'PUT',
    strength: flipped ? 92 : 80,
    summary: flipped ? (bull ? 'Fresh Bullish Flip' : 'Fresh Bearish Flip') : bull ? 'Bullish Trailing Band' : 'Bearish Trailing Band',
  };
}

function computePsar(candles: NxeCandle[]): StrategyFactor {
  if (candles.length < 15) {
    return { id: 'psar', name: '23. Parabolic SAR', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  let bull = candles[1].close >= candles[0].close;
  let sar = bull ? candles[0].low : candles[0].high;
  let ep = bull ? candles[1].high : candles[1].low;
  let af = 0.02;
  let prevBull = bull;

  for (let i = 2; i < candles.length; i++) {
    const c = candles[i];
    prevBull = bull;
    sar = sar + af * (ep - sar);
    if (bull) {
      if (c.low < sar) {
        bull = false;
        sar = ep;
        ep = c.low;
        af = 0.02;
      } else {
        if (c.high > ep) {
          ep = c.high;
          af = Math.min(0.2, af + 0.02);
        }
        sar = Math.min(sar, candles[i - 1].low, candles[i - 2].low);
      }
    } else {
      if (c.high > sar) {
        bull = true;
        sar = ep;
        ep = c.high;
        af = 0.02;
      } else {
        if (c.low < ep) {
          ep = c.low;
          af = Math.min(0.2, af + 0.02);
        }
        sar = Math.max(sar, candles[i - 1].high, candles[i - 2].high);
      }
    }
  }

  return {
    id: 'psar',
    name: '23. Parabolic SAR',
    signal: bull ? 'CALL' : 'PUT',
    strength: bull !== prevBull ? 88 : 74,
    summary: bull !== prevBull ? (bull ? 'Fresh SAR Dot Flip Below' : 'Fresh SAR Dot Flip Above') : bull ? 'SAR Dots Below Price' : 'SAR Dots Above Price',
  };
}

function computeMacroEmaStrategy(closes: number[], price: number): StrategyFactor {
  const ema100Series = computeEmaSeries(closes, 100);
  const ema200Series = computeEmaSeries(closes, 200);
  const ema100 = ema100Series[ema100Series.length - 1] ?? price;
  const ema200 = ema200Series[ema200Series.length - 1] ?? price;
  if (price > ema100 && ema100 >= ema200) {
    return { id: 'macro_ema', name: '24. Macro EMA 100/200', signal: 'CALL', strength: 88, summary: 'Above Institutional EMA100/200' };
  }
  if (price < ema100 && ema100 <= ema200) {
    return { id: 'macro_ema', name: '24. Macro EMA 100/200', signal: 'PUT', strength: 88, summary: 'Below Institutional EMA100/200' };
  }
  return {
    id: 'macro_ema',
    name: '24. Macro EMA 100/200',
    signal: price >= ema100 ? 'CALL' : 'PUT',
    strength: 62,
    summary: price >= ema100 ? 'Above EMA100 Pivot' : 'Below EMA100 Pivot',
  };
}

function computeStochRsiFactor(rsiSeries: number[]): StrategyFactor {
  if (rsiSeries.length < 20) {
    return { id: 'stoch_rsi', name: '25. Stochastic RSI', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const kRaw: number[] = [];
  for (let i = 13; i < rsiSeries.length; i++) {
    const win = rsiSeries.slice(i - 13, i + 1);
    const hi = Math.max(...win);
    const lo = Math.min(...win);
    kRaw.push(hi - lo > 0 ? ((rsiSeries[i] - lo) / (hi - lo)) * 100 : 50);
  }
  const kSmooth = computeSmaSeries(kRaw, 3);
  const dSmooth = computeSmaSeries(kSmooth, 3);
  const k = kSmooth[kSmooth.length - 1] ?? 50;
  const d = dSmooth[dSmooth.length - 1] ?? 50;
  const signal = k > d && k < 85 ? 'CALL' : k < d && k > 15 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'stoch_rsi',
    name: '25. Stochastic RSI',
    signal,
    strength: Math.round(clamp(55 + Math.abs(k - d) * 1.4, 40, 92)),
    summary: `K ${k.toFixed(0)} / D ${d.toFixed(0)}`,
  };
}

function computeMfiProxyFactor(candles: NxeCandle[]): StrategyFactor {
  if (candles.length < 18) {
    return { id: 'mfi_proxy', name: '26. Money Flow (MFI 14)', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const slice = candles.slice(-16);
  let pos = 0;
  let neg = 0;
  for (let i = 1; i < slice.length; i++) {
    const tp = (slice[i].high + slice[i].low + slice[i].close) / 3;
    const prevTp = (slice[i - 1].high + slice[i - 1].low + slice[i - 1].close) / 3;
    const mf = tp * getBarVolumeProxy(slice[i]);
    if (tp > prevTp) pos += mf;
    else if (tp < prevTp) neg += mf;
  }
  const mfi = neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
  const signal = mfi >= 53 && mfi <= 78 ? 'CALL' : mfi <= 47 && mfi >= 22 ? 'PUT' : mfi > 82 || mfi < 18 ? 'CAUTION' : 'NEUTRAL';
  return {
    id: 'mfi_proxy',
    name: '26. Money Flow (MFI 14)',
    signal,
    strength: Math.round(clamp(Math.abs(mfi - 50) * 2.2 + 30, 30, 90)),
    summary: `MFI ${mfi.toFixed(1)}`,
  };
}

function computeMultiRocFactor(closes: number[], price: number): StrategyFactor {
  const r5 = closes.length > 5 ? ((price - closes[closes.length - 6]) / Math.max(1e-9, closes[closes.length - 6])) * 100 : 0;
  const r10 = closes.length > 10 ? ((price - closes[closes.length - 11]) / Math.max(1e-9, closes[closes.length - 11])) * 100 : 0;
  const r20 = closes.length > 20 ? ((price - closes[closes.length - 21]) / Math.max(1e-9, closes[closes.length - 21])) * 100 : 0;
  const signal = r5 > 0 && r10 > 0 && r20 > 0 ? 'CALL' : r5 < 0 && r10 < 0 && r20 < 0 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'multi_roc',
    name: '27. Multi-ROC (5/10/20)',
    signal,
    strength: signal === 'NEUTRAL' ? 45 : 84,
    summary: `5:${r5 >= 0 ? '+' : ''}${r5.toFixed(2)}% · 20:${r20 >= 0 ? '+' : ''}${r20.toFixed(2)}%`,
  };
}

function computeAwesomeOscillator(candles: NxeCandle[]): StrategyFactor {
  if (candles.length < 36) {
    return { id: 'awesome_osc', name: '28. Awesome Oscillator', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const mids = candles.map((c) => (c.high + c.low) / 2);
  const s5 = computeSmaSeries(mids, 5);
  const s34 = computeSmaSeries(mids, 34);
  const ao = s5[s5.length - 1] - s34[s34.length - 1];
  const prevAo = s5[s5.length - 2] - s34[s34.length - 2];
  const signal = ao > 0 && ao >= prevAo ? 'CALL' : ao < 0 && ao <= prevAo ? 'PUT' : 'NEUTRAL';
  return {
    id: 'awesome_osc',
    name: '28. Awesome Oscillator',
    signal,
    strength: signal === 'NEUTRAL' ? 45 : 78,
    summary: ao >= 0 ? `Bullish AO (${ao >= prevAo ? 'Rising' : 'Cooling'})` : `Bearish AO (${ao <= prevAo ? 'Expanding' : 'Cooling'})`,
  };
}

function computeTrixFactor(closes: number[]): StrategyFactor {
  if (closes.length < 36) {
    return { id: 'trix12', name: '29. TRIX(12) Smooth Impulse', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const e1 = computeEmaSeries(closes.map((v) => Math.log(Math.max(1e-9, v))), 12);
  const e2 = computeEmaSeries(e1, 12);
  const e3 = computeEmaSeries(e2, 12);
  const n = e3.length - 1;
  const trix = (e3[n] - e3[n - 1]) * 10000;
  const prevTrix = (e3[n - 1] - e3[n - 2]) * 10000;
  const signal = trix > 0 && trix >= prevTrix ? 'CALL' : trix < 0 && trix <= prevTrix ? 'PUT' : 'NEUTRAL';
  return {
    id: 'trix12',
    name: '29. TRIX(12) Smooth Impulse',
    signal,
    strength: signal === 'NEUTRAL' ? 44 : 80,
    summary: `TRIX ${trix >= 0 ? '+' : ''}${trix.toFixed(2)} bps`,
  };
}

function computeUltimateOscillator(candles: NxeCandle[]): StrategyFactor {
  if (candles.length < 30) {
    return { id: 'ultimate_osc', name: '30. Ultimate Osc (7/14/28)', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const bps: number[] = [];
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const minLow = Math.min(c.low, prevClose);
    const maxHigh = Math.max(c.high, prevClose);
    bps.push(c.close - minLow);
    trs.push(Math.max(1e-9, maxHigh - minLow));
  }
  const avgRatio = (len: number) => {
    const bpSum = bps.slice(-len).reduce((a, b) => a + b, 0);
    const trSum = trs.slice(-len).reduce((a, b) => a + b, 0);
    return trSum > 0 ? bpSum / trSum : 0.5;
  };
  const uo = ((4 * avgRatio(7) + 2 * avgRatio(14) + avgRatio(28)) / 7) * 100;
  const signal = uo >= 53 && uo <= 72 ? 'CALL' : uo <= 47 && uo >= 28 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'ultimate_osc',
    name: '30. Ultimate Osc (7/14/28)',
    signal,
    strength: Math.round(clamp(Math.abs(uo - 50) * 2.4 + 35, 35, 88)),
    summary: `UO ${uo.toFixed(1)}`,
  };
}

function computeCmoFactor(closes: number[]): StrategyFactor {
  if (closes.length < 16) {
    return { id: 'cmo14', name: '31. Chande Momentum (14)', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const slice = closes.slice(-15);
  let up = 0;
  let down = 0;
  for (let i = 1; i < slice.length; i++) {
    const d = slice[i] - slice[i - 1];
    if (d > 0) up += d;
    else down += Math.abs(d);
  }
  const cmo = up + down > 0 ? ((up - down) / (up + down)) * 100 : 0;
  const signal = cmo >= 12 && cmo <= 60 ? 'CALL' : cmo <= -12 && cmo >= -60 ? 'PUT' : Math.abs(cmo) > 68 ? 'CAUTION' : 'NEUTRAL';
  return {
    id: 'cmo14',
    name: '31. Chande Momentum (14)',
    signal,
    strength: Math.round(clamp(Math.abs(cmo) * 1.1 + 30, 30, 88)),
    summary: `CMO ${cmo >= 0 ? '+' : ''}${cmo.toFixed(1)}`,
  };
}

function computeKdjFactor(candles: NxeCandle[]): StrategyFactor {
  const { k, d } = computeStochastic(candles, 9, 3);
  const j = 3 * k - 2 * d;
  const signal = k > d && j > 15 && j < 95 ? 'CALL' : k < d && j < 85 && j > 5 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'kdj_933',
    name: '32. KDJ(9,3,3) J-Line',
    signal,
    strength: signal === 'NEUTRAL' ? 45 : 79,
    summary: `K ${k.toFixed(0)} · D ${d.toFixed(0)} · J ${j.toFixed(0)}`,
  };
}

function computeMacdAccelerationFactor(macd: ReturnType<typeof computeMacd>): StrategyFactor {
  const accel = macd.histogram - macd.prevHistogram;
  const zeroBull = macd.macdLine > 0;
  const signal = zeroBull && accel > 0 ? 'CALL' : !zeroBull && accel < 0 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'macd_accel',
    name: '33. MACD Zero & Accel',
    signal,
    strength: signal === 'NEUTRAL' ? 45 : 83,
    summary: `${zeroBull ? 'Above 0' : 'Below 0'} · ${accel >= 0 ? 'Accel +' : 'Accel -'}`,
  };
}

function computeFisherTransform(candles: NxeCandle[]): StrategyFactor {
  if (candles.length < 14) {
    return { id: 'fisher10', name: '34. Fisher Transform (10)', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  let val = 0;
  let fisher = 0;
  let prevFisher = 0;
  for (let i = 9; i < candles.length; i++) {
    const slice = candles.slice(i - 9, i + 1);
    const hh = Math.max(...slice.map((c) => c.high));
    const ll = Math.min(...slice.map((c) => c.low));
    const mid = (candles[i].high + candles[i].low) / 2;
    const raw = hh > ll ? 2 * ((mid - ll) / (hh - ll) - 0.5) : 0;
    val = clamp(0.66 * raw + 0.34 * val, -0.999, 0.999);
    prevFisher = fisher;
    fisher = 0.5 * Math.log((1 + val) / (1 - val)) + 0.5 * fisher;
  }
  const signal = fisher > prevFisher ? 'CALL' : fisher < prevFisher ? 'PUT' : 'NEUTRAL';
  return {
    id: 'fisher10',
    name: '34. Fisher Transform (10)',
    signal,
    strength: Math.round(clamp(55 + Math.abs(fisher - prevFisher) * 60, 40, 90)),
    summary: `Fisher ${fisher.toFixed(2)} (${fisher > prevFisher ? 'Rising' : 'Falling'})`,
  };
}

function computeDpoFactor(closes: number[]): StrategyFactor {
  if (closes.length < 22) {
    return { id: 'dpo14', name: '35. Detrended Osc (DPO)', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const sma14 = computeSmaSeries(closes, 14);
  const shift = 8;
  const priceRef = closes[closes.length - 1];
  const smaRef = sma14[Math.max(0, sma14.length - 1 - shift)];
  const dpo = priceRef - smaRef;
  const signal = dpo > 0 ? 'CALL' : dpo < 0 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'dpo14',
    name: '35. Detrended Osc (DPO)',
    signal,
    strength: 70,
    summary: dpo >= 0 ? 'Positive Short Cycle' : 'Negative Short Cycle',
  };
}

function computeRviFactor(candles: NxeCandle[]): StrategyFactor {
  if (candles.length < 16) {
    return { id: 'rvi10', name: '36. Relative Vigor Index', signal: 'NEUTRAL', strength: 45, summary: 'Warming' };
  }
  const slice = candles.slice(-14);
  let num = 0;
  let den = 0;
  for (const c of slice.slice(-10)) {
    num += c.close - c.open;
    den += Math.max(1e-9, c.high - c.low);
  }
  const rvi = den > 0 ? num / den : 0;
  const signal = rvi > 0.08 ? 'CALL' : rvi < -0.08 ? 'PUT' : 'NEUTRAL';
  return {
    id: 'rvi10',
    name: '36. Relative Vigor Index',
    signal,
    strength: Math.round(clamp(50 + Math.abs(rvi) * 140, 42, 88)),
    summary: `RVI ${rvi >= 0 ? '+' : ''}${rvi.toFixed(2)}`,
  };
}

function computeQuantChannelAndStatStrategies(params: {
  candles: NxeCandle[];
  closes: number[];
  price: number;
  atr14: number;
  bbUpper: number;
  bbLower: number;
  bbMean: number;
  bbStd: number;
  bbPercentB: number;
  precision: number;
}): {
  factors: StrategyFactor[];
  choppinessIndex: number;
  kaufmanEr: number;
  hurstExponent: number;
  linRegR2: number;
  zScore: number;
  quantBull: number;
  quantBear: number;
} {
  const { candles, closes, price, atr14, bbUpper, bbLower, bbMean, bbStd, precision } = params;
  const ema20Series = computeEmaSeries(closes, 20);
  const ema20 = ema20Series[ema20Series.length - 1] ?? price;

  // 37. Keltner Channel
  const kcUpper = ema20 + atr14 * 1.5;
  const kcLower = ema20 - atr14 * 1.5;
  const kcSig: StrategyFactor['signal'] =
    price > ema20 && price <= kcUpper ? 'CALL' : price < ema20 && price >= kcLower ? 'PUT' : price > kcUpper ? 'CAUTION' : price < kcLower ? 'CAUTION' : 'NEUTRAL';

  // 38. Donchian Channel (20)
  const dcSlice = candles.slice(-21, -1);
  const dcHigh = dcSlice.length > 0 ? Math.max(...dcSlice.map((c) => c.high)) : price;
  const dcLow = dcSlice.length > 0 ? Math.min(...dcSlice.map((c) => c.low)) : price;
  const dcMid = (dcHigh + dcLow) / 2;
  const dcSig: StrategyFactor['signal'] = price > dcMid ? 'CALL' : price < dcMid ? 'PUT' : 'NEUTRAL';

  // 39. TTM Squeeze
  const squeezeOn = bbUpper < kcUpper && bbLower > kcLower;
  const squeezeSig: StrategyFactor['signal'] = squeezeOn ? 'CAUTION' : price > ema20 ? 'CALL' : 'PUT';

  // 40. Linear Regression Slope(20) & R²
  const regSlice = closes.slice(-20);
  const m = regSlice.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < m; i++) {
    sumX += i;
    sumY += regSlice[i];
    sumXY += i * regSlice[i];
    sumXX += i * i;
  }
  const denom = Math.max(1e-9, m * sumXX - sumX * sumX);
  const slope = (m * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / Math.max(1, m);
  let ssTot = 0;
  let ssRes = 0;
  const yMean = sumY / Math.max(1, m);
  for (let i = 0; i < m; i++) {
    const pred = slope * i + intercept;
    ssTot += (regSlice[i] - yMean) ** 2;
    ssRes += (regSlice[i] - pred) ** 2;
  }
  const linRegR2 = ssTot > 0 ? clamp(1 - ssRes / ssTot, 0, 1) : 0;
  const regSig: StrategyFactor['signal'] = linRegR2 >= 0.35 ? (slope > 0 ? 'CALL' : 'PUT') : 'NEUTRAL';

  // 41. Z-Score(20)
  const zScore = bbStd > 0 ? (price - bbMean) / bbStd : 0;
  const zSig: StrategyFactor['signal'] =
    zScore >= 0.25 && zScore <= 1.85 ? 'CALL' : zScore <= -0.25 && zScore >= -1.85 ? 'PUT' : Math.abs(zScore) > 2.2 ? 'CAUTION' : 'NEUTRAL';

  // 42. Hurst-like Lag-1 Autocorrelation (Persistence vs Mean-Reversion)
  const retSlice = closes.slice(-41);
  const rets: number[] = [];
  for (let i = 1; i < retSlice.length; i++) {
    rets.push(retSlice[i] - retSlice[i - 1]);
  }
  let sameSign = 0;
  for (let i = 1; i < rets.length; i++) {
    if ((rets[i] > 0 && rets[i - 1] > 0) || (rets[i] < 0 && rets[i - 1] < 0)) sameSign++;
  }
  const hurstExponent = rets.length > 2 ? clamp(0.25 + (sameSign / (rets.length - 1)) * 0.55, 0.2, 0.85) : 0.5;
  const hurstSig: StrategyFactor['signal'] =
    hurstExponent >= 0.53 ? (slope >= 0 ? 'CALL' : 'PUT') : hurstExponent <= 0.41 ? (zScore > 0.8 ? 'PUT' : zScore < -0.8 ? 'CALL' : 'CAUTION') : 'NEUTRAL';

  // 43. Kaufman Efficiency Ratio ER(10)
  const erSlice = closes.slice(-11);
  let pathSum = 0;
  for (let i = 1; i < erSlice.length; i++) pathSum += Math.abs(erSlice[i] - erSlice[i - 1]);
  const netDisp = erSlice.length > 1 ? Math.abs(erSlice[erSlice.length - 1] - erSlice[0]) : 0;
  const kaufmanEr = pathSum > 0 ? clamp(netDisp / pathSum, 0, 1) : 0;
  const erSig: StrategyFactor['signal'] = kaufmanEr >= 0.28 ? (erSlice[erSlice.length - 1] >= erSlice[0] ? 'CALL' : 'PUT') : 'CAUTION';

  // 44. Choppiness Index CHOP(14)
  const chSlice = candles.slice(-15);
  let sumTr = 0;
  for (let i = 1; i < chSlice.length; i++) {
    sumTr += Math.max(
      chSlice[i].high - chSlice[i].low,
      Math.abs(chSlice[i].high - chSlice[i - 1].close),
      Math.abs(chSlice[i].low - chSlice[i - 1].close),
    );
  }
  const hh14 = Math.max(...chSlice.map((c) => c.high));
  const ll14 = Math.min(...chSlice.map((c) => c.low));
  const range14 = Math.max(1e-9, hh14 - ll14);
  const choppinessIndex = clamp((100 * Math.log10(Math.max(1e-9, sumTr / range14))) / Math.log10(14), 0, 100);
  const chopSig: StrategyFactor['signal'] = choppinessIndex > 61.8 ? 'CAUTION' : slope >= 0 ? 'CALL' : 'PUT';

  // 45. Aroon(14)
  const aroonWin = candles.slice(-15);
  let highIdx = 0;
  let lowIdx = 0;
  for (let i = 1; i < aroonWin.length; i++) {
    if (aroonWin[i].high >= aroonWin[highIdx].high) highIdx = i;
    if (aroonWin[i].low <= aroonWin[lowIdx].low) lowIdx = i;
  }
  const aroonUp = (highIdx / Math.max(1, aroonWin.length - 1)) * 100;
  const aroonDown = (lowIdx / Math.max(1, aroonWin.length - 1)) * 100;
  const aroonSig: StrategyFactor['signal'] = aroonUp > aroonDown + 15 ? 'CALL' : aroonDown > aroonUp + 15 ? 'PUT' : 'NEUTRAL';

  // 46. Vortex VI+(14) / VI-(14)
  let vmPlus = 0;
  let vmMinus = 0;
  for (let i = 1; i < chSlice.length; i++) {
    vmPlus += Math.abs(chSlice[i].high - chSlice[i - 1].low);
    vmMinus += Math.abs(chSlice[i].low - chSlice[i - 1].high);
  }
  const viPlus = vmPlus / Math.max(1e-9, sumTr);
  const viMinus = vmMinus / Math.max(1e-9, sumTr);
  const viSig: StrategyFactor['signal'] = viPlus > viMinus + 0.05 ? 'CALL' : viMinus > viPlus + 0.05 ? 'PUT' : 'NEUTRAL';

  // 47. Ulcer Index(14) Stability
  const uSlice = closes.slice(-14);
  let rollingMax = uSlice[0] ?? price;
  let sqDrawdownSum = 0;
  for (const v of uSlice) {
    if (v > rollingMax) rollingMax = v;
    const dd = rollingMax > 0 ? ((v - rollingMax) / rollingMax) * 100 : 0;
    sqDrawdownSum += dd * dd;
  }
  const ulcer = Math.sqrt(sqDrawdownSum / Math.max(1, uSlice.length));
  const ulcerSig: StrategyFactor['signal'] = ulcer > 0.35 ? 'CAUTION' : slope >= 0 ? 'CALL' : 'PUT';

  // Aggregate quant bonus points
  let quantBull = 0;
  let quantBear = 0;
  for (const sig of [kcSig, dcSig, squeezeSig, regSig, zSig, hurstSig, erSig, chopSig, aroonSig, viSig]) {
    if (sig === 'CALL') quantBull += 1.2;
    if (sig === 'PUT') quantBear += 1.2;
  }

  const factors: StrategyFactor[] = [
    { id: 'keltner', name: '37. Keltner Channel', signal: kcSig, strength: kcSig === 'CALL' || kcSig === 'PUT' ? 78 : 44, summary: `EMA20 ${ema20.toFixed(precision)} ± 1.5 ATR` },
    { id: 'donchian', name: '38. Donchian Channel (20)', signal: dcSig, strength: price > dcHigh || price < dcLow ? 90 : 72, summary: price > dcHigh ? '20-Bar High Breakout' : price < dcLow ? '20-Bar Low Breakdown' : `Mid ${dcMid.toFixed(precision)}` },
    { id: 'ttm_squeeze', name: '39. TTM BB/KC Squeeze', signal: squeezeSig, strength: squeezeOn ? 35 : 78, summary: squeezeOn ? 'Compression Squeeze Active' : 'Vol Expansion Released' },
    { id: 'linreg_r2', name: '40. LinReg Slope & R²', signal: regSig, strength: Math.round(linRegR2 * 100), summary: `R² ${(linRegR2 * 100).toFixed(0)}% · ${slope >= 0 ? 'Up' : 'Down'}` },
    { id: 'zscore20', name: '41. Z-Score(20) Deviation', signal: zSig, strength: Math.round(clamp(78 - Math.abs(zScore) * 12, 30, 88)), summary: `Z ${zScore >= 0 ? '+' : ''}${zScore.toFixed(2)}σ` },
    { id: 'hurst_regime', name: '42. Hurst Persistence', signal: hurstSig, strength: Math.round(hurstExponent * 100), summary: `H=${hurstExponent.toFixed(2)} (${hurstExponent >= 0.53 ? 'Trending' : hurstExponent <= 0.42 ? 'Mean-Rev' : 'Random'})` },
    { id: 'kaufman_er', name: '43. Kaufman Efficiency (10)', signal: erSig, strength: Math.round(kaufmanEr * 100), summary: `ER ${(kaufmanEr * 100).toFixed(0)}% (${kaufmanEr >= 0.28 ? 'Clean' : 'Noisy'})` },
    { id: 'choppiness', name: '44. Choppiness Index (14)', signal: chopSig, strength: Math.round(100 - choppinessIndex), summary: `CHOP ${choppinessIndex.toFixed(1)} (${choppinessIndex > 61.8 ? 'Chop' : choppinessIndex < 38.2 ? 'Trend' : 'Normal'})` },
    { id: 'aroon14', name: '45. Aroon(14) Freshness', signal: aroonSig, strength: Math.round(Math.max(aroonUp, aroonDown)), summary: `Up ${aroonUp.toFixed(0)}% / Dn ${aroonDown.toFixed(0)}%` },
    { id: 'vortex14', name: '46. Vortex VI+/VI-(14)', signal: viSig, strength: viSig === 'NEUTRAL' ? 46 : 78, summary: `VI+ ${viPlus.toFixed(2)} / VI- ${viMinus.toFixed(2)}` },
    { id: 'ulcer14', name: '47. Ulcer Stability Index', signal: ulcerSig, strength: Math.round(clamp(90 - ulcer * 120, 35, 92)), summary: `Ulcer ${ulcer.toFixed(3)}%` },
  ];

  return {
    factors,
    choppinessIndex,
    kaufmanEr,
    hurstExponent,
    linRegR2,
    zScore,
    quantBull: Math.round(quantBull),
    quantBear: Math.round(quantBear),
  };
}

// Strategy 48: Walk-Forward Self-Audit Backtest on last ~45 bars
function runSelfAuditBacktest(candles: NxeCandle[], closes: number[], ema9Series: number[], ema21Series: number[], rsiSeries: number[]): {
  factor: StrategyFactor;
  winRatePct: number | null;
  sampleCount: number;
} {
  if (candles.length < 55) {
    return {
      factor: { id: 'self_audit', name: '48. Self-Audit Backtest', signal: 'NEUTRAL', strength: 50, summary: 'Need 55+ bars' },
      winRatePct: null,
      sampleCount: 0,
    };
  }
  const start = Math.max(25, candles.length - 48);
  let wins = 0;
  let total = 0;
  let bullWins = 0;
  let bullTotal = 0;
  let bearWins = 0;
  let bearTotal = 0;

  for (let i = start; i < candles.length - 2; i++) {
    const e9 = ema9Series[i];
    const e21 = ema21Series[i];
    const r = rsiSeries[i];
    const cur = candles[i];
    const next = candles[i + 1];
    if (e9 > e21 && r >= 50 && r <= 72 && cur.close > e9) {
      total++;
      bullTotal++;
      if (next.close > next.open) {
        wins++;
        bullWins++;
      }
    } else if (e9 < e21 && r <= 50 && r >= 28 && cur.close < e9) {
      total++;
      bearTotal++;
      if (next.close < next.open) {
        wins++;
        bearWins++;
      }
    }
  }

  const winRatePct = total >= 4 ? Math.round((wins / total) * 100) : null;
  const e9Now = ema9Series[ema9Series.length - 1] ?? closes[closes.length - 1];
  const e21Now = ema21Series[ema21Series.length - 1] ?? closes[closes.length - 1];
  const signal: StrategyFactor['signal'] =
    winRatePct !== null && winRatePct < 42
      ? 'CAUTION'
      : e9Now > e21Now && (bullTotal < 3 || bullWins / Math.max(1, bullTotal) >= 0.5)
        ? 'CALL'
        : e9Now < e21Now && (bearTotal < 3 || bearWins / Math.max(1, bearTotal) >= 0.5)
          ? 'PUT'
          : 'NEUTRAL';

  return {
    factor: {
      id: 'self_audit',
      name: '48. Walk-Forward Self-Audit',
      signal,
      strength: winRatePct !== null ? winRatePct : 55,
      summary: winRatePct !== null ? `${wins}/${total} recent setups won (${winRatePct}%)` : `${total} samples (warming)`,
    },
    winRatePct,
    sampleCount: total,
  };
}

// Strategies 49-60: SMC, Price Action Micro-Structure & OTC Algorithm Guards
function computeOtcAndSmcMicroStrategies(params: {
  candles: NxeCandle[];
  price: number;
  precision: number;
  atr14: number;
  ema9: number;
  ema21: number;
  srFib: ReturnType<typeof analyzeMarketStructureAndFib>;
  pattern: ReturnType<typeof detectPatterns>;
  psych: ReturnType<typeof analyzePsychology>;
}): {
  factors: StrategyFactor[];
  otcTrapRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  otcBullPenalty: number;
  otcBearPenalty: number;
  otcSniperBullBonus: number;
  otcSniperBearBonus: number;
  microDojiCount: number;
  otcFlatChop: boolean;
} {
  const { candles, price, precision, atr14, ema9, ema21, srFib, pattern, psych } = params;
  const safeAtr = Math.max(atr14, price * 0.0002);
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  const c2 = candles[candles.length - 3];

  // 49. Classic Pivot Points (P/R1/S1) from last 24 bars
  const pSlice = candles.slice(-26, -2);
  const pH = pSlice.length > 0 ? Math.max(...pSlice.map((c) => c.high)) : price;
  const pL = pSlice.length > 0 ? Math.min(...pSlice.map((c) => c.low)) : price;
  const pC = pSlice.length > 0 ? pSlice[pSlice.length - 1].close : price;
  const pivot = (pH + pL + pC) / 3;
  const r1 = 2 * pivot - pL;
  const s1 = 2 * pivot - pH;
  const pivSig: StrategyFactor['signal'] =
    price > pivot && price < r1 - safeAtr * 0.2 ? 'CALL' : price < pivot && price > s1 + safeAtr * 0.2 ? 'PUT' : price >= r1 - safeAtr * 0.2 ? 'PUT' : price <= s1 + safeAtr * 0.2 ? 'CALL' : 'NEUTRAL';

  // 50. SMC Institutional Order Block (OB) Re-Test
  let obBull = false;
  let obBear = false;
  for (let i = Math.max(1, candles.length - 20); i < candles.length - 2; i++) {
    const ob = candles[i];
    const imp = candles[i + 1];
    const impBody = Math.abs(imp.close - imp.open);
    if (ob.close < ob.open && imp.close > imp.open && impBody > safeAtr * 1.15 && price >= ob.low && price <= ob.high) {
      obBull = true;
    }
    if (ob.close > ob.open && imp.close < imp.open && impBody > safeAtr * 1.15 && price >= ob.low && price <= ob.high) {
      obBear = true;
    }
  }
  const obSig: StrategyFactor['signal'] = obBull && !obBear ? 'CALL' : obBear && !obBull ? 'PUT' : 'NEUTRAL';

  // 51. Equal Highs / Equal Lows (EQH/EQL) Liquidity Pool
  let eqh = false;
  let eql = false;
  const sh = srFib.swingHighs;
  const sl = srFib.swingLows;
  if (sh.length >= 2 && Math.abs(sh[sh.length - 1].val - sh[sh.length - 2].val) <= safeAtr * 0.22) eqh = true;
  if (sl.length >= 2 && Math.abs(sl[sl.length - 1].val - sl[sl.length - 2].val) <= safeAtr * 0.22) eql = true;
  const eqSig: StrategyFactor['signal'] =
    eqh && c0 && price >= sh[sh.length - 1].val - safeAtr * 0.5 && c0.close < c0.open
      ? 'PUT'
      : eql && c0 && price <= sl[sl.length - 1].val + safeAtr * 0.5 && c0.close > c0.open
        ? 'CALL'
        : 'NEUTRAL';

  // 52. Breaker Block / Role-Reversal Flip Zone
  const breakerBull = srFib.structure === 'BOS_BULLISH' && srFib.support !== null && price >= srFib.support;
  const breakerBear = srFib.structure === 'BOS_BEARISH' && srFib.resistance !== null && price <= srFib.resistance;
  const breakerSig: StrategyFactor['signal'] = breakerBull ? 'CALL' : breakerBear ? 'PUT' : 'NEUTRAL';

  // 53. Pin Bar + S/R Confluence Sniper
  const pinLabel = pattern.label.toLowerCase();
  const nearSup = srFib.support !== null && Math.abs(price - srFib.support) <= safeAtr * 0.85;
  const nearRes = srFib.resistance !== null && Math.abs(srFib.resistance - price) <= safeAtr * 0.85;
  const pinSrSig: StrategyFactor['signal'] =
    (pinLabel.includes('hammer') || pinLabel.includes('pin bar')) && nearSup
      ? 'CALL'
      : pinLabel.includes('shooting star') && nearRes
        ? 'PUT'
        : 'NEUTRAL';

  // 54. Engulfing + EMA Dynamic Bounce
  const engBull = pinLabel.includes('bullish engulfing') && c1 && c1.low <= Math.max(ema9, ema21) + safeAtr * 0.4;
  const engBear = pinLabel.includes('bearish engulfing') && c1 && c1.high >= Math.min(ema9, ema21) - safeAtr * 0.4;
  const engSig: StrategyFactor['signal'] = engBull ? 'CALL' : engBear ? 'PUT' : 'NEUTRAL';

  // 55. Multi-Bar Reversal Sequence
  const revSeqSig: StrategyFactor['signal'] =
    pinLabel.includes('morning star') || pinLabel.includes('piercing')
      ? 'CALL'
      : pinLabel.includes('evening star') || pinLabel.includes('dark cloud')
        ? 'PUT'
        : 'NEUTRAL';

  // 56. Marubozu Body-Dominance Conviction
  const b0 = c0 ? Math.abs(c0.close - c0.open) : 0;
  const r0 = c0 ? Math.max(1e-9, c0.high - c0.low) : 1;
  const domRatio = b0 / r0;
  const maruSig: StrategyFactor['signal'] =
    c0 && domRatio >= 0.62 ? (c0.close > c0.open ? 'CALL' : 'PUT') : 'NEUTRAL';

  // 57. Multi-Bar Wick Absorption (Last 3 Candles)
  const w3 = candles.slice(-3);
  let sumLowerWick = 0;
  let sumUpperWick = 0;
  for (const c of w3) {
    sumLowerWick += Math.min(c.open, c.close) - c.low;
    sumUpperWick += c.high - Math.max(c.open, c.close);
  }
  const wickAbsSig: StrategyFactor['signal'] =
    sumLowerWick > sumUpperWick * 1.45 ? 'CALL' : sumUpperWick > sumLowerWick * 1.45 ? 'PUT' : 'NEUTRAL';

  // 58. OTC Streak Exhaustion & Snap-Back Guard
  const last6 = candles.slice(-6);
  let bullStreak = 0;
  let bearStreak = 0;
  for (let i = last6.length - 1; i >= 0; i--) {
    if (last6[i].close > last6[i].open && bearStreak === 0) bullStreak++;
    else if (last6[i].close < last6[i].open && bullStreak === 0) bearStreak++;
    else break;
  }
  let otcBullPenalty = 0;
  let otcBearPenalty = 0;
  let otcSniperBullBonus = 0;
  let otcSniperBearBonus = 0;

  let streakSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (bullStreak >= 4) {
    streakSig = 'CAUTION';
    otcBullPenalty += bullStreak >= 5 ? 9 : 5;
  } else if (bearStreak >= 4) {
    streakSig = 'CAUTION';
    otcBearPenalty += bearStreak >= 5 ? 9 : 5;
  } else if (c0 && c1 && c2) {
    streakSig = c0.close > c0.open ? 'CALL' : c0.close < c0.open ? 'PUT' : 'NEUTRAL';
  }

  // 59. OTC Flat-Staircase & Micro-Doji Manipulation Guard
  let microDojiCount = 0;
  for (const c of last6) {
    const r = Math.max(1e-9, c.high - c.low);
    const b = Math.abs(c.close - c.open);
    if (b / r < 0.16 || r < safeAtr * 0.22) microDojiCount++;
  }
  const otcFlatChop = microDojiCount >= 4;
  if (otcFlatChop) {
    otcBullPenalty += 8;
    otcBearPenalty += 8;
  }
  const dojiGuardSig: StrategyFactor['signal'] = otcFlatChop ? 'CAUTION' : c0 && c0.close > c0.open ? 'CALL' : c0 && c0.close < c0.open ? 'PUT' : 'NEUTRAL';

  // 60. Round-Number (.000 / .500) Stop-Hunt Sniper
  let roundSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (psych.nearRoundLevel && c0) {
    const lWick = Math.min(c0.open, c0.close) - c0.low;
    const uWick = c0.high - Math.max(c0.open, c0.close);
    if (c0.low <= psych.roundPrice && c0.close > psych.roundPrice && lWick > uWick) {
      roundSig = 'CALL';
      otcSniperBullBonus += 4;
    } else if (c0.high >= psych.roundPrice && c0.close < psych.roundPrice && uWick > lWick) {
      roundSig = 'PUT';
      otcSniperBearBonus += 4;
    } else {
      roundSig = 'CAUTION';
    }
  }

  if (obSig === 'CALL') otcSniperBullBonus += 3;
  if (obSig === 'PUT') otcSniperBearBonus += 3;
  if (pinSrSig === 'CALL') otcSniperBullBonus += 3;
  if (pinSrSig === 'PUT') otcSniperBearBonus += 3;

  const trapPoints = (otcFlatChop ? 2 : 0) + (bullStreak >= 4 || bearStreak >= 4 ? 1 : 0) + (psych.nearRoundLevel && roundSig === 'CAUTION' ? 1 : 0);
  const otcTrapRisk: 'LOW' | 'MEDIUM' | 'HIGH' = trapPoints >= 2 ? 'HIGH' : trapPoints === 1 ? 'MEDIUM' : 'LOW';

  const factors: StrategyFactor[] = [
    { id: 'pivot_points', name: '49. Classic Pivot (P/R1/S1)', signal: pivSig, strength: pivSig === 'NEUTRAL' ? 45 : 76, summary: `Pivot ${pivot.toFixed(precision)}` },
    { id: 'smc_order_block', name: '50. SMC Order Block Retest', signal: obSig, strength: obSig === 'NEUTRAL' ? 42 : 90, summary: obSig === 'CALL' ? 'Bullish Demand OB' : obSig === 'PUT' ? 'Bearish Supply OB' : 'No Active OB Touch' },
    { id: 'eqh_eql', name: '51. EQH / EQL Liquidity Pool', signal: eqSig, strength: eqSig === 'NEUTRAL' ? 42 : 86, summary: eqh ? 'Equal Highs Rejection' : eql ? 'Equal Lows Bounce' : 'No Double Pool' },
    { id: 'breaker_block', name: '52. Breaker Flip Zone', signal: breakerSig, strength: breakerSig === 'NEUTRAL' ? 44 : 84, summary: breakerBull ? 'Resistance→Support Flip' : breakerBear ? 'Support→Resistance Flip' : 'Inside Structure' },
    { id: 'pin_sr_sniper', name: '53. Pin Bar + S/R Sniper', signal: pinSrSig, strength: pinSrSig === 'NEUTRAL' ? 44 : 92, summary: pinSrSig === 'NEUTRAL' ? 'Awaiting S/R Pin' : 'Wick Rejection @ Key S/R' },
    { id: 'engulf_ema', name: '54. Engulfing + EMA Bounce', signal: engSig, strength: engSig === 'NEUTRAL' ? 45 : 89, summary: engSig === 'NEUTRAL' ? 'No EMA Engulfing' : 'Engulfing Off Dynamic EMA' },
    { id: 'rev_sequence', name: '55. Star / Piercing Reversal', signal: revSeqSig, strength: revSeqSig === 'NEUTRAL' ? 42 : 85, summary: revSeqSig === 'NEUTRAL' ? 'Standard Transition' : pattern.label },
    { id: 'marubozu_conv', name: '56. Marubozu Body Conviction', signal: maruSig, strength: Math.round(domRatio * 100), summary: `Body ${(domRatio * 100).toFixed(0)}% of Range` },
    { id: 'wick_absorption', name: '57. 3-Bar Wick Absorption', signal: wickAbsSig, strength: wickAbsSig === 'NEUTRAL' ? 46 : 80, summary: wickAbsSig === 'CALL' ? 'Lower Wick Demand' : wickAbsSig === 'PUT' ? 'Upper Wick Supply' : 'Balanced Wicks' },
    { id: 'otc_streak_guard', name: '58. OTC Streak Snap-Back Guard', signal: streakSig, strength: bullStreak >= 4 || bearStreak >= 4 ? 25 : 78, summary: bullStreak >= 4 ? `${bullStreak} Green Exhaustion` : bearStreak >= 4 ? `${bearStreak} Red Exhaustion` : 'Healthy Candle Cadence' },
    { id: 'otc_micro_doji', name: '59. OTC Flat/Doji Trap Guard', signal: dojiGuardSig, strength: otcFlatChop ? 20 : 82, summary: `${microDojiCount}/6 micro-dojis (${otcFlatChop ? 'Trap Chop' : 'Clean'})` },
    { id: 'round_stop_hunt', name: '60. Round-Number Stop Hunt', signal: roundSig, strength: roundSig === 'CALL' || roundSig === 'PUT' ? 91 : roundSig === 'CAUTION' ? 35 : 60, summary: psych.nearRoundLevel ? `@ ${psych.roundPrice.toFixed(precision)}` : 'Clear of Round Barrier' },
  ];

  return {
    factors,
    otcTrapRisk,
    otcBullPenalty,
    otcBearPenalty,
    otcSniperBullBonus,
    otcSniperBearBonus,
    microDojiCount,
    otcFlatChop,
  };
}

// Strategies 61-75: Institutional, Binary-Expiry Close Precision & Anti-Loss Filters
function computeWma(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const slice = values.slice(-period);
  let weightedSum = 0;
  let weightTotal = 0;
  for (let i = 0; i < slice.length; i++) {
    const w = i + 1;
    weightedSum += slice[i] * w;
    weightTotal += w;
  }
  return weightTotal > 0 ? weightedSum / weightTotal : slice[slice.length - 1];
}

function computeBinarySniperStrategies75(params: {
  candles: NxeCandle[];
  closes: number[];
  effectiveHtf: NxeCandle[];
  price: number;
  precision: number;
  atr14: number;
  bbMean: number;
  bbStd: number;
  srFib: ReturnType<typeof analyzeMarketStructureAndFib>;
  rsiDivergence: 'BULLISH' | 'BEARISH' | 'NONE';
  macd: ReturnType<typeof computeMacd>;
}): {
  factors: StrategyFactor[];
  bullSniperVotes: number;
  bearSniperVotes: number;
  sniperBullPenalty: number;
  sniperBearPenalty: number;
  weightedIbs: number;
  zScore: number;
  lastUpperWickRatio: number;
  lastLowerWickRatio: number;
} {
  const {
    candles,
    closes,
    effectiveHtf,
    price,
    precision,
    atr14,
    bbMean,
    bbStd,
    srFib,
    rsiDivergence,
    macd,
  } = params;

  const safeAtr = Math.max(atr14, price * 0.0002, 1e-9);
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  const c2 = candles[candles.length - 3];

  // 61. Aroon (14) Trend Dominance
  const aroonSlice = candles.slice(-15);
  let hiIdx = 0;
  let loIdx = 0;
  for (let i = 1; i < aroonSlice.length; i++) {
    if (aroonSlice[i].high >= aroonSlice[hiIdx].high) hiIdx = i;
    if (aroonSlice[i].low <= aroonSlice[loIdx].low) loIdx = i;
  }
  const aroonLen = Math.max(1, aroonSlice.length - 1);
  const aroonUp = Math.round((hiIdx / aroonLen) * 100);
  const aroonDown = Math.round((loIdx / aroonLen) * 100);
  const aroonSig: StrategyFactor['signal'] =
    aroonUp >= 70 && aroonDown <= 40 ? 'CALL' : aroonDown >= 70 && aroonUp <= 40 ? 'PUT' : 'NEUTRAL';

  // 62. Vortex Indicator (VI+ / VI- 14)
  let vmPlus = 0;
  let vmMinus = 0;
  let trSum = 0;
  for (let i = Math.max(1, candles.length - 14); i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    vmPlus += Math.abs(cur.high - prev.low);
    vmMinus += Math.abs(cur.low - prev.high);
    trSum += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
  }
  const viPlus = trSum > 0 ? vmPlus / trSum : 1;
  const viMinus = trSum > 0 ? vmMinus / trSum : 1;
  const vortexSig: StrategyFactor['signal'] =
    viPlus > viMinus + 0.06 ? 'CALL' : viMinus > viPlus + 0.06 ? 'PUT' : 'NEUTRAL';

  // 63. Elder-Ray Bull/Bear Power (EMA13)
  const ema13Series = computeEmaSeries(closes, 13);
  const ema13Now = ema13Series[ema13Series.length - 1] ?? price;
  const ema13Prev = ema13Series[Math.max(0, ema13Series.length - 3)] ?? ema13Now;
  const bullPower = c0 ? c0.high - ema13Now : 0;
  const bearPower = c0 ? c0.low - ema13Now : 0;
  const elderSig: StrategyFactor['signal'] =
    ema13Now > ema13Prev && bullPower > 0 && bearPower > -safeAtr * 0.7
      ? 'CALL'
      : ema13Now < ema13Prev && bearPower < 0 && bullPower < safeAtr * 0.7
        ? 'PUT'
        : 'NEUTRAL';

  // 64. Chande Kroll Volatility Trailing Stop
  const ckWin = candles.slice(-10);
  const ckHigh = ckWin.length > 0 ? Math.max(...ckWin.map((c) => c.high)) - safeAtr * 1.15 : price;
  const ckLow = ckWin.length > 0 ? Math.min(...ckWin.map((c) => c.low)) + safeAtr * 1.15 : price;
  const ckSig: StrategyFactor['signal'] =
    price > ckLow && price >= ema13Now ? 'CALL' : price < ckHigh && price <= ema13Now ? 'PUT' : 'CAUTION';

  // 65. Hull Moving Average (HMA 16) Slope & Turn
  const hmaHalf = computeWma(closes, 8);
  const hmaFull = computeWma(closes, 16);
  const prevCloses = closes.slice(0, -1);
  const hmaPrevHalf = computeWma(prevCloses, 8);
  const hmaPrevFull = computeWma(prevCloses, 16);
  const hmaProxyNow = 2 * hmaHalf - hmaFull;
  const hmaProxyPrev = 2 * hmaPrevHalf - hmaPrevFull;
  const hmaSig: StrategyFactor['signal'] =
    hmaProxyNow > hmaProxyPrev && price > hmaProxyNow
      ? 'CALL'
      : hmaProxyNow < hmaProxyPrev && price < hmaProxyNow
        ? 'PUT'
        : 'NEUTRAL';

  // 66. Momentum Body Acceleration (Impulse vs Exhaustion Decay)
  const b0 = c0 ? Math.abs(c0.close - c0.open) : 0;
  const b1 = c1 ? Math.abs(c1.close - c1.open) : 0;
  const r0 = c0 ? Math.max(1e-9, c0.high - c0.low) : safeAtr;
  let bodyAccelSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (c0 && c1) {
    if (c0.close > c0.open && b0 >= Math.max(b1 * 0.85, safeAtr * 0.35)) bodyAccelSig = 'CALL';
    else if (c0.close < c0.open && b0 >= Math.max(b1 * 0.85, safeAtr * 0.35)) bodyAccelSig = 'PUT';
    else if (b0 < b1 * 0.38 && b1 > safeAtr * 0.8) bodyAccelSig = 'CAUTION';
  }

  // 67. Climax Spike Exhaustion Shield
  const climaxSpike = c0 ? r0 > safeAtr * 2.45 : false;
  const climaxSig: StrategyFactor['signal'] = climaxSpike ? 'CAUTION' : c0 && c0.close > c0.open ? 'CALL' : c0 && c0.close < c0.open ? 'PUT' : 'NEUTRAL';

  // 68. Micro Double-Bottom / Double-Top (16-Bar W/M Reversal)
  const wmSlice = candles.slice(-16, -2);
  let wmSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (wmSlice.length >= 10 && c0) {
    const minLow = Math.min(...wmSlice.map((c) => c.low));
    const maxHigh = Math.max(...wmSlice.map((c) => c.high));
    if (Math.abs(c0.low - minLow) <= safeAtr * 0.32 && c0.close > c0.open) wmSig = 'CALL';
    else if (Math.abs(c0.high - maxHigh) <= safeAtr * 0.32 && c0.close < c0.open) wmSig = 'PUT';
  }

  // 69. 3-Candle Structural Close Break
  let closeBreakSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (c0 && c1 && c2) {
    if (c0.close > Math.max(c1.close, c2.close) && c0.close > c0.open) closeBreakSig = 'CALL';
    else if (c0.close < Math.min(c1.close, c2.close) && c0.close < c0.open) closeBreakSig = 'PUT';
  }

  // 70. Unfilled FVG Magnet Alignment
  let fvgMagSig: StrategyFactor['signal'] = 'NEUTRAL';
  for (let i = Math.max(2, candles.length - 12); i < candles.length - 1; i++) {
    const prev2 = candles[i - 2];
    const cur = candles[i];
    if (cur.low > prev2.high && price >= prev2.high && price <= cur.low + safeAtr * 0.5) fvgMagSig = 'CALL';
    if (cur.high < prev2.low && price <= prev2.low && price >= cur.high - safeAtr * 0.5) fvgMagSig = 'PUT';
  }

  // 71. HTF Last-Bar Close Confirmation
  const htf0 = effectiveHtf[effectiveHtf.length - 1];
  const htf1 = effectiveHtf[effectiveHtf.length - 2];
  let htfBarSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (htf0) {
    const htfBull = htf0.close > htf0.open && (!htf1 || htf0.close >= htf1.close);
    const htfBear = htf0.close < htf0.open && (!htf1 || htf0.close <= htf1.close);
    if (htfBull) htfBarSig = 'CALL';
    else if (htfBear) htfBarSig = 'PUT';
  }

  // 72. Weighted 3-Bar Internal Bar Strength (IBS Expiry Close Power)
  const ibsOf = (c?: NxeCandle) => (c ? (c.close - c.low) / Math.max(1e-9, c.high - c.low) : 0.5);
  const weightedIbs = ibsOf(c0) * 0.55 + ibsOf(c1) * 0.3 + ibsOf(c2) * 0.15;
  const ibsSig: StrategyFactor['signal'] =
    weightedIbs >= 0.64 ? 'CALL' : weightedIbs <= 0.36 ? 'PUT' : 'NEUTRAL';

  // 73. Z-Score 20-Bar Extension Guard
  const zScore = bbStd > 1e-9 ? (price - bbMean) / bbStd : 0;
  let zSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (zScore >= 2.2) zSig = 'CAUTION';
  else if (zScore <= -2.2) zSig = 'CAUTION';
  else if (zScore >= 0.35 && zScore <= 1.65) zSig = 'CALL';
  else if (zScore <= -0.35 && zScore >= -1.65) zSig = 'PUT';

  // 74. Dual RSI + MACD Momentum Divergence Shield
  const dualDivSig: StrategyFactor['signal'] =
    rsiDivergence === 'BULLISH' && macd.histogram >= macd.prevHistogram
      ? 'CALL'
      : rsiDivergence === 'BEARISH' && macd.histogram <= macd.prevHistogram
        ? 'PUT'
        : macd.histogram > 0 && macd.histogram > macd.prevHistogram
          ? 'CALL'
          : macd.histogram < 0 && macd.histogram < macd.prevHistogram
            ? 'PUT'
            : 'NEUTRAL';

  // 75. Binary Expiry Clean-Candle Probability
  const lastUpperWick = c0 ? c0.high - Math.max(c0.open, c0.close) : 0;
  const lastLowerWick = c0 ? Math.min(c0.open, c0.close) - c0.low : 0;
  const lastUpperWickRatio = c0 ? lastUpperWick / r0 : 0;
  const lastLowerWickRatio = c0 ? lastLowerWick / r0 : 0;
  let expiryCleanSig: StrategyFactor['signal'] = 'NEUTRAL';
  if (c0 && c0.close > c0.open && lastUpperWickRatio <= 0.28 && ibsOf(c0) >= 0.62) expiryCleanSig = 'CALL';
  else if (c0 && c0.close < c0.open && lastLowerWickRatio <= 0.28 && ibsOf(c0) <= 0.38) expiryCleanSig = 'PUT';
  else if (lastUpperWickRatio >= 0.55 || lastLowerWickRatio >= 0.55) expiryCleanSig = 'CAUTION';

  const factors: StrategyFactor[] = [
    { id: 'aroon14_dominance', name: '61. Aroon (14) Trend Dominance', signal: aroonSig, strength: Math.max(aroonUp, aroonDown), summary: `Up ${aroonUp} / Down ${aroonDown}` },
    { id: 'vortex14_sniper', name: '62. Vortex Indicator (VI±14)', signal: vortexSig, strength: vortexSig === 'NEUTRAL' ? 50 : 84, summary: `VI+ ${viPlus.toFixed(2)} / VI- ${viMinus.toFixed(2)}` },
    { id: 'elder_ray', name: '63. Elder-Ray Bull/Bear Power', signal: elderSig, strength: elderSig === 'NEUTRAL' ? 48 : 83, summary: `Bull ${bullPower.toFixed(precision)} · Bear ${bearPower.toFixed(precision)}` },
    { id: 'chande_kroll', name: '64. Chande Kroll Vol Stop', signal: ckSig, strength: ckSig === 'CAUTION' ? 32 : 82, summary: ckSig === 'CALL' ? 'Holding Above Vol Stop' : ckSig === 'PUT' ? 'Holding Below Vol Stop' : 'Inside Stop Band' },
    { id: 'hull_ma16', name: '65. Hull MA (16) Fast Turn', signal: hmaSig, strength: hmaSig === 'NEUTRAL' ? 46 : 87, summary: hmaSig === 'CALL' ? 'HMA Rising Below Price' : hmaSig === 'PUT' ? 'HMA Falling Above Price' : 'HMA Flat' },
    { id: 'body_accel', name: '66. Candle Body Acceleration', signal: bodyAccelSig, strength: bodyAccelSig === 'CAUTION' ? 28 : bodyAccelSig === 'NEUTRAL' ? 48 : 86, summary: bodyAccelSig === 'CAUTION' ? 'Momentum Decay Trap' : `Body ${(b0 / safeAtr).toFixed(2)}x ATR` },
    { id: 'climax_shield', name: '67. Climax Spike Exhaustion Shield', signal: climaxSig, strength: climaxSpike ? 20 : 78, summary: climaxSpike ? `Climax Spike ${(r0 / safeAtr).toFixed(1)}x ATR` : 'Normal Expansion' },
    { id: 'micro_wm', name: '68. Micro Double Bottom/Top', signal: wmSig, strength: wmSig === 'NEUTRAL' ? 44 : 88, summary: wmSig === 'CALL' ? 'Double-Bottom Bounce' : wmSig === 'PUT' ? 'Double-Top Rejection' : 'No W/M Pattern' },
    { id: 'close_break3', name: '69. 3-Bar Structural Close Break', signal: closeBreakSig, strength: closeBreakSig === 'NEUTRAL' ? 46 : 85, summary: closeBreakSig === 'CALL' ? 'Closed Above Prior 2 Closes' : closeBreakSig === 'PUT' ? 'Closed Below Prior 2 Closes' : 'Inside Prior Range' },
    { id: 'fvg_magnet', name: '70. FVG Imbalance Magnet', signal: fvgMagSig, strength: fvgMagSig === 'NEUTRAL' ? 44 : 86, summary: fvgMagSig === 'CALL' ? 'Active Bullish FVG Cushion' : fvgMagSig === 'PUT' ? 'Active Bearish FVG Cap' : 'No Near FVG' },
    { id: 'htf_bar_confirm', name: '71. HTF Candle Momentum Gate', signal: htfBarSig, strength: htfBarSig === 'NEUTRAL' ? 45 : 89, summary: htfBarSig === 'CALL' ? 'HTF Candle Green & Advancing' : htfBarSig === 'PUT' ? 'HTF Candle Red & Pressing' : 'HTF Bar Mixed' },
    { id: 'ibs_expiry', name: '72. 3-Bar IBS Close Strength', signal: ibsSig, strength: Math.round(Math.abs(weightedIbs - 0.5) * 160 + 20), summary: `Weighted IBS ${(weightedIbs * 100).toFixed(0)}%` },
    { id: 'zscore_gate', name: '73. Z-Score (20σ) Extension Gate', signal: zSig, strength: zSig === 'CAUTION' ? 25 : 79, summary: `Z-Score ${zScore >= 0 ? '+' : ''}${zScore.toFixed(2)}σ` },
    { id: 'dual_div_shield', name: '74. Dual RSI+MACD Momentum', signal: dualDivSig, strength: dualDivSig === 'NEUTRAL' ? 46 : 84, summary: dualDivSig === 'CALL' ? 'Dual Oscillator Rising' : dualDivSig === 'PUT' ? 'Dual Oscillator Falling' : 'Mixed Momentum' },
    { id: 'expiry_clean', name: '75. Binary Expiry Clean-Close', signal: expiryCleanSig, strength: expiryCleanSig === 'CAUTION' ? 24 : expiryCleanSig === 'NEUTRAL' ? 48 : 91, summary: expiryCleanSig === 'CAUTION' ? 'Heavy Rejection Wick Risk' : `Wick U:${Math.round(lastUpperWickRatio * 100)}% L:${Math.round(lastLowerWickRatio * 100)}%` },
  ];

  let bullSniperVotes = 0;
  let bearSniperVotes = 0;
  for (const f of factors) {
    if (f.signal === 'CALL') bullSniperVotes++;
    else if (f.signal === 'PUT') bearSniperVotes++;
  }

  let sniperBullPenalty = 0;
  let sniperBearPenalty = 0;
  if (climaxSpike) {
    sniperBullPenalty += 5;
    sniperBearPenalty += 5;
  }
  if (lastUpperWickRatio >= 0.52) sniperBullPenalty += 6;
  if (lastLowerWickRatio >= 0.52) sniperBearPenalty += 6;
  if (zScore >= 2.25 && srFib.structure === 'CONSOLIDATION') sniperBullPenalty += 5;
  if (zScore <= -2.25 && srFib.structure === 'CONSOLIDATION') sniperBearPenalty += 5;

  return {
    factors,
    bullSniperVotes,
    bearSniperVotes,
    sniperBullPenalty,
    sniperBearPenalty,
    weightedIbs,
    zScore,
    lastUpperWickRatio,
    lastLowerWickRatio,
  };
}

export function analyzeMarketCandles(params: {
  market: NxeMarket;
  candles: NxeCandle[];
  precision: number;
  currentPrice: number;
  tfSec: number;
  config: ScannerConfigRow;
  higherTfCandles?: NxeCandle[];
  cooldownLossAtMs?: number;
  targetTimestampMs?: number;
}): MarketAnalysisDiagnostics {
  const {
    market,
    candles,
    precision,
    currentPrice,
    tfSec,
    config,
    higherTfCandles,
    cooldownLossAtMs,
    targetTimestampMs,
  } = params;
  const tfLabel = formatTimeframeLabel(tfSec);
  const nowSec = Math.floor(Date.now() / 1000);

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

  // 3. Moving Average Ribbon (EMA9, EMA21, EMA50) + ADX(14)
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

  if (adxInfo.adx >= 20) {
    if (adxInfo.plusDi > adxInfo.minusDi + 3) trendBull += 4;
    else if (adxInfo.minusDi > adxInfo.plusDi + 3) trendBear += 4;
  }

  // 4. Multi-Timeframe (MTF) Analysis (Real HTF preferred, else synthesized 3x)
  const mtfConfirmed = Boolean(higherTfCandles && higherTfCandles.length >= 20);
  const effectiveHtf = mtfConfirmed ? higherTfCandles! : synthesizeHigherTimeframe(candles, 3);
  let mtfTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (effectiveHtf.length >= 12) {
    const hCloses = effectiveHtf.map((c) => c.close);
    const hEma9 = computeEmaSeries(hCloses, 9);
    const hEma21 = computeEmaSeries(hCloses, 21);
    const h9 = hEma9[hEma9.length - 1];
    const h21 = hEma21[hEma21.length - 1];
    const hLast = effectiveHtf[effectiveHtf.length - 1];
    if (h9 > h21 && hLast.close >= h21) {
      mtfTrend = 'BULLISH';
      trendBull += mtfConfirmed ? 5 : 4;
    } else if (h9 < h21 && hLast.close <= h21) {
      mtfTrend = 'BEARISH';
      trendBear += mtfConfirmed ? 5 : 4;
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

  // 9. Volume + Psychology + Fundamental
  const volProxy = analyzeVolumeProxy(candles);
  const psych = analyzePsychology(candles, price, precision, rsi14, atr14);
  const fundamental = getFundamentalAssessment(market.symbol, market.marketType, targetTimestampMs);
  const realNewsBoostBull =
    market.marketType === 'REAL' && fundamental.bias === 'BULLISH' && fundamental.conviction >= 45
      ? Math.min(6, Math.round(fundamental.conviction / 15))
      : 0;
  const realNewsBoostBear =
    market.marketType === 'REAL' && fundamental.bias === 'BEARISH' && fundamental.conviction >= 45
      ? Math.min(6, Math.round(fundamental.conviction / 15))
      : 0;

  const volPsychFundBull = Math.max(
    0,
    Math.min(18, volProxy.bullPoints + Math.round(fundamental.bullPoints * 0.75) + realNewsBoostBull + psych.bullBoost - psych.bullPenalty) +
      Math.round(volBaseScore * 0.65),
  );
  const volPsychFundBear = Math.max(
    0,
    Math.min(18, volProxy.bearPoints + Math.round(fundamental.bearPoints * 0.75) + realNewsBoostBear + psych.bearBoost - psych.bearPenalty) +
      Math.round(volBaseScore * 0.65),
  );

  // 9.5 Strategies 16-20
  const vwapRes = analyzeVwapAnchor(candles, price, atr14);
  const smcRes = detectLiquiditySweepAndFvg(candles, atr14);
  const sniperRes = analyzeEmaPullbackSniper(candles, ema9, ema21, ema50, atr14);
  const cciWrRes = computeCciAndWilliamsR(candles);
  const haRes = analyzeHeikinAshiFlow(candles);
  const instBull = Math.min(14, Math.round((vwapRes.bullPoints + smcRes.bullPoints + sniperRes.bullPoints + cciWrRes.bullPoints + haRes.bullPoints) * 0.78));
  const instBear = Math.min(14, Math.round((vwapRes.bearPoints + smcRes.bearPoints + sniperRes.bearPoints + cciWrRes.bearPoints + haRes.bearPoints) * 0.78));

  // 9.7 Strategies 21-60
  const f21 = computeIchimoku(candles, price);
  const f22 = computeSupertrend(candles);
  const f23 = computePsar(candles);
  const f24 = computeMacroEmaStrategy(closes, price);
  const f25 = computeStochRsiFactor(rsiSeries);
  const f26 = computeMfiProxyFactor(candles);
  const f27 = computeMultiRocFactor(closes, price);
  const f28 = computeAwesomeOscillator(candles);
  const f29 = computeTrixFactor(closes);
  const f30 = computeUltimateOscillator(candles);
  const f31 = computeCmoFactor(closes);
  const f32 = computeKdjFactor(candles);
  const f33 = computeMacdAccelerationFactor(macd);
  const f34 = computeFisherTransform(candles);
  const f35 = computeDpoFactor(closes);
  const f36 = computeRviFactor(candles);

  const quantStats = computeQuantChannelAndStatStrategies({
    candles,
    closes,
    price,
    atr14,
    bbUpper,
    bbLower,
    bbMean,
    bbStd,
    bbPercentB,
    precision,
  });

  const selfAudit = runSelfAuditBacktest(candles, closes, ema9Series, ema21Series, rsiSeries);
  const otcMicro = computeOtcAndSmcMicroStrategies({
    candles,
    price,
    precision,
    atr14,
    ema9,
    ema21,
    srFib,
    pattern,
    psych,
  });
  const sniper75 = computeBinarySniperStrategies75({
    candles,
    closes,
    effectiveHtf,
    price,
    precision,
    atr14,
    bbMean,
    bbStd,
    srFib,
    rsiDivergence,
    macd,
  });

  const strategies21to75 = [
    f21, f22, f23, f24, f25, f26, f27, f28, f29, f30, f31, f32, f33, f34, f35, f36,
    ...quantStats.factors,
    selfAudit.factor,
    ...otcMicro.factors,
    ...sniper75.factors,
  ];

  // 10. Anti-Exhaustion, Wick Trap, S/R Wall, Chop & OTC-Algorithm Accuracy Filters
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  const c2 = candles[candles.length - 3];
  let bullTrapPenalty = otcMicro.otcBullPenalty + sniper75.sniperBullPenalty;
  let bearTrapPenalty = otcMicro.otcBearPenalty + sniper75.sniperBearPenalty;

  if (c0 && c1 && atr14 > 0) {
    const r0 = Math.max(1e-9, c0.high - c0.low);
    const b0 = Math.abs(c0.close - c0.open);
    const uWick0 = c0.high - Math.max(c0.open, c0.close);
    const lWick0 = Math.min(c0.open, c0.close) - c0.low;
    const r1 = Math.max(1e-9, c1.high - c1.low);
    const b1 = Math.abs(c1.close - c1.open);
    const uWick1 = c1.high - Math.max(c1.open, c1.close);
    const lWick1 = Math.min(c1.open, c1.close) - c1.low;

    if ((c0.close > c0.open && b0 > atr14 * 2.15) || uWick0 > Math.max(b0 * 1.4, r0 * 0.48) || uWick1 > Math.max(b1 * 1.5, r1 * 0.5)) {
      bullTrapPenalty += 8;
    }
    if ((c0.close < c0.open && b0 > atr14 * 2.15) || lWick0 > Math.max(b0 * 1.4, r0 * 0.48) || lWick1 > Math.max(b1 * 1.5, r1 * 0.5)) {
      bearTrapPenalty += 8;
    }

    if (c2) {
      const threeBull = c0.close > c0.open && c1.close > c1.open && c2.close > c2.open;
      const threeBear = c0.close < c0.open && c1.close < c1.open && c2.close < c2.open;
      if (threeBull && (price > ema9 + atr14 * 0.85 || (b0 < b1 * 0.72 && rsi14 >= 60))) {
        bullTrapPenalty += 7;
      }
      if (threeBear && (price < ema9 - atr14 * 0.85 || (b0 < b1 * 0.72 && rsi14 <= 40))) {
        bearTrapPenalty += 7;
      }
    }
  }

  const srLower = srFib.srContext.toLowerCase();
  if (srLower.includes('support') && !srLower.includes('bearish bos')) {
    if (srFib.structure === 'UPTREND_HH_HL') bearTrapPenalty += 9;
    else if (srLower.includes('multi-touch support')) bearTrapPenalty += 6;
  }
  if (srLower.includes('resistance') && !srLower.includes('bullish bos')) {
    if (srFib.structure === 'DOWNTREND_LH_LL') bullTrapPenalty += 9;
    else if (srLower.includes('multi-touch resistance')) bullTrapPenalty += 6;
  }

  const emaTangled = atr14 > 0 && Math.abs(ema9 - ema21) < atr14 * 0.11 && adxInfo.adx < 17;
  const chopPenalty = (emaTangled ? 7 : 0) + (quantStats.choppinessIndex > 64 && quantStats.kaufmanEr < 0.2 ? 6 : 0);

  if (mtfTrend === 'BEARISH' && ema21 < ema50 && rsiDivergence !== 'BULLISH') {
    bullTrapPenalty += mtfConfirmed ? 8 : 6;
  }
  if (mtfTrend === 'BULLISH' && ema21 > ema50 && rsiDivergence !== 'BEARISH') {
    bearTrapPenalty += mtfConfirmed ? 8 : 6;
  }

  if (selfAudit.winRatePct !== null && selfAudit.winRatePct < 42) {
    bullTrapPenalty += 5;
    bearTrapPenalty += 5;
  }

  // Score fusion across all 75 strategies
  let bullExtraVotes = 0;
  let bearExtraVotes = 0;
  let callVotesRaw = 0;
  let putVotesRaw = 0;
  for (const s of strategies21to75) {
    if (s.signal === 'CALL') {
      bullExtraVotes += s.strength >= 84 ? 1.15 : 0.8;
      callVotesRaw++;
    } else if (s.signal === 'PUT') {
      bearExtraVotes += s.strength >= 84 ? 1.15 : 0.8;
      putVotesRaw++;
    }
  }

  const oscQuantBull = Math.min(16, Math.round(bullExtraVotes * 0.44 + otcMicro.otcSniperBullBonus));
  const oscQuantBear = Math.min(16, Math.round(bearExtraVotes * 0.44 + otcMicro.otcSniperBearBonus));

  const bullAlignmentBonus =
    (trendBull >= 10 && momBull >= 8 && instBull >= 4 && oscQuantBull >= 6 ? 5 : 0) +
    (sniper75.bullSniperVotes >= 8 && sniper75.bullSniperVotes > sniper75.bearSniperVotes * 1.6 ? 3 : 0);
  const bearAlignmentBonus =
    (trendBear >= 10 && momBear >= 8 && instBear >= 4 && oscQuantBear >= 6 ? 5 : 0) +
    (sniper75.bearSniperVotes >= 8 && sniper75.bearSniperVotes > sniper75.bullSniperVotes * 1.6 ? 3 : 0);
  const extraConsensusBull = callVotesRaw >= 24 && callVotesRaw > putVotesRaw * 1.8 ? 6 : callVotesRaw >= 17 && callVotesRaw > putVotesRaw * 1.4 ? 3 : 0;
  const extraConsensusBear = putVotesRaw >= 24 && putVotesRaw > callVotesRaw * 1.8 ? 6 : putVotesRaw >= 17 && putVotesRaw > callVotesRaw * 1.4 ? 3 : 0;
  const selfAuditBoost = selfAudit.winRatePct !== null && selfAudit.winRatePct >= 62 ? 3 : 0;

  const bullRaw =
    trendBull +
    patternBull +
    momBull +
    srTotalBull +
    Math.min(18, volPsychFundBull) +
    instBull +
    oscQuantBull +
    bullAlignmentBonus +
    extraConsensusBull +
    selfAuditBoost;

  const bearRaw =
    trendBear +
    patternBear +
    momBear +
    srTotalBear +
    Math.min(18, volPsychFundBear) +
    instBear +
    oscQuantBear +
    bearAlignmentBonus +
    extraConsensusBear +
    selfAuditBoost;

  const payoutPenalty = market.payout < config.min_payout ? Math.min(20, (config.min_payout - market.payout) * 1.5) : 0;
  const qualityPenalty = (!fresh ? 25 : 0) + (!completenessValid ? 25 : 0) + (fundamental.highImpactWindow ? 18 : 0);

  const bullScore = Math.max(0, Math.min(99, Math.round(bullRaw - payoutPenalty - qualityPenalty - bullTrapPenalty - chopPenalty)));
  const bearScore = Math.max(0, Math.min(99, Math.round(bearRaw - payoutPenalty - qualityPenalty - bearTrapPenalty - chopPenalty)));

  const directionalMargin = Math.abs(bullScore - bearScore);
  const otcStrictActive = (config.otc_strict_mode ?? 1) === 1 && market.marketType === 'OTC';
  const minMarginReq = otcStrictActive ? 12 : 8;
  const preliminaryDir: SignalDirection | 'NEUTRAL' =
    directionalMargin < minMarginReq ? 'NEUTRAL' : bullScore > bearScore ? 'CALL' : 'PUT';

  const bestScore = Math.max(bullScore, bearScore);
  const isCall = preliminaryDir === 'CALL';

  // Assemble Strategy 1-20 rows + Strategy 21-75 rows = Full 75-Strategy Matrix
  const strategies1to20: StrategyFactor[] = [
    {
      id: 'technical',
      name: '1. 75-Strategy Confluence',
      signal: preliminaryDir,
      strength: bestScore,
      summary: `Unified 75-strategy score ${bestScore}/100 (Edge +${directionalMargin})`,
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
      strength: fundamental.highImpactWindow
        ? 15
        : fundamental.bias === 'NEUTRAL'
          ? 50
          : Math.min(95, 65 + Math.round(fundamental.conviction * 0.3)),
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
      summary: `RSI ${rsi14.toFixed(1)}${rsiDivergence !== 'NONE' ? ` (${rsiDivergence} Div)` : ''} · MACD ${macd.histogram >= 0 ? '+' : ''}${macd.histogram.toFixed(precision)}`,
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
      signal: volatilityRegime === 'EXTREME_SPIKE' || volatilityRegime === 'DEAD_FLAT' ? 'CAUTION' : preliminaryDir,
      strength: volatilityRegime === 'OPTIMAL' ? 88 : volatilityRegime === 'EXPANSION' ? 70 : 30,
      summary: `${volatilityRegime} (${atrRatio.toFixed(2)}x median ATR)`,
    },
    {
      id: 'mtf',
      name: '14. Multi-Timeframe (MTF)',
      signal: mtfTrend === 'BULLISH' ? 'CALL' : mtfTrend === 'BEARISH' ? 'PUT' : 'NEUTRAL',
      strength: mtfTrend === 'NEUTRAL' ? 40 : mtfConfirmed ? 92 : 82,
      summary: `HTF Trend: ${mtfTrend}${mtfConfirmed ? ' (Real HTF)' : ' (3x Synth)'}`,
    },
    {
      id: 'psychology',
      name: '15. Market Psychology',
      signal: psych.bullPenalty > 0 || psych.bearPenalty > 0 ? 'CAUTION' : preliminaryDir,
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

  const strategyMatrix: StrategyFactor[] = [...strategies1to20, ...strategies21to75];

  // Consensus Audit across all 75 strategies
  let callVotes = 0;
  let putVotes = 0;
  let cautionVotes = 0;
  for (const s of strategyMatrix) {
    if (s.signal === 'CALL') callVotes++;
    else if (s.signal === 'PUT') putVotes++;
    else if (s.signal === 'CAUTION') cautionVotes++;
  }
  const activeVotes = Math.max(1, callVotes + putVotes);
  const agreedStrategies = preliminaryDir === 'CALL' ? callVotes : preliminaryDir === 'PUT' ? putVotes : Math.max(callVotes, putVotes);
  const opposingStrategies = preliminaryDir === 'CALL' ? putVotes : preliminaryDir === 'PUT' ? callVotes : Math.min(callVotes, putVotes);
  const consensusPct = Math.round((agreedStrategies / activeVotes) * 100);

  const breakdown = {
    trendScore: isCall ? trendBull : trendBear,
    patternScore: isCall ? patternBull : patternBear,
    momentumScore: isCall ? momBull : momBear,
    supportResistanceScore: isCall ? srTotalBull : srTotalBear,
    volatilityScore: Math.min(15, isCall ? volPsychFundBull : volPsychFundBear),
    payoutPenalty: Math.round(payoutPenalty),
    qualityPenalty: qualityPenalty + chopPenalty + (isCall ? bullTrapPenalty : bearTrapPenalty),
  };

  // Quality & OTC-Algorithm Accuracy Gates
  const rejectionReasons: string[] = [];
  if (cooldownLossAtMs) {
    const minsAgo = Math.max(1, Math.round((Date.now() - cooldownLossAtMs) / 60000));
    rejectionReasons.push(`Post-loss OTC cooldown active (${minsAgo}m ago)`);
  }
  if (!fresh) rejectionReasons.push(`Stale market data (${lagSeconds}s lag > ${maxAllowedLag}s limit)`);
  if (!completenessValid) {
    rejectionReasons.push(`Incomplete candle history (${candles.length}/${config.min_candles} bars, ${completenessPct}% valid)`);
  }
  if (fundamental.highImpactWindow) {
    rejectionReasons.push(`High-impact news blackout: ${fundamental.summary}`);
  } else if (
    market.marketType === 'REAL' &&
    fundamental.conviction >= 65 &&
    ((preliminaryDir === 'CALL' && fundamental.bias === 'BEARISH') ||
      (preliminaryDir === 'PUT' && fundamental.bias === 'BULLISH')) &&
    bestScore < 90
  ) {
    rejectionReasons.push(`Counter-news conflict: ${fundamental.summary}`);
  }
  if (market.payout < config.min_payout) {
    rejectionReasons.push(`Payout ${market.payout}% below ${config.min_payout}% minimum`);
  }
  if (preliminaryDir === 'NEUTRAL') {
    rejectionReasons.push(`Directional conflict (CALL ${bullScore} vs PUT ${bearScore}, edge +${directionalMargin})`);
  }
  if (bestScore < config.min_score) {
    rejectionReasons.push(`75-Strategy score ${bestScore} below ${config.min_score} threshold`);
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
  if ((config.otc_strict_mode ?? 1) === 1) {
    if (
      mtfConfirmed &&
      bestScore < 88 &&
      rsiDivergence === 'NONE' &&
      ((preliminaryDir === 'CALL' && mtfTrend === 'BEARISH') ||
        (preliminaryDir === 'PUT' && mtfTrend === 'BULLISH'))
    ) {
      rejectionReasons.push(`Counter-HTF trend filtered (${mtfTrend} vs ${preliminaryDir})`);
    }
    if (otcMicro.otcTrapRisk === 'HIGH' && bestScore < 86) {
      rejectionReasons.push('High OTC wick/trap risk filtered for accuracy');
    }
    if (quantStats.choppinessIndex > 60 && quantStats.kaufmanEr < 0.24) {
      rejectionReasons.push(`Market chop filtered (CHOP ${quantStats.choppinessIndex.toFixed(1)}, ER ${(quantStats.kaufmanEr * 100).toFixed(0)}%)`);
    }
    if (
      preliminaryDir === 'CALL' &&
      sniper75.lastUpperWickRatio >= 0.56 &&
      sniper75.weightedIbs < 0.34
    ) {
      rejectionReasons.push('Heavy upper rejection wick opposing CALL close');
    }
    if (
      preliminaryDir === 'PUT' &&
      sniper75.lastLowerWickRatio >= 0.56 &&
      sniper75.weightedIbs > 0.66
    ) {
      rejectionReasons.push('Heavy lower buyer absorption wick opposing PUT close');
    }
    if (Math.abs(sniper75.zScore) >= 2.35 && adxInfo.adx < 24) {
      rejectionReasons.push(`Overextended Z-Score (${sniper75.zScore.toFixed(2)}σ) exhaustion trap`);
    }
  }
  if (otcStrictActive) {
    if (consensusPct < 60 || agreedStrategies < 27) {
      rejectionReasons.push(`OTC Strict Consensus ${consensusPct}% (${agreedStrategies}/75) too weak`);
    }
    if (otcMicro.otcFlatChop) {
      rejectionReasons.push(`OTC micro-doji manipulation trap (${otcMicro.microDojiCount}/6 dojis)`);
    }
    if (selfAudit.winRatePct !== null && selfAudit.sampleCount >= 5 && selfAudit.winRatePct < 45) {
      rejectionReasons.push(`Low walk-forward backtest rate (${selfAudit.winRatePct}%) on this pair`);
    }
    if (cautionVotes >= 10) {
      rejectionReasons.push(`Elevated caution alerts (${cautionVotes} strategies flagged risk)`);
    }
  }

  const qualified = rejectionReasons.length === 0;
  const category: SignalCategory = bestScore >= config.sure_shot_min_score && consensusPct >= 68 ? 'SURE_SHOT' : 'STANDARD';

  const supportingEvidence: string[] = [];
  if (preliminaryDir !== 'NEUTRAL') {
    supportingEvidence.push(
      `75-Strategy Vote: ${agreedStrategies} agree / ${opposingStrategies} oppose (${consensusPct}% consensus) · Score ${bestScore}/100`,
    );
    supportingEvidence.push(
      `Structure & Trend: ${srFib.structure.replace(/_/g, ' ')} · MTF ${mtfTrend}${mtfConfirmed ? ' [Real HTF]' : ''} · ADX ${adxInfo.adx.toFixed(1)} · ${f21.summary}`,
    );
    supportingEvidence.push(`Candlestick & PA: ${pattern.label} · ${pattern.priceActionNote} · ${f22.summary}`);
    supportingEvidence.push(
      `Momentum & Oscillators: RSI ${rsi14.toFixed(1)}${rsiDivergence !== 'NONE' ? ` [${rsiDivergence} DIV]` : ''} · MACD ${macd.histogram >= 0 ? '+' : ''}${macd.histogram.toFixed(precision)} · ${cciWrRes.summary}`,
    );
    supportingEvidence.push(
      `Quant & OTC Guard: CHOP ${quantStats.choppinessIndex.toFixed(1)} · ER ${(quantStats.kaufmanEr * 100).toFixed(0)}% · Hurst ${quantStats.hurstExponent.toFixed(2)} · Trap Risk ${otcMicro.otcTrapRisk}`,
    );
    supportingEvidence.push(
      `Sniper, SMC & Backtest: ${sniperRes.summary} · ${smcRes.summary} · Audit: ${selfAudit.factor.summary}`,
    );
    if (fundamental.bias !== 'NEUTRAL' || fundamental.highImpactWindow) {
      supportingEvidence.push(`Macro News Direction: ${fundamental.summary}`);
    }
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
    direction: preliminaryDir,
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
      totalStrategies: strategyMatrix.length,
      agreedStrategies,
      opposingStrategies,
      consensusPct,
      choppinessIndex: Number(quantStats.choppinessIndex.toFixed(1)),
      kaufmanEr: Number(quantStats.kaufmanEr.toFixed(2)),
      hurstExponent: Number(quantStats.hurstExponent.toFixed(2)),
      selfAuditWinRate: selfAudit.winRatePct,
      otcTrapRisk: otcMicro.otcTrapRisk,
      mtfConfirmed,
    },
    strategyMatrix,
    supportingEvidence,
    candles: candles.slice(-60),
    ema9Series: ema9Series.slice(-60),
    ema21Series: ema21Series.slice(-60),
  };
}

export async function runDeepMultiPassAnalysis(params: {
  markets: NxeMarket[];
  tfSec: number;
  config: ScannerConfigRow;
  fetchMultiCandlesFn: (
    symbols: string[],
    tf: number,
    limit: number,
  ) => Promise<Map<string, { precision: number; price: number; candles: NxeCandle[] }>>;
  recentLossMap?: Map<string, number>;
  candleLimit?: number;
  htfShortlistCount?: number;
  targetTimestampMs?: number;
}): Promise<MarketAnalysisDiagnostics[]> {
  const {
    markets,
    tfSec,
    config,
    fetchMultiCandlesFn,
    recentLossMap = new Map<string, number>(),
    candleLimit = 150,
    htfShortlistCount = 10,
    targetTimestampMs,
  } = params;

  if (markets.length === 0) return [];
  const symbols = markets.map((m) => m.symbol);
  const [candleMap] = await Promise.all([
    fetchMultiCandlesFn(symbols, tfSec, candleLimit),
    getEconomicCalendar(false).catch(() => null),
  ]);

  // Pass 1: 60-Strategy scan on full 150-bar history
  const pass1: MarketAnalysisDiagnostics[] = [];
  for (const m of markets) {
    const data = candleMap.get(m.symbol);
    if (!data) continue;
    pass1.push(
      analyzeMarketCandles({
        market: m,
        candles: data.candles,
        precision: data.precision,
        currentPrice: data.price,
        tfSec,
        config,
        cooldownLossAtMs: recentLossMap.get(m.symbol),
        targetTimestampMs,
      }),
    );
  }

  pass1.sort((a, b) => {
    if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
    if (a.freshness.fresh !== b.freshness.fresh) return a.freshness.fresh ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.indicators.consensusPct - a.indicators.consensusPct;
  });

  // Pass 2: Fetch genuine Higher-Timeframe (HTF) candles for top shortlist & re-confirm
  const shortlist = pass1
    .filter((a) => a.freshness.fresh && a.completeness.valid && !recentLossMap.has(a.symbol))
    .slice(0, htfShortlistCount);

  if (shortlist.length === 0) return pass1;

  const higherTfSec = getHigherTimeframeSec(tfSec);
  const htfMap = await fetchMultiCandlesFn(
    shortlist.map((a) => a.symbol),
    higherTfSec,
    70,
  );

  const marketBySymbol = new Map(markets.map((m) => [m.symbol, m]));
  const upgradedMap = new Map<string, MarketAnalysisDiagnostics>();

  for (const item of shortlist) {
    const m = marketBySymbol.get(item.symbol);
    const base = candleMap.get(item.symbol);
    const htf = htfMap.get(item.symbol);
    if (!m || !base || !htf?.candles || htf.candles.length < 20) continue;

    const reAnalyzed = analyzeMarketCandles({
      market: m,
      candles: base.candles,
      precision: base.precision,
      currentPrice: base.price,
      tfSec,
      config,
      higherTfCandles: htf.candles,
      cooldownLossAtMs: recentLossMap.get(m.symbol),
      targetTimestampMs,
    });
    upgradedMap.set(item.symbol, reAnalyzed);
  }

  const finalResults = pass1.map((a) => upgradedMap.get(a.symbol) ?? a);
  finalResults.sort((a, b) => {
    if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
    if (a.freshness.fresh !== b.freshness.fresh) return a.freshness.fresh ? -1 : 1;
    const aMtf =
      (a.direction === 'CALL' && a.indicators.mtfTrend === 'BULLISH') ||
      (a.direction === 'PUT' && a.indicators.mtfTrend === 'BEARISH');
    const bMtf =
      (b.direction === 'CALL' && b.indicators.mtfTrend === 'BULLISH') ||
      (b.direction === 'PUT' && b.indicators.mtfTrend === 'BEARISH');
    if (aMtf !== bMtf) return aMtf ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    if (b.indicators.consensusPct !== a.indicators.consensusPct) return b.indicators.consensusPct - a.indicators.consensusPct;
    if (b.directionalMargin !== a.directionalMargin) return b.directionalMargin - a.directionalMargin;
    if (b.payout !== a.payout) return b.payout - a.payout;
    return a.freshness.lagSeconds - b.freshness.lagSeconds;
  });

  return finalResults;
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
