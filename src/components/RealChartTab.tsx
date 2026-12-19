import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Search,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type {
  CandlePoint,
  DailySignalQuota,
  MarketDiagnostics,
  MarketInfo,
  ScanResponse,
} from '../types';
import {
  formatBdHHMM,
  formatBdHHMMSS,
  formatCountdownShort,
  getSyncedNowMs,
  getSyncedNowSec,
  syncServerTime,
} from '../time';
import { CandlestickCanvas } from './CandlestickCanvas';

interface Props {
  quota: DailySignalQuota | null;
  onSignalRecorded: () => void;
  onOpenPlans: () => void;
}

const STEP_LABELS = ['Market', 'Direction', 'Confirm', 'Ready'] as const;
const STEP_STATUS_LINES = [
  'Reading 150-bar live candles...',
  'Running 75-strategy & quant confluence...',
  'Verifying Real HTF & OTC algo guards...',
  'Locking high-accuracy entry setup...',
];

export function RealChartTab({ quota, onSignalRecorded, onOpenPlans }: Props) {
  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('');
  const [selectedMarket, setSelectedMarket] = useState<MarketInfo | null>(null);
  const [tfSec, setTfSec] = useState<number>(60);

  // Live candlestick stream
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [ema9Series, setEma9Series] = useState<number[]>([]);
  const [ema21Series, setEma21Series] = useState<number[]>([]);
  const [precision, setPrecision] = useState<number>(5);
  const [livePrice, setLivePrice] = useState<number>(0);
  const [remainingSec, setRemainingSec] = useState<number>(0);
  const [isFresh, setIsFresh] = useState<boolean>(true);
  const [supportLevel, setSupportLevel] = useState<number | null>(null);
  const [resistanceLevel, setResistanceLevel] = useState<number | null>(null);
  const [chartLoading, setChartLoading] = useState<boolean>(true);
  const [chartError, setChartError] = useState<string | null>(null);

  // Market selector sheet
  const [marketModalOpen, setMarketModalOpen] = useState<boolean>(false);
  const [marketTab, setMarketTab] = useState<'REAL' | 'OTC'>('OTC');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Signal analysis workflow
  const [analysing, setAnalysing] = useState<boolean>(false);
  const [stepIdx, setStepIdx] = useState<number>(0);
  const [scanResult, setScanResult] = useState<ScanResponse | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [whyOpen, setWhyOpen] = useState<boolean>(true);
  const [entryCountdownSec, setEntryCountdownSec] = useState<number | null>(null);
  const [bdClockSec, setBdClockSec] = useState<number>(() => getSyncedNowSec());
  const candleEndSecRef = useRef<number | null>(null);
  const entryTargetSecRef = useRef<number | null>(null);
  const tfSecRef = useRef<number>(tfSec);
  tfSecRef.current = tfSec;

  // Load market catalog initially
  useEffect(() => {
    let active = true;
    void api
      .getMarkets()
      .then((res) => {
        if (!active) return;
        const sorted = res.markets.slice().sort((a, b) => b.payout - a.payout);
        setMarkets(sorted);
        const preferred =
          sorted.find((m) => m.symbol === res.activeAsset) ??
          sorted.find((m) => m.marketType === 'OTC') ??
          sorted[0];
        if (preferred) {
          setSelectedSymbol(preferred.symbol);
          setSelectedMarket(preferred);
          setMarketTab(preferred.marketType);
        }
      })
      .catch((err) => {
        if (active) setChartError(err instanceof Error ? err.message : 'Unable to load markets.');
      });
    return () => {
      active = false;
    };
  }, []);

  const loadLiveCandles = useCallback(async (sym: string, tf: number, silent = false) => {
    if (!sym) return;
    if (!silent) setChartLoading(true);
    try {
      const res = await api.getCandles(sym, tf, 65);
      if (res.serverTimeSec) {
        syncServerTime(res.serverTimeSec);
      }
      const syncedNowSec = getSyncedNowMs() / 1000;
      const computedEndSec =
        typeof res.candleEndSec === 'number' && res.candleEndSec > syncedNowSec - tf
          ? res.candleEndSec
          : syncedNowSec + Math.max(0, res.remainingSec);

      // Update anchor only when candle actually rolled or drifted by >1.5s to prevent timer jitter
      if (
        candleEndSecRef.current === null ||
        Math.abs(computedEndSec - candleEndSecRef.current) > 1.5
      ) {
        candleEndSecRef.current = computedEndSec;
      }

      setCandles(res.candles);
      setEma9Series(res.ema9Series);
      setEma21Series(res.ema21Series);
      setPrecision(res.precision);
      setLivePrice(res.price);
      setRemainingSec(Math.max(0, Math.ceil((candleEndSecRef.current ?? computedEndSec) - getSyncedNowMs() / 1000)));
      setIsFresh(res.fresh);
      setSupportLevel(res.supportLevel);
      setResistanceLevel(res.resistanceLevel);
      setSelectedMarket(res.market);
      setChartError(null);
    } catch (err) {
      if (!silent) {
        setChartError(err instanceof Error ? err.message : 'Failed to load live chart.');
      }
    } finally {
      if (!silent) setChartLoading(false);
    }
  }, []);

  // Poll live candles every 4s for selected pair & timeframe
  useEffect(() => {
    if (!selectedSymbol) return;
    candleEndSecRef.current = null;
    void loadLiveCandles(selectedSymbol, tfSec, false);
    const interval = setInterval(() => {
      void loadLiveCandles(selectedSymbol, tfSec, true);
    }, 4000);
    return () => clearInterval(interval);
  }, [selectedSymbol, tfSec, loadLiveCandles]);

  // Drift-free 1-second tick anchored strictly to synced server clock
  useEffect(() => {
    const tick = () => {
      const nowMs = getSyncedNowMs();
      const nowFloatSec = nowMs / 1000;
      const tf = tfSecRef.current;
      setBdClockSec(Math.floor(nowFloatSec));

      if (candleEndSecRef.current !== null) {
        while (candleEndSecRef.current <= nowFloatSec) {
          candleEndSecRef.current += tf;
        }
        setRemainingSec(Math.max(0, Math.ceil(candleEndSecRef.current - nowFloatSec)));
      } else {
        setRemainingSec(Math.max(0, tf - (Math.floor(nowFloatSec) % tf)));
      }

      if (entryTargetSecRef.current !== null) {
        setEntryCountdownSec(Math.max(0, Math.ceil(entryTargetSecRef.current - nowFloatSec)));
      }
    };
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, []);

  const filteredModalMarkets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return markets
      .filter((m) => m.marketType === marketTab)
      .filter((m) => !q || m.name.toLowerCase().includes(q) || m.symbol.toLowerCase().includes(q))
      .sort((a, b) => b.payout - a.payout);
  }, [markets, marketTab, searchQuery]);

  const realCount = useMemo(() => markets.filter((m) => m.marketType === 'REAL').length, [markets]);
  const otcCount = useMemo(() => markets.filter((m) => m.marketType === 'OTC').length, [markets]);

  const handleSelectMarket = (m: MarketInfo) => {
    setSelectedSymbol(m.symbol);
    setSelectedMarket(m);
    setScanResult(null);
    setScanError(null);
    entryTargetSecRef.current = null;
    setEntryCountdownSec(null);
    setMarketModalOpen(false);
  };

  const handleGetSignal = async (autoBest = false) => {
    if (!selectedSymbol && !autoBest) return;
    setAnalysing(true);
    setScanError(null);
    setScanResult(null);
    setStepIdx(0);

    // Step progression timer for live feedback while analysis runs
    const t1 = setTimeout(() => setStepIdx(1), 500);
    const t2 = setTimeout(() => setStepIdx(2), 1100);
    const t3 = setTimeout(() => setStepIdx(3), 1700);

    try {
      const apiPromise = autoBest
        ? api.runAutoScan({
            tfSec,
            marketFilter: selectedMarket?.marketType ?? 'ALL',
            recordTopSignal: true,
          })
        : api.runManualScan({
            symbol: selectedSymbol,
            tfSec,
            recordSignal: true,
          });

      const [res] = await Promise.all([apiPromise, new Promise((r) => setTimeout(r, 1850))]);

      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);

      if (res.serverTimeSec) {
        syncServerTime(res.serverTimeSec);
      }
      setScanResult(res);
      if (res.candles && res.candles.length > 0) setCandles(res.candles);
      if (res.ema9Series) setEma9Series(res.ema9Series);
      if (res.ema21Series) setEma21Series(res.ema21Series);
      if (res.selectedSignal) {
        setSupportLevel(res.selectedSignal.indicators.supportLevel);
        setResistanceLevel(res.selectedSignal.indicators.resistanceLevel);
        setLivePrice(res.selectedSignal.price);
        setPrecision(res.selectedSignal.precision);
        if (autoBest) {
          setSelectedSymbol(res.selectedSignal.symbol);
          setSelectedMarket({
            symbol: res.selectedSignal.symbol,
            name: res.selectedSignal.name,
            payout: res.selectedSignal.payout,
            marketType: res.selectedSignal.marketType,
            category: 'currency',
          });
        }
      }
      if (res.signalRecord) {
        const entrySec = res.signalRecord.entry_candle_time;
        entryTargetSecRef.current = entrySec;
        setEntryCountdownSec(Math.max(0, Math.ceil(entrySec - getSyncedNowMs() / 1000)));
        onSignalRecorded();
      } else if (res.entryCandleTime) {
        entryTargetSecRef.current = res.entryCandleTime;
        setEntryCountdownSec(Math.max(0, Math.ceil(res.entryCandleTime - getSyncedNowMs() / 1000)));
      }
    } catch (err) {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
      if (err instanceof ApiError && (err.code === 'FREE_LIMIT_REACHED' || err.code === 'MEMBERSHIP_REQUIRED')) {
        setScanError(err.message);
      } else {
        setScanError(err instanceof Error ? err.message : 'Unable to complete signal scan.');
      }
    } finally {
      setAnalysing(false);
    }
  };

  const activeSignal: MarketDiagnostics | null =
    scanResult?.status === 'SIGNAL_FOUND' ? scanResult.selectedSignal : null;

  const entryTimeSec = scanResult?.signalRecord
    ? scanResult.signalRecord.entry_candle_time
    : scanResult?.entryCandleTime
      ? scanResult.entryCandleTime
      : Math.ceil((getSyncedNowSec() + 1) / tfSec) * tfSec;
  const closeTimeSec = scanResult?.signalRecord
    ? scanResult.signalRecord.expiry_candle_time
    : entryTimeSec + tfSec;

  const strengthLabel = activeSignal
    ? activeSignal.score >= 85
      ? 'Very High'
      : activeSignal.score >= 76
        ? 'High'
        : 'Moderate'
    : 'High';

  const strengthBars = activeSignal ? (activeSignal.score >= 85 ? 3 : activeSignal.score >= 74 ? 3 : 2) : 3;

  const quotaLine = quota?.isPaid
    ? 'Unlimited Pro · Priority Execution'
    : `Signals Left Today: ${quota?.liveRemaining ?? 5}/${quota?.liveLimit ?? 5}`;

  return (
    <div className="space-y-3.5 max-w-2xl mx-auto">
      {/* Top Asset Selector + Live Indicator */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setMarketModalOpen(true)}
          className="min-h-[42px] px-3 py-1.5 rounded-xl bg-[#0E1627] border border-slate-800 hover:border-blue-500/50 flex items-center gap-2 min-w-0"
        >
          <span className="text-sm font-semibold text-slate-100 truncate">
            {selectedMarket?.name || 'Select Pair'}
          </span>
          {selectedMarket && (
            <span className="text-xs font-mono font-semibold text-emerald-400 tabular-nums shrink-0">
              {selectedMarket.payout}%
            </span>
          )}
          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-slate-800/80 text-[11px] font-medium text-slate-300 shrink-0">
            Change
            <ChevronDown className="w-3 h-3" />
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg bg-[#0E1627] border border-slate-800 p-0.5">
            {[60, 300].map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => {
                  setTfSec(tf);
                  setScanResult(null);
                }}
                className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-mono font-semibold ${
                  tfSec === tf ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tf === 60 ? '1M' : '5M'}
              </button>
            ))}
          </div>

          <div
            className={`inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold tabular-nums ${
              isFresh ? 'text-emerald-400' : 'text-amber-400'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${isFresh ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
            <span>{isFresh ? 'LIVE' : 'DELAYED'}</span>
            <span className="text-slate-400 font-normal hidden sm:inline">{formatBdHHMMSS(bdClockSec)} BD</span>
          </div>
        </div>
      </div>

      <div className="sm:hidden flex items-center justify-between text-[10px] font-mono text-slate-400 px-0.5 tabular-nums">
        <span>BD TIME (UTC+6): {formatBdHHMMSS(bdClockSec)}</span>
        <span>Candle closes in {String(remainingSec).padStart(2, '0')}s</span>
      </div>

      {/* Live Candlestick Chart */}
      {chartLoading && candles.length === 0 ? (
        <div className="h-[250px] rounded-xl border border-slate-800/80 bg-[#070D19] flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
          <RefreshCw className="w-5 h-5 animate-spin text-blue-400" />
          <span>Loading chart...</span>
        </div>
      ) : chartError && candles.length === 0 ? (
        <div className="h-[220px] rounded-xl border border-rose-500/30 bg-[#0E1627] p-5 flex flex-col items-center justify-center text-center gap-2">
          <Activity className="w-6 h-6 text-rose-400" />
          <div className="text-xs text-rose-300">{chartError}</div>
        </div>
      ) : (
        <CandlestickCanvas
          candles={candles}
          ema9Series={ema9Series}
          ema21Series={ema21Series}
          precision={precision}
          referencePrice={livePrice}
          remainingSec={remainingSec}
          supportLevel={supportLevel}
          resistanceLevel={resistanceLevel}
          showOverlays={Boolean(activeSignal)}
          analysing={analysing}
          height={250}
        />
      )}

      {/* Primary Action Button (Matches Blue Get Signal CTA) */}
      <div className="space-y-2">
        <button
          type="button"
          disabled={analysing || !selectedSymbol}
          onClick={() => void handleGetSignal(false)}
          className="w-full min-h-[50px] rounded-2xl bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-75 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-blue-950/50"
        >
          {analysing ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Analysing...</span>
            </>
          ) : activeSignal ? (
            <>
              <Activity className="w-4 h-4" />
              <span>Get New Signal</span>
            </>
          ) : (
            <>
              <Zap className="w-4 h-4" />
              <span>Get Signal</span>
            </>
          )}
        </button>

        <div className="text-center text-xs font-mono text-slate-400 tabular-nums flex items-center justify-center gap-1.5">
          <span>📋 {quotaLine}</span>
        </div>
      </div>

      {/* Live Step-by-Step Analysis Card (00:26–00:29) */}
      {analysing && (
        <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">{selectedMarket?.name}</span>
            <span className="px-2.5 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[11px] font-medium text-blue-300">
              Analysing
            </span>
          </div>

          <div className="text-center space-y-1">
            <div className="text-sm font-semibold text-slate-50">Analysing the market</div>
            <div className="text-xs text-slate-400">{STEP_STATUS_LINES[stepIdx]}</div>
          </div>

          {/* 4-step Horizontal Stepper */}
          <div className="grid grid-cols-4 gap-2 pt-1">
            {STEP_LABELS.map((label, idx) => {
              const completed = idx < stepIdx;
              const current = idx === stepIdx;
              return (
                <div key={label} className="flex flex-col items-center gap-1.5">
                  <div
                    className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold border transition-colors ${
                      completed
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                        : current
                          ? 'bg-blue-500/20 border-blue-400 text-blue-300 animate-pulse'
                          : 'bg-slate-900 border-slate-700 text-slate-500'
                    }`}
                  >
                    {completed ? <Check className="w-3.5 h-3.5" /> : current ? '•' : idx + 1}
                  </div>
                  <span className={`text-[11px] ${current || completed ? 'text-slate-200 font-medium' : 'text-slate-500'}`}>
                    {label}
                  </span>
                </div>
              );
            })}
          </div>

          <p className="text-[11px] text-center text-slate-500">
            Your signal will appear here automatically. Please keep this screen open.
          </p>
        </section>
      )}

      {/* Limit Reached or Error */}
      {scanError && !analysing && (
        <section className="rounded-2xl border border-amber-500/30 bg-[#0E1627] p-4 space-y-3 text-center">
          <div className="text-xs text-amber-200 leading-relaxed">{scanError}</div>
          <button
            type="button"
            onClick={onOpenPlans}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Upgrade to Unlimited Pro</span>
          </button>
        </section>
      )}

      {/* Quality Gate Withheld Card (NO VALID SIGNAL) */}
      {scanResult?.status === 'NO_VALID_SIGNAL' && !analysing && (
        <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">{selectedMarket?.name}</span>
            <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[11px] font-medium text-amber-300">
              No clear setup
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            {scanResult.reason || 'Current candle structure did not meet strict trend & momentum confirmation.'}
          </p>
          <button
            type="button"
            onClick={() => void handleGetSignal(true)}
            className="w-full min-h-[42px] rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-300 font-semibold text-xs flex items-center justify-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Auto-Find Best Market Instead</span>
          </button>
        </section>
      )}

      {/* Signal Ready Result Card (00:30–00:32) */}
      {activeSignal && !analysing && (
        <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-100">{activeSignal.name}</span>
            <div className="flex items-center gap-1.5">
              {activeSignal.indicators.geminiVerified && (
                <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-400/35 text-[10px] font-semibold text-blue-300 flex items-center gap-1">
                  <Sparkles className="w-2.5 h-2.5" />
                  <span>Gemini AI</span>
                </span>
              )}
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-medium text-emerald-300">
                Signal ready
              </span>
            </div>
          </div>

          {/* Big CALL / PUT Banner */}
          <div
            className={`w-full py-3.5 rounded-xl flex items-center justify-center gap-2 font-display text-lg font-bold tracking-wide text-white shadow-inner ${
              activeSignal.direction === 'CALL'
                ? 'bg-emerald-600 shadow-emerald-950/50'
                : 'bg-rose-600 shadow-rose-950/50'
            }`}
          >
            {activeSignal.direction === 'CALL' ? (
              <ArrowUpRight className="w-5 h-5 stroke-[2.5]" />
            ) : (
              <ArrowDownRight className="w-5 h-5 stroke-[2.5]" />
            )}
            <span>{activeSignal.direction}</span>
          </div>

          {/* Entry & Close Time Box */}
          <div className="grid grid-cols-2 rounded-xl bg-[#070D19] border border-slate-800/80 divide-x divide-slate-800/80">
            <div className="p-3 text-center">
              <div className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">ENTRY TIME</div>
              <div className="text-base font-mono font-bold text-slate-100 tabular-nums mt-0.5">
                {formatBdHHMM(entryTimeSec)}
              </div>
              {entryCountdownSec !== null && (
                <div className="text-[11px] font-mono text-emerald-400 tabular-nums">
                  in {formatCountdownShort(entryCountdownSec)}
                </div>
              )}
            </div>
            <div className="p-3 text-center">
              <div className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">CLOSE TIME</div>
              <div className="text-base font-mono font-bold text-slate-100 tabular-nums mt-0.5">
                {formatBdHHMM(closeTimeSec)}
              </div>
              <div className="text-[11px] font-mono text-slate-500">{activeSignal.timeframeLabel.toUpperCase()}</div>
            </div>
          </div>

          {/* Signal Strength Row */}
          <div className="flex items-center justify-between text-xs pt-0.5">
            <span className="text-slate-400">Signal strength</span>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-emerald-400">{strengthLabel}</span>
              <div className="flex items-end gap-0.5 h-3.5">
                {[1, 2, 3].map((bar) => (
                  <span
                    key={bar}
                    className={`w-1.5 rounded-sm ${
                      bar <= strengthBars ? 'bg-emerald-400' : 'bg-slate-700'
                    }`}
                    style={{ height: `${bar * 4 + 2}px` }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* 1-step MTG rule */}
          <div className="rounded-xl bg-[#070D19] border border-slate-800/70 px-3 py-2 text-[11px] text-slate-400">
            1-step MTG: if it loses, re-enter the same direction on the next candle.
          </div>

          {/* Expandable Why this signal */}
          <div className="border-t border-slate-800/80 pt-2.5">
            <button
              type="button"
              onClick={() => setWhyOpen((v) => !v)}
              className="w-full flex items-center justify-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white py-1"
            >
              <span>Why this signal</span>
              {whyOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {whyOpen && (
              <div className="mt-2 rounded-xl bg-[#070D19] border border-slate-800/80 p-3 space-y-2.5 text-xs">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Market Structure & Trend</span>
                    <span className="font-semibold text-slate-100 text-right">
                      {activeSignal.indicators.marketStructure?.replace(/_/g, ' ') || activeSignal.indicators.trendBias}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Price Action & Pattern</span>
                    <span className="font-semibold text-slate-100 text-right">{activeSignal.indicators.patternDetected}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Confidence Score</span>
                    <span className="font-mono font-semibold text-cyan-300 tabular-nums">
                      {activeSignal.score}/100 ({activeSignal.category.replace('_', ' ')})
                    </span>
                  </div>
                  {typeof activeSignal.indicators.consensusPct === 'number' && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">75-Strategy Consensus</span>
                      <span className="font-mono font-semibold text-emerald-300 tabular-nums">
                        {activeSignal.indicators.agreedStrategies}/{activeSignal.indicators.totalStrategies || 75} ({activeSignal.indicators.consensusPct}%)
                      </span>
                    </div>
                  )}
                  {typeof activeSignal.indicators.choppinessIndex === 'number' && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">HTF &amp; OTC Algo Audit</span>
                      <span className="font-mono text-slate-200 tabular-nums">
                        {activeSignal.indicators.mtfConfirmed ? 'Real HTF' : 'Synth HTF'} · CHOP {activeSignal.indicators.choppinessIndex} · {activeSignal.indicators.otcTrapRisk || 'LOW'} Risk
                      </span>
                    </div>
                  )}
                  {activeSignal.indicators.geminiVerified && activeSignal.indicators.geminiNote && (
                    <div className="rounded-lg bg-blue-500/10 border border-blue-500/25 px-2.5 py-2 flex items-start justify-between gap-2">
                      <span className="text-blue-300 font-semibold shrink-0">
                        Gemini ({activeSignal.indicators.geminiVerdict || 'OK'})
                      </span>
                      <span className="text-slate-200 text-right">{activeSignal.indicators.geminiNote}</span>
                    </div>
                  )}
                </div>

                {activeSignal.strategyMatrix && activeSignal.strategyMatrix.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold text-slate-300">
                        A-to-Z {activeSignal.strategyMatrix.length}-Strategy Confluence Matrix
                      </div>
                      {typeof activeSignal.indicators.consensusPct === 'number' && (
                        <span className="text-[10px] font-mono font-semibold text-cyan-300">
                          {activeSignal.indicators.agreedStrategies}/{activeSignal.strategyMatrix.length} ({activeSignal.indicators.consensusPct}%)
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-72 overflow-y-auto pr-1">
                      {activeSignal.strategyMatrix.map((st, idx) => (
                        <div
                          key={`${st.id}-${idx}`}
                          className="rounded-lg bg-[#0A1120] border border-slate-800/70 px-2.5 py-1.5 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-slate-200 truncate">{st.name}</div>
                            <div className="text-[10px] text-slate-400 truncate">{st.summary}</div>
                          </div>
                          <span
                            className={`text-[10px] font-mono font-bold shrink-0 ${
                              st.signal === 'CALL'
                                ? 'text-emerald-400'
                                : st.signal === 'PUT'
                                  ? 'text-rose-400'
                                  : st.signal === 'CAUTION'
                                    ? 'text-amber-400'
                                    : 'text-slate-500'
                            }`}
                          >
                            {st.signal}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <p className="text-[11px] text-center text-slate-500 mt-2.5">
              Trade at your own risk. Do not over-trade after a loss.
            </p>
          </div>
        </section>
      )}

      {/* Select Market Bottom Sheet / Modal (00:07–00:08) */}
      {marketModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#0A1120] p-4 sm:p-5 space-y-3.5 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-50">Select Market</h2>
              <button
                type="button"
                onClick={() => setMarketModalOpen(false)}
                className="min-h-[38px] min-w-[38px] rounded-lg bg-slate-800/80 text-slate-300 hover:text-white flex items-center justify-center"
                aria-label="Close market selector"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Real Market | OTC Market Tabs */}
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#060B15] border border-slate-800">
              <button
                type="button"
                onClick={() => setMarketTab('REAL')}
                className={`min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
                  marketTab === 'REAL' ? 'bg-[#1D4ED8] text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>Real Market</span>
                <span className="text-[11px] opacity-80 font-mono">{realCount}</span>
              </button>
              <button
                type="button"
                onClick={() => setMarketTab('OTC')}
                className={`min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
                  marketTab === 'OTC' ? 'bg-[#1D4ED8] text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>OTC Market</span>
                <span className="text-[11px] opacity-80 font-mono">{otcCount}</span>
              </button>
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search pair..."
                className="w-full min-h-[42px] pl-10 pr-3 rounded-xl bg-[#060B15] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            {/* Sorted Market List */}
            <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
              {filteredModalMarkets.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">No markets match your search.</div>
              ) : (
                filteredModalMarkets.map((m) => {
                  const isActive = m.symbol === selectedSymbol;
                  return (
                    <button
                      key={m.symbol}
                      type="button"
                      onClick={() => handleSelectMarket(m)}
                      className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors ${
                        isActive
                          ? 'bg-blue-600/15 border-blue-500/60'
                          : 'bg-[#070D19] border-slate-800/80 hover:border-slate-700'
                      }`}
                    >
                      <span className="text-sm font-medium text-slate-100">{m.name}</span>
                      <span className="text-sm font-mono font-semibold text-emerald-400 tabular-nums shrink-0">
                        {m.payout}%
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
