import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type { AppLang, TranslationDict } from '../i18n';
import type { DailySignalQuota, MarketDiagnostics, MarketInfo, PublicConfig, ScanResponse, UserProfile } from '../types';
import { CandlestickCanvas } from './CandlestickCanvas';
import { ScreenshotViewer } from './ScreenshotViewer';

interface Props {
  user: UserProfile;
  quota: DailySignalQuota | null;
  config: PublicConfig | null;
  lang: AppLang;
  t: TranslationDict;
  onChangeLang: (lang: AppLang) => void;
  onSignalRecorded: () => void;
  onGoToMembership: () => void;
}

const TIMEFRAMES = [
  { sec: 30, label: '30s' },
  { sec: 60, label: '1m' },
  { sec: 120, label: '2m' },
  { sec: 300, label: '5m' },
  { sec: 900, label: '15m' },
];

export function ScannerView({
  user,
  quota,
  config,
  lang,
  t,
  onChangeLang,
  onSignalRecorded,
  onGoToMembership,
}: Props) {
  const [mode, setMode] = useState<'AUTO' | 'MANUAL' | 'FUTURE'>('AUTO');
  const [tfSec, setTfSec] = useState<number>(60);
  const [marketFilter, setMarketFilter] = useState<'ALL' | 'OTC' | 'REAL'>('ALL');
  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('');
  const [marketQuery, setMarketQuery] = useState<string>('');
  const [loadingMarkets, setLoadingMarkets] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ScanResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [membershipLocked, setMembershipLocked] = useState(false);

  const isMembershipActive =
    user.membership_status === 'ACTIVE' &&
    user.membership_expires_at !== null &&
    user.membership_expires_at > Date.now();

  useEffect(() => {
    let active = true;
    async function loadMarkets() {
      setLoadingMarkets(true);
      try {
        const res = await api.getMarkets();
        if (!active) return;
        setMarkets(res.markets);
        if (res.markets.length > 0) {
          setSelectedSymbol((prev) => prev || res.markets[0].symbol);
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.code === 'MISSING_API_KEY') {
          setErrorMsg(err.message);
        }
      } finally {
        if (active) setLoadingMarkets(false);
      }
    }
    void loadMarkets();
    return () => {
      active = false;
    };
  }, []);

  const filteredMarkets = markets.filter((m) => {
    const typeMatch = marketFilter === 'ALL' ? true : m.marketType === marketFilter;
    const q = marketQuery.trim().toLowerCase();
    const queryMatch = !q || m.name.toLowerCase().includes(q) || m.symbol.toLowerCase().includes(q);
    return typeMatch && queryMatch;
  });

  const handleScan = async () => {
    setScanning(true);
    setErrorMsg(null);
    setMembershipLocked(false);
    try {
      let res: ScanResponse;
      if (mode === 'AUTO') {
        res = await api.runAutoScan({ tfSec, marketFilter, recordTopSignal: true });
      } else if (mode === 'MANUAL') {
        const sym = selectedSymbol || filteredMarkets[0]?.symbol;
        if (!sym) {
          setErrorMsg('Select a market pair to analyze.');
          setScanning(false);
          return;
        }
        res = await api.runManualScan({ symbol: sym, tfSec, recordSignal: true });
      } else {
        res = await api.runFutureScan({
          symbol: selectedSymbol || undefined,
          tfSec,
          marketFilter,
          recordSignal: true,
        });
      }
      setScanResult(res);
      if (res.signalRecord) {
        onSignalRecorded();
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setMembershipLocked(true);
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Analysis scan failed.');
      }
    } finally {
      setScanning(false);
    }
  };

  const selected = scanResult?.selectedSignal ?? null;

  return (
    <div className="space-y-6">
      {/* Scanner Controls Card */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-50">
              {t.scannerTitle}
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Simultaneous OTC and Real Market evaluation · Min Score {config?.scannerConfig.minScore ?? 72} · Min Payout{' '}
              {config?.scannerConfig.minPayout ?? 60}%
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start">
            {/* Language Selector */}
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#05080F] border border-slate-800">
              <button
                type="button"
                onClick={() => onChangeLang('en')}
                className={`min-h-[36px] px-2.5 text-xs font-medium rounded-lg transition-colors ${
                  lang === 'en' ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => onChangeLang('bn')}
                className={`min-h-[36px] px-2.5 text-xs font-medium rounded-lg transition-colors ${
                  lang === 'bn' ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                বাংলা
              </button>
            </div>

            {/* Mode Selector */}
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#05080F] border border-slate-800">
              {(['AUTO', 'MANUAL', 'FUTURE'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    mode === m
                      ? 'bg-cyan-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {m === 'AUTO' ? t.autoScanner : m === 'MANUAL' ? t.manualPair : t.futureAnalysis}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Filter & Timeframe Bar */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
          <div className="md:col-span-5 flex flex-wrap items-center gap-1.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.sec}
                type="button"
                onClick={() => setTfSec(tf.sec)}
                className={`min-h-[44px] px-3.5 text-xs font-mono font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  tfSec === tf.sec
                    ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-300'
                    : 'border-slate-800 bg-[#05080F] text-slate-400 hover:text-slate-200'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>

          <div className="md:col-span-4 flex items-center gap-1.5">
            {(['ALL', 'OTC', 'REAL'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setMarketFilter(f)}
                className={`flex-1 min-h-[44px] px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  marketFilter === f
                    ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-300'
                    : 'border-slate-800 bg-[#05080F] text-slate-400 hover:text-slate-200'
                }`}
              >
                {f === 'ALL' ? t.allPairs : f === 'OTC' ? t.otcOnly : t.realMarket}
              </button>
            ))}
          </div>

          <div className="md:col-span-3">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleScan()}
              className="w-full min-h-[44px] px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-60 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`} />
              <span>
                {scanning
                  ? t.scanningMarkets
                  : mode === 'AUTO'
                    ? t.runAutoScan
                    : mode === 'MANUAL'
                      ? t.analyzePair
                      : t.runFutureScan}
              </span>
            </button>
          </div>
        </div>

        {/* Manual / Optional Future Pair Selector */}
        {(mode === 'MANUAL' || mode === 'FUTURE') && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={marketQuery}
                onChange={(e) => setMarketQuery(e.target.value)}
                placeholder="Filter pairs (e.g. EURUSD, OTC)..."
                className="w-full min-h-[44px] pl-9 pr-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <select
              value={selectedSymbol}
              onChange={(e) => setSelectedSymbol(e.target.value)}
              disabled={loadingMarkets}
              className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
            >
              {mode === 'FUTURE' && <option value="">Auto-Select Best Confluence Pair</option>}
              {filteredMarkets.map((m) => (
                <option key={m.symbol} value={m.symbol}>
                  {m.name} ({m.marketType}) — {m.payout}%
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {/* Free Plan Daily Quota Strip OR Active Limit/Suspended Notice */}
      {!isMembershipActive && !membershipLocked && user.membership_status !== 'SUSPENDED' && (
        <section className="rounded-2xl border border-slate-800 bg-[#0B1221] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-mono text-cyan-300 font-semibold">
              {lang === 'bn' ? 'ফ্রি প্ল্যান — দৈনিক সিগন্যাল লিমিট' : 'FREE PLAN — DAILY SIGNAL QUOTA'}
            </div>
            <div className="text-xs sm:text-sm font-mono tabular-nums text-slate-200">
              {lang === 'bn'
                ? `Live Signal: ${quota?.liveRemaining ?? config?.freeLimits?.LIVE ?? 5}/${config?.freeLimits?.LIVE ?? 5} বাকি · Future Signal: ${quota?.futureRemaining ?? config?.freeLimits?.FUTURE ?? 2}/${config?.freeLimits?.FUTURE ?? 2} বাকি`
                : `Live Signal: ${quota?.liveRemaining ?? config?.freeLimits?.LIVE ?? 5}/${config?.freeLimits?.LIVE ?? 5} left · Future Signal: ${quota?.futureRemaining ?? config?.freeLimits?.FUTURE ?? 2}/${config?.freeLimits?.FUTURE ?? 2} left`}
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToMembership}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-cyan-500/40 bg-[#05080F] hover:bg-cyan-500/10 text-cyan-300 font-semibold text-xs whitespace-nowrap shrink-0"
          >
            {lang === 'bn' ? 'আনলিমিটেড প্ল্যান দেখুন' : 'Get Unlimited'}
          </button>
        </section>
      )}

      {(user.membership_status === 'SUSPENDED' || membershipLocked) && (
        <section className="rounded-2xl border border-amber-500/30 bg-[#0B1221] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                {user.membership_status === 'SUSPENDED'
                  ? 'Account Suspended'
                  : lang === 'bn'
                    ? 'আজকের ফ্রি সিগন্যাল লিমিট শেষ হয়েছে'
                    : 'Daily Free Plan Limit Reached'}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {errorMsg ||
                  user.suspended_reason ||
                  'Activate Weekly ($7) or Monthly ($15) via @tradereyasin7 for unlimited signals.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToMembership}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0"
          >
            {t.viewPlans}
          </button>
        </section>
      )}

      {/* Non-Membership Error */}
      {errorMsg && !membershipLocked && (
        <div className="rounded-2xl border border-rose-500/30 bg-[#0B1221] p-4 flex items-start gap-3 text-sm text-rose-300">
          <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div>{errorMsg}</div>
        </div>
      )}

      {/* NO VALID SIGNAL State */}
      {scanResult && scanResult.status === 'NO_VALID_SIGNAL' && (
        <section className="rounded-2xl border border-slate-800 bg-[#0B1221] p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="text-xs font-mono text-amber-400 uppercase tracking-wider">
                NO VALID SIGNAL
              </div>
              <h2 className="text-xl font-semibold text-slate-100 mt-1">
                Quality Gate Protected — Signal Withheld
              </h2>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-400">
              Scanned {scanResult.scannedCount ?? 0} Markets · 0 Qualified
            </div>
          </div>
          <p className="text-sm text-slate-400">
            {scanResult.reason ||
              'No OTC or Real market satisfied the required calibrated score, payout, freshness, and data completeness thresholds. Signals are never forced.'}
          </p>

          {selected && scanResult.candles && scanResult.candles.length > 0 && (
            <CandlestickCanvas
              candles={scanResult.candles}
              ema9Series={scanResult.ema9Series}
              ema21Series={scanResult.ema21Series}
              precision={selected.precision}
              referencePrice={selected.price}
              supportLevel={selected.indicators.supportLevel}
              resistanceLevel={selected.indicators.resistanceLevel}
              direction={selected.direction}
              analysing={scanning}
            />
          )}

          {scanResult.candidates && scanResult.candidates.length > 0 && (
            <CandidateDiagnosticsTable candidates={scanResult.candidates} />
          )}
        </section>
      )}

      {/* VALID SIGNAL FOUND State */}
      {scanResult && scanResult.status === 'SIGNAL_FOUND' && selected && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-cyan-500/30 bg-[#0B1221] p-5 sm:p-6 space-y-5">
            {/* Primary Signal Header */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                  <span>{selected.marketType} MARKET</span>
                  <span aria-hidden="true">·</span>
                  <span>{selected.timeframeLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span className={selected.category === 'SURE_SHOT' ? 'text-cyan-300 font-semibold' : 'text-slate-300'}>
                    {selected.category === 'SURE_SHOT' ? 'SURE SHOT CATEGORY' : 'STANDARD CATEGORY'}
                  </span>
                  {selected.indicators.geminiVerified && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-blue-300 font-semibold">
                        GEMINI AI ({selected.indicators.geminiVerdict || 'VERIFIED'})
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>
                    {scanResult.signalRecord?.status ?? 'RECORDED'}
                  </span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-semibold text-slate-50 tracking-tight">
                  {selected.name}
                </h2>
                <div className="text-xs font-mono text-slate-400 tabular-nums">
                  Symbol: {selected.symbol} · Timestamp:{' '}
                  {new Date(
                    (scanResult.signalRecord?.entry_candle_time || selected.freshness.latestCandleTime) * 1000,
                  ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="px-4 py-3 rounded-xl bg-[#05080F] border border-slate-800 flex items-center gap-3">
                  {selected.direction === 'CALL' ? (
                    <ArrowUpRight className="w-6 h-6 text-emerald-400" />
                  ) : (
                    <ArrowDownRight className="w-6 h-6 text-rose-400" />
                  )}
                  <div>
                    <div className="text-[11px] text-slate-400">Analysis Direction</div>
                    <div
                      className={`text-xl font-mono font-bold tabular-nums ${
                        selected.direction === 'CALL' ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {selected.direction}
                    </div>
                  </div>
                </div>

                <div className="px-4 py-3 rounded-xl bg-[#05080F] border border-slate-800">
                  <div className="text-[11px] text-slate-400">Calibrated Score</div>
                  <div className="text-xl font-mono font-bold text-cyan-300 tabular-nums">
                    {selected.score} / 100
                  </div>
                </div>
              </div>
            </div>

            {/* Key Quantitative Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
              <div className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80">
                <div className="text-[11px] font-sans text-slate-400">Reference Price</div>
                <div className="text-base font-semibold text-slate-100 mt-1">
                  {selected.price.toFixed(selected.precision)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80">
                <div className="text-[11px] font-sans text-slate-400">Live Payout</div>
                <div className="text-base font-semibold text-emerald-400 mt-1">{selected.payout}%</div>
              </div>
              <div className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80">
                <div className="text-[11px] font-sans text-slate-400">Data Freshness</div>
                <div className="text-base font-semibold text-slate-100 mt-1">
                  {selected.freshness.lagSeconds}s lag
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80">
                <div className="text-[11px] font-sans text-slate-400">Completeness</div>
                <div className="text-base font-semibold text-slate-100 mt-1">
                  {selected.completeness.completenessPct}% ({selected.completeness.candleCount} bars)
                </div>
              </div>
            </div>

            {/* Chart & Score Breakdown 2-Column */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
              <div className="lg:col-span-7 space-y-4">
                {scanResult.candles && scanResult.candles.length > 0 && (
                  <CandlestickCanvas
                    candles={scanResult.candles}
                    ema9Series={scanResult.ema9Series}
                    ema21Series={scanResult.ema21Series}
                    precision={selected.precision}
                    referencePrice={selected.price}
                    supportLevel={selected.indicators.supportLevel}
                    resistanceLevel={selected.indicators.resistanceLevel}
                    direction={selected.direction}
                    analysing={scanning}
                  />
                )}
                {scanResult.screenshotSvg && (
                  <ScreenshotViewer
                    svg={scanResult.screenshotSvg}
                    title={`${selected.name} ${selected.direction} Snapshot`}
                    filename={`${selected.symbol}_${selected.direction}_${scanResult.signalRecord?.id || 'SNAPSHOT'}`}
                  />
                )}
              </div>

              <div className="lg:col-span-5 flex flex-col justify-between gap-4 rounded-xl border border-slate-800/80 bg-[#05080F] p-4">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-100">Transparent Factor Breakdown</h3>
                    <span className="text-xs font-mono text-slate-400 tabular-nums">
                      Margin +{selected.directionalMargin}
                    </span>
                  </div>

                  <div className="space-y-2.5 text-xs">
                    <ScoreBar label="Trend Alignment" value={selected.breakdown.trendScore} max={25} />
                    <ScoreBar label="Candlestick Pattern" value={selected.breakdown.patternScore} max={20} />
                    <ScoreBar label="Momentum (RSI / Stoch)" value={selected.breakdown.momentumScore} max={20} />
                    <ScoreBar label="Support & Resistance" value={selected.breakdown.supportResistanceScore} max={20} />
                    <ScoreBar label="Volatility Quality" value={selected.breakdown.volatilityScore} max={15} />
                  </div>

                  {selected.indicators.geminiVerified && selected.indicators.geminiNote && (
                    <div className="rounded-lg bg-blue-500/10 border border-blue-500/30 px-3 py-2 text-xs text-blue-200">
                      <span className="font-semibold text-blue-300">
                        Gemini Live Co-Pilot ({selected.indicators.geminiVerdict || 'OK'}):
                      </span>{' '}
                      {selected.indicators.geminiNote}
                    </div>
                  )}

                  <div className="pt-3 border-t border-slate-800/80 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-slate-300">
                        {selected.strategyMatrix?.length || 60} A-to-Z Strategy Indicators
                      </h4>
                      {typeof selected.indicators.consensusPct === 'number' && (
                        <span className="text-[11px] font-mono text-cyan-300">
                          {selected.indicators.agreedStrategies}/{selected.strategyMatrix?.length || 60} ({selected.indicators.consensusPct}%)
                        </span>
                      )}
                    </div>
                    <ul className="space-y-1.5 text-xs text-slate-400">
                      {selected.supportingEvidence.map((item, idx) => (
                        <li key={idx} className="leading-relaxed">
                          {item}
                        </li>
                      ))}
                    </ul>
                    {selected.strategyMatrix && selected.strategyMatrix.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-2 max-h-72 overflow-y-auto pr-1">
                        {selected.strategyMatrix.map((st) => (
                          <div
                            key={st.id}
                            className="rounded-lg bg-[#0B1221] border border-slate-800/80 px-2.5 py-1.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-[11px] font-medium text-slate-200 truncate">{st.name}</div>
                              <div className="text-[10px] text-slate-500 truncate">{st.summary}</div>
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
                    )}
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-800/80 flex items-start gap-2 text-[11px] text-slate-500">
                  <ShieldCheck className="w-4 h-4 text-cyan-500 shrink-0 mt-0.5" />
                  <span>
                    Calibrated technical confluence score only — not a guaranteed win probability. Outcome is verified
                    automatically after expiry candle settlement.
                  </span>
                </div>
              </div>
            </div>
          </section>

          {scanResult.candidates && scanResult.candidates.length > 0 && (
            <CandidateDiagnosticsTable candidates={scanResult.candidates} />
          )}
        </div>
      )}

      {/* Initial Empty State */}
      {!scanResult && !errorMsg && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-6 text-center space-y-2">
          <Activity className="w-8 h-8 text-cyan-400 mx-auto" />
          <h2 className="text-base font-semibold text-slate-100">{t.readyToScan}</h2>
          <p className="text-xs sm:text-sm text-slate-400 max-w-xl mx-auto">
            {t.readyToScanDesc}
          </p>
        </section>
      )}
    </div>
  );
}

function ScoreBar({ label, value, max }: { label: string; value: number; max: number }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-slate-300">
        <span>{label}</span>
        <span className="font-mono tabular-nums text-cyan-300">
          {value}/{max}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
        <div className="h-full bg-cyan-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function CandidateDiagnosticsTable({ candidates }: { candidates: MarketDiagnostics[] }) {
  return (
    <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-100">Multi-Market Diagnostics Ranking</h3>
        <span className="text-xs font-mono text-slate-400 tabular-nums">Top {candidates.length} Evaluated</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-slate-400">
              <th className="py-2 pr-3 font-medium">Pair</th>
              <th className="py-2 px-3 font-medium">Dir</th>
              <th className="py-2 px-3 font-medium text-right">Score</th>
              <th className="py-2 px-3 font-medium text-right">Payout</th>
              <th className="py-2 px-3 font-medium text-right">Lag</th>
              <th className="py-2 pl-3 font-medium">Qualification Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
            {candidates.map((c) => (
              <tr key={c.symbol} className="hover:bg-slate-900/40">
                <td className="py-2.5 pr-3 font-sans">
                  <div className="font-medium text-slate-200">{c.name}</div>
                  <div className="text-[11px] text-slate-500">
                    {c.marketType} · {c.completeness.candleCount} bars
                  </div>
                </td>
                <td className="py-2.5 px-3">
                  <span
                    className={
                      c.direction === 'CALL'
                        ? 'text-emerald-400 font-semibold'
                        : c.direction === 'PUT'
                          ? 'text-rose-400 font-semibold'
                          : 'text-slate-500'
                    }
                  >
                    {c.direction}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right text-cyan-300">{c.score}</td>
                <td className="py-2.5 px-3 text-right text-slate-300">{c.payout}%</td>
                <td className="py-2.5 px-3 text-right text-slate-400">{c.freshness.lagSeconds}s</td>
                <td className="py-2.5 pl-3 font-sans">
                  {c.qualified ? (
                    <span className="text-emerald-400 font-medium">Qualified ({c.category})</span>
                  ) : (
                    <span className="text-slate-400">{c.rejectionReasons[0] || 'Filtered'}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
