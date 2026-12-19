import { useState } from 'react';
import { CheckCircle2, Clock, RefreshCw, X } from 'lucide-react';
import { api } from '../api';
import type { TranslationDict } from '../i18n';
import type { SignalRecord, UserStats } from '../types';
import { formatBdDateTime } from '../time';
import { ScreenshotViewer } from './ScreenshotViewer';

interface Props {
  signals: SignalRecord[];
  stats: UserStats;
  t: TranslationDict;
  onUpdated: (signals: SignalRecord[], stats: UserStats) => void;
}

export function SignalsView({ signals, stats, t, onUpdated }: Props) {
  const [verifying, setVerifying] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'VERIFIED' | 'PENDING' | 'SURE_SHOT'>('ALL');
  const [selectedSignal, setSelectedSignal] = useState<SignalRecord | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);

  const handleVerify = async () => {
    setVerifying(true);
    setVerifyMsg(null);
    try {
      const res = await api.verifySignals();
      onUpdated(res.signals, res.stats);
      setVerifyMsg(
        res.verifiedCount > 0
          ? `Verified ${res.verifiedCount} signal outcome(s) against actual market candles.`
          : 'No newly settled candles due for verification yet.',
      );
    } catch (err) {
      setVerifyMsg(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const filtered = signals.filter((s) => {
    if (statusFilter === 'PENDING') return s.status === 'PENDING_VERIFICATION';
    if (statusFilter === 'VERIFIED') return s.status !== 'PENDING_VERIFICATION';
    if (statusFilter === 'SURE_SHOT') return s.category === 'SURE_SHOT';
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Header & Real Verification Trigger */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-slate-50">{t.signalsTitle}</h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Every statistic is calculated strictly from recorded outcomes verified against settled market candles.
            </p>
          </div>
          <button
            type="button"
            disabled={verifying}
            onClick={() => void handleVerify()}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-60 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
            <span>{verifying ? t.checkingCandles : t.verifyPending}</span>
          </button>
        </div>

        {verifyMsg && (
          <div className="text-xs text-cyan-300 bg-[#05080F] border border-cyan-500/20 rounded-lg px-3 py-2">
            {verifyMsg}
          </div>
        )}

        {/* Real Outcome Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 font-mono tabular-nums">
          <StatCell label="Total Signals" value={String(stats.totalSignals)} />
          <StatCell label="Accurate" value={String(stats.verifiedAccurate)} tone="emerald" />
          <StatCell label="MTG 1 Accurate" value={String(stats.mtg1Accurate)} tone="cyan" />
          <StatCell label="Unsuccessful" value={String(stats.verifiedUnsuccessful)} tone="rose" />
          <StatCell
            label="Verified Accuracy"
            value={stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—'}
            tone="cyan"
          />
        </div>

        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {(
            [
              { id: 'ALL', label: `All (${signals.length})` },
              { id: 'VERIFIED', label: 'Verified' },
              { id: 'PENDING', label: `Pending (${stats.pendingSignals})` },
              { id: 'SURE_SHOT', label: `Sure Shot (${stats.sureShotTotal})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[40px] px-3.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === tab.id
                  ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-800 bg-[#05080F] text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </section>

      {/* Signal Rows */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] divide-y divide-slate-800/70 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No recorded signals match this filter yet. Run a scan to record verified market analyses.
          </div>
        ) : (
          filtered.map((sig) => (
            <button
              key={sig.id}
              type="button"
              onClick={() => setSelectedSignal(sig)}
              className="w-full text-left p-4 hover:bg-slate-900/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                  <span className="text-slate-200 font-semibold font-sans">{sig.market_name}</span>
                  <span aria-hidden="true">·</span>
                  <span className={sig.direction === 'CALL' ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                    {sig.direction}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{sig.timeframe_label}</span>
                  <span aria-hidden="true">·</span>
                  <span>{sig.mode}</span>
                  {sig.category === 'SURE_SHOT' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-cyan-300">SURE SHOT</span>
                    </>
                  )}
                </div>
                <div className="text-xs text-slate-500 font-mono tabular-nums">
                  Ref {sig.reference_price.toFixed(sig.precision)} · Payout {sig.payout}% · Score {sig.score}/100 ·{' '}
                  {formatBdDateTime(sig.created_at)}
                </div>
              </div>

              <div className="flex items-center gap-3 self-start sm:self-center font-mono text-xs tabular-nums">
                <OutcomeLabel status={sig.status} />
                <span className="text-cyan-400">Screenshot</span>
              </div>
            </button>
          ))
        )}
      </section>

      {/* Signal Screenshot & Detail Modal */}
      {selectedSignal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-2xl rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#0B1221] p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-mono text-slate-400">{selectedSignal.id}</div>
                <h3 className="text-lg font-semibold text-slate-50">
                  {selectedSignal.market_name} · {selectedSignal.direction}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSignal(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                aria-label="Close signal details"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
              <StatCell label="Entry Price" value={selectedSignal.reference_price.toFixed(selectedSignal.precision)} />
              <StatCell
                label="Settlement"
                value={
                  selectedSignal.settlement_price !== null
                    ? selectedSignal.settlement_price.toFixed(selectedSignal.precision)
                    : 'Pending'
                }
              />
              <StatCell label="Score / Payout" value={`${selectedSignal.score} · ${selectedSignal.payout}%`} />
              <StatCell label="Status" value={selectedSignal.status.replace(/_/g, ' ')} />
            </div>

            <ScreenshotViewer
              svg={selectedSignal.screenshot_svg}
              title={`${selectedSignal.market_name} Snapshot`}
              filename={`${selectedSignal.market_symbol}_${selectedSignal.id}`}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function StatCell({
  label,
  value,
  tone = 'slate',
}: {
  label: string;
  value: string;
  tone?: 'slate' | 'emerald' | 'rose' | 'cyan';
}) {
  const color =
    tone === 'emerald'
      ? 'text-emerald-400'
      : tone === 'rose'
        ? 'text-rose-400'
        : tone === 'cyan'
          ? 'text-cyan-300'
          : 'text-slate-100';
  return (
    <div className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80">
      <div className="text-[11px] font-sans text-slate-400">{label}</div>
      <div className={`text-sm font-semibold mt-0.5 ${color}`}>{value}</div>
    </div>
  );
}

function OutcomeLabel({ status }: { status: SignalRecord['status'] }) {
  if (status === 'ACCURATE') {
    return (
      <span className="win-celebrate-badge inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-semibold">
        <CheckCircle2 className="w-3.5 h-3.5" />
        ACCURATE
      </span>
    );
  }
  if (status === 'MTG_1_ACCURATE') {
    return (
      <span className="win-celebrate-badge inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 font-semibold">
        <CheckCircle2 className="w-3.5 h-3.5" />
        MTG 1 ACCURATE
      </span>
    );
  }
  if (status === 'UNSUCCESSFUL') {
    return <span className="text-rose-400 font-semibold">UNSUCCESSFUL</span>;
  }
  if (status === 'DRAW') {
    return <span className="text-amber-400 font-semibold">DRAW</span>;
  }
  return (
    <span className="inline-flex items-center gap-1 text-slate-400">
      <Clock className="w-3.5 h-3.5" />
      PENDING
    </span>
  );
}
