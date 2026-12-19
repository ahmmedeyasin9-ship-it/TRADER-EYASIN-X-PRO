import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart2,
  Camera,
  Crown,
  Newspaper,
  Shield,
  ShieldAlert,
  TrendingUp,
  User,
  X,
} from 'lucide-react';
import { api, getAdminToken, getTelegramWebApp, setAdminToken, setUserToken } from './api';
import { AdminView } from './components/AdminView';
import { AiScanTab } from './components/AiScanTab';
import { FutureTab } from './components/FutureTab';
import { MembershipView } from './components/MembershipView';
import { NewsTab } from './components/NewsTab';
import { ProfileTab } from './components/ProfileTab';
import { RealChartTab } from './components/RealChartTab';
import { WinMoneyCelebration, type WinCelebrationPayload } from './components/WinMoneyCelebration';
import { TRANSLATIONS, type AppLang } from './i18n';
import { getSyncedNowSec } from './time';
import type {
  DailySignalQuota,
  PaymentRecord,
  SignalRecord,
  UserProfile,
  UserStats,
} from './types';

type MiniAppTab = 'CHART' | 'AISCAN' | 'NEWS' | 'FUTURE' | 'PROFILE';

function parseMiniAppTab(raw?: string | null): MiniAppTab | null {
  if (!raw) return null;
  const norm = raw.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (norm === 'FUTURE' || norm === 'FUTURES') return 'FUTURE';
  if (norm === 'AISCAN' || norm === 'AI') return 'AISCAN';
  if (norm === 'NEWS' || norm === 'CALENDAR') return 'NEWS';
  if (norm === 'PROFILE' || norm === 'RESULTS') return 'PROFILE';
  if (norm === 'CHART' || norm === 'REALCHART' || norm === 'LIVE') return 'CHART';
  return null;
}

function getInitialMiniAppTab(): MiniAppTab {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = parseMiniAppTab(params.get('tab') || params.get('mode'));
    if (fromQuery) return fromQuery;
  } catch {
    // ignore URL parsing errors
  }
  const fromStartParam = parseMiniAppTab(getTelegramWebApp()?.initDataUnsafe?.start_param);
  return fromStartParam ?? 'CHART';
}

function safeStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage restrictions in strict WebViews
  }
}

function getOrCreatePreviewTgId(): string {
  const params = new URLSearchParams(window.location.search);
  const queryId = params.get('tg_id');
  if (queryId && /^\d{4,18}$/.test(queryId)) {
    safeStorageSet('preview_tg_id', queryId);
    return queryId;
  }
  const saved = safeStorageGet('preview_tg_id');
  if (saved && /^\d{4,18}$/.test(saved)) return saved;
  const generated = String(100000000 + Math.floor(Math.random() * 899999999));
  safeStorageSet('preview_tg_id', generated);
  return generated;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<MiniAppTab>(() => getInitialMiniAppTab());
  const [lang, setLang] = useState<AppLang>(() => {
    const saved = safeStorageGet('app_lang');
    return saved === 'bn' ? 'bn' : 'en';
  });

  const [user, setUser] = useState<UserProfile | null>(null);
  const [stats, setStats] = useState<UserStats | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [quota, setQuota] = useState<DailySignalQuota | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  // Modals for Plans and Owner-Only Admin Console
  const [plansModalOpen, setPlansModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [winCelebration, setWinCelebration] = useState<WinCelebrationPayload | null>(null);
  const seenWinIdsRef = useRef<Set<string> | null>(null);

  const triggerWinCelebration = useCallback((info: Omit<WinCelebrationPayload, 'id'>) => {
    setWinCelebration({ id: Date.now(), ...info });
  }, []);

  const t = TRANSLATIONS[lang];

  const handleChangeLang = (next: AppLang) => {
    setLang(next);
    safeStorageSet('app_lang', next);
  };

  const refreshProfile = useCallback(async () => {
    try {
      const res = await api.getProfile();
      setUser(res.user);
      setStats(res.stats);
      setPayments(res.payments);
      setSignals(res.signals);
      if (res.quota) setQuota(res.quota);
    } catch {
      // ignore if session unavailable
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      const tg = getTelegramWebApp();
      let authPayload: Parameters<typeof api.authTelegram>[0];

      if (tg) {
        try {
          tg.ready?.();
          tg.expand?.();
          tg.setHeaderColor?.('#070C17');
          tg.setBackgroundColor?.('#070C17');
        } catch {
          // ignore older Telegram WebApp client styling errors
        }
      }

      if (tg?.initData && tg.initData.length > 0) {
        authPayload = { initData: tg.initData };
      } else if (tg?.initDataUnsafe?.user?.id) {
        const u = tg.initDataUnsafe.user;
        authPayload = {
          telegram_id: String(u.id),
          username: u.username,
          first_name: u.first_name,
          last_name: u.last_name,
          photo_url: u.photo_url,
        };
      } else {
        authPayload = {
          telegram_id: getOrCreatePreviewTgId(),
          first_name: 'Telegram Trader',
        };
      }

      try {
        const authRes = await api.authTelegram(authPayload);
        if (!active) return;
        setUserToken(authRes.token);
        setUser(authRes.user);
        setStats(authRes.stats);
        setPayments(authRes.payments);
        if (authRes.quota) setQuota(authRes.quota);
        const sigRes = await api.getSignals();
        if (active) {
          const initialWins = new Set<string>();
          for (const s of sigRes.signals) {
            if (s.status === 'ACCURATE' || s.status === 'MTG_1_ACCURATE') {
              initialWins.add(s.id);
            }
          }
          seenWinIdsRef.current = initialWins;
          setSignals(sigRes.signals);
          setStats(sigRes.stats);
        }
      } catch (err) {
        if (active) {
          setBootError(err instanceof Error ? err.message : 'Failed to initialize Mini App session.');
        }
      } finally {
        if (active) setBooting(false);
      }
    }

    void init();
    return () => {
      active = false;
    };
  }, []);

  // Watch for newly settled WIN trades -> launch flying money celebration
  useEffect(() => {
    if (!seenWinIdsRef.current) return;
    const seen = seenWinIdsRef.current;
    const newlyWon = signals.find(
      (s) => (s.status === 'ACCURATE' || s.status === 'MTG_1_ACCURATE') && !seen.has(s.id),
    );
    for (const s of signals) {
      if (s.status === 'ACCURATE' || s.status === 'MTG_1_ACCURATE') {
        seen.add(s.id);
      }
    }
    if (newlyWon) {
      triggerWinCelebration({
        title: newlyWon.status === 'MTG_1_ACCURATE' ? 'MTG 1 WIN · CASH IN!' : 'TRADE WON · CASH IN!',
        subtitle: `${newlyWon.market_name} · ${newlyWon.direction}`,
        badgeText: `+${newlyWon.payout}%`,
      });
    }
  }, [signals, triggerWinCelebration]);

  // Auto-verify pending trades whose settlement candle has closed
  useEffect(() => {
    if (booting || !user) return;
    const hasPending = signals.some((s) => s.status === 'PENDING_VERIFICATION');
    if (!hasPending) return;

    const timer = setInterval(() => {
      const nowSec = getSyncedNowSec();
      const due = signals.some((s) => s.status === 'PENDING_VERIFICATION' && nowSec >= s.expiry_candle_time);
      if (!due) return;
      void api
        .verifySignals()
        .then((res) => {
          setSignals(res.signals);
          setStats(res.stats);
        })
        .catch(() => {
          // ignore transient verify errors
        });
    }, 10000);

    return () => clearInterval(timer);
  }, [booting, user, signals]);

  const handleOpenAdmin = async () => {
    if (!user?.isAdmin) return;
    if (!getAdminToken()) {
      try {
        const res = await api.adminTelegramSession();
        setAdminToken(res.token);
      } catch {
        // AdminView fallback login stays available if needed
      }
    }
    setAdminModalOpen(true);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#070C17] flex items-center justify-center p-6">
        <div className="text-center space-y-2.5">
          <div className="font-display text-lg font-bold tracking-wider text-blue-400">
            TRADER EYASIN X PRO
          </div>
          <div className="text-xs text-slate-300">Checking Telegram Plan &amp; Access...</div>
          <div className="w-32 h-1 mx-auto rounded-full bg-slate-800 overflow-hidden">
            <div className="h-full w-1/2 bg-blue-500 animate-pulse rounded-full" />
          </div>
        </div>
      </div>
    );
  }

  if (bootError || !user || !stats) {
    return (
      <div className="min-h-screen bg-[#070C17] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-rose-500/30 bg-[#0E1627] p-6 text-center space-y-3">
          <div className="font-display text-lg font-semibold text-slate-100">TRADER EYASIN X PRO</div>
          <p className="text-xs text-rose-300">{bootError || 'Unable to load Mini App session.'}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 text-white font-semibold text-xs"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (user.membership_status === 'SUSPENDED' && !user.isAdmin) {
    return (
      <div className="min-h-screen bg-[#070C17] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-rose-500/35 bg-[#0E1627] p-6 text-center space-y-3">
          <ShieldAlert className="w-10 h-10 text-rose-400 mx-auto" />
          <div className="font-display text-lg font-bold text-slate-100">Access Restricted</div>
          <p className="text-xs text-rose-300 leading-relaxed">
            {user.suspended_reason || 'Your membership access is currently suspended. Please contact @tradereyasin7.'}
          </p>
          <a
            href="https://t.me/tradereyasin7"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center min-h-[42px] px-5 rounded-xl bg-blue-600 text-white text-xs font-semibold"
          >
            👨‍💻 Contact @tradereyasin7
          </a>
        </div>
      </div>
    );
  }

  const displayName =
    [user.first_name, user.last_name].filter(Boolean).join(' ') ||
    (user.username ? `@${user.username}` : `ID ${user.telegram_id}`);
  const initials = displayName.replace(/^@/, '').slice(0, 2).toUpperCase();
  const isPaid = Boolean(quota?.isPaid);
  const planBadgeText = isPaid
    ? `${user.membership_plan} PRO`
    : `FREE · ${quota?.liveRemaining ?? 5}/${quota?.liveLimit ?? 5}`;

  const navItems: Array<{ id: MiniAppTab; label: string; icon: typeof TrendingUp }> = [
    { id: 'CHART', label: 'Real Chart', icon: TrendingUp },
    { id: 'AISCAN', label: 'AI Scan', icon: Camera },
    { id: 'NEWS', label: 'News', icon: Newspaper },
    { id: 'FUTURE', label: 'Future', icon: BarChart2 },
    { id: 'PROFILE', label: 'Profile', icon: User },
  ];

  return (
    <div className="min-h-screen bg-[#070C17] flex flex-col">
      {/* Top Identity, Telegram Avatar, Name & Plan Access Bar (Mobile + Desktop) */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#070C17]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-3.5 sm:px-6 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setActiveTab('CHART')}
            className="font-display text-sm sm:text-base font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            TRADER EYASIN X PRO
          </button>

          <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-400">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1.5 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                    isActive ? 'text-blue-400 border-b-2 border-blue-400' : 'hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 min-w-0">
            {user.isAdmin && (
              <button
                type="button"
                onClick={() => void handleOpenAdmin()}
                className="min-h-[34px] px-2.5 rounded-xl bg-blue-600/20 border border-blue-500/40 text-blue-300 text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
                title="Admin Console"
              >
                <Shield className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Admin</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('PROFILE')}
              className="min-h-[38px] pl-1.5 pr-2.5 py-1 rounded-xl bg-[#0E1627] border border-slate-800 hover:border-blue-500/40 flex items-center gap-2 min-w-0"
            >
              <div className="w-7 h-7 rounded-lg border border-blue-500/35 bg-[#070C17] overflow-hidden flex items-center justify-center shrink-0">
                {user.photo_url ? (
                  <img
                    src={user.photo_url}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-[10px] font-display font-bold text-blue-300">{initials}</span>
                )}
              </div>
              <div className="text-left min-w-0">
                <div className="text-[11px] font-semibold text-slate-100 truncate max-w-[96px] sm:max-w-[140px]">
                  {displayName}
                </div>
                <div
                  className={`text-[9px] font-mono font-bold inline-flex items-center gap-0.5 ${
                    isPaid ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {isPaid && <Crown className="w-2.5 h-2.5" />}
                  <span>{planBadgeText}</span>
                </div>
              </div>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 pt-3 pb-24 lg:py-6">
        {activeTab === 'CHART' && (
          <RealChartTab
            quota={quota}
            onSignalRecorded={() => void refreshProfile()}
            onOpenPlans={() => setPlansModalOpen(true)}
          />
        )}

        {activeTab === 'AISCAN' && (
          <AiScanTab
            quota={quota}
            onOpenPlans={() => setPlansModalOpen(true)}
            onScanComplete={() => void refreshProfile()}
          />
        )}

        {activeTab === 'NEWS' && <NewsTab />}

        {activeTab === 'FUTURE' && (
          <FutureTab
            quota={quota}
            onSignalRecorded={() => void refreshProfile()}
            onOpenPlans={() => setPlansModalOpen(true)}
            onWinCelebration={triggerWinCelebration}
          />
        )}

        {activeTab === 'PROFILE' && (
          <ProfileTab
            user={user}
            quota={quota}
            stats={stats}
            signals={signals}
            lang={lang}
            onChangeLang={handleChangeLang}
            onOpenPlans={() => setPlansModalOpen(true)}
            onOpenAdmin={() => void handleOpenAdmin()}
            onUserUpdated={(nextUser) => setUser(nextUser)}
            onSignalsUpdated={(nextSignals, nextStats) => {
              setSignals(nextSignals);
              setStats(nextStats);
            }}
          />
        )}
      </main>

      {/* Fixed 5-Tab Bottom Navigation Bar (Matching Video Reference) */}
      <nav
        aria-label="Primary navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0B1221]/95 backdrop-blur-md border-t border-slate-800/90 pb-safe"
      >
        <div className="grid grid-cols-5 h-16 items-center px-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[46px] mx-0.5 rounded-xl flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  isActive ? 'bg-blue-600/15 text-blue-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="text-[10px] font-medium tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Plans / Upgrade Membership Modal */}
      {plansModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-3xl rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#070C17] p-4 sm:p-6 max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between sticky top-0 bg-[#070C17] py-1 z-10">
              <div className="font-display text-base font-bold text-slate-100">Upgrade to Pro</div>
              <button
                type="button"
                onClick={() => setPlansModalOpen(false)}
                className="min-h-[40px] min-w-[40px] rounded-xl bg-slate-800/80 text-slate-300 flex items-center justify-center"
                aria-label="Close upgrade modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <MembershipView
              user={user}
              payments={payments}
              t={t}
              onPaymentSubmitted={(payment) => {
                setPayments((prev) => [payment, ...prev]);
              }}
            />
          </div>
        </div>
      )}

      {/* Owner-Only Admin Console Modal */}
      {adminModalOpen && user.isAdmin && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-4xl rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#070C17] p-4 sm:p-6 max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between sticky top-0 bg-[#070C17] py-1 z-10">
              <div className="font-display text-base font-bold text-slate-100">Admin Console</div>
              <button
                type="button"
                onClick={() => setAdminModalOpen(false)}
                className="min-h-[40px] min-w-[40px] rounded-xl bg-slate-800/80 text-slate-300 flex items-center justify-center"
                aria-label="Close admin modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <AdminView t={t} onMembershipChanged={() => void refreshProfile()} />
          </div>
        </div>
      )}
      <WinMoneyCelebration
        celebration={winCelebration}
        onDone={() => setWinCelebration(null)}
      />
    </div>
  );
}
