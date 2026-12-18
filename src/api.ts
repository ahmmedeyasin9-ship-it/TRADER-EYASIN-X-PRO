import type {
  AdminUserItem,
  AiChartScanResult,
  BotEmojiSlotMeta,
  BotMessageTemplateItem,
  CheckListResponse,
  DailySignalQuota,
  EconomicCalendarResponse,
  FutureBatchResponse,
  GeminiDiagnosticSnapshot,
  LiveCandlesResponse,
  MarketInfo,
  MembershipPlan,
  PaymentRecord,
  PublicConfig,
  ScanResponse,
  ScannerConfigFull,
  SignalChannelItem,
  SignalRecord,
  UserProfile,
  UserStats,
} from './types';

let userBearerToken: string | null = null;
let adminBearerToken: string | null = null;

export function setUserToken(token: string | null) {
  userBearerToken = token;
}

export function getUserToken(): string | null {
  return userBearerToken;
}

export function setAdminToken(token: string | null) {
  adminBearerToken = token;
}

export function getAdminToken(): string | null {
  return adminBearerToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  canForceSave?: boolean;
  cleanId?: string;
  constructor(message: string, status: number, code?: string, extra?: { canForceSave?: boolean; cleanId?: string }) {
    super(message);
    this.status = status;
    this.code = code;
    this.canForceSave = extra?.canForceSave;
    this.cleanId = extra?.cleanId;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  tokenType: 'user' | 'admin' | 'none' = 'user',
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (tokenType === 'user' && userBearerToken) {
    headers.set('Authorization', `Bearer ${userBearerToken}`);
  } else if (tokenType === 'admin' && adminBearerToken) {
    headers.set('Authorization', `Bearer ${adminBearerToken}`);
  }

  const res = await fetch(url, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    message?: string;
    code?: string;
    canForceSave?: boolean;
    cleanId?: string;
  };
  if (!res.ok || data.ok === false) {
    throw new ApiError(data.error || data.message || `Request failed (${res.status})`, res.status, data.code, {
      canForceSave: data.canForceSave,
      cleanId: data.cleanId,
    });
  }
  return data as T;
}

export function getTelegramWebApp() {
  return (window as unknown as {
    Telegram?: {
      WebApp?: {
        initData?: string;
        initDataUnsafe?: {
          start_param?: string;
          user?: {
            id: number;
            username?: string;
            first_name?: string;
            last_name?: string;
            photo_url?: string;
          };
        };
        ready?: () => void;
        expand?: () => void;
        setHeaderColor?: (c: string) => void;
        setBackgroundColor?: (c: string) => void;
      };
    };
  }).Telegram?.WebApp;
}

export const api = {
  getConfig: () => requestJson<PublicConfig & { ok: true }>('/api/config', {}, 'none'),

  authTelegram: (payload: {
    initData?: string;
    telegram_id?: string;
    username?: string;
    first_name?: string;
    last_name?: string;
    photo_url?: string;
  }) =>
    requestJson<{
      ok: true;
      token: string;
      user: UserProfile;
      stats: UserStats;
      payments: PaymentRecord[];
      quota?: DailySignalQuota;
    }>('/api/auth/telegram', { method: 'POST', body: JSON.stringify(payload) }, 'none'),

  getProfile: () =>
    requestJson<{
      ok: true;
      user: UserProfile;
      stats: UserStats;
      payments: PaymentRecord[];
      signals: SignalRecord[];
      quota?: DailySignalQuota;
    }>('/api/profile'),

  updateUserPreferences: (patch: {
    gemini_enabled?: boolean | number;
    preferred_lang?: 'en' | 'bn';
    preferred_tf?: number;
    preferred_market_filter?: 'ALL' | 'OTC' | 'REAL';
    preferred_mtg?: number;
  }) =>
    requestJson<{
      ok: true;
      user: UserProfile;
      gemini?: GeminiDiagnosticSnapshot;
    }>('/api/user/preferences', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  userTestGemini: async () => {
    const headers = new Headers();
    if (userBearerToken) {
      headers.set('Authorization', `Bearer ${userBearerToken}`);
    }
    const res = await fetch('/api/user/gemini-test', { method: 'POST', headers });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      configured?: boolean;
      poolSize?: number;
      workingKeysCount?: number;
      keyStatus?: GeminiDiagnosticSnapshot['keyStatus'];
      model?: string;
      latencyMs?: number;
      errorCode?: string;
      error?: string;
      message?: string;
      replyPreview?: string;
      gemini?: GeminiDiagnosticSnapshot;
    };
    if (!res.ok) {
      throw new ApiError(data.error || data.message || `Request failed (${res.status})`, res.status);
    }
    return {
      ok: Boolean(data.ok),
      configured: Boolean(data.configured),
      poolSize: data.poolSize ?? data.gemini?.poolSize ?? 0,
      workingKeysCount: data.workingKeysCount ?? data.gemini?.activePoolCount ?? 0,
      keyStatus: data.keyStatus || 'MISSING',
      model: data.model,
      latencyMs: data.latencyMs,
      errorCode: data.errorCode,
      message: data.message || data.error || 'Gemini connection check finished.',
      replyPreview: data.replyPreview,
      gemini: data.gemini,
    };
  },

  getMarkets: () =>
    requestJson<{ ok: true; activeAsset: string | null; markets: MarketInfo[] }>('/api/markets'),

  getCandles: (symbol: string, tfSec = 60, limit = 70) =>
    requestJson<LiveCandlesResponse>(
      `/api/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(String(tfSec))}&limit=${encodeURIComponent(String(limit))}`,
    ),

  getNews: (refresh = false) =>
    requestJson<EconomicCalendarResponse>(`/api/news${refresh ? '?refresh=1' : ''}`, {}, 'none'),

  runAiScan: (body: {
    imageBase64: string;
    mimeType: string;
    engineMode?: 'AUTO' | 'LOCAL';
    optionalSymbol?: string;
    optionalTfSec?: number;
    localMetrics?: import('./types').LocalChartPixelMetrics;
  }) =>
    requestJson<{ ok: true; analysis: AiChartScanResult; stats: UserStats; quota?: DailySignalQuota }>(
      '/api/scanner/ai-scan',
      { method: 'POST', body: JSON.stringify(body) },
    ),

  runAutoScan: (body: { tfSec: number; marketFilter: 'ALL' | 'OTC' | 'REAL'; recordTopSignal?: boolean }) =>
    requestJson<ScanResponse>('/api/scanner/auto', { method: 'POST', body: JSON.stringify(body) }),

  runManualScan: (body: { symbol: string; tfSec: number; recordSignal?: boolean }) =>
    requestJson<ScanResponse>('/api/scanner/manual', { method: 'POST', body: JSON.stringify(body) }),

  runFutureScan: (body: {
    symbol?: string;
    tfSec: number;
    marketFilter: 'ALL' | 'OTC' | 'REAL';
    recordSignal?: boolean;
  }) => requestJson<ScanResponse>('/api/scanner/future', { method: 'POST', body: JSON.stringify(body) }),

  runFutureBatch: (body: {
    tfSec: number;
    count: number;
    gap: 'TIGHT' | 'BALANCED' | 'WIDE';
    marketFilter?: 'ALL' | 'OTC' | 'REAL';
  }) => requestJson<FutureBatchResponse>('/api/scanner/future-batch', { method: 'POST', body: JSON.stringify(body) }),

  checkSignalList: (body: { text: string; dateMode: 'AUTO' | 'TODAY' | 'YESTERDAY' }) =>
    requestJson<CheckListResponse>('/api/scanner/check-list', { method: 'POST', body: JSON.stringify(body) }),

  getSignals: () =>
    requestJson<{ ok: true; signals: SignalRecord[]; stats: UserStats }>('/api/signals'),

  verifySignals: () =>
    requestJson<{ ok: true; verifiedCount: number; signals: SignalRecord[]; stats: UserStats }>(
      '/api/signals/verify',
      { method: 'POST' },
    ),

  clearSignals: () =>
    requestJson<{ ok: true; signals: SignalRecord[]; stats: UserStats }>('/api/signals', {
      method: 'DELETE',
    }),

  requestMembership: (body: { plan: 'WEEKLY' | 'MONTHLY'; reference_code?: string; notes?: string }) =>
    requestJson<{ ok: true; payment: PaymentRecord; message: string }>('/api/membership/request', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Admin APIs
  getAdminStatus: () =>
    requestJson<{ ok: true; envConfigured: boolean; claimed: boolean }>('/api/admin/status', {}, 'none'),

  claimAdmin: (passcode: string) =>
    requestJson<{ ok: true; token: string }>(
      '/api/admin/claim',
      { method: 'POST', body: JSON.stringify({ passcode }) },
      'none',
    ),

  loginAdmin: (passcode: string) =>
    requestJson<{ ok: true; token: string }>(
      '/api/admin/login',
      { method: 'POST', body: JSON.stringify({ passcode }) },
      'none',
    ),

  adminTelegramSession: () =>
    requestJson<{ ok: true; token: string }>('/api/admin/telegram-session', { method: 'POST' }),

  adminSearchUsers: (q: string, status: string) =>
    requestJson<{ ok: true; users: AdminUserItem[] }>(
      `/api/admin/users?q=${encodeURIComponent(q)}&status=${encodeURIComponent(status)}`,
      {},
      'admin',
    ),

  adminActivateUser: (
    telegramId: string,
    body: {
      plan: 'WEEKLY' | 'MONTHLY';
      duration_days?: number;
      reference_code?: string;
      notes?: string;
      payment_id?: number;
    },
  ) =>
    requestJson<{ ok: true; user: UserProfile; payment: PaymentRecord }>(
      `/api/admin/users/${encodeURIComponent(telegramId)}/activate`,
      { method: 'POST', body: JSON.stringify(body) },
      'admin',
    ),

  adminExtendUser: (telegramId: string, body: { add_days: number; notes?: string }) =>
    requestJson<{ ok: true; user: UserProfile; payment: PaymentRecord }>(
      `/api/admin/users/${encodeURIComponent(telegramId)}/extend`,
      { method: 'POST', body: JSON.stringify(body) },
      'admin',
    ),

  adminSuspendUser: (telegramId: string, reason?: string) =>
    requestJson<{ ok: true; user: UserProfile }>(
      `/api/admin/users/${encodeURIComponent(telegramId)}/suspend`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      'admin',
    ),

  adminChangePlan: (telegramId: string, plan: MembershipPlan) =>
    requestJson<{ ok: true; user: UserProfile }>(
      `/api/admin/users/${encodeURIComponent(telegramId)}/plan`,
      { method: 'POST', body: JSON.stringify({ plan }) },
      'admin',
    ),

  adminGetPayments: () =>
    requestJson<{ ok: true; payments: PaymentRecord[] }>('/api/admin/payments', {}, 'admin'),

  adminRejectPayment: (paymentId: number) =>
    requestJson<{ ok: true; payment: PaymentRecord }>(
      `/api/admin/payments/${paymentId}/reject`,
      { method: 'POST' },
      'admin',
    ),

  adminGetConfig: () =>
    requestJson<{ ok: true; config: ScannerConfigFull; gemini?: GeminiDiagnosticSnapshot }>('/api/admin/config', {}, 'admin'),

  adminUpdateConfig: (patch: Partial<ScannerConfigFull>) =>
    requestJson<{ ok: true; config: ScannerConfigFull; gemini?: GeminiDiagnosticSnapshot }>(
      '/api/admin/config',
      { method: 'PUT', body: JSON.stringify(patch) },
      'admin',
    ),

  adminTestGemini: async () => {
    const headers = new Headers();
    if (adminBearerToken) {
      headers.set('Authorization', `Bearer ${adminBearerToken}`);
    }
    const res = await fetch('/api/admin/gemini-test', { method: 'POST', headers });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      configured?: boolean;
      poolSize?: number;
      workingKeysCount?: number;
      keyStatus?: GeminiDiagnosticSnapshot['keyStatus'];
      model?: string;
      latencyMs?: number;
      errorCode?: string;
      error?: string;
      message?: string;
      replyPreview?: string;
      gemini?: GeminiDiagnosticSnapshot;
    };
    if (!res.ok) {
      throw new ApiError(data.error || data.message || `Request failed (${res.status})`, res.status);
    }
    return {
      ok: Boolean(data.ok),
      configured: Boolean(data.configured),
      poolSize: data.poolSize ?? data.gemini?.poolSize ?? 0,
      workingKeysCount: data.workingKeysCount ?? data.gemini?.activePoolCount ?? 0,
      keyStatus: data.keyStatus || 'MISSING',
      model: data.model,
      latencyMs: data.latencyMs,
      errorCode: data.errorCode,
      message: data.message || data.error || 'Gemini connection check finished.',
      replyPreview: data.replyPreview,
      gemini: data.gemini,
    };
  },

  adminGetCustomEmojis: () =>
    requestJson<{
      ok: true;
      ownerTelegramId: string;
      channelButtonCustomIcons?: boolean;
      lastEmojiError?: string | null;
      slots: BotEmojiSlotMeta[];
      emojis: Record<string, { slot: string; emoji_id: string; fallback: string }>;
    }>('/api/admin/custom-emojis', {}, 'admin'),

  adminSetChannelButtonCustomIcons: (enabled: boolean) =>
    requestJson<{ ok: true; channelButtonCustomIcons: boolean }>(
      '/api/admin/custom-emojis/channel-icons',
      { method: 'POST', body: JSON.stringify({ enabled }) },
      'admin',
    ),

  adminSetEmojiOwner: (telegramId: string) =>
    requestJson<{ ok: true; ownerTelegramId: string }>(
      '/api/admin/custom-emojis/owner',
      { method: 'POST', body: JSON.stringify({ telegram_id: telegramId }) },
      'admin',
    ),

  adminUpdateCustomEmoji: (
    slot: string,
    emojiId: string,
    fallback: string,
    opts?: { force_manual?: boolean; clear?: boolean },
  ) =>
    requestJson<{
      ok: true;
      cleanId?: string;
      verified?: boolean;
      cleared?: boolean;
      manualFallbackSaved?: boolean;
      verifiedEmoji?: string | null;
      setName?: string | null;
      lastEmojiError?: string | null;
      emojis: Record<string, { slot: string; emoji_id: string; fallback: string }>;
    }>(
      `/api/admin/custom-emojis/${encodeURIComponent(slot)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          emoji_id: emojiId,
          fallback,
          force_manual: Boolean(opts?.force_manual),
          clear: Boolean(opts?.clear),
        }),
      },
      'admin',
    ),

  adminImportCustomEmojiPack: (packUrl: string) =>
    requestJson<{
      ok: true;
      packName: string;
      imported: number;
      total: number;
      lastEmojiError?: string | null;
      emojis: Record<string, { slot: string; emoji_id: string; fallback: string }>;
    }>(
      '/api/admin/custom-emojis/import-pack',
      { method: 'POST', body: JSON.stringify({ pack_url: packUrl }) },
      'admin',
    ),

  adminTestCustomEmoji: (slot?: string) =>
    requestJson<{
      ok: boolean;
      textEmojiOk: boolean;
      buttonEmojiOk: boolean;
      message?: string;
      error?: string;
      lastEmojiError?: string | null;
    }>(
      '/api/admin/custom-emojis/test',
      { method: 'POST', body: JSON.stringify({ slot }) },
      'admin',
    ),

  adminAutoFillCustomEmojis: (onlyEmpty = false) =>
    requestJson<{
      ok: true;
      totalSlots: number;
      filledCount: number;
      newlyUpdated: number;
      packsUsed: string[];
      lastEmojiError?: string | null;
      emojis: Record<string, { slot: string; emoji_id: string; fallback: string }>;
    }>('/api/admin/custom-emojis/auto-fill', { method: 'POST', body: JSON.stringify({ only_empty: onlyEmpty }) }, 'admin'),

  adminResetCustomEmojis: () =>
    requestJson<{ ok: true; emojis: Record<string, { slot: string; emoji_id: string; fallback: string }> }>(
      '/api/admin/custom-emojis/reset',
      { method: 'POST' },
      'admin',
    ),

  adminGetBotMessages: () =>
    requestJson<{
      ok: true;
      ownerTelegramId: string;
      templates: BotMessageTemplateItem[];
      emojiSlots: BotEmojiSlotMeta[];
    }>('/api/admin/bot-messages', {}, 'admin'),

  adminUpdateBotMessage: (key: string, textEn: string, textBn: string) =>
    requestJson<{
      ok: true;
      template: BotMessageTemplateItem;
      templates: BotMessageTemplateItem[];
    }>(
      `/api/admin/bot-messages/${encodeURIComponent(key)}`,
      { method: 'PUT', body: JSON.stringify({ text_en: textEn, text_bn: textBn }) },
      'admin',
    ),

  adminResetBotMessages: (key?: string) =>
    requestJson<{
      ok: true;
      templates: BotMessageTemplateItem[];
    }>(
      '/api/admin/bot-messages/reset',
      { method: 'POST', body: JSON.stringify(key ? { key } : {}) },
      'admin',
    ),

  adminTestBotMessage: (key: string, lang: 'en' | 'bn' = 'en') =>
    requestJson<{ ok: boolean; message?: string; error?: string }>(
      `/api/admin/bot-messages/${encodeURIComponent(key)}/test`,
      { method: 'POST', body: JSON.stringify({ lang }) },
      'admin',
    ),

  adminGetChannels: () =>
    requestJson<{ ok: true; botUsername: string | null; channels: SignalChannelItem[] }>(
      '/api/admin/channels',
      {},
      'admin',
    ),

  adminAddChannel: (channelInput: string) =>
    requestJson<{ ok: true; channel: SignalChannelItem; newlyActivated: boolean; channels: SignalChannelItem[] }>(
      '/api/admin/channels',
      { method: 'POST', body: JSON.stringify({ channel_input: channelInput }) },
      'admin',
    ),

  adminUpdateChannel: (
    chatId: string,
    patch: Partial<
      Pick<SignalChannelItem, 'enabled' | 'tf_sec' | 'market_filter' | 'interval_min' | 'allow_mtg' | 'post_results'>
    >,
  ) =>
    requestJson<{ ok: true; channel: SignalChannelItem; channels: SignalChannelItem[] }>(
      `/api/admin/channels/${encodeURIComponent(chatId)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
      'admin',
    ),

  adminVerifyChannel: (chatId: string) =>
    requestJson<{ ok: true; channel: SignalChannelItem; newlyActivated: boolean; channels: SignalChannelItem[] }>(
      `/api/admin/channels/${encodeURIComponent(chatId)}/verify`,
      { method: 'POST' },
      'admin',
    ),

  adminSendChannelSignalNow: (chatId: string) =>
    requestJson<{
      ok: true;
      sent: boolean;
      status: 'SENT' | 'NO_VALID_SIGNAL' | 'ERROR';
      message: string;
      channels: SignalChannelItem[];
    }>(
      `/api/admin/channels/${encodeURIComponent(chatId)}/send-now`,
      { method: 'POST' },
      'admin',
    ),

  adminStartChannelSession: (chatId: string) =>
    requestJson<{ ok: boolean; message: string; channels: SignalChannelItem[] }>(
      `/api/admin/channels/${encodeURIComponent(chatId)}/start-session`,
      { method: 'POST' },
      'admin',
    ),

  adminCloseChannelSession: (chatId: string) =>
    requestJson<{ ok: boolean; message: string; channels: SignalChannelItem[] }>(
      `/api/admin/channels/${encodeURIComponent(chatId)}/close-session`,
      { method: 'POST' },
      'admin',
    ),

  adminDeleteChannel: (chatId: string) =>
    requestJson<{ ok: true; channels: SignalChannelItem[] }>(
      `/api/admin/channels/${encodeURIComponent(chatId)}`,
      { method: 'DELETE' },
      'admin',
    ),
};
