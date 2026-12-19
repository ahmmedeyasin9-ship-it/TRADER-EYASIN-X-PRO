import { useCallback, useEffect, useState } from 'react';
import { Lock, MessageSquare, Radio, RefreshCw, RotateCcw, Search, Send, Settings, ShieldAlert, Sparkles, Trash2, UserCheck } from 'lucide-react';
import { api, ApiError, getAdminToken, setAdminToken } from '../api';
import type { TranslationDict } from '../i18n';
import { formatBdDateTime, formatBdTime12 } from '../time';
import type {
  AdminUserItem,
  BotEmojiSlotMeta,
  BotMessageCategory,
  BotMessageTemplateItem,
  GeminiDiagnosticSnapshot,
  MembershipPlan,
  PaymentRecord,
  ScannerConfigFull,
  SignalChannelItem,
} from '../types';

interface Props {
  t: TranslationDict;
  onMembershipChanged: () => void;
}

export function AdminView({ t, onMembershipChanged }: Props) {
  const [adminReady, setAdminReady] = useState<boolean>(Boolean(getAdminToken()));
  const [claimStatus, setClaimStatus] = useState<{ envConfigured: boolean; claimed: boolean } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<'USERS' | 'CHANNELS' | 'PAYMENTS' | 'CONFIG' | 'EMOJIS' | 'MESSAGES'>('USERS');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [channels, setChannels] = useState<SignalChannelItem[]>([]);
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [channelInput, setChannelInput] = useState('');
  const [channelBusyId, setChannelBusyId] = useState<string | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [scannerCfg, setScannerCfg] = useState<ScannerConfigFull | null>(null);
  const [geminiDiag, setGeminiDiag] = useState<GeminiDiagnosticSnapshot | null>(null);
  const [geminiTesting, setGeminiTesting] = useState(false);
  const [geminiTestMsg, setGeminiTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Emojis A-Z state
  const [emojiOwnerId, setEmojiOwnerId] = useState('');
  const [emojiSlots, setEmojiSlots] = useState<BotEmojiSlotMeta[]>([]);
  const [customEmojis, setCustomEmojis] = useState<Record<string, { slot: string; emoji_id: string; fallback: string }>>({});
  const [emojiDrafts, setEmojiDrafts] = useState<Record<string, { emojiId: string; fallback: string }>>({});
  const [emojiForceSlot, setEmojiForceSlot] = useState<string | null>(null);
  const [emojiSearch, setEmojiSearch] = useState('');
  const [emojiPackUrl, setEmojiPackUrl] = useState('');
  const [emojiNotice, setEmojiNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [channelButtonCustomIcons, setChannelButtonCustomIcons] = useState(false);
  const [lastEmojiError, setLastEmojiError] = useState<string | null>(null);
  const [emojiBusy, setEmojiBusy] = useState<string | null>(null);

  // Bot Messages A-Z state
  const [messageTemplates, setMessageTemplates] = useState<BotMessageTemplateItem[]>([]);
  const [messageDrafts, setMessageDrafts] = useState<Record<string, { text_en: string; text_bn: string }>>({});
  const [messageCategory, setMessageCategory] = useState<'ALL' | BotMessageCategory>('ALL');
  const [messageSearch, setMessageSearch] = useState('');
  const [messageBusyKey, setMessageBusyKey] = useState<string | null>(null);
  const [messageNotice, setMessageNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [activeMsgField, setActiveMsgField] = useState<Record<string, 'text_en' | 'text_bn'>>({});
  const [msgEmojiInserter, setMsgEmojiInserter] = useState<Record<string, { id: string; fb: string }>>({});

  const convertToMathBold = (input: string): string => {
    const protectedPattern =
      /(<tg-emoji\b[^>]*>[\s\S]*?<\/tg-emoji>|<code\b[^>]*>[\s\S]*?<\/code>|<[^>]+>|&(?:[a-z]+|#\d+|#x[0-9a-f]+);|\{[^}]+\}|https?:\/\/\S+|@[A-Za-z0-9_]+|\/[A-Za-z0-9_]+)/gi;
    return input
      .split(protectedPattern)
      .map((segment, idx) => {
        if (idx % 2 === 1) return segment;
        let out = '';
        for (const ch of segment) {
          const code = ch.charCodeAt(0);
          if (code >= 65 && code <= 90) {
            out += String.fromCodePoint(0x1d400 + (code - 65));
          } else if (code >= 97 && code <= 122) {
            out += String.fromCodePoint(0x1d41a + (code - 97));
          } else if (code >= 48 && code <= 57) {
            out += String.fromCodePoint(0x1d7ce + (code - 48));
          } else {
            out += ch;
          }
        }
        return out;
      })
      .join('');
  };

  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    void api.getAdminStatus().then((res) => {
      setClaimStatus({ envConfigured: res.envConfigured, claimed: res.claimed });
    });
  }, []);

  const syncEmojiDrafts = useCallback(
    (slots: BotEmojiSlotMeta[], map: Record<string, { slot: string; emoji_id: string; fallback: string }>) => {
      const drafts: Record<string, { emojiId: string; fallback: string }> = {};
      for (const s of slots) {
        drafts[s.slot] = {
          emojiId: map[s.slot]?.emoji_id || '',
          fallback: map[s.slot]?.fallback || s.defaultFallback,
        };
      }
      setEmojiDrafts(drafts);
    },
    [],
  );

  const syncMessageDrafts = useCallback((items: BotMessageTemplateItem[]) => {
    const drafts: Record<string, { text_en: string; text_bn: string }> = {};
    for (const item of items) {
      drafts[item.key] = { text_en: item.text_en, text_bn: item.text_bn };
    }
    setMessageDrafts(drafts);
  }, []);

  const loadAdminData = useCallback(async () => {
    if (!getAdminToken()) return;
    setLoading(true);
    try {
      const [uRes, chRes, pRes, cRes, eRes, mRes] = await Promise.all([
        api.adminSearchUsers(searchQuery, statusFilter),
        api.adminGetChannels(),
        api.adminGetPayments(),
        api.adminGetConfig(),
        api.adminGetCustomEmojis(),
        api.adminGetBotMessages(),
      ]);
      setUsers(uRes.users);
      setChannels(chRes.channels);
      setBotUsername(chRes.botUsername);
      setPayments(pRes.payments);
      setScannerCfg(cRes.config);
      if (cRes.gemini) setGeminiDiag(cRes.gemini);
      setEmojiOwnerId(eRes.ownerTelegramId);
      setChannelButtonCustomIcons(Boolean(eRes.channelButtonCustomIcons));
      setLastEmojiError(eRes.lastEmojiError ?? null);
      setEmojiSlots(eRes.slots);
      setCustomEmojis(eRes.emojis);
      syncEmojiDrafts(eRes.slots, eRes.emojis);
      setMessageTemplates(mRes.templates);
      syncMessageDrafts(mRes.templates);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to load admin records.');
    } finally {
      setLoading(false);
    }
  }, [searchQuery, statusFilter, syncEmojiDrafts, syncMessageDrafts]);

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
        gemini_enabled: scannerCfg.gemini_enabled ?? 1,
        payment_gateway_mode: scannerCfg.payment_gateway_mode,
      });
      setScannerCfg(res.config);
      if (res.gemini) setGeminiDiag(res.gemini);
      setActionMsg('Analysis quality & payment settings updated.');
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to save config.');
    }
  };

  const handleApplyHighAccuracyPreset = async () => {
    setActionMsg(null);
    try {
      const res = await api.adminUpdateConfig({
        min_score: 78,
        sure_shot_min_score: 86,
        min_payout: 78,
        allow_mtg1: 1,
        otc_strict_mode: 1,
        loss_cooldown_min: 15,
      });
      setScannerCfg(res.config);
      if (res.gemini) setGeminiDiag(res.gemini);
      setActionMsg('High-Accuracy Preset applied (Min Score 78 · Sure Shot 86 · Payout 78% · OTC Strict ON · Cooldown 15m).');
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to apply High-Accuracy preset.');
    }
  };

  const handleTestGemini = async () => {
    setGeminiTesting(true);
    setGeminiTestMsg(null);
    try {
      const res = await api.adminTestGemini();
      if (res.gemini) setGeminiDiag(res.gemini);
      setGeminiTestMsg({
        ok: res.ok,
        text: res.ok
          ? `${res.message}${res.replyPreview ? ` (${res.replyPreview})` : ''}`
          : res.message,
      });
    } catch (err) {
      setGeminiTestMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'Gemini connection check failed.',
      });
    } finally {
      setGeminiTesting(false);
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
                { id: 'EMOJIS', label: `Emojis A-Z (${Object.keys(customEmojis).length}/${emojiSlots.length || 32})` },
                { id: 'MESSAGES', label: `Messages A-Z (${messageTemplates.filter((m) => m.isCustomized).length}/${messageTemplates.length || 33})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSubTab(tab.id)}
                className={`min-h-[38px] px-3 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                  activeSubTab === tab.id ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {tab.label}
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
                      {u.membership_expires_at ? formatBdDateTime(u.membership_expires_at) : '—'}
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
                          {ch.last_signal_at ? `${formatBdTime12(ch.last_signal_at)} BD` : 'Never'}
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
                      {formatBdDateTime(p.created_at)}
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
                <option value={1}>ON — Strict 75-Strategy &amp; Anti-Chop OTC Guard</option>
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
              <span className="text-slate-400 block">Master Gemini AI Engine</span>
              <select
                value={scannerCfg.gemini_enabled ?? 1}
                onChange={(e) => setScannerCfg({ ...scannerCfg, gemini_enabled: Number(e.target.value) })}
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-slate-100"
              >
                <option value={1}>ON — Allow Gemini Co-Pilot (Users &amp; Channels)</option>
                <option value={0}>OFF — Force Local 75-Strategy Engine Only</option>
              </select>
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
            <div className="sm:col-span-3 flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => void handleApplyHighAccuracyPreset()}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 hover:bg-emerald-500/25 text-emerald-300 font-semibold text-xs"
              >
                Apply High-Accuracy Preset (78 / 86 / 78% / 15m)
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs"
              >
                Save Quality Rules
              </button>
            </div>
          </form>

          <div className="pt-4 border-t border-slate-800/80 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-blue-300">
                  <Sparkles className="w-4 h-4" />
                  <h3 className="text-sm font-semibold text-slate-100">Gemini Vision AI Engine</h3>
                </div>
                <p className="text-[11px] text-slate-400">
                  Primary: <span className="font-mono text-slate-300">{geminiDiag?.primaryModel || 'gemini-3.5-flash-lite'}</span>{' '}
                  · Fallback: <span className="font-mono text-slate-300">{geminiDiag?.fallbackModel || 'gemini-4-hydrogen'}</span>
                </p>
              </div>
              <button
                type="button"
                disabled={geminiTesting}
                onClick={() => void handleTestGemini()}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold text-xs flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${geminiTesting ? 'animate-spin' : ''}`} />
                <span>{geminiTesting ? 'Testing Gemini...' : 'Test Gemini Connection'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-[11px]">
              <div className="rounded-xl bg-[#05080F] border border-slate-800 p-3">
                <div className="text-slate-500">Environment Key</div>
                <div className={`font-mono font-semibold mt-0.5 ${geminiDiag?.configured ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {geminiDiag?.keyStatus || 'UNKNOWN'}
                </div>
              </div>
              <div className="rounded-xl bg-[#05080F] border border-slate-800 p-3">
                <div className="text-slate-500">Failover Key Pool</div>
                <div className="font-mono font-semibold text-cyan-300 mt-0.5">
                  {geminiDiag?.activePoolCount ?? 0}/{geminiDiag?.poolSize ?? 0} Ready
                </div>
              </div>
              <div className="rounded-xl bg-[#05080F] border border-slate-800 p-3">
                <div className="text-slate-500">Last Live Result</div>
                <div
                  className={`font-mono font-semibold mt-0.5 ${
                    geminiDiag?.lastCheckOk === true
                      ? 'text-emerald-400'
                      : geminiDiag?.lastCheckOk === false
                        ? 'text-rose-400'
                        : 'text-slate-400'
                  }`}
                >
                  {geminiDiag?.lastCheckOk === true
                    ? `ACTIVE (${geminiDiag.lastModelUsed || 'ok'})`
                    : geminiDiag?.lastCheckOk === false
                      ? geminiDiag.lastErrorCode || 'ERROR'
                      : 'Not tested yet'}
                </div>
              </div>
              <div className="rounded-xl bg-[#05080F] border border-slate-800 p-3">
                <div className="text-slate-500">Where Keys Are Managed</div>
                <div className="text-slate-300 mt-0.5">Secrets / Render Env (GEMINI_API_KEYS)</div>
              </div>
            </div>

            {(geminiTestMsg || geminiDiag?.lastErrorMessage) && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  geminiTestMsg?.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                }`}
              >
                {geminiTestMsg ? geminiTestMsg.text : geminiDiag?.lastErrorMessage}
              </div>
            )}
          </div>
        </section>
      )}
      {/* EMOJIS A-Z STUDIO TAB */}
      {activeSubTab === 'EMOJIS' && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Manual &amp; Telegram Premium Emojis (A–Z)</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Edit any normal emoji manually or attach a Telegram Premium <code className="text-slate-200">custom_emoji_id</code> across all {emojiSlots.length} bot &amp; button slots.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={emojiBusy === 'AUTOFILL'}
                onClick={() => {
                  setEmojiBusy('AUTOFILL');
                  setEmojiNotice(null);
                  void api
                    .adminAutoFillCustomEmojis(false)
                    .then((res) => {
                      setCustomEmojis(res.emojis);
                      setLastEmojiError(res.lastEmojiError ?? null);
                      setEmojiForceSlot(null);
                      syncEmojiDrafts(emojiSlots, res.emojis);
                      setEmojiNotice({
                        kind: 'ok',
                        text: `Auto-filled ${res.filledCount}/${res.totalSlots} slots from Telegram packs: ${res.packsUsed.join(', ') || 'curated packs'}!`,
                      });
                    })
                    .catch((err) =>
                      setEmojiNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Auto-fill failed.' }),
                    )
                    .finally(() => setEmojiBusy(null));
                }}
                className="min-h-[40px] px-3.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 text-xs font-medium whitespace-nowrap disabled:opacity-50"
              >
                {emojiBusy === 'AUTOFILL' ? 'Finding Best Emojis...' : 'Auto-Find Luxury 3D Emojis'}
              </button>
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
                    setEmojiForceSlot(null);
                    syncEmojiDrafts(emojiSlots, res.emojis);
                    setEmojiNotice({ kind: 'ok', text: 'Reset all A–Z emoji slots to defaults.' });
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
              <div className="font-semibold mb-0.5">Telegram Custom Emoji Note</div>
              <div>{lastEmojiError}</div>
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-[#05080F] px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            <div>
              <div className="font-semibold text-slate-200">Channel Button Custom Emoji Icons (Fragment Collectible Bot Only)</div>
              <div className="text-slate-400 mt-0.5">
                Keep OFF so channel buttons show visible emojis (💎 / 🔮). Turn ON only if your bot owns a Fragment.com collectible username (otherwise Telegram hides channel button icons).
              </div>
            </div>
            <button
              type="button"
              disabled={emojiBusy === 'CH_ICONS'}
              onClick={() => {
                const next = !channelButtonCustomIcons;
                setEmojiBusy('CH_ICONS');
                void api
                  .adminSetChannelButtonCustomIcons(next)
                  .then((res) => {
                    setChannelButtonCustomIcons(res.channelButtonCustomIcons);
                    setEmojiNotice({
                      kind: 'ok',
                      text: res.channelButtonCustomIcons
                        ? 'Enabled Fragment custom emoji IDs on channel buttons.'
                        : 'Channel buttons set to visible fallback emojis (recommended unless bot has Fragment username).',
                    });
                  })
                  .finally(() => setEmojiBusy(null));
              }}
              className={`min-h-[36px] px-3 rounded-lg border text-xs font-semibold whitespace-nowrap ${
                channelButtonCustomIcons
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-800/70 text-slate-300'
              }`}
            >
              {channelButtonCustomIcons ? 'ON (Fragment Bot)' : 'OFF (Show Visible Emojis)'}
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={emojiOwnerId}
                onChange={(e) => setEmojiOwnerId(e.target.value)}
                placeholder="Bot Owner TG ID (e.g. 6123456789)"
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
                Save Owner ID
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
                      syncEmojiDrafts(emojiSlots, res.emojis);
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

            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={emojiSearch}
                onChange={(e) => setEmojiSearch(e.target.value)}
                placeholder="Search emoji slot (e.g. win, brand, news)..."
                className="w-full min-h-[44px] pl-9 pr-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {emojiSlots
              .filter((s) => {
                const q = emojiSearch.trim().toLowerCase();
                if (!q) return true;
                return (
                  s.slot.toLowerCase().includes(q) ||
                  s.label.toLowerCase().includes(q) ||
                  (s.usedIn || '').toLowerCase().includes(q)
                );
              })
              .map((slotMeta) => {
                const draft = emojiDrafts[slotMeta.slot] ?? { emojiId: '', fallback: slotMeta.defaultFallback };
                const saved = customEmojis[slotMeta.slot];
                const hasPremiumId = Boolean(saved && /^\d{10,25}$/.test(saved.emoji_id));
                const hasCustomFallback = Boolean(saved && saved.fallback !== slotMeta.defaultFallback);
                const isSaving = emojiBusy === slotMeta.slot;
                const needsForceConfirm = emojiForceSlot === slotMeta.slot;

                const saveSlot = (forceManual: boolean, clearAll = false) => {
                  setEmojiBusy(slotMeta.slot);
                  setEmojiNotice(null);
                  setEmojiForceSlot(null);
                  void api
                    .adminUpdateCustomEmoji(
                      slotMeta.slot,
                      clearAll ? '' : draft.emojiId,
                      clearAll ? slotMeta.defaultFallback : draft.fallback,
                      { force_manual: forceManual, clear: clearAll },
                    )
                    .then((res) => {
                      setCustomEmojis(res.emojis);
                      setLastEmojiError(res.lastEmojiError ?? null);
                      syncEmojiDrafts(emojiSlots, res.emojis);
                      if (res.cleared) {
                        setEmojiNotice({ kind: 'ok', text: `Reset "${slotMeta.slot}" back to default (${slotMeta.defaultFallback}).` });
                      } else if (res.manualFallbackSaved) {
                        setEmojiNotice({
                          kind: 'ok',
                          text: `Saved manual emoji "${draft.fallback}" for "${slotMeta.slot}"!`,
                        });
                      } else {
                        setEmojiNotice({
                          kind: 'ok',
                          text: res.verified
                            ? `Verified & saved Premium Emoji for "${slotMeta.slot}" (${res.verifiedEmoji || draft.fallback}${res.setName ? ` · ${res.setName}` : ''}).`
                            : `Manually saved Premium Emoji ID ${res.cleanId} (${res.verifiedEmoji || draft.fallback}) for "${slotMeta.slot}".`,
                        });
                      }
                    })
                    .catch((err) => {
                      if (err instanceof ApiError && err.canForceSave) {
                        setEmojiForceSlot(slotMeta.slot);
                      }
                      setEmojiNotice({
                        kind: 'err',
                        text: err instanceof Error ? err.message : 'Unable to save emoji.',
                      });
                    })
                    .finally(() => setEmojiBusy(null));
                };

                return (
                  <div
                    key={slotMeta.slot}
                    className="p-3.5 rounded-xl bg-[#05080F] border border-slate-800/80 flex flex-col gap-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium text-slate-100">
                          <span className="mr-1.5">{draft.fallback || slotMeta.defaultFallback}</span>
                          {slotMeta.label}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          <span className="font-mono text-slate-400">{`{e:${slotMeta.slot}}`}</span>
                          {slotMeta.usedIn ? ` · ${slotMeta.usedIn}` : ''}
                        </div>
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 whitespace-nowrap shrink-0">
                        {hasPremiumId ? (
                          <span className="text-emerald-300">Premium ID</span>
                        ) : hasCustomFallback ? (
                          <span className="text-cyan-300">Manual Emoji</span>
                        ) : (
                          <span>Default</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[10px] text-slate-400">Manual Emoji</span>
                        <input
                          type="text"
                          aria-label={`${slotMeta.label} manual emoji`}
                          value={draft.fallback}
                          onChange={(e) =>
                            setEmojiDrafts({
                              ...emojiDrafts,
                              [slotMeta.slot]: { ...draft, fallback: e.target.value },
                            })
                          }
                          placeholder={slotMeta.defaultFallback}
                          className="w-16 min-h-[40px] px-2 text-center rounded-lg bg-[#0B1221] border border-slate-800 text-base text-slate-100"
                        />
                      </label>

                      <label className="flex-1 min-w-[160px] flex flex-col gap-1">
                        <span className="text-[10px] text-slate-400">Telegram Premium custom_emoji_id (optional)</span>
                        <input
                          type="text"
                          aria-label={`${slotMeta.label} premium emoji ID`}
                          value={draft.emojiId}
                          onChange={(e) =>
                            setEmojiDrafts({
                              ...emojiDrafts,
                              [slotMeta.slot]: { ...draft, emojiId: e.target.value },
                            })
                          }
                          placeholder="17–19 digit ID or <tg-emoji> tag"
                          className="w-full min-h-[40px] px-3 rounded-lg bg-[#0B1221] border border-slate-800 text-xs font-mono text-slate-100"
                        />
                      </label>

                      <div className="flex items-end gap-1.5 self-end">
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => saveSlot(false, false)}
                          className="min-h-[40px] px-3.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/25 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                        >
                          {isSaving ? 'Saving...' : 'Save'}
                        </button>
                        {saved && (
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => saveSlot(false, true)}
                            title="Reset slot to default"
                            className="min-h-[40px] px-2.5 rounded-lg border border-slate-700 text-slate-400 hover:text-slate-100 text-xs whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {slotMeta.matchFallbacks && slotMeta.matchFallbacks.length > 0 && (
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                        <span>Quick pick:</span>
                        {slotMeta.matchFallbacks.map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() =>
                              setEmojiDrafts({
                                ...emojiDrafts,
                                [slotMeta.slot]: { ...draft, fallback: em },
                              })
                            }
                            className={`px-2 py-1 rounded-md border text-xs transition-colors ${
                              draft.fallback === em
                                ? 'border-cyan-500/50 bg-cyan-500/15 text-slate-100'
                                : 'border-slate-800 bg-[#0B1221] hover:border-slate-700'
                            }`}
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    )}

                    {needsForceConfirm && (
                      <div className="flex items-center justify-between gap-2 pt-1 text-xs text-amber-200">
                        <span>Telegram lookup rejected this ID. Force save manually anyway?</span>
                        <button
                          type="button"
                          onClick={() => saveSlot(true, false)}
                          className="min-h-[34px] px-3 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0"
                        >
                          Force Save Manual ID
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </section>
      )}

      {/* BOT MESSAGES A-Z EDITOR TAB */}
      {activeSubTab === 'MESSAGES' && (
        <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-cyan-400" />
                <h2 className="text-base font-semibold text-slate-100">Bot Messages &amp; Text Studio (A–Z)</h2>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Customize every welcome text, button label, signal card, WIN/LOSS banner, news/AI message, and Developer/OWNER signature. Paste any Telegram Premium <code className="text-slate-200">custom_emoji_id</code>, <code className="text-slate-200">{`{emoji:ID|🔥}`}</code>, or <code className="text-slate-200">&lt;tg-emoji&gt;</code> tag directly into any message or button and it runs live.
              </p>
            </div>
            <button
              type="button"
              disabled={messageBusyKey === 'RESET_ALL'}
              onClick={() => {
                setMessageBusyKey('RESET_ALL');
                setMessageNotice(null);
                void api
                  .adminResetBotMessages()
                  .then((res) => {
                    setMessageTemplates(res.templates);
                    syncMessageDrafts(res.templates);
                    setMessageNotice({ kind: 'ok', text: 'All A–Z bot message templates restored to factory defaults.' });
                  })
                  .catch((err) =>
                    setMessageNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Reset failed.' }),
                  )
                  .finally(() => setMessageBusyKey(null));
              }}
              className="min-h-[40px] px-3.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 text-xs font-medium whitespace-nowrap self-start shrink-0 disabled:opacity-50"
            >
              {messageBusyKey === 'RESET_ALL' ? 'Resetting...' : 'Reset All Messages'}
            </button>
          </div>

          {messageNotice && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                messageNotice.kind === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              }`}
            >
              {messageNotice.text}
            </div>
          )}

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#05080F] border border-slate-800">
              {(
                [
                  { id: 'ALL', label: 'All (A–Z)' },
                  { id: 'BRAND', label: 'Brand & Menu' },
                  { id: 'BUTTONS', label: 'Buttons' },
                  { id: 'SIGNALS', label: 'Signals & Channels' },
                  { id: 'RESULTS', label: 'Win / Loss' },
                  { id: 'TOOLS', label: 'News & AI' },
                  { id: 'PLANS', label: 'Plans & Quota' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setMessageCategory(cat.id)}
                  className={`min-h-[36px] px-3 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                    messageCategory === cat.id
                      ? 'bg-cyan-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="relative w-full lg:w-80">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={messageSearch}
                onChange={(e) => setMessageSearch(e.target.value)}
                placeholder="Search any bot message or button..."
                className="w-full min-h-[42px] pl-9 pr-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100"
              />
            </div>
          </div>

          <div className="space-y-4">
            {messageTemplates
              .filter((tpl) => {
                if (messageCategory !== 'ALL' && tpl.category !== messageCategory) return false;
                const q = messageSearch.trim().toLowerCase();
                if (!q) return true;
                return (
                  tpl.label.toLowerCase().includes(q) ||
                  tpl.key.toLowerCase().includes(q) ||
                  tpl.description.toLowerCase().includes(q) ||
                  tpl.text_en.toLowerCase().includes(q) ||
                  tpl.text_bn.toLowerCase().includes(q)
                );
              })
              .map((tpl) => {
                const draft = messageDrafts[tpl.key] ?? { text_en: tpl.text_en, text_bn: tpl.text_bn };
                const isDirty = draft.text_en !== tpl.text_en || draft.text_bn !== tpl.text_bn;
                const isBusy = messageBusyKey === tpl.key || messageBusyKey === `TEST:${tpl.key}`;
                const targetField = activeMsgField[tpl.key] || 'text_en';

                const insertToken = (token: string) => {
                  const current = draft[targetField] || '';
                  setMessageDrafts((prev) => ({
                    ...prev,
                    [tpl.key]: {
                      ...draft,
                      [targetField]: current ? `${current} ${token}` : token,
                    },
                  }));
                };

                const rowsCount = tpl.category === 'BUTTONS' ? 2 : Math.min(8, Math.max(3, tpl.defaultEn.split('\n').length + 1));

                return (
                  <div
                    key={tpl.key}
                    className="p-4 rounded-xl bg-[#05080F] border border-slate-800/80 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-100">{tpl.label}</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          <span className="font-mono text-slate-500">{tpl.key}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{tpl.category}</span>
                          {tpl.isCustomized && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="text-emerald-400 font-medium">Edited</span>
                            </>
                          )}
                          {isDirty && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="text-amber-300 font-medium">Unsaved changes</span>
                            </>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-1">{tpl.description}</p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            const updatedText = convertToMathBold(draft[targetField] || '');
                            setMessageDrafts((prev) => ({
                              ...prev,
                              [tpl.key]: {
                                ...draft,
                                [targetField]: updatedText,
                              },
                            }));
                          }}
                          title="Convert plain letters/numbers in active box to Mathematical Bold (preserves tags, placeholders, @handles)"
                          className="min-h-[38px] px-3 rounded-lg bg-indigo-500/15 border border-indigo-500/35 text-indigo-200 hover:bg-indigo-500/25 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                        >
                          𝐁𝐨𝐥𝐝 ({targetField === 'text_bn' ? 'BN' : 'EN'})
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setMessageBusyKey(`TEST:${tpl.key}`);
                            setMessageNotice(null);
                            void api
                              .adminTestBotMessage(tpl.key, targetField === 'text_bn' ? 'bn' : 'en')
                              .then((res) => {
                                if (res.ok) {
                                  setMessageNotice({ kind: 'ok', text: res.message || `Sent preview for "${tpl.label}"!` });
                                } else {
                                  setMessageNotice({ kind: 'err', text: res.error || 'Preview send failed.' });
                                }
                              })
                              .catch((err) =>
                                setMessageNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Preview failed.' }),
                              )
                              .finally(() => setMessageBusyKey(null));
                          }}
                          className="min-h-[38px] px-3 rounded-lg bg-blue-600/15 border border-blue-500/35 text-blue-300 hover:bg-blue-600/25 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Test TG ({targetField === 'text_bn' ? 'BN' : 'EN'})</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setMessageBusyKey(tpl.key);
                            setMessageNotice(null);
                            void api
                              .adminUpdateBotMessage(tpl.key, draft.text_en, draft.text_bn)
                              .then((res) => {
                                setMessageTemplates(res.templates);
                                syncMessageDrafts(res.templates);
                                setMessageNotice({ kind: 'ok', text: `Saved "${tpl.label}" across Telegram Bot!` });
                              })
                              .catch((err) =>
                                setMessageNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Save failed.' }),
                              )
                              .finally(() => setMessageBusyKey(null));
                          }}
                          className="min-h-[38px] px-4 rounded-lg bg-emerald-500 text-slate-950 hover:bg-emerald-400 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                        >
                          {messageBusyKey === tpl.key ? 'Saving...' : 'Save Message'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setMessageBusyKey(tpl.key);
                            setMessageNotice(null);
                            void api
                              .adminResetBotMessages(tpl.key)
                              .then((res) => {
                                setMessageTemplates(res.templates);
                                syncMessageDrafts(res.templates);
                                setMessageNotice({ kind: 'ok', text: `Restored "${tpl.label}" to default.` });
                              })
                              .catch((err) =>
                                setMessageNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Reset failed.' }),
                              )
                              .finally(() => setMessageBusyKey(null));
                          }}
                          title="Restore default text"
                          className="min-h-[38px] px-2.5 rounded-lg border border-slate-700 text-slate-300 hover:text-white text-xs whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {tpl.placeholders.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-500">Insert into {targetField === 'text_bn' ? 'BN' : 'EN'}:</span>
                        {tpl.placeholders.map((ph) => (
                          <button
                            key={ph}
                            type="button"
                            onClick={() => insertToken(ph)}
                            className="px-2 py-0.5 rounded bg-[#0B1221] border border-slate-800 hover:border-cyan-500/50 text-cyan-300 font-mono text-[11px]"
                          >
                            {ph}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <input
                        type="text"
                        value={msgEmojiInserter[tpl.key]?.id ?? ''}
                        onChange={(e) =>
                          setMsgEmojiInserter((prev) => ({
                            ...prev,
                            [tpl.key]: { id: e.target.value, fb: prev[tpl.key]?.fb ?? '🔥' },
                          }))
                        }
                        placeholder="Paste Premium custom_emoji_id (e.g. 5368324170671202286)"
                        className="flex-1 min-w-[200px] min-h-[34px] px-2.5 rounded-lg bg-[#0B1221] border border-slate-800 text-xs font-mono text-slate-100"
                      />
                      <input
                        type="text"
                        value={msgEmojiInserter[tpl.key]?.fb ?? '🔥'}
                        onChange={(e) =>
                          setMsgEmojiInserter((prev) => ({
                            ...prev,
                            [tpl.key]: { id: prev[tpl.key]?.id ?? '', fb: e.target.value },
                          }))
                        }
                        placeholder="🔥"
                        aria-label="Fallback emoji"
                        className="w-12 min-h-[34px] px-1.5 text-center rounded-lg bg-[#0B1221] border border-slate-800 text-sm text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const entry = msgEmojiInserter[tpl.key];
                          const match = (entry?.id || '').trim().match(/(\d{10,25})/);
                          if (!match) {
                            setMessageNotice({ kind: 'err', text: 'Paste a valid 10–25 digit Telegram custom_emoji_id first.' });
                            return;
                          }
                          const fb = (entry?.fb || '').trim() || '✨';
                          insertToken(`<tg-emoji emoji-id="${match[1]}">${fb}</tg-emoji>`);
                          setMsgEmojiInserter((prev) => ({
                            ...prev,
                            [tpl.key]: { id: '', fb },
                          }));
                        }}
                        className="min-h-[34px] px-3 rounded-lg bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/25 text-xs font-medium whitespace-nowrap"
                      >
                        + Insert Emoji ID ({targetField === 'text_bn' ? 'BN' : 'EN'})
                      </button>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-[11px] font-medium text-slate-400 block">English Text (EN)</span>
                        <textarea
                          rows={rowsCount}
                          value={draft.text_en}
                          onFocus={() => setActiveMsgField((prev) => ({ ...prev, [tpl.key]: 'text_en' }))}
                          onChange={(e) =>
                            setMessageDrafts((prev) => ({
                              ...prev,
                              [tpl.key]: { ...draft, text_en: e.target.value },
                            }))
                          }
                          className="w-full p-3 rounded-lg bg-[#0B1221] border border-slate-800 text-xs font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-cyan-500"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-[11px] font-medium text-slate-400 block">Bangla Text (BN)</span>
                        <textarea
                          rows={rowsCount}
                          value={draft.text_bn}
                          onFocus={() => setActiveMsgField((prev) => ({ ...prev, [tpl.key]: 'text_bn' }))}
                          onChange={(e) =>
                            setMessageDrafts((prev) => ({
                              ...prev,
                              [tpl.key]: { ...draft, text_bn: e.target.value },
                            }))
                          }
                          className="w-full p-3 rounded-lg bg-[#0B1221] border border-slate-800 text-xs font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-cyan-500"
                        />
                      </label>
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
