import { useCallback, useEffect, useState } from 'react';
import { Lock, Radio, RefreshCw, Search, Send, Settings, ShieldAlert, Trash2, UserCheck } from 'lucide-react';
import { api, getAdminToken, setAdminToken } from '../api';
import type { TranslationDict } from '../i18n';
import type { AdminUserItem, MembershipPlan, PaymentRecord, ScannerConfigFull, SignalChannelItem } from '../types';

interface Props {
  t: TranslationDict;
  onMembershipChanged: () => void;
}

export function AdminView({ t, onMembershipChanged }: Props) {
  const [adminReady, setAdminReady] = useState<boolean>(Boolean(getAdminToken()));
  const [claimStatus, setClaimStatus] = useState<{ envConfigured: boolean; claimed: boolean } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<'USERS' | 'CHANNELS' | 'PAYMENTS' | 'CONFIG' | 'EMOJIS'>('USERS');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [channels, setChannels] = useState<SignalChannelItem[]>([]);
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [channelInput, setChannelInput] = useState('');
  const [channelBusyId, setChannelBusyId] = useState<string | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [scannerCfg, setScannerCfg] = useState<ScannerConfigFull | null>(null);
  const [emojiOwnerId, setEmojiOwnerId] = useState('');
  const [emojiSlots, setEmojiSlots] = useState<Array<{ slot: string; label: string; defaultFallback: string }>>([]);
  const [customEmojis, setCustomEmojis] = useState<Record<string, { slot: string; emoji_id: string; fallback: string }>>({});
  const [emojiDrafts, setEmojiDrafts] = useState<Record<string, string>>({});
  const [emojiPackUrl, setEmojiPackUrl] = useState('');
  const [emojiNotice, setEmojiNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [lastEmojiError, setLastEmojiError] = useState<string | null>(null);
  const [emojiBusy, setEmojiBusy] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    void api.getAdminStatus().then((res) => {
      setClaimStatus({ envConfigured: res.envConfigured, claimed: res.claimed });
    });
  }, []);

  const loadAdminData = useCallback(async () => {
    if (!getAdminToken()) return;
    setLoading(true);
    try {
      const [uRes, chRes, pRes, cRes, eRes] = await Promise.all([
        api.adminSearchUsers(searchQuery, statusFilter),
        api.adminGetChannels(),
        api.adminGetPayments(),
        api.adminGetConfig(),
        api.adminGetCustomEmojis(),
      ]);
      setUsers(uRes.users);
      setChannels(chRes.channels);
      setBotUsername(chRes.botUsername);
      setPayments(pRes.payments);
      setScannerCfg(cRes.config);
      setEmojiOwnerId(eRes.ownerTelegramId);
      setLastEmojiError(eRes.lastEmojiError ?? null);
      setEmojiSlots(eRes.slots);
      setCustomEmojis(eRes.emojis);
      const drafts: Record<string, string> = {};
      for (const s of eRes.slots) {
        drafts[s.slot] = eRes.emojis[s.slot]?.emoji_id || '';
      }
      setEmojiDrafts(drafts);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to load admin records.');
    } finally {
      setLoading(false);
    }
  }, [searchQuery, statusFilter]);

  useEffect(() => {
    if (adminReady) {
      void loadAdminData();
    }
  }, [adminReady, loadAdminData]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const isClaim = claimStatus && !claimStatus.envConfigured && !claimStatus.claimed;
      const res = isClaim ? await api.claimAdmin(passcode) : await api.loginAdmin(passcode);
      setAdminToken(res.token);
      setAdminReady(true);
      setPasscode('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    }
  };

  const handleActivate = async (telegramId: string, plan: 'WEEKLY' | 'MONTHLY', paymentId?: number) => {
    setActionMsg(null);
    try {
      await api.adminActivateUser(telegramId, { plan, payment_id: paymentId });
      setActionMsg(`Activated ${plan} plan for TG ID ${telegramId}.`);
      await loadAdminData();
      onMembershipChanged();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Activation failed.');
    }
  };

  const handleExtend = async (telegramId: string, addDays: number) => {
    setActionMsg(null);
    try {
      await api.adminExtendUser(telegramId, { add_days: addDays });
      setActionMsg(`Extended subscription by ${addDays} days for TG ID ${telegramId}.`);
      await loadAdminData();
      onMembershipChanged();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Extension failed.');
    }
  };

  const handleSuspend = async (telegramId: string) => {
    setActionMsg(null);
    try {
      await api.adminSuspendUser(telegramId, 'Suspended via Admin Console');
      setActionMsg(`Suspended membership for TG ID ${telegramId}.`);
      await loadAdminData();
      onMembershipChanged();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Suspension failed.');
    }
  };

  const handleChangePlan = async (telegramId: string, plan: MembershipPlan) => {
    setActionMsg(null);
    try {
      await api.adminChangePlan(telegramId, plan);
      setActionMsg(`Changed plan to ${plan} for TG ID ${telegramId}.`);
      await loadAdminData();
      onMembershipChanged();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Plan change failed.');
    }
  };

  const handleRejectPayment = async (paymentId: number) => {
    setActionMsg(null);
    try {
      await api.adminRejectPayment(paymentId);
      setActionMsg(`Rejected payment #${paymentId}.`);
      await loadAdminData();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Reject failed.');
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scannerCfg) return;
    setActionMsg(null);
    try {
      const res = await api.adminUpdateConfig({
        min_score: scannerCfg.min_score,
        sure_shot_min_score: scannerCfg.sure_shot_min_score,
        min_payout: scannerCfg.min_payout,
        min_candles: scannerCfg.min_candles,
        allow_mtg1: scannerCfg.allow_mtg1,
        otc_strict_mode: scannerCfg.otc_strict_mode,
        loss_cooldown_min: scannerCfg.loss_cooldown_min,
        payment_gateway_mode: scannerCfg.payment_gateway_mode,
      });
      setScannerCfg(res.config);
      setActionMsg('Analysis quality & payment settings updated.');
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to save config.');
    }
  };

  if (!adminReady) {
    const needsClaim = claimStatus && !claimStatus.envConfigured && !claimStatus.claimed;
    return (
      <section className="max-w-md mx-auto rounded-2xl border border-slate-800 bg-[#0B1221] p-6 space-y-4">
        <div className="flex items-center gap-2.5 text-cyan-300">
          <Lock className="w-5 h-5" />
          <h1 className="text-lg font-semibold text-slate-50">
            {needsClaim ? 'First-Run Admin Claim' : 'Admin Membership Console'}
          </h1>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          {needsClaim
            ? 'No ADMIN_PASSCODE environment secret is set yet. Choose an admin passcode (min 6 characters) to claim ownership of the Admin Membership Console.'
            : 'Enter the server-verified admin passcode to manage user memberships, expiry dates, and payment records.'}
        </p>
        <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-3">
          <input
            type="password"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder={needsClaim ? 'Create admin passcode (6+ chars)' : 'Enter admin passcode'}
            className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-cyan-500"
            required
            minLength={6}
          />
          {authError && <div className="text-xs text-rose-400">{authError}</div>}
          <button
            type="submit"
            className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm"
          >
            {needsClaim ? 'Claim & Unlock Admin Console' : 'Unlock Admin Console'}
          </button>
        </form>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {/* Admin Header & Sub-Tabs */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-slate-50">{t.adminTitle}</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Search users, activate or extend plans, suspend accounts, audit payment records, and configure thresholds.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#05080F] border border-slate-800 self-start">
            {(
              [
                { id: 'USERS', label: 'Users' },
                { id: 'CHANNELS', label: `Channels (${channels.filter((c) => c.is_admin && c.enabled).length}/${channels.length})` },
                { id: 'PAYMENTS', label: `Payments (${payments.filter((p) => p.status === 'PENDING_VERIFICATION').length})` },
                { id: 'CONFIG', label: 'Quality Rules' },
                { id: 'EMOJIS', label: `Premium Emojis (${Object.keys(customEmojis).length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveSubTab(t.id)}
                className={`min-h-[38px] px-3 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                  activeSubTab === t.id ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {actionMsg && (
          <div className="text-xs text-cyan-300 bg-[#05080F] border border-cyan-500/25 rounded-lg px-3 py-2">
            {actionMsg}
          </div>
        )}
      </section>

      {/* USERS TAB */}
      {activeSubTab === 'USERS' && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Telegram ID, @username, or name..."
                className="w-full min-h-[44px] pl-9 pr-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="EXPIRED">EXPIRED</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="NONE">NONE</option>
            </select>
          </div>

          {loading ? (
            <div className="text-xs text-slate-400 py-4">Loading user records...</div>
          ) : users.length === 0 ? (
            <div className="text-xs text-slate-400 py-4">No users matched your search.</div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {users.map((u) => (
                <div key={u.telegram_id} className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-100">
                      <span>{u.username ? `@${u.username}` : u.first_name || 'Telegram User'}</span>
                      <span className="text-xs font-mono text-slate-400">ID {u.telegram_id}</span>
                    </div>
                    <div className="text-xs font-mono text-slate-400 tabular-nums">
                      Plan: {u.membership_plan} · Status:{' '}
                      <span
                        className={
                          u.membership_status === 'ACTIVE'
                            ? 'text-emerald-400'
                            : u.membership_status === 'SUSPENDED'
                              ? 'text-rose-400'
                              : 'text-amber-400'
                        }
                      >
                        {u.membership_status}
                      </span>{' '}
                      · Expiry:{' '}
                      {u.membership_expires_at ? new Date(u.membership_expires_at).toLocaleString() : '—'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      Signals: {u.stats.totalSignals} · Accurate: {u.stats.verifiedAccurate} · Accuracy:{' '}
                      {u.stats.accuracyPct !== null ? `${u.stats.accuracyPct}%` : '—'}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleActivate(u.telegram_id, 'WEEKLY')}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs font-medium hover:bg-cyan-500/25 whitespace-nowrap"
                    >
                      Activate Weekly
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleActivate(u.telegram_id, 'MONTHLY')}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium hover:bg-emerald-500/25 whitespace-nowrap"
                    >
                      Activate Monthly
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExtend(u.telegram_id, 7)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#05080F] border border-slate-700 text-slate-200 text-xs hover:border-cyan-500/50 whitespace-nowrap"
                    >
                      +7d
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExtend(u.telegram_id, 30)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#05080F] border border-slate-700 text-slate-200 text-xs hover:border-cyan-500/50 whitespace-nowrap"
                    >
                      +30d
                    </button>
                    <select
                      aria-label="Change Plan"
                      value={u.membership_plan}
                      onChange={(e) => void handleChangePlan(u.telegram_id, e.target.value as MembershipPlan)}
                      className="min-h-[38px] px-2 rounded-lg bg-[#05080F] border border-slate-700 text-xs text-slate-200"
                    >
                      <option value="NONE">Plan: NONE</option>
                      <option value="WEEKLY">Plan: WEEKLY</option>
                      <option value="MONTHLY">Plan: MONTHLY</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleSuspend(u.telegram_id)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-medium hover:bg-rose-500/20 whitespace-nowrap inline-flex items-center gap-1"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>Suspend</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* CHANNELS TAB */}
      {activeSubTab === 'CHANNELS' && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Radio className="w-4 h-4 text-emerald-400" />
                <span>Channel Auto Signal Broadcasting</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Add @{botUsername || 'tbs_zone_bot'} as Admin (Post Messages) to any Telegram channel to auto-detect and start live signals automatically, or add @username / -100chat_id below.
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!channelInput.trim()) return;
              setActionMsg(null);
              setChannelBusyId('__add__');
              void api
                .adminAddChannel(channelInput.trim())
                .then((res) => {
                  setChannels(res.channels);
                  setChannelInput('');
                  setActionMsg(
                    res.channel.is_admin
                      ? `Channel "${res.channel.title}" connected — Auto Signal STARTED!`
                      : `Channel "${res.channel.title}" saved — promote @${botUsername || 'tbs_zone_bot'} to Admin to start Auto Signal.`,
                  );
                })
                .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Failed to add channel.'))
                .finally(() => setChannelBusyId(null));
            }}
            className="flex flex-col sm:flex-row gap-2"
          >
            <input
              type="text"
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
              placeholder="@yourchannel, t.me/yourchannel, or -1001234567890"
              className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 font-mono"
              required
            />
            <button
              type="submit"
              disabled={channelBusyId === '__add__'}
              className="min-h-[44px] px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs whitespace-nowrap disabled:opacity-60"
            >
              {channelBusyId === '__add__' ? 'Checking...' : 'Add & Verify Channel'}
            </button>
          </form>

          {channels.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center border border-dashed border-slate-800 rounded-xl">
              No channels connected yet. Promote @{botUsername || 'tbs_zone_bot'} to Admin in your Telegram channel or add it above.
            </div>
          ) : (
            <div className="space-y-3">
              {channels.map((ch) => {
                const busy = channelBusyId === ch.chat_id;
                const liveActive = ch.is_admin === 1 && ch.enabled === 1;
                return (
                  <div
                    key={ch.chat_id}
                    className="rounded-xl border border-slate-800 bg-[#05080F] p-4 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-100">{ch.title}</span>
                          {ch.username && (
                            <span className="text-xs font-mono text-cyan-400">@{ch.username}</span>
                          )}
                          <span className="text-[11px] font-mono text-slate-500">{ch.chat_id}</span>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                              !ch.is_admin
                                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                : liveActive
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-slate-800 text-slate-300 border border-slate-700'
                            }`}
                          >
                            {!ch.is_admin ? 'Needs Bot Admin' : liveActive ? 'LIVE AUTO ON' : 'PAUSED'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                          Signals Sent: {ch.signals_sent} · Last Signal:{' '}
                          {ch.last_signal_at ? new Date(ch.last_signal_at).toLocaleTimeString() : 'Never'}
                          {ch.last_symbol ? ` (${ch.last_symbol})` : ''}
                        </div>
                        {ch.last_error && (
                          <div className="text-[11px] text-rose-400">{ch.last_error}</div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {liveActive ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setChannelBusyId(ch.chat_id);
                              void api
                                .adminCloseChannelSession(ch.chat_id)
                                .then((res) => {
                                  setChannels(res.channels);
                                  setActionMsg(res.message);
                                })
                                .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Close session failed.'))
                                .finally(() => setChannelBusyId(null));
                            }}
                            className="min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap bg-rose-500/15 border border-rose-500/40 text-rose-300"
                          >
                            Close Session
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || !ch.is_admin}
                            onClick={() => {
                              setChannelBusyId(ch.chat_id);
                              void api
                                .adminStartChannelSession(ch.chat_id)
                                .then((res) => {
                                  setChannels(res.channels);
                                  setActionMsg(res.message);
                                })
                                .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Start session failed.'))
                                .finally(() => setChannelBusyId(null));
                            }}
                            className="min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap bg-emerald-500 text-slate-950 disabled:opacity-50"
                          >
                            Start Session
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setChannelBusyId(ch.chat_id);
                            void api
                              .adminUpdateChannel(ch.chat_id, { enabled: ch.enabled ? 0 : 1 })
                              .then((res) => {
                                setChannels(res.channels);
                                setActionMsg(
                                  res.channel.enabled
                                    ? `Auto Signal started for ${ch.title}.`
                                    : `Auto Signal paused for ${ch.title}.`,
                                );
                              })
                              .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Update failed.'))
                              .finally(() => setChannelBusyId(null));
                          }}
                          className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap ${
                            liveActive
                              ? 'bg-amber-500/15 border border-amber-500/30 text-amber-300'
                              : 'bg-[#0B1221] border border-slate-700 text-slate-200'
                          }`}
                        >
                          {liveActive ? 'Pause' : 'Resume'}
                        </button>

                        <button
                          type="button"
                          disabled={busy || !ch.is_admin}
                          onClick={() => {
                            setChannelBusyId(ch.chat_id);
                            void api
                              .adminSendChannelSignalNow(ch.chat_id)
                              .then((res) => {
                                setChannels(res.channels);
                                setActionMsg(res.message);
                              })
                              .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Send failed.'))
                              .finally(() => setChannelBusyId(null));
                          }}
                          className="min-h-[36px] px-3 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Send Now</span>
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setChannelBusyId(ch.chat_id);
                            void api
                              .adminVerifyChannel(ch.chat_id)
                              .then((res) => {
                                setChannels(res.channels);
                                setActionMsg(
                                  res.channel.is_admin
                                    ? `Verified: Bot is Admin in "${res.channel.title}".`
                                    : res.channel.last_error || 'Bot does not have Admin rights yet.',
                                );
                              })
                              .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Verify failed.'))
                              .finally(() => setChannelBusyId(null));
                          }}
                          className="min-h-[36px] px-3 rounded-lg bg-[#0B1221] border border-slate-700 text-slate-200 text-xs inline-flex items-center gap-1"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Verify</span>
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setChannelBusyId(ch.chat_id);
                            void api
                              .adminDeleteChannel(ch.chat_id)
                              .then((res) => {
                                setChannels(res.channels);
                                setActionMsg(`Removed channel "${ch.title}".`);
                              })
                              .catch((err) => setActionMsg(err instanceof Error ? err.message : 'Remove failed.'))
                              .finally(() => setChannelBusyId(null));
                          }}
                          className="min-h-[36px] px-2.5 rounded-lg border border-rose-500/30 text-rose-300 hover:bg-rose-500/10 text-xs"
                          aria-label="Remove channel"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-slate-800/80 text-xs">
                      <select
                        aria-label="Channel Timeframe"
                        value={ch.tf_sec}
                        onChange={(e) => {
                          void api
                            .adminUpdateChannel(ch.chat_id, { tf_sec: Number(e.target.value) })
                            .then((res) => setChannels(res.channels));
                        }}
                        className="min-h-[36px] px-2 rounded-lg bg-[#0B1221] border border-slate-800 text-slate-200"
                      >
                        <option value={60}>TF: M1</option>
                        <option value={120}>TF: M2</option>
                        <option value={300}>TF: M5</option>
                        <option value={900}>TF: M15</option>
                      </select>

                      <select
                        aria-label="Channel Market Filter"
                        value={ch.market_filter}
                        onChange={(e) => {
                          void api
                            .adminUpdateChannel(ch.chat_id, {
                              market_filter: e.target.value as 'ALL' | 'OTC' | 'REAL',
                            })
                            .then((res) => setChannels(res.channels));
                        }}
                        className="min-h-[36px] px-2 rounded-lg bg-[#0B1221] border border-slate-800 text-slate-200"
                      >
                        <option value="ALL">Markets: ALL</option>
                        <option value="OTC">Markets: OTC</option>
                        <option value="REAL">Markets: REAL</option>
                      </select>

                      <select
                        aria-label="Channel Signal Interval"
                        value={ch.interval_min}
                        onChange={(e) => {
                          void api
                            .adminUpdateChannel(ch.chat_id, { interval_min: Number(e.target.value) })
                            .then((res) => setChannels(res.channels));
                        }}
                        className="min-h-[36px] px-2 rounded-lg bg-[#0B1221] border border-slate-800 text-slate-200"
                      >
                        <option value={0}>Pace: After Result (1-by-1)</option>
                        <option value={1}>Gap: 1 min (Every Min)</option>
                        <option value={2}>Gap: 2 min</option>
                        <option value={3}>Gap: 3 min</option>
                        <option value={5}>Gap: 5 min</option>
                        <option value={10}>Gap: 10 min</option>
                        <option value={15}>Gap: 15 min</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => {
                          void api
                            .adminUpdateChannel(ch.chat_id, { allow_mtg: ch.allow_mtg ? 0 : 1 })
                            .then((res) => setChannels(res.channels));
                        }}
                        className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium ${
                          ch.allow_mtg
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : 'bg-[#0B1221] border-slate-800 text-slate-400'
                        }`}
                      >
                        MTG 1: {ch.allow_mtg ? 'ON' : 'OFF'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          void api
                            .adminUpdateChannel(ch.chat_id, { post_results: ch.post_results ? 0 : 1 })
                            .then((res) => setChannels(res.channels));
                        }}
                        className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium ${
                          ch.post_results
                            ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300'
                            : 'bg-[#0B1221] border-slate-800 text-slate-400'
                        }`}
                      >
                        Auto Result: {ch.post_results ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* PAYMENTS TAB */}
      {activeSubTab === 'PAYMENTS' && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-4 sm:p-5 space-y-3">
          <h2 className="text-base font-semibold text-slate-100">Payment & Activation Ledger</h2>
          {payments.length === 0 ? (
            <div className="text-xs text-slate-400 py-4">No payment records recorded yet.</div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {payments.map((p) => (
                <div key={p.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 font-mono text-xs tabular-nums">
                    <div className="text-slate-100 font-semibold">
                      #{p.id} · TG {p.telegram_id} {p.username ? `(@${p.username})` : ''} · {p.plan} (${p.amount_usd})
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Status: {p.status} · Provider: {p.provider} · Ref: {p.reference_code || '—'} ·{' '}
                      {new Date(p.created_at).toLocaleString()}
                    </div>
                    {p.notes && <div className="text-[11px] font-sans text-slate-500">{p.notes}</div>}
                  </div>
                  {p.status === 'PENDING_VERIFICATION' && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleActivate(p.telegram_id, p.plan, p.id)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Verify & Activate</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRejectPayment(p.id)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-rose-500/30 text-rose-300 text-xs whitespace-nowrap"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* CONFIG TAB */}
      {activeSubTab === 'CONFIG' && scannerCfg && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 text-cyan-300">
            <Settings className="w-4 h-4" />
            <h2 className="text-base font-semibold text-slate-100">Configurable Analysis-Quality Rules</h2>
          </div>

          <form onSubmit={(e) => void handleSaveConfig(e)} className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <label className="space-y-1.5">
              <span className="text-slate-400 block">Minimum Signal Score (50-98)</span>
              <input
                type="number"
                min={50}
                max={98}
                value={scannerCfg.min_score}
                onChange={(e) => setScannerCfg({ ...scannerCfg, min_score: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100 font-mono"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">Sure Shot Min Score (70-99)</span>
              <input
                type="number"
                min={70}
                max={99}
                value={scannerCfg.sure_shot_min_score}
                onChange={(e) => setScannerCfg({ ...scannerCfg, sure_shot_min_score: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100 font-mono"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">Minimum Payout % (40-99, &lt;80 allowed)</span>
              <input
                type="number"
                min={40}
                max={99}
                value={scannerCfg.min_payout}
                onChange={(e) => setScannerCfg({ ...scannerCfg, min_payout: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100 font-mono"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">Min Candle Count (20-300)</span>
              <input
                type="number"
                min={20}
                max={300}
                value={scannerCfg.min_candles}
                onChange={(e) => setScannerCfg({ ...scannerCfg, min_candles: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100 font-mono"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">MTG 1 Category Verification</span>
              <select
                value={scannerCfg.allow_mtg1}
                onChange={(e) => setScannerCfg({ ...scannerCfg, allow_mtg1: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100"
              >
                <option value={1}>Enabled (1-Step Recovery Tracking)</option>
                <option value={0}>Disabled (Direct Candle Only)</option>
              </select>
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">OTC Strict Algorithm Filter</span>
              <select
                value={scannerCfg.otc_strict_mode ?? 1}
                onChange={(e) => setScannerCfg({ ...scannerCfg, otc_strict_mode: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100"
              >
                <option value={1}>ON — Strict 60-Strategy &amp; Anti-Chop OTC Guard</option>
                <option value={0}>OFF — Standard Fallback Allowed</option>
              </select>
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">Post-Loss Pair Cooldown (0-60 min)</span>
              <input
                type="number"
                min={0}
                max={60}
                value={scannerCfg.loss_cooldown_min ?? 12}
                onChange={(e) => setScannerCfg({ ...scannerCfg, loss_cooldown_min: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100 font-mono"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-400 block">Payment Gateway Mode</span>
              <select
                value={scannerCfg.payment_gateway_mode}
                onChange={(e) => setScannerCfg({ ...scannerCfg, payment_gateway_mode: e.target.value })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100"
              >
                <option value="MANUAL_ADMIN">MANUAL_ADMIN (Verified by Admin)</option>
                <option value="CONFIGURABLE_GATEWAY">CONFIGURABLE_GATEWAY (Future Hook)</option>
              </select>
            </label>
            <div className="sm:col-span-3 flex justify-end pt-2">
              <button
                type="submit"
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs"
              >
                Save Quality Rules
              </button>
            </div>
          </form>
        </section>
      )}
      {/* EMOJIS TAB */}
      {activeSubTab === 'EMOJIS' && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Telegram Premium Custom Emojis</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Set Bot Owner TG ID, then send Premium Emojis or a <code className="text-slate-200">t.me/addemoji/PackName</code> link in Telegram or paste below.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={emojiBusy === 'TEST'}
                onClick={() => {
                  setEmojiBusy('TEST');
                  setEmojiNotice(null);
                  void api
                    .adminTestCustomEmoji()
                    .then((res) => {
                      setLastEmojiError(res.lastEmojiError ?? null);
                      if (res.ok && !res.error) {
                        setEmojiNotice({ kind: 'ok', text: res.message || 'Live Telegram test succeeded!' });
                      } else {
                        setEmojiNotice({ kind: 'err', text: res.error || res.message || 'Telegram rejected custom emoji.' });
                      }
                    })
                    .catch((err) =>
                      setEmojiNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Test failed.' }),
                    )
                    .finally(() => setEmojiBusy(null));
                }}
                className="min-h-[40px] px-3.5 rounded-lg bg-blue-600/20 border border-blue-500/40 text-blue-300 hover:bg-blue-600/30 text-xs font-medium whitespace-nowrap disabled:opacity-50"
              >
                {emojiBusy === 'TEST' ? 'Testing...' : 'Test in Telegram'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void api.adminResetCustomEmojis().then((res) => {
                    setCustomEmojis(res.emojis);
                    setLastEmojiError(null);
                    const cleared: Record<string, string> = {};
                    for (const s of emojiSlots) cleared[s.slot] = '';
                    setEmojiDrafts(cleared);
                    setEmojiNotice({ kind: 'ok', text: 'Reset all custom emoji slots to default Unicode emojis.' });
                  });
                }}
                className="min-h-[40px] px-3.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs font-medium whitespace-nowrap"
              >
                Reset All Defaults
              </button>
            </div>
          </div>

          {emojiNotice && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                emojiNotice.kind === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              }`}
            >
              {emojiNotice.text}
            </div>
          )}

          {lastEmojiError && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              <div className="font-semibold mb-0.5">Telegram Custom Emoji Warning</div>
              <div>{lastEmojiError}</div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={emojiOwnerId}
                onChange={(e) => setEmojiOwnerId(e.target.value)}
                placeholder="Bot Owner Telegram ID (e.g. 6123456789)"
                className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 font-mono"
              />
              <button
                type="button"
                onClick={() => {
                  setEmojiNotice(null);
                  void api
                    .adminSetEmojiOwner(emojiOwnerId)
                    .then((res) =>
                      setEmojiNotice({
                        kind: 'ok',
                        text: `Emoji Owner set to TG ID ${res.ownerTelegramId}. Send /emoji or Premium Emojis in Telegram chat!`,
                      }),
                    )
                    .catch((err) =>
                      setEmojiNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to save owner ID.' }),
                    );
                }}
                className="min-h-[44px] px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs whitespace-nowrap"
              >
                Save Owner TG ID
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={emojiPackUrl}
                onChange={(e) => setEmojiPackUrl(e.target.value)}
                placeholder="t.me/addemoji/PackName or PackName"
                className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 font-mono"
              />
              <button
                type="button"
                disabled={emojiBusy === 'PACK'}
                onClick={() => {
                  setEmojiBusy('PACK');
                  setEmojiNotice(null);
                  void api
                    .adminImportCustomEmojiPack(emojiPackUrl)
                    .then((res) => {
                      setCustomEmojis(res.emojis);
                      setLastEmojiError(res.lastEmojiError ?? null);
                      const drafts: Record<string, string> = {};
                      for (const s of emojiSlots) {
                        drafts[s.slot] = res.emojis[s.slot]?.emoji_id || '';
                      }
                      setEmojiDrafts(drafts);
                      setEmojiNotice({
                        kind: 'ok',
                        text: `Imported ${res.imported} custom emojis from "${res.packName}"!`,
                      });
                    })
                    .catch((err) =>
                      setEmojiNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Pack import failed.' }),
                    )
                    .finally(() => setEmojiBusy(null));
                }}
                className="min-h-[44px] px-4 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white font-semibold text-xs whitespace-nowrap disabled:opacity-50"
              >
                {emojiBusy === 'PACK' ? 'Importing...' : 'Import Pack'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {emojiSlots.map((slotMeta) => {
              const val = emojiDrafts[slotMeta.slot] ?? '';
              const saved = customEmojis[slotMeta.slot];
              const active = Boolean(saved);
              const isSaving = emojiBusy === slotMeta.slot;
              return (
                <div
                  key={slotMeta.slot}
                  className="p-3 rounded-xl bg-[#05080F] border border-slate-800/80 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-slate-200">{slotMeta.label}</div>
                    <div
                      className={`text-[10px] font-mono px-2 py-0.5 rounded-md border ${
                        active
                          ? 'text-emerald-300 border-emerald-500/35 bg-emerald-500/10'
                          : 'text-slate-400 border-slate-700 bg-slate-900'
                      }`}
                    >
                      {slotMeta.slot} · {active ? 'PREMIUM' : 'DEFAULT'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={val}
                      onChange={(e) => setEmojiDrafts({ ...emojiDrafts, [slotMeta.slot]: e.target.value })}
                      placeholder="17–19 digit custom_emoji_id"
                      className="flex-1 min-w-0 min-h-[40px] px-3 rounded-lg bg-[#0B1221] border border-slate-800 text-xs font-mono text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => {
                        setEmojiBusy(slotMeta.slot);
                        setEmojiNotice(null);
                        void api
                          .adminUpdateCustomEmoji(slotMeta.slot, val, slotMeta.defaultFallback)
                          .then((res) => {
                            setCustomEmojis(res.emojis);
                            setLastEmojiError(res.lastEmojiError ?? null);
                            if (res.cleanId) {
                              setEmojiDrafts((prev) => ({ ...prev, [slotMeta.slot]: res.cleanId! }));
                            }
                            setEmojiNotice({
                              kind: 'ok',
                              text: res.cleanId
                                ? `Verified & saved "${slotMeta.slot}" (${res.verifiedEmoji || slotMeta.defaultFallback}${res.setName ? ` · ${res.setName}` : ''}).`
                                : `Cleared custom emoji for "${slotMeta.slot}".`,
                            });
                          })
                          .catch((err) =>
                            setEmojiNotice({
                              kind: 'err',
                              text: err instanceof Error ? err.message : 'Invalid custom_emoji_id.',
                            }),
                          )
                          .finally(() => setEmojiBusy(null));
                      }}
                      className="min-h-[40px] px-3.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                    >
                      {isSaving ? 'Checking...' : 'Save'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
