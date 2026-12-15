import { useCallback, useEffect, useState } from 'react';
import {
  BarChart2,
  Camera,
  Newspaper,
  TrendingUp,
  User,
  X,
} from 'lucide-react';
import { api, getTelegramWebApp, setUserToken } from './api';
import { AdminView } from './components/AdminView';
import { AiScanTab } from './components/AiScanTab';
import { FutureTab } from './components/FutureTab';
import { MembershipView } from './components/MembershipView';
import { NewsTab } from './components/NewsTab';
import { ProfileTab } from './components/ProfileTab';
import { RealChartTab } from './components/RealChartTab';
import { TRANSLATIONS, type AppLang } from './i18n';
import type {
  DailySignalQuota,
  PaymentRecord,
  SignalRecord,
  UserProfile,
  UserStats,
} from './types';

type MiniAppTab = 'CHART' | 'AISCAN' | 'NEWS' | 'FUTURE' | 'PROFILE';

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
  const [activeTab, setActiveTab] = useState<MiniAppTab>('CHART');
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

  // Modals for Plans, Admin Console, and Preview ID Switcher
  const [plansModalOpen, setPlansModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [switchModalOpen, setSwitchModalOpen] = useState(false);
  const [tgIdInput, setTgIdInput] = useState('');
  const [tgUsernameInput, setTgUsernameInput] = useState('');
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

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

  const handleSwitchAccountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSwitching(true);
    setSwitchError(null);
    try {
      const cleanId = tgIdInput.trim();
      const res = await api.authTelegram({
        telegram_id: cleanId,
        username: tgUsernameInput.trim() || undefined,
      });
      safeStorageSet('preview_tg_id', res.user.telegram_id);
      setUserToken(res.token);
      setUser(res.user);
      setStats(res.stats);
      setPayments(res.payments);
      if (res.quota) setQuota(res.quota);
      const sigRes = await api.getSignals();
      setSignals(sigRes.signals);
      setStats(sigRes.stats);
      setSwitchModalOpen(false);
      setTgIdInput('');
      setTgUsernameInput('');
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : 'Failed to switch Telegram ID.');
    } finally {
      setSwitching(false);
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#070C17] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="font-display text-lg font-bold tracking-wider text-blue-400">
            TRADER EYASIN X PRO
          </div>
          <div className="text-xs text-slate-400">Loading chart...</div>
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

  const navItems: Array<{ id: MiniAppTab; label: string; icon: typeof TrendingUp }> = [
    { id: 'CHART', label: 'Real Chart', icon: TrendingUp },
    { id: 'AISCAN', label: 'AI Scan', icon: Camera },
    { id: 'NEWS', label: 'News', icon: Newspaper },
    { id: 'FUTURE', label: 'Future', icon: BarChart2 },
    { id: 'PROFILE', label: 'Profile', icon: User },
  ];

  return (
    <div className="min-h-screen bg-[#070C17] flex flex-col">
      {/* Desktop Header Bar (hidden in compact mobile Telegram WebView) */}
      <header className="hidden lg:block sticky top-0 z-40 border-b border-slate-800/80 bg-[#070C17]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('CHART')}
            className="font-display text-base font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            TRADER EYASIN X PRO
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium text-slate-400">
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

          <button
            type="button"
            onClick={() => setActiveTab('PROFILE')}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#0E1627] border border-slate-800 hover:border-blue-500/40 text-xs font-mono text-slate-200 whitespace-nowrap shrink-0"
          >
            {user.username ? `@${user.username}` : `ID ${user.telegram_id}`}
          </button>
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
            onOpenAdmin={() => setAdminModalOpen(true)}
            onSwitchAccount={() => setSwitchModalOpen(true)}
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

      {/* Owner Admin Console Modal */}
      {adminModalOpen && (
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

      {/* Switch Telegram ID Modal */}
      {switchModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-2xl border border-slate-800 bg-[#0E1627] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-50">{t.switchTgId}</h3>
              <button
                type="button"
                onClick={() => setSwitchModalOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSwitchAccountSubmit(e)} className="space-y-3">
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]{4,18}"
                value={tgIdInput}
                onChange={(e) => setTgIdInput(e.target.value)}
                placeholder="Numeric Telegram User ID"
                required
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#070D19] border border-slate-800 text-sm font-mono text-slate-100"
              />
              <input
                type="text"
                value={tgUsernameInput}
                onChange={(e) => setTgUsernameInput(e.target.value)}
                placeholder="Username (optional)"
                className="w-full min-h-[44px] px-3 rounded-lg bg-[#070D19] border border-slate-800 text-sm text-slate-100"
              />
              {switchError && <div className="text-xs text-rose-400">{switchError}</div>}
              <button
                type="submit"
                disabled={switching}
                className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 text-white font-semibold text-sm"
              >
                {switching ? 'Switching...' : 'Load Profile'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
