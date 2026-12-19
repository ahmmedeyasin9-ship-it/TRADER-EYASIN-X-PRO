import { useMemo, useState } from 'react';
import {
  Check,
  Crown,
  Globe,
  Lock,
  RefreshCw,
  Send,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { AppLang } from '../i18n';
import type {
  DailySignalQuota,
  GeminiDiagnosticSnapshot,
  SignalRecord,
  UserProfile,
  UserStats,
} from '../types';
import { formatBdDate, formatBdTime12 } from '../time';
import { ScreenshotViewer } from './ScreenshotViewer';

interface Props {
  user: UserProfile;
  quota: DailySignalQuota | null;
  stats: UserStats;
  signals: SignalRecord[];
  lang: AppLang;
  onChangeLang: (lang: AppLang) => void;
  onOpenPlans: () => void;
  onOpenAdmin: () => void;
  onUserUpdated?: (user: UserProfile) => void;
  onSignalsUpdated: (signals: SignalRecord[], stats: UserStats) => void;
}

type HistoryFilter = 'ALL' | 'WINS' | 'LOSSES';

export function ProfileTab({
  user,
  quota,
  stats,
  signals,
  lang,
  onChangeLang,
  onOpenPlans,
  onOpenAdmin,
  onUserUpdated,
  onSignalsUpdated,
}: Props) {
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('ALL');
  const [clearing, setClearing] = useState<boolean>(false);
  const [verifying, setVerifying] = useState<boolean>(false);
  const [selectedSignal, setSelectedSignal] = useState<SignalRecord | null>(null);
  const [savingAiMode, setSavingAiMode] = useState<boolean>(false);
  const [testingAi, setTestingAi] = useState<boolean>(false);
  const [aiStatusMsg, setAiStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [aiDiag, setAiDiag] = useState<GeminiDiagnosticSnapshot | null>(null);

  const geminiEnabled = user.gemini_enabled === 1;

  const isPaid = Boolean(quota?.isPaid);
  const winPct = stats.accuracyPct ?? 0;
  const ringRadius = 40;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - Math.min(100, Math.max(0, winPct)) / 100);

  const totalWins = stats.verifiedAccurate + stats.mtg1Accurate;

  const filteredSignals = useMemo(() => {
    return signals.filter((s) => {
      if (historyFilter === 'WINS') return s.status === 'ACCURATE' || s.status === 'MTG_1_ACCURATE';
      if (historyFilter === 'LOSSES') return s.status === 'UNSUCCESSFUL';
      return true;
    });
  }, [signals, historyFilter]);

  const handleClear = async () => {
    setClearing(true);
    try {
      const res = await api.clearSignals();
      onSignalsUpdated(res.signals, res.stats);
    } finally {
      setClearing(false);
    }
  };

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await api.verifySignals();
      onSignalsUpdated(res.signals, res.stats);
    } finally {
      setVerifying(false);
    }
  };

  const handleToggleGemini = async (enable: boolean) => {
    setSavingAiMode(true);
    setAiStatusMsg(null);
    try {
      const res = await api.updateUserPreferences({ gemini_enabled: enable });
      onUserUpdated?.(res.user);
      if (res.gemini) setAiDiag(res.gemini);
      setAiStatusMsg({
        ok: true,
        text: enable
          ? 'Gemini AI + 75-Strategy Engine enabled for your Live & Chart scans.'
          : 'Gemini AI turned OFF — strictly using 75-Strategy Local Engine.',
      });
    } catch (err) {
      setAiStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to update AI setting.',
      });
    } finally {
      setSavingAiMode(false);
    }
  };

  const handleTestAiConnection = async () => {
    setTestingAi(true);
    setAiStatusMsg(null);
    try {
      const res = await api.userTestGemini();
      if (res.gemini) setAiDiag(res.gemini);
      setAiStatusMsg({
        ok: res.ok,
        text: res.message,
      });
    } catch (err) {
      setAiStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Connection test failed.',
      });
    } finally {
      setTestingAi(false);
    }
  };

  const accessItems = [
    {
      title: 'Real & OTC Signals',
      sub: isPaid ? 'Unlimited access' : `${quota?.liveLimit ?? 5} per day`,
      unlocked: true,
    },
    {
      title: 'AI Scan (Chart Analyzer)',
      sub: isPaid ? 'Unlimited Gemini Vision scans' : 'Premium only',
      unlocked: isPaid,
    },
    {
      title: 'Market Scan (Mini App)',
      sub: isPaid ? 'Unlimited live scans' : 'Included in daily limit',
      unlocked: true,
    },
    {
      title: 'News',
      sub: 'Included',
      unlocked: true,
    },
    {
      title: 'Future Signals',
      sub: isPaid ? 'Up to 10 signals / list · Unlimited' : 'Included in daily limit',
      unlocked: true,
    },
    {
      title: 'Result Checker',
      sub: 'Included',
      unlocked: true,
    },
    {
      title: 'Market Backtest (In the bot)',
      sub: isPaid ? 'Unlimited in Telegram bot' : 'Premium only',
      unlocked: isPaid,
    },
  ];

  const displayName =
    [user.first_name, user.last_name].filter(Boolean).join(' ') ||
    (user.username ? `@${user.username}` : `Trader ${user.telegram_id}`);
  const initials = displayName.replace(/^@/, '').slice(0, 2).toUpperCase();
  const planLabel = isPaid
    ? `${user.membership_plan} PRO`
    : user.membership_status === 'SUSPENDED'
      ? 'SUSPENDED'
      : 'FREE PLAN';

  return (
    <div className="max-w-xl mx-auto space-y-4">
      {/* Telegram Identity, Avatar Logo, Name & Verified Access Card */}
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-14 h-14 rounded-2xl border border-blue-500/35 bg-[#070D19] overflow-hidden flex items-center justify-center shrink-0">
            {user.photo_url ? (
              <img
                src={user.photo_url}
                alt={displayName}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="font-display text-base font-bold text-blue-300">{initials}</span>
            )}
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-bold text-slate-50 truncate">{displayName}</div>
            <div className="text-[11px] font-mono text-slate-400 truncate">
              {user.username ? `@${user.username}` : 'Telegram User'} · ID {user.telegram_id}
            </div>
            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>
                {user.membership_status === 'SUSPENDED'
                  ? 'Access Restricted'
                  : `Access Verified · ${planLabel}`}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenPlans}
          className={`min-h-[36px] px-3 rounded-xl text-[11px] font-bold shrink-0 ${
            isPaid
              ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-300'
              : 'bg-amber-500/15 border border-amber-500/40 text-amber-300'
          }`}
        >
          {isPaid ? 'PRO' : 'FREE'}
        </button>
      </section>

      {/* Top Win Rate Ring + 6 Stat Boxes (00:23) */}
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 grid grid-cols-3 gap-2.5 items-center">
        {/* Radial Win Rate Ring */}
        <div className="col-span-1 flex flex-col items-center justify-center py-2">
          <div className="relative w-24 h-24 flex items-center justify-center">
            <svg className="w-24 h-24 -rotate-90" viewBox="0 0 96 96">
              <circle
                cx="48"
                cy="48"
                r={ringRadius}
                fill="none"
                stroke="#1E293B"
                strokeWidth="7"
              />
              <circle
                cx="48"
                cy="48"
                r={ringRadius}
                fill="none"
                stroke="#10B981"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={stats.accuracyPct === null ? ringCircumference : ringOffset}
                className="transition-all duration-700"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="font-mono text-lg font-bold text-slate-50 tabular-nums">
                {stats.accuracyPct !== null ? `${Math.round(stats.accuracyPct)}%` : '—'}
              </span>
              <span className="text-[9px] font-bold tracking-wider text-slate-400 uppercase">WIN RATE</span>
            </div>
          </div>
        </div>

        {/* 2x2 Primary Stats Right of Ring + Row Below */}
        <div className="col-span-2 grid grid-cols-2 gap-2 font-mono tabular-nums">
          <StatTile value={stats.verifiedUnsuccessful} label="LOSSES" tone="rose" />
          <StatTile value={stats.verifiedAccurate} label="SURESHOOT" tone="emerald" />
          <StatTile value={stats.mtg1Accurate} label="MTG 1" tone="cyan" />
          <StatTile value={stats.totalSignals} label="SIGNALS" tone="slate" />
        </div>

        <div className="col-span-3 grid grid-cols-3 gap-2 font-mono tabular-nums pt-1">
          <StatTile value={totalWins} label="TOTAL WINS" tone="emerald" />
          <StatTile value={stats.aiScansCount} label="AI SCANS" tone="cyan" />
          <StatTile value={stats.pendingSignals} label="PENDING" tone="slate" />
        </div>
      </section>

      {/* Gold-bordered Unlock Premium Card (00:23) */}
      {!isPaid ? (
        <section className="rounded-2xl border border-amber-500/40 bg-gradient-to-br from-amber-500/10 via-[#0E1627] to-[#0E1627] p-4 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-bold text-amber-300">
              <Crown className="w-4 h-4 shrink-0" />
              <span>Unlock Premium</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              More daily signals, bigger Future lists, AI Scan and Market Backtest
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenPlans}
            className="min-h-[42px] px-4 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 shrink-0 shadow"
          >
            <span>Upgrade</span>
            <Send className="w-3.5 h-3.5" />
          </button>
        </section>
      ) : (
        <section className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-sm font-bold text-emerald-300">
              <Crown className="w-4 h-4" />
              <span>{user.membership_plan} PRO ACTIVE</span>
            </div>
            <div className="text-xs font-mono text-slate-300">
              Expires:{' '}
              {user.membership_expires_at ? formatBdDate(user.membership_expires_at) : 'Active'}
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenPlans}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#070D19] border border-emerald-500/40 text-emerald-300 text-xs font-semibold"
          >
            Manage
          </button>
        </section>
      )}

      {/* MEMBERSHIP & ACCESS Checklist (00:23–00:24) */}
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-2.5">
        <div className="text-[11px] font-bold tracking-wider text-slate-400 uppercase px-1">
          MEMBERSHIP &amp; ACCESS
        </div>
        <div className="divide-y divide-slate-800/70">
          {accessItems.map((item) => (
            <div key={item.title} className="py-2.5 px-1 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-100">{item.title}</div>
                <div className="text-[11px] text-slate-400">{item.sub}</div>
              </div>
              {item.unlocked ? (
                <span className="w-6 h-6 rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                  <Check className="w-3.5 h-3.5" />
                </span>
              ) : (
                <span className="w-6 h-6 rounded-full bg-slate-800 text-slate-400 flex items-center justify-center shrink-0">
                  <Lock className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* AI Engine System Settings (Local Only vs Gemini + Multi-Key Failover Pool) */}
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className={`w-4 h-4 ${geminiEnabled ? 'text-blue-400' : 'text-slate-400'}`} />
            <div>
              <div className="text-[11px] font-bold tracking-wider text-slate-300 uppercase">
                AI ENGINE SETTINGS
              </div>
              <div className="text-[11px] text-slate-400">
                {geminiEnabled
                  ? 'Gemini AI Co-Pilot + 75-Strategy Local Engine (ON)'
                  : 'Local 75-Strategy Quant Engine Only (Gemini OFF)'}
              </div>
            </div>
          </div>
          <span
            className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold ${
              geminiEnabled
                ? 'bg-blue-500/15 border border-blue-500/35 text-blue-300'
                : 'bg-slate-800 border border-slate-700 text-slate-300'
            }`}
          >
            {geminiEnabled ? 'GEMINI ON' : 'LOCAL ONLY'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#070D19] border border-slate-800">
          <button
            type="button"
            disabled={savingAiMode}
            onClick={() => void handleToggleGemini(false)}
            className={`min-h-[38px] px-2.5 rounded-lg text-xs font-semibold transition-colors ${
              !geminiEnabled
                ? 'bg-slate-800 text-emerald-300 border border-emerald-500/30'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Local Only (OFF)
          </button>
          <button
            type="button"
            disabled={savingAiMode}
            onClick={() => void handleToggleGemini(true)}
            className={`min-h-[38px] px-2.5 rounded-lg text-xs font-semibold transition-colors ${
              geminiEnabled
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Gemini AI + Local (ON)
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="text-[11px] font-mono text-slate-400">
            Failover Pool:{' '}
            <span className="text-slate-200 font-semibold">
              {aiDiag ? `${aiDiag.activePoolCount ?? 0}/${aiDiag.poolSize ?? 0} Active` : 'Server-Managed'}
            </span>
          </div>
          <button
            type="button"
            disabled={testingAi}
            onClick={() => void handleTestAiConnection()}
            className="min-h-[34px] px-3 rounded-lg bg-[#070D19] border border-blue-500/35 hover:border-blue-400 text-blue-300 text-[11px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${testingAi ? 'animate-spin' : ''}`} />
            <span>{testingAi ? 'Testing...' : 'Test AI Connection'}</span>
          </button>
        </div>

        {aiStatusMsg && (
          <div
            className={`rounded-xl border px-3 py-2 text-[11px] leading-relaxed ${
              aiStatusMsg.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
            }`}
          >
            {aiStatusMsg.text}
          </div>
        )}

        <p className="text-[10px] text-slate-500 leading-relaxed">
          When OFF, Live Scanner, Future Signals &amp; Chart Scan strictly run local 75-strategy analysis without calling Gemini. Failover keys are managed securely via server environment variables.
        </p>
      </section>

      {/* Account Controls Row */}
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-mono text-slate-300 truncate">
          {user.username ? `@${user.username}` : `TG ID ${user.telegram_id}`}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#070D19] border border-slate-800">
            <Globe className="w-3 h-3 text-slate-400 ml-1.5" />
            <button
              type="button"
              onClick={() => onChangeLang('en')}
              className={`min-h-[28px] px-2 text-[11px] font-semibold rounded ${
                lang === 'en' ? 'bg-blue-600 text-white' : 'text-slate-400'
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => onChangeLang('bn')}
              className={`min-h-[28px] px-2 text-[11px] font-semibold rounded ${
                lang === 'bn' ? 'bg-blue-600 text-white' : 'text-slate-400'
              }`}
            >
              বাংলা
            </button>
          </div>
          {user.isAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="min-h-[34px] px-3 rounded-lg bg-blue-600/15 border border-blue-500/40 text-blue-300 hover:bg-blue-600/25 text-[11px] font-semibold inline-flex items-center gap-1"
            >
              <Shield className="w-3.5 h-3.5 text-blue-400" />
              <span>Admin Panel</span>
            </button>
          )}
        </div>
      </section>

      {/* TRADE HISTORY (00:24) */}
      <section className="rounded-2xl border border-slate-800 bg-[#0E1627] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">TRADE HISTORY</div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={verifying}
              onClick={() => void handleVerify()}
              className="text-[11px] font-medium text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${verifying ? 'animate-spin' : ''}`} />
              <span>Check</span>
            </button>
            <button
              type="button"
              disabled={clearing || signals.length === 0}
              onClick={() => void handleClear()}
              className="text-[11px] font-medium text-rose-400 hover:text-rose-300 disabled:opacity-40 inline-flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* All | Wins | Losses */}
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#070D19] border border-slate-800">
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'WINS', label: 'Wins' },
              { id: 'LOSSES', label: 'Losses' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setHistoryFilter(t.id)}
              className={`min-h-[34px] rounded-lg text-xs font-semibold ${
                historyFilter === t.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {filteredSignals.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500">
            No recorded trades match this filter yet.
          </div>
        ) : (
          <div className="space-y-2">
            {filteredSignals.map((sig) => (
              <button
                key={sig.id}
                type="button"
                onClick={() => setSelectedSignal(sig)}
                className="w-full text-left rounded-xl bg-[#070D19] border border-slate-800/80 hover:border-slate-700 p-3 flex items-center justify-between gap-3"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-semibold text-slate-100 truncate">
                    {sig.market_name} ·{' '}
                    <span className={sig.direction === 'CALL' ? 'text-emerald-400' : 'text-rose-400'}>
                      {sig.direction}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {sig.timeframe_label} · {sig.payout}% · {formatBdTime12(sig.created_at)} BD
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold shrink-0 ${
                    sig.status === 'ACCURATE'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : sig.status === 'MTG_1_ACCURATE'
                        ? 'bg-cyan-500/15 text-cyan-300'
                        : sig.status === 'UNSUCCESSFUL'
                          ? 'bg-rose-500/15 text-rose-400'
                          : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {sig.status === 'ACCURATE'
                    ? 'WIN'
                    : sig.status === 'MTG_1_ACCURATE'
                      ? 'MTG 1 WIN'
                      : sig.status === 'UNSUCCESSFUL'
                        ? 'LOSS'
                        : sig.status === 'DRAW'
                          ? 'DRAW'
                          : 'PENDING'}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Signal Screenshot Modal */}
      {selectedSignal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-2xl rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#0E1627] p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-mono text-slate-400">{selectedSignal.id}</div>
                <h3 className="text-base font-semibold text-slate-50">
                  {selectedSignal.market_name} · {selectedSignal.direction}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSignal(null)}
                className="min-h-[40px] min-w-[40px] rounded-lg bg-slate-800/80 text-slate-300 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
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

function StatTile({
  value,
  label,
  tone,
}: {
  value: number;
  label: string;
  tone: 'emerald' | 'rose' | 'cyan' | 'slate';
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
    <div className="rounded-xl bg-[#070D19] border border-slate-800/80 p-2.5 text-center">
      <div className={`text-base font-bold ${color}`}>{value}</div>
      <div className="text-[9px] font-sans font-bold tracking-wider text-slate-400 uppercase mt-0.5">{label}</div>
    </div>
  );
}
