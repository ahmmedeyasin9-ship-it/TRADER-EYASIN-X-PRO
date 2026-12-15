import { Calendar, Globe, LogOut, Shield, User as UserIcon } from 'lucide-react';
import type { AppLang, TranslationDict } from '../i18n';
import type { DailySignalQuota, SignalRecord, UserProfile, UserStats } from '../types';

interface Props {
  user: UserProfile;
  quota: DailySignalQuota | null;
  stats: UserStats;
  signals: SignalRecord[];
  lang: AppLang;
  t: TranslationDict;
  onChangeLang: (lang: AppLang) => void;
  onSwitchAccount: () => void;
  onGoToMembership: () => void;
  onGoToSignals: () => void;
}

export function ProfileView({
  user,
  quota,
  stats,
  signals,
  lang,
  t,
  onChangeLang,
  onSwitchAccount,
  onGoToMembership,
  onGoToSignals,
}: Props) {
  const displayName = [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || `User ${user.telegram_id}`;
  const initials = displayName.slice(0, 2).toUpperCase();

  const expiryText = user.membership_expires_at
    ? new Date(user.membership_expires_at).toLocaleString()
    : 'No active expiry';

  const statusTone =
    user.membership_status === 'ACTIVE'
      ? 'text-emerald-400'
      : user.membership_status === 'SUSPENDED'
        ? 'text-rose-400'
        : user.membership_status === 'EXPIRED'
          ? 'text-amber-400'
          : 'text-slate-400';

  return (
    <div className="space-y-6">
      {/* Telegram Identity & Membership Card */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl border border-cyan-500/30 bg-[#05080F] overflow-hidden flex items-center justify-center shrink-0">
              {user.photo_url ? (
                <img
                  src={user.photo_url}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-lg font-display font-bold text-cyan-300">{initials}</span>
              )}
            </div>
            <div className="space-y-1 min-w-0">
              <h1 className="text-xl font-semibold text-slate-50 truncate">{displayName}</h1>
              <div className="text-xs font-mono text-slate-400 tabular-nums flex flex-wrap items-center gap-2">
                <span>{user.username ? `@${user.username}` : 'No @username'}</span>
                <span aria-hidden="true">·</span>
                <span>TG ID {user.telegram_id}</span>
              </div>
              <div className="text-xs text-slate-500 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" />
                <span>
                  {t.profileJoined} {new Date(user.created_at).toLocaleDateString()}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#05080F] border border-slate-800">
              <Globe className="w-3.5 h-3.5 text-cyan-400 ml-1.5" />
              <button
                type="button"
                onClick={() => onChangeLang('en')}
                className={`min-h-[34px] px-2.5 text-xs font-medium rounded-lg ${
                  lang === 'en' ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => onChangeLang('bn')}
                className={`min-h-[34px] px-2.5 text-xs font-medium rounded-lg ${
                  lang === 'bn' ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                বাংলা
              </button>
            </div>
            <button
              type="button"
              onClick={onGoToMembership}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0"
            >
              {t.managePlan}
            </button>
            <button
              type="button"
              onClick={onSwitchAccount}
              className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-800 bg-[#05080F] hover:bg-slate-900 text-slate-300 text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t.switchTgId}</span>
            </button>
          </div>
        </div>

        {/* Membership Summary Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-slate-800/80 font-mono tabular-nums">
          <div className="p-3.5 rounded-xl bg-[#05080F] border border-slate-800/80">
            <div className="text-[11px] font-sans text-slate-400">{t.membershipPlan}</div>
            <div className="text-base font-semibold text-cyan-300 mt-1">
              {user.membership_plan === 'NONE' ? 'FREE' : user.membership_plan}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-[#05080F] border border-slate-800/80">
            <div className="text-[11px] font-sans text-slate-400">{t.membershipStatus}</div>
            <div className={`text-base font-semibold mt-1 ${statusTone}`}>
              {user.membership_status === 'NONE' ? 'FREE ACTIVE' : user.membership_status}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-[#05080F] border border-slate-800/80">
            <div className="text-[11px] font-sans text-slate-400">
              {quota?.isPaid ? t.subscriptionExpiry : 'Daily Free Quota'}
            </div>
            <div className="text-xs font-medium text-slate-200 mt-1.5">
              {quota?.isPaid
                ? expiryText
                : `Live ${quota?.liveRemaining ?? 5}/5 · Future ${quota?.futureRemaining ?? 2}/2`}
            </div>
          </div>
        </div>
      </section>

      {/* Core Performance Statistics */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-100">{t.performanceStats}</h2>
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            {t.totalSignals}: {stats.totalSignals}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono tabular-nums">
          <MetricBox label={t.totalSignals} value={String(stats.totalSignals)} />
          <MetricBox label={t.verifiedAccurate} value={String(stats.verifiedAccurate)} tone="emerald" />
          <MetricBox label={t.unsuccessful} value={String(stats.verifiedUnsuccessful)} tone="rose" />
          <MetricBox label={t.drawSignals} value={String(stats.drawSignals)} tone="amber" />
          <MetricBox
            label={t.accuracyPct}
            value={stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—'}
            tone="cyan"
          />
          <MetricBox label={t.pendingCheck} value={String(stats.pendingSignals)} />
        </div>

        {/* Configurable Categories: MTG 1 & Sure Shot */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div className="rounded-xl border border-slate-800 bg-[#05080F] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">MTG 1 Statistics</h3>
              <span className="text-xs font-mono text-cyan-300 tabular-nums">
                {stats.mtg1AccuracyPct !== null ? `${stats.mtg1AccuracyPct}%` : '—'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
              <div>
                <div className="text-slate-500 font-sans">Entered</div>
                <div className="text-slate-100 font-semibold mt-0.5">{stats.mtg1Total}</div>
              </div>
              <div>
                <div className="text-slate-500 font-sans">Accurate</div>
                <div className="text-emerald-400 font-semibold mt-0.5">{stats.mtg1Accurate}</div>
              </div>
              <div>
                <div className="text-slate-500 font-sans">Unsuccessful</div>
                <div className="text-rose-400 font-semibold mt-0.5">{stats.mtg1Unsuccessful}</div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              MTG 1 is a configurable 1-step recovery category evaluated on the immediate next candle when enabled; it is
              not a guaranteed outcome.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#05080F] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">Sure Shot Category Statistics</h3>
              <span className="text-xs font-mono text-cyan-300 tabular-nums">
                {stats.sureShotAccuracyPct !== null ? `${stats.sureShotAccuracyPct}%` : '—'}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2 font-mono text-xs tabular-nums">
              <div>
                <div className="text-slate-500 font-sans">Total</div>
                <div className="text-slate-100 font-semibold mt-0.5">{stats.sureShotTotal}</div>
              </div>
              <div>
                <div className="text-slate-500 font-sans">Direct</div>
                <div className="text-emerald-400 font-semibold mt-0.5">{stats.sureShotDirectAccurate}</div>
              </div>
              <div>
                <div className="text-slate-500 font-sans">Loss</div>
                <div className="text-rose-400 font-semibold mt-0.5">{stats.sureShotUnsuccessful}</div>
              </div>
              <div>
                <div className="text-slate-500 font-sans">Draw</div>
                <div className="text-amber-400 font-semibold mt-0.5">{stats.sureShotDraw}</div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Sure Shot is a configurable high-confluence category for setups scoring above the admin threshold; it is
              not a guaranteed result.
            </p>
          </div>
        </div>
      </section>

      {/* Recent Signal History Preview */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-100">Recent Signal History</h2>
          <button
            type="button"
            onClick={onGoToSignals}
            className="min-h-[36px] px-3 text-xs font-medium text-cyan-300 hover:text-cyan-200 whitespace-nowrap"
          >
            View All Signals
          </button>
        </div>

        {signals.length === 0 ? (
          <div className="text-xs text-slate-400 py-4">No signals recorded for this Telegram profile yet.</div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {signals.slice(0, 5).map((s) => (
              <div key={s.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-slate-200 truncate">
                    {s.market_name} ·{' '}
                    <span className={s.direction === 'CALL' ? 'text-emerald-400' : 'text-rose-400'}>
                      {s.direction}
                    </span>{' '}
                    · {s.timeframe_label}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                    Score {s.score} · Payout {s.payout}% · {new Date(s.created_at).toLocaleString()}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-slate-300 shrink-0">
                  {s.status.replace(/_/g, ' ')}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* About Section */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-2">
        <div className="flex items-center gap-2 text-cyan-300 text-xs font-semibold">
          <Shield className="w-4 h-4" />
          <span>About TRADER EYASIN X PRO</span>
        </div>
        <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
          TRADER EYASIN X PRO provides real-time multi-market technical analysis across OTC and Real Market pairs using
          live candle feeds, calibrated scoring, data freshness checks, and server-verified outcome tracking.
        </p>
        <div className="pt-2 text-xs font-mono text-slate-300 flex flex-wrap items-center gap-2">
          <UserIcon className="w-3.5 h-3.5 text-cyan-400" />
          <span>CONTRACT DEVELOPER:</span>
          <a
            href="https://t.me/tradereyasin7"
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-300 hover:underline font-semibold"
          >
            @tradereyasin7
          </a>
        </div>
      </section>
    </div>
  );
}

function MetricBox({
  label,
  value,
  tone = 'slate',
}: {
  label: string;
  value: string;
  tone?: 'slate' | 'emerald' | 'rose' | 'amber' | 'cyan';
}) {
  const cls =
    tone === 'emerald'
      ? 'text-emerald-400'
      : tone === 'rose'
        ? 'text-rose-400'
        : tone === 'amber'
          ? 'text-amber-400'
          : tone === 'cyan'
            ? 'text-cyan-300'
            : 'text-slate-100';

  return (
    <div className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80">
      <div className="text-[11px] font-sans text-slate-400">{label}</div>
      <div className={`text-lg font-semibold mt-0.5 ${cls}`}>{value}</div>
    </div>
  );
}
