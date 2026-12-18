import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  Cpu,
  Crown,
  ImagePlus,
  Info,
  Lock,
  RefreshCw,
  ScanLine,
  Sparkles,
} from 'lucide-react';
import { api } from '../api';
import type { AiChartScanResult, DailySignalQuota, LocalChartPixelMetrics, MarketInfo } from '../types';
import { ChartScanOverlay } from './ChartScanOverlay';

interface Props {
  quota: DailySignalQuota | null;
  onOpenPlans: () => void;
  onScanComplete: () => void;
}

const FEATURES = [
  'Dual Engine: Gemini Vision AI + Unlimited Local Quant Engine',
  'Auto-switches seamlessly to Local Engine if Gemini quota ends',
  '60 A-to-Z strategy checks (Structure, SMC, Quant, OTC Guard, MTF)',
  'Works with Real Market and OTC candlestick charts',
];

async function extractChartPixelMetrics(dataUrl: string): Promise<LocalChartPixelMetrics> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = Math.min(320, Math.max(80, img.width || 240));
        const h = Math.min(200, Math.max(60, img.height || 160));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('no ctx');
        }
        ctx.drawImage(img, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, w, h).data;

        let totalPixels = 0;
        let darkPixels = 0;
        let bullPixels = 0;
        let bearPixels = 0;
        let recentBull = 0;
        let recentBear = 0;
        let upperWicks = 0;
        let lowerWicks = 0;

        const colYAccumulator = new Array<number>(w).fill(0);
        const colCounts = new Array<number>(w).fill(0);

        for (let y = Math.floor(h * 0.1); y < Math.floor(h * 0.88); y++) {
          for (let x = Math.floor(w * 0.05); x < Math.floor(w * 0.92); x++) {
            const idx = (y * w + x) * 4;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            totalPixels++;

            const lum = (r + g + b) / 3;
            if (lum < 85) darkPixels++;

            const isBull = g > r + 24 && g > b + 15 && g > 75;
            const isBear = r > g + 24 && r > b + 15 && r > 75;
            const isRecent = x >= Math.floor(w * 0.62);

            if (isBull) {
              bullPixels++;
              if (isRecent) recentBull++;
              colYAccumulator[x] += y;
              colCounts[x]++;
              if (y < h * 0.35) upperWicks++;
              if (y > h * 0.65) lowerWicks++;
            } else if (isBear) {
              bearPixels++;
              if (isRecent) recentBear++;
              colYAccumulator[x] += y;
              colCounts[x]++;
              if (y < h * 0.35) upperWicks++;
              if (y > h * 0.65) lowerWicks++;
            }
          }
        }

        const safeTotal = Math.max(1, totalPixels);
        const candleDensity = (bullPixels + bearPixels) / safeTotal;
        const looksLikeChart = candleDensity >= 0.004;

        // Compute left-half vs right-half vertical centroid (smaller y = higher price)
        let leftY = 0;
        let leftC = 0;
        let rightY = 0;
        let rightC = 0;
        let minY = h;
        let maxY = 0;

        for (let x = 0; x < w; x++) {
          if (colCounts[x] === 0) continue;
          const avgY = colYAccumulator[x] / colCounts[x];
          if (avgY < minY) minY = avgY;
          if (avgY > maxY) maxY = avgY;
          if (x < w * 0.45) {
            leftY += avgY;
            leftC++;
          } else if (x > w * 0.58) {
            rightY += avgY;
            rightC++;
          }
        }

        const leftMean = leftC > 0 ? leftY / leftC : h * 0.5;
        const rightMean = rightC > 0 ? rightY / rightC : h * 0.5;
        const yDelta = (leftMean - rightMean) / Math.max(1, h); // positive = price rose
        const slopeDirection: 'UP' | 'DOWN' | 'FLAT' =
          yDelta > 0.04 ? 'UP' : yDelta < -0.04 ? 'DOWN' : 'FLAT';

        const safeRecent = Math.max(1, recentBull + recentBear);
        const safeCandleTotal = Math.max(1, bullPixels + bearPixels);

        resolve({
          looksLikeChart,
          width: img.width || w,
          height: img.height || h,
          bullPixelRatio: bullPixels / safeCandleTotal,
          bearPixelRatio: bearPixels / safeCandleTotal,
          recentBullRatio: recentBull / safeRecent,
          recentBearRatio: recentBear / safeRecent,
          slopeDirection,
          slopeStrength: Math.min(1, Math.abs(yDelta) * 5),
          upperWickDensity: upperWicks / safeCandleTotal,
          lowerWickDensity: lowerWicks / safeCandleTotal,
          volatilitySpread: Math.max(0, Math.min(1, (maxY - minY) / Math.max(1, h))),
          dominantTheme: darkPixels / safeTotal > 0.45 ? 'DARK' : 'LIGHT',
        });
      } catch {
        resolve({
          looksLikeChart: true,
          width: 300,
          height: 200,
          bullPixelRatio: 0.5,
          bearPixelRatio: 0.5,
          recentBullRatio: 0.5,
          recentBearRatio: 0.5,
          slopeDirection: 'FLAT',
          slopeStrength: 0,
          upperWickDensity: 0.2,
          lowerWickDensity: 0.2,
          volatilitySpread: 0.4,
          dominantTheme: 'DARK',
        });
      }
    };
    img.onerror = () => {
      resolve({
        looksLikeChart: true,
        width: 300,
        height: 200,
        bullPixelRatio: 0.5,
        bearPixelRatio: 0.5,
        recentBullRatio: 0.5,
        recentBearRatio: 0.5,
        slopeDirection: 'FLAT',
        slopeStrength: 0,
        upperWickDensity: 0.2,
        lowerWickDensity: 0.2,
        volatilitySpread: 0.4,
        dominantTheme: 'DARK',
      });
    };
    img.src = dataUrl;
  });
}

async function optimizeChartImageDataUrl(
  dataUrl: string,
  originalMime: string,
): Promise<{ dataUrl: string; mimeType: string }> {
  if (dataUrl.length < 900_000) {
    return { dataUrl, mimeType: originalMime || 'image/png' };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 1440;
        const w = img.width || 1280;
        const h = img.height || 720;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl, mimeType: originalMime || 'image/png' });
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const compressed = canvas.toDataURL('image/jpeg', 0.88);
        resolve({ dataUrl: compressed, mimeType: 'image/jpeg' });
      } catch {
        resolve({ dataUrl, mimeType: originalMime || 'image/png' });
      }
    };
    img.onerror = () => resolve({ dataUrl, mimeType: originalMime || 'image/png' });
    img.src = dataUrl;
  });
}

export function AiScanTab({ quota, onOpenPlans, onScanComplete }: Props) {
  const isPaid = Boolean(quota?.isPaid);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>('image/png');
  const [engineMode, setEngineMode] = useState<'AUTO' | 'LOCAL'>('AUTO');
  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  const [optionalSymbol, setOptionalSymbol] = useState<string>('');
  const [scanning, setScanning] = useState<boolean>(false);
  const [result, setResult] = useState<AiChartScanResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isPaid) return;
    let active = true;
    void api
      .getMarkets()
      .then((res) => {
        if (active) setMarkets(res.markets);
      })
      .catch(() => {
        // optional live pair lookup
      });
    return () => {
      active = false;
    };
  }, [isPaid]);

  const handleFile = (file: File) => {
    setErrorMsg(null);
    setResult(null);
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please select a PNG, JPEG, or WebP chart screenshot.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result === 'string') {
        const optimized = await optimizeChartImageDataUrl(reader.result, file.type || 'image/png');
        setMimeType(optimized.mimeType);
        setPreviewUrl(optimized.dataUrl);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRunScan = async () => {
    if (!previewUrl) return;
    setScanning(true);
    setErrorMsg(null);
    try {
      const localMetrics = await extractChartPixelMetrics(previewUrl);
      const [res] = await Promise.all([
        api.runAiScan({
          imageBase64: previewUrl,
          mimeType,
          engineMode,
          optionalSymbol: optionalSymbol || undefined,
          optionalTfSec: 60,
          localMetrics,
        }),
        new Promise((r) => setTimeout(r, 1250)),
      ]);
      setResult(res.analysis);
      onScanComplete();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to analyze chart screenshot.');
    } finally {
      setScanning(false);
    }
  };

  if (!isPaid) {
    return (
      <div className="max-w-md mx-auto py-4">
        <section className="rounded-3xl border border-amber-500/20 bg-[#0E1627] p-6 space-y-5 text-center shadow-xl">
          <div className="relative w-16 h-16 mx-auto rounded-2xl border border-amber-500/30 bg-amber-500/10 flex items-center justify-center">
            <Crown className="w-8 h-8 text-amber-400" />
            <span className="absolute -bottom-1.5 -right-1.5 w-6 h-6 rounded-full bg-[#070D19] border border-amber-500/40 flex items-center justify-center">
              <Lock className="w-3 h-3 text-amber-300" />
            </span>
          </div>

          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold tracking-widest text-amber-300 uppercase">
              <Sparkles className="w-3 h-3" />
              <span>PREMIUM FEATURE</span>
            </div>
            <h1 className="font-display text-2xl font-bold text-slate-50">AI & Local Chart Scan</h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              Upload any chart screenshot for Gemini Vision AI + Built-in Local Quant Engine analysis with 60 A-to-Z
              trading strategies.
            </p>
          </div>

          <ul className="space-y-2.5 text-left pt-1">
            {FEATURES.map((feat) => (
              <li key={feat} className="flex items-center gap-2.5 text-xs text-slate-200">
                <span className="w-5 h-5 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <Check className="w-3 h-3 text-amber-400" />
                </span>
                <span>{feat}</span>
              </li>
            ))}
          </ul>

          <button
            type="button"
            onClick={onOpenPlans}
            className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-950/30"
          >
            <Crown className="w-4 h-4" />
            <span>Upgrade to Premium</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Opens Plans — choose Weekly ($7) or Monthly ($15) to unlock AI & Local Chart Scan.
            <br />
            Live & Future 75-Strategy Signals already work without Gemini limits.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-lg font-bold text-slate-50">Hybrid Chart Scan</h1>
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold text-amber-300">
                PRO ACTIVE
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Gemini AI + Built-in Local Quant Fallback — analysis never stops even when API limit ends.
            </p>
          </div>
          <ScanLine className="w-6 h-6 text-blue-400 shrink-0" />
        </div>

        {/* Engine Mode Switcher */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#070D19] border border-slate-800">
          <button
            type="button"
            onClick={() => setEngineMode('AUTO')}
            className={`min-h-[38px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 ${
              engineMode === 'AUTO' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Auto (Gemini + Fallback)</span>
          </button>
          <button
            type="button"
            onClick={() => setEngineMode('LOCAL')}
            className={`min-h-[38px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 ${
              engineMode === 'LOCAL' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>Local Engine (Unlimited)</span>
          </button>
        </div>

        {markets.length > 0 && (
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400 block">
              Optional Pair Cross-Check (merges screenshot with live 75-strategy candles)
            </label>
            <select
              value={optionalSymbol}
              onChange={(e) => setOptionalSymbol(e.target.value)}
              className="w-full min-h-[40px] px-3 rounded-xl bg-[#070D19] border border-slate-800 text-xs text-slate-200 font-mono focus:outline-none focus:border-blue-500"
            >
              <option value="">Screenshot Only (Auto Detect)</option>
              {markets.map((m) => (
                <option key={m.symbol} value={m.symbol}>
                  {m.name} ({m.marketType}) — {m.payout}%
                </option>
              ))}
            </select>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
          }}
        />

        {!previewUrl ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full min-h-[190px] rounded-2xl border-2 border-dashed border-slate-700 hover:border-blue-500/60 bg-[#070D19] flex flex-col items-center justify-center gap-2.5 p-6 text-center"
          >
            <div className="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center">
              <ImagePlus className="w-6 h-6 text-blue-400" />
            </div>
            <div className="text-sm font-semibold text-slate-100">Tap to Upload Chart Screenshot</div>
            <div className="text-xs text-slate-400">PNG, JPG, or WebP from gallery or desktop</div>
          </button>
        ) : (
          <div className="space-y-3">
            <div className="relative rounded-2xl overflow-hidden border border-slate-800 bg-[#070D19]">
              <img src={previewUrl} alt="Chart screenshot preview" className="w-full max-h-[280px] object-contain" />
              <ChartScanOverlay active={scanning} label="Scanning Chart Setup" />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] rounded-xl border border-slate-700 bg-[#070D19] text-slate-200 text-xs font-semibold"
              >
                Change Screenshot
              </button>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleRunScan()}
                className="min-h-[44px] rounded-xl bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-70 text-white text-xs font-semibold flex items-center justify-center gap-2"
              >
                {scanning ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Scanning...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Analyze Chart</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {errorMsg}
          </div>
        )}
      </section>

      {result && (
        <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-100">
              {result.detectedPair} · {result.detectedTimeframe}
            </span>
            <div className="flex items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold border ${
                  result.engineUsed === 'GEMINI_AI'
                    ? 'bg-blue-500/15 border-blue-500/30 text-blue-300'
                    : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                }`}
              >
                {result.engineUsed === 'GEMINI_AI'
                  ? `GEMINI VISION (${result.modelUsed || 'gemini'})`
                  : 'LOCAL QUANT ENGINE'}
              </span>
              <span className="text-xs font-mono font-semibold text-cyan-300 tabular-nums">
                {result.confidence}% Confidence
              </span>
            </div>
          </div>

          {result.fallbackNotice && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 flex items-start gap-2 text-[11px] text-amber-200">
              <Info className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>{result.fallbackNotice}</span>
            </div>
          )}

          <div
            className={`w-full py-3 rounded-xl flex items-center justify-center gap-2 font-display text-lg font-bold text-white ${
              result.direction === 'CALL'
                ? 'bg-emerald-600'
                : result.direction === 'PUT'
                  ? 'bg-rose-600'
                  : 'bg-slate-700'
            }`}
          >
            {result.direction === 'CALL' && <ArrowUpRight className="w-5 h-5" />}
            {result.direction === 'PUT' && <ArrowDownRight className="w-5 h-5" />}
            <span>{result.direction}</span>
          </div>

          <div className="rounded-xl bg-[#070D19] border border-slate-800/80 p-3.5 space-y-2 text-xs">
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">Trend</span>
              <span className="text-slate-100 font-medium text-right">{result.trend}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">Pattern</span>
              <span className="text-slate-100 font-medium text-right">{result.pattern}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">S/R Levels</span>
              <span className="text-slate-100 font-medium text-right">{result.supportResistance}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">Entry Advice</span>
              <span className="text-cyan-300 font-medium text-right">{result.entryAdvice}</span>
            </div>
          </div>

          {result.strategyHighlights && result.strategyHighlights.length > 0 && (
            <div className="rounded-xl bg-[#070D19] border border-slate-800/80 p-3 space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-300">Strategy Highlights</div>
              <ul className="space-y-1 text-[11px] text-slate-400">
                {result.strategyHighlights.map((item, i) => (
                  <li key={i}>• {item}</li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-xs text-slate-300 leading-relaxed">{result.summary}</p>
        </section>
      )}
    </div>
  );
}
