import { useEffect, useState } from 'react';
import {
  Check,
  CheckSquare,
  Copy,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  Zap,
} from 'lucide-react';
import { api, ApiError } from '../api';
import { formatBdDate, getSyncedNowSec, syncServerTime } from '../time';
import type {
  CheckListResponse,
  DailySignalQuota,
  FutureBatchEntry,
} from '../types';

interface Props {
  quota: DailySignalQuota | null;
  onSignalRecorded: () => void;
  onOpenPlans: () => void;
  onWinCelebration?: (info: { title: string; subtitle: string; badgeText: string }) => void;
}

type FutureSubTab = 'GENERATE' | 'CHECKER';
type GapMode = 'TIGHT' | 'BALANCED' | 'WIDE';
type DateMode = 'AUTO' | 'TODAY' | 'YESTERDAY';

export function FutureTab({ quota, onSignalRecorded, onOpenPlans, onWinCelebration }: Props) {
  const [subTab, setSubTab] = useState<FutureSubTab>('GENERATE');
  const isPaid = Boolean(quota?.isPaid);
  const maxSignals = isPaid ? 10 : 3;

  // Generate State
  const [tfSec, setTfSec] = useState<60 | 300>(60);
  const [signalCount, setSignalCount] = useState<number>(3);
  const [gapMode, setGapMode] = useState<GapMode>('BALANCED');
  const [generating, setGenerating] = useState<boolean>(false);
  const [genStage, setGenStage] = useState<string>('Reading live market data...');
  const [activeList, setActiveList] = useState<FutureBatchEntry[]>([]);
  const [listMeta, setListMeta] = useState<{ tfLabel: string; generatedAt: number } | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [nowSec, setNowSec] = useState<number>(() => getSyncedNowSec());

  useEffect(() => {
    const t = setInterval(() => setNowSec(getSyncedNowSec()), 15000);
    return () => clearInterval(t);
  }, []);

  // Result Checker State
  const [pasteText, setPasteText] = useState<string>('');
  const [dateMode, setDateMode] = useState<DateMode>('AUTO');
  const [checking, setChecking] = useState<boolean>(false);
  const [checkResult, setCheckResult] = useState<CheckListResponse | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const handleGenerate = async () => {
    setGenerating(true);
    setGenError(null);
    setCopied(false);
    setGenStage('Reading live market data...');
    const t = setTimeout(() => setGenStage('Confirming direction...'), 900);

    try {
      const [res] = await Promise.all([
        api.runFutureBatch({
          tfSec,
          count: Math.min(signalCount, maxSignals),
          gap: gapMode,
          marketFilter: 'ALL',
        }),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
      clearTimeout(t);

      if (res.serverTimeSec) {
        syncServerTime(res.serverTimeSec);
        setNowSec(getSyncedNowSec());
      }
      if (res.status === 'NO_VALID_SIGNAL' || res.activeList.length === 0) {
        setGenError(res.reason || 'No markets met directional confluence right now.');
      } else {
        setActiveList(res.activeList);
        setListMeta({
          tfLabel: res.timeframeLabel || (tfSec === 60 ? '1M' : '5M'),
          generatedAt: res.generatedAt || Date.now(),
        });
        onSignalRecorded();
      }
    } catch (err) {
      clearTimeout(t);
      if (err instanceof ApiError && (err.code === 'FREE_LIMIT_REACHED' || err.code === 'MEMBERSHIP_REQUIRED')) {
        setGenError(err.message);
      } else {
        setGenError(err instanceof Error ? err.message : 'Unable to generate future signals.');
      }
    } finally {
      setGenerating(false);
    }
  };

  const formatListText = () =>
    activeList.map((item) => `${item.displayPair} > ${item.entryTimeBd} > ${item.direction}`).join('\n');

  const handleCopyList = async () => {
    const txt = formatListText();
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback: populate Result Checker directly
      setPasteText(txt);
    }
  };

  const handleSendToChecker = () => {
    const txt = formatListText();
    if (txt) setPasteText(txt);
    setSubTab('CHECKER');
  };

  const handleCheckResults = async () => {
    setChecking(true);
    setCheckError(null);
    setCheckResult(null);
    try {
      const res = await api.checkSignalList({
        text: pasteText,
        dateMode,
      });
      setCheckResult(res);
      const totalWins = res.summary.wins + res.summary.mtgWins;
      if (totalWins > 0 && onWinCelebration) {
        onWinCelebration({
          title: 'FUTURE WIN · CASH IN!',
          subtitle: `${totalWins} Winning Signal${totalWins > 1 ? 's' : ''} (${res.summary.mtgWins} MTG)`,
          badgeText: res.summary.winRatePct !== null ? `${res.summary.winRatePct}% WR` : `${totalWins}W`,
        });
      }
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Unable to check results.');
    } finally {
      setChecking(false);
    }
  };

  const futureQuotaLine = quota?.isPaid
    ? 'Unlimited Pro Future Lists'
    : `Signals Left Today: ${quota?.futureRemaining ?? 2}/${quota?.futureLimit ?? 2}`;

  return (
    <div className="max-w-xl mx-auto space-y-4">
      {/* Segmented Top Toggle: Generate | Result Checker (00:15–00:16) */}
      <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[#0E1627] border border-slate-800">
        <button
          type="button"
          onClick={() => setSubTab('GENERATE')}
          className={`min-h-[42px] rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 ${
            subTab === 'GENERATE' ? 'bg-slate-800 text-white shadow' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Zap className="w-3.5 h-3.5 text-amber-400" />
          <span>Generate</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('CHECKER')}
          className={`min-h-[42px] rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 ${
            subTab === 'CHECKER' ? 'bg-slate-800 text-white shadow' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
          <span>Result Checker</span>
        </button>
      </div>

      {subTab === 'GENERATE' ? (
        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 sm:p-5 space-y-4">
            {/* TIMEFRAME */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">TIMEFRAME</div>
              <div className="grid grid-cols-2 gap-2">
                {([60, 300] as const).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTfSec(tf)}
                    className={`min-h-[44px] rounded-xl border text-xs font-mono font-bold ${
                      tfSec === tf
                        ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                        : 'bg-[#070D19] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tf === 60 ? '1M' : '5M'}
                  </button>
                ))}
              </div>
            </div>

            {/* NUMBER OF SIGNALS */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">NUMBER OF SIGNALS</div>
              <div className="grid grid-cols-3 items-center rounded-xl bg-[#070D19] border border-slate-800 p-1">
                <button
                  type="button"
                  onClick={() => setSignalCount((c) => Math.max(1, c - 1))}
                  className="min-h-[42px] rounded-lg hover:bg-slate-800/70 text-slate-300 flex items-center justify-center"
                  aria-label="Decrease signals"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <div className="text-center font-mono text-lg font-bold text-slate-50 tabular-nums">
                  {signalCount}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!isPaid && signalCount >= maxSignals) {
                      onOpenPlans();
                    } else {
                      setSignalCount((c) => Math.min(maxSignals, c + 1));
                    }
                  }}
                  className="min-h-[42px] rounded-lg hover:bg-slate-800/70 text-slate-300 flex items-center justify-center"
                  aria-label="Increase signals"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              {!isPaid && (
                <button
                  type="button"
                  onClick={onOpenPlans}
                  className="w-full text-center text-[11px] text-amber-400/90 hover:text-amber-300 inline-flex items-center justify-center gap-1 pt-0.5"
                >
                  <Lock className="w-3 h-3" />
                  <span>More signals with Pro</span>
                </button>
              )}
            </div>

            {/* GAP BETWEEN ENTRIES */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                GAP BETWEEN ENTRIES
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'TIGHT', label: 'Tight' },
                    { id: 'BALANCED', label: 'Balanced' },
                    { id: 'WIDE', label: 'Wide' },
                  ] as const
                ).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGapMode(g.id)}
                    className={`min-h-[42px] rounded-xl border text-xs font-semibold ${
                      gapMode === g.id
                        ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                        : 'bg-[#070D19] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              The bot reviews each market and picks the best setups. One list uses 1 signal from your daily limit.
              Closer entries are based on fresher analysis.
            </p>

            {/* Primary CTA */}
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerate()}
              className="w-full min-h-[48px] rounded-2xl bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-80 text-white font-bold text-xs tracking-wide uppercase flex items-center justify-center gap-2 shadow-lg shadow-blue-950/50"
            >
              {generating ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{genStage}</span>
                </>
              ) : (
                <>
                  <Zap className="w-4 h-4" />
                  <span>GENERATE SIGNALS</span>
                </>
              )}
            </button>

            <div className="text-center text-xs font-mono text-slate-400 tabular-nums">
              📋 {futureQuotaLine}
            </div>

            {genError && (
              <div className="rounded-xl border border-amber-500/30 bg-[#070D19] p-3 text-center space-y-2">
                <div className="text-xs text-amber-200">{genError}</div>
                <button
                  type="button"
                  onClick={onOpenPlans}
                  className="text-xs font-semibold text-amber-400 underline"
                >
                  Upgrade to Unlimited Pro
                </button>
              </div>
            )}
          </section>

          {/* ACTIVE LIST CARD (00:22) */}
          {activeList.length > 0 && (
            <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-3">
              <div className="space-y-0.5">
                <div className="text-xs font-bold tracking-wider text-slate-100 uppercase">ACTIVE LIST</div>
                <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {listMeta?.tfLabel || '1M'} · {formatBdDate(listMeta?.generatedAt || Date.now())} · {activeList.length}{' '}
                  signals
                </div>
              </div>

              <div className="divide-y divide-slate-800/80">
                {activeList.map((item, i) => {
                  const diffMin = Math.round((item.entryTimeSec - nowSec) / 60);
                  const etaLabel = diffMin > 0 ? `in ${diffMin}m` : diffMin === 0 ? 'now' : `${Math.abs(diffMin)}m ago`;
                  return (
                    <div
                      key={`${item.symbol}-${i}`}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs font-mono tabular-nums"
                    >
                      <span className="font-semibold text-slate-100 min-w-[130px]">{item.displayPair}</span>
                      <span className="text-slate-300 font-semibold">{item.entryTimeBd}</span>
                      <span
                        className={`font-bold ${
                          item.direction === 'CALL' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {item.direction}
                      </span>
                      <span className={`text-[11px] text-right ${diffMin <= 0 ? 'text-emerald-400' : 'text-slate-500'}`}>
                        {etaLabel}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleCopyList()}
                  className="min-h-[42px] rounded-xl bg-[#070D19] border border-slate-700 hover:border-blue-500/60 text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copied!' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleSendToChecker}
                  className="min-h-[42px] rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-300 text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>Check Later</span>
                </button>
              </div>
            </section>
          )}
        </div>
      ) : (
        /* Result Checker Sub-View (00:16) */
        <div className="space-y-4">
          <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 sm:p-5 space-y-4">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                PASTE YOUR SIGNAL LIST
              </label>
              <textarea
                rows={5}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={'EUR/USD-OTC > 10:42 > CALL 🔥\nGBP/JPY-OTC > 10:47 > PUT'}
                className="w-full rounded-xl bg-[#070D19] border border-slate-800 p-3 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'AUTO', label: 'Auto date' },
                  { id: 'TODAY', label: 'Today' },
                  { id: 'YESTERDAY', label: 'Yesterday' },
                ] as const
              ).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setDateMode(d.id)}
                  className={`min-h-[38px] rounded-xl border text-xs font-semibold ${
                    dateMode === d.id
                      ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                      : 'bg-[#070D19] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={checking || !pasteText.trim()}
              onClick={() => void handleCheckResults()}
              className="w-full min-h-[48px] rounded-2xl bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-60 text-white font-bold text-xs tracking-wide uppercase flex items-center justify-center gap-2"
            >
              {checking ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>CHECKING CANDLES...</span>
                </>
              ) : (
                <>
                  <CheckSquare className="w-4 h-4" />
                  <span>CHECK RESULTS</span>
                </>
              )}
            </button>

            <p className="text-[11px] text-center text-slate-500 leading-relaxed">
              Times are read as BD time (UTC+6). Results follow the Quotex rule: entry candle open vs the next candle
              open, with 1-step MTG.
            </p>

            {checkError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {checkError}
              </div>
            )}
          </section>

          {checkResult && (
            <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-3">
              <div className="grid grid-cols-4 gap-2 text-center font-mono tabular-nums">
                <div className="p-2.5 rounded-xl bg-[#070D19] border border-slate-800">
                  <div className="text-base font-bold text-emerald-400">
                    {checkResult.summary.wins + checkResult.summary.mtgWins}
                  </div>
                  <div className="text-[10px] text-slate-400">WINS</div>
                </div>
                <div className="p-2.5 rounded-xl bg-[#070D19] border border-slate-800">
                  <div className="text-base font-bold text-cyan-300">{checkResult.summary.mtgWins}</div>
                  <div className="text-[10px] text-slate-400">MTG 1</div>
                </div>
                <div className="p-2.5 rounded-xl bg-[#070D19] border border-slate-800">
                  <div className="text-base font-bold text-rose-400">{checkResult.summary.losses}</div>
                  <div className="text-[10px] text-slate-400">LOSSES</div>
                </div>
                <div className="p-2.5 rounded-xl bg-[#070D19] border border-slate-800">
                  <div className="text-base font-bold text-slate-100">
                    {checkResult.summary.winRatePct !== null ? `${checkResult.summary.winRatePct}%` : '—'}
                  </div>
                  <div className="text-[10px] text-slate-400">WIN RATE</div>
                </div>
              </div>

              <div className="divide-y divide-slate-800/80">
                {checkResult.results.map((r, idx) => (
                  <div key={`${r.pair}-${r.time}-${idx}`} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-mono font-semibold text-slate-100 truncate">
                        {r.pair} · {r.time} ·{' '}
                        <span className={r.direction === 'CALL' ? 'text-emerald-400' : 'text-rose-400'}>
                          {r.direction}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">{r.note}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold shrink-0 ${
                        r.outcome === 'WIN'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : r.outcome === 'MTG_WIN'
                            ? 'bg-cyan-500/15 text-cyan-300'
                            : r.outcome === 'LOSS'
                              ? 'bg-rose-500/15 text-rose-400'
                              : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {r.outcome.replace(/_/g, ' ')}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
