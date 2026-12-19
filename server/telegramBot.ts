import crypto from 'node:crypto';
import {
  adminActivateMembership,
  adminChangePlan,
  adminExtendMembership,
  adminListPaymentRecords,
  adminRejectPayment,
  adminSearchUsers,
  adminSuspendMembership,
  BD_UTC_OFFSET_MS,
  BOT_EMOJI_SLOTS,
  BOT_MESSAGE_TEMPLATES,
  createPaymentRequest,
  deleteBotCustomEmoji,
  deleteSignalChannel,
  extractCustomEmojiId,
  FREE_DAILY_LIMITS,
  getBdStartOfDayMs,
  getBotCustomEmojis,
  getBotMessageTemplates,
  getBotSetting,
  getChannelSessionStats,
  getPlatformSummary,
  getRecentUnsuccessfulSymbols,
  getScannerConfig,
  getSignalById,
  MEMBERSHIP_PLANS,
  getSignalChannel,
  getUnnotifiedSettledTelegramSignals,
  getUserByTelegramId,
  getUserDailyQuota,
  getUserSignals,
  getUserStats,
  getUserTodayOutcomeSummary,
  hasPendingChannelSignal,
  incrementUserAiScanCount,
  insertSignal,
  listActiveSignalChannels,
  listSignalChannels,
  markChannelError,
  markChannelSignalDispatched,
  markSignalTelegramResultSent,
  resetBotCustomEmojis,
  setBotCustomEmoji,
  setBotSetting,
  setSignalTelegramMessage,
  updateScannerConfig,
  updateSignalChannelSettings,
  updateUserPreferences,
  upsertSignalChannel,
  upsertTelegramUser,
  type BotCustomEmojiRow,
  type SignalChannelRow,
  type SignalRow,
  type UserRow,
} from './db.ts';
import { claimAdminPasscode, getAdminClaimStatus, verifyAdminPasscode } from './auth.ts';
import { analyzeChartScreenshotWithFallback, verifyLiveSignalWithGemini } from './aiChartScan.ts';
import { fetchCandles, fetchMarkets, fetchMultiCandles, isNxeConfigured } from './nxeClient.ts';
import {
  analyzeMarketCandles,
  buildSignalScreenshot,
  formatTimeframeLabel,
  getHigherTimeframeSec,
  runDeepMultiPassAnalysis,
  type MarketAnalysisDiagnostics,
} from './analyzer.ts';
import { getEconomicCalendar, getLiveNewsDirectionReport } from './newsService.ts';
import { generateTradeResultScreenshotSvg, renderScreenshotPng } from './screenshot.ts';
import { verifyAllPendingSignals, verifySignalsForUser } from './verifier.ts';

interface TelegramBotState {
  configured: boolean;
  botUsername: string | null;
  menuConfigured: boolean;
  miniAppEnabled: boolean;
  mode: 'polling' | 'webhook';
  polling: boolean;
  lastPollOkAt: number | null;
  lastError: string | null;
  lastEmojiError: string | null;
}

type TgButtonStyle = 'primary' | 'success' | 'danger';

interface TgInlineBtn {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
  style?: TgButtonStyle;
  icon_custom_emoji_id?: string;
}

function formatBdHHMM(epochSec: number): string {
  return new Date(epochSec * 1000 + BD_UTC_OFFSET_MS).toISOString().slice(11, 16) + ' UTC+6';
}

function formatBdDateTime(epochMs: number): string {
  return new Date(epochMs + BD_UTC_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') + ' UTC+6';
}

function computeNextEntryCandleSec(latestCandleTimeSec: number, tfSec: number, nowSec: number): number {
  const safeTf = Math.max(30, tfSec);
  const fromCandle = latestCandleTimeSec > 0 ? latestCandleTimeSec + safeTf : 0;
  const fromClock = Math.ceil((nowSec + 1) / safeTf) * safeTf;
  let nextOpen = Math.max(fromCandle, fromClock);
  if (nextOpen - nowSec <= 2) {
    nextOpen += safeTf;
  }
  return nextOpen;
}

function getPlatformPublicOrigin(): string | null {
  const rawCandidates = [
    process.env.RENDER_EXTERNAL_URL?.trim(),
    process.env.KOYEB_PUBLIC_DOMAIN?.trim()
      ? `https://${process.env.KOYEB_PUBLIC_DOMAIN.trim().replace(/^https?:\/\//i, '')}`
      : undefined,
    process.env.RAILWAY_PUBLIC_DOMAIN?.trim()
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim().replace(/^https?:\/\//i, '')}`
      : undefined,
    process.env.FLY_APP_NAME?.trim()
      ? `https://${process.env.FLY_APP_NAME.trim()}.fly.dev`
      : undefined,
  ];
  for (const raw of rawCandidates) {
    if (!raw || !/^https:\/\//i.test(raw)) continue;
    try {
      return new URL(raw).origin;
    } catch {
      continue;
    }
  }
  return null;
}

function getMiniAppUrl(): string | null {
  const savedMiniAppUrl = getBotSetting('mini_app_url')?.trim();
  const candidates = [
    process.env.MINI_APP_URL?.trim(),
    savedMiniAppUrl,
    getPlatformPublicOrigin(),
    process.env.TELEGRAM_WEBHOOK_URL?.trim(),
    process.env.SHARED_APP_URL?.trim(),
    process.env.APP_URL?.trim(),
  ];
  for (const raw of candidates) {
    if (!raw || !/^https:\/\//i.test(raw)) continue;
    try {
      const parsed = new URL(raw);
      // ais-dev-* URLs require Google authentication and return 403 inside Telegram WebView
      if (parsed.hostname.startsWith('ais-dev-')) continue;
      return parsed.origin;
    } catch {
      continue;
    }
  }
  return null;
}

function getMiniAppTabUrl(tab?: 'CHART' | 'AISCAN' | 'NEWS' | 'FUTURE' | 'PROFILE'): string | null {
  const base = getMiniAppUrl();
  if (!base) return null;
  return tab ? `${base}/?tab=${tab}` : base;
}

interface TgReplyBtn {
  text: string;
  style?: TgButtonStyle;
  icon_custom_emoji_id?: string;
}

interface TgMessageEntity {
  type: string;
  offset: number;
  length: number;
  custom_emoji_id?: string;
}

// Telegram built-in full-screen particle celebration effect ID for WIN results
const TG_EFFECT_WIN_CONFETTI = '5046509860389126442';

const botState: TelegramBotState = {
  configured: false,
  botUsername: null,
  menuConfigured: false,
  miniAppEnabled: false,
  mode: 'polling',
  polling: false,
  lastPollOkAt: null,
  lastError: null,
  lastEmojiError: null,
};

let pollingOffset = 0;
let pollingActive = false;
let autoResultTimerStarted = false;
let autoResultRunning = false;
let channelTickTimerStarted = false;
let channelTickRunning = false;
let botSelfId: number | null = null;
const pendingEmojiSlotByUser = new Map<string, string>();
const chatQueues = new Map<number, Promise<void>>();
const answeredCallbackIds = new Set<string>();
const channelSessionEpoch = new Map<string, number>();

export function getChannelSessionEpoch(chatId: string): number {
  return channelSessionEpoch.get(chatId) ?? 0;
}

export function bumpChannelSessionEpoch(chatId: string): number {
  const next = (channelSessionEpoch.get(chatId) ?? 0) + 1;
  channelSessionEpoch.set(chatId, next);
  return next;
}

interface TelegramUserObj {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  is_bot?: boolean;
}

interface TelegramChatObj {
  id: number;
  type?: string;
  title?: string;
  username?: string;
}

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    chat?: TelegramChatObj;
    from?: TelegramUserObj;
    message_id?: number;
    text?: string;
    caption?: string;
    photo?: Array<{
      file_id: string;
      file_unique_id?: string;
      width?: number;
      height?: number;
      file_size?: number;
    }>;
    document?: {
      file_id: string;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
    };
    entities?: TgMessageEntity[];
    forward_from_chat?: TelegramChatObj;
    forward_origin?: {
      type?: string;
      chat?: TelegramChatObj;
    };
  };
  callback_query?: {
    id: string;
    from?: TelegramUserObj;
    message?: {
      chat?: TelegramChatObj;
      message_id?: number;
      photo?: unknown[];
      text?: string;
    };
    data?: string;
  };
  my_chat_member?: {
    chat?: TelegramChatObj;
    from?: TelegramUserObj;
    date?: number;
    old_chat_member?: {
      status?: string;
      can_post_messages?: boolean;
      user?: TelegramUserObj;
    };
    new_chat_member?: {
      status?: string;
      can_post_messages?: boolean;
      user?: TelegramUserObj;
    };
  };
  channel_post?: {
    chat?: TelegramChatObj;
    message_id?: number;
    text?: string;
  };
}

function escapeHtml(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripTgEmojiTags(html: string): string {
  return html.replace(/<tg-emoji[^>]*>(.*?)<\/tg-emoji>/g, '$1');
}

function stripHtmlToPlain(html: string): string {
  return stripTgEmojiTags(html)
    .replace(/<\/?(?:b|strong|i|em|code|pre|blockquote|u|s|a)(?:\s+[^>]*)?>/gi, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// Telegram counts photo caption length (max 1024) AFTER parsing HTML entities (<tg-emoji> counts as its fallback char, NOT ~45 HTML chars).
// Never raw-slice HTML strings, as that cuts mid-tag or chops the bottom OWNER @username line!
function prepareTelegramPhotoCaption(html: string, maxVisible = 1000): string {
  const plainLen = stripHtmlToPlain(html).length;
  if (plainLen <= maxVisible) return html;
  const plain = stripHtmlToPlain(html);
  return plain.length <= maxVisible ? plain : `${plain.slice(0, maxVisible - 1)}…`;
}

function findButtonFallbackByEmojiId(emojiId: string): string | null {
  const customMap = getBotCustomEmojis();
  for (const entry of Object.values(customMap)) {
    if (entry.emoji_id === emojiId) {
      const slotMeta = BOT_EMOJI_SLOTS.find((s) => s.slot === entry.slot);
      return entry.fallback || slotMeta?.defaultFallback || null;
    }
  }
  return '✨';
}

function restoreButtonFallbackText(rec: Record<string, unknown>, emojiId: string): void {
  const fb = findButtonFallbackByEmojiId(emojiId);
  if (!fb || typeof rec.text !== 'string') return;
  const trimmed = rec.text.trim();
  if (!trimmed.startsWith(fb) && !/^\p{Extended_Pictographic}/u.test(trimmed)) {
    rec.text = `${fb} ${trimmed}`;
  }
}

function stripButtonCustomIcons(replyMarkup?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!replyMarkup) return undefined;
  const clone = JSON.parse(JSON.stringify(replyMarkup)) as Record<string, unknown>;
  const mapRows = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      for (const btn of row) {
        if (btn && typeof btn === 'object') {
          const rec = btn as Record<string, unknown>;
          if (typeof rec.icon_custom_emoji_id === 'string') {
            restoreButtonFallbackText(rec, rec.icon_custom_emoji_id);
            delete rec.icon_custom_emoji_id;
          }
        }
      }
    }
  };
  if (clone.inline_keyboard) mapRows(clone.inline_keyboard);
  if (clone.keyboard) mapRows(clone.keyboard);
  return clone;
}

function stripButtonStylesAndIcons(replyMarkup?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!replyMarkup) return undefined;
  const clone = JSON.parse(JSON.stringify(replyMarkup)) as Record<string, unknown>;
  const mapRows = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      for (const btn of row) {
        if (btn && typeof btn === 'object') {
          const rec = btn as Record<string, unknown>;
          if (typeof rec.icon_custom_emoji_id === 'string') {
            restoreButtonFallbackText(rec, rec.icon_custom_emoji_id);
            delete rec.icon_custom_emoji_id;
          }
          if ('style' in rec) delete rec.style;
        }
      }
    }
  };
  if (clone.inline_keyboard) mapRows(clone.inline_keyboard);
  if (clone.keyboard) mapRows(clone.keyboard);
  return clone;
}

function getEmojiMap(): Record<string, BotCustomEmojiRow> {
  return getBotCustomEmojis();
}

function getSlotDefaultFallback(slot: string, explicitFallback?: string): string {
  if (explicitFallback) return explicitFallback;
  const meta = BOT_EMOJI_SLOTS.find((s) => s.slot === slot);
  return meta?.defaultFallback || '✨';
}

// Render <tg-emoji emoji-id="...">fallback</tg-emoji> when slot has a Telegram Premium custom emoji,
// or render the manually configured fallback emoji when no custom_emoji_id is attached.
function ce(slot: string, defaultFallback: string, emojiMap?: Record<string, BotCustomEmojiRow>): string {
  const map = emojiMap ?? getEmojiMap();
  const entry = map[slot];
  const resolvedFallback = (entry?.fallback || '').trim() || defaultFallback;
  if (entry && /^\d{10,25}$/.test(entry.emoji_id)) {
    return `<tg-emoji emoji-id="${entry.emoji_id}">${escapeHtml(resolvedFallback)}</tg-emoji>`;
  }
  return escapeHtml(resolvedFallback);
}

// Parse inline custom emoji tokens & bare 16-22 digit IDs pasted directly into edited text templates
function resolveInlineCustomEmojis(text: string): string {
  let out = text
    .replace(/\{(?:emoji|id):(\d{10,25})(?:\|([^}\n]{1,12}))?\}/gi, (_m, id: string, fb?: string) => {
      const safeFb = escapeHtml((fb || '').trim() || '✨');
      return `<tg-emoji emoji-id="${id}">${safeFb}</tg-emoji>`;
    })
    .replace(/\{(\d{16,22})\}/g, (_m, id: string) => {
      return `<tg-emoji emoji-id="${id}">✨</tg-emoji>`;
    });

  // Replace bare 16-22 digit custom emoji IDs only inside plain text (never inside HTML tags, <tg-emoji>, or <code>)
  const protectedSegs = /(<tg-emoji\b[^>]*>[\s\S]*?<\/tg-emoji>|<code\b[^>]*>[\s\S]*?<\/code>|<[^>]+>)/gi;
  out = out
    .split(protectedSegs)
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;
      return segment.replace(/\b(\d{16,22})\b/g, (id) => `<tg-emoji emoji-id="${id}">✨</tg-emoji>`);
    })
    .join('');

  return out;
}

// Build an inline button with icon_custom_emoji_id when configured + manual/default fallback emoji prefix when not
function makeBtn(
  slot: string,
  cleanLabel: string,
  fallbackEmoji: string,
  callbackData: string,
  style?: TgButtonStyle,
  emojiMap?: Record<string, BotCustomEmojiRow>,
): TgInlineBtn {
  const map = emojiMap ?? getEmojiMap();
  const entry = map[slot];
  const resolvedFallback = (entry?.fallback || '').trim() || fallbackEmoji;
  if (entry && /^\d{10,25}$/.test(entry.emoji_id)) {
    return {
      text: cleanLabel,
      callback_data: callbackData,
      icon_custom_emoji_id: entry.emoji_id,
      ...(style ? { style } : {}),
    };
  }
  const hasLeadingPictograph = /^\p{Extended_Pictographic}/u.test(cleanLabel.trim());
  return {
    text: resolvedFallback && !hasLeadingPictograph ? `${resolvedFallback} ${cleanLabel}` : cleanLabel,
    callback_data: callbackData,
    ...(style ? { style } : {}),
  };
}

function makeWebAppBtn(
  slot: string,
  cleanLabel: string,
  fallbackEmoji: string,
  webAppUrl: string,
  style?: TgButtonStyle,
  emojiMap?: Record<string, BotCustomEmojiRow>,
): TgInlineBtn {
  const map = emojiMap ?? getEmojiMap();
  const entry = map[slot];
  const resolvedFallback = (entry?.fallback || '').trim() || fallbackEmoji;
  if (entry && /^\d{10,25}$/.test(entry.emoji_id)) {
    return {
      text: cleanLabel,
      web_app: { url: webAppUrl },
      icon_custom_emoji_id: entry.emoji_id,
      ...(style ? { style } : {}),
    };
  }
  const hasLeadingPictograph = /^\p{Extended_Pictographic}/u.test(cleanLabel.trim());
  return {
    text: resolvedFallback && !hasLeadingPictograph ? `${resolvedFallback} ${cleanLabel}` : cleanLabel,
    web_app: { url: webAppUrl },
    ...(style ? { style } : {}),
  };
}

function resolveButtonTemplate(
  key: string,
  lang: 'en' | 'bn',
  defaultSlot: string,
  defaultFallback: string,
  emojiMap?: Record<string, BotCustomEmojiRow>,
): { text: string; customEmojiId?: string; fallback: string } {
  const map = emojiMap ?? getEmojiMap();
  let raw = getRawTemplateText(key, lang) || key;

  let overrideId: string | undefined;
  let overrideFb: string | undefined;

  // Check <tg-emoji emoji-id="...">fallback</tg-emoji>
  raw = raw.replace(/<tg-emoji\b[^>]*emoji-id=["']?(\d{10,25})["']?[^>]*>([\s\S]*?)<\/tg-emoji>/gi, (_m, id: string, fb: string) => {
    if (!overrideId) {
      overrideId = id;
      overrideFb = fb.trim() || undefined;
    }
    return '';
  });

  // Check {emoji:ID|fallback} or {id:ID|fallback}
  raw = raw.replace(/\{(?:emoji|id):(\d{10,25})(?:\|([^}]+))?\}/gi, (_m, id: string, fb?: string) => {
    if (!overrideId) {
      overrideId = id;
      overrideFb = fb?.trim() || undefined;
    }
    return '';
  });

  // Check {16-22 digits} or bare 16-22 digit custom emoji ID in button text
  raw = raw.replace(/\{(\d{15,22})\}/g, (_m, id: string) => {
    if (!overrideId) overrideId = id;
    return '';
  });
  raw = raw.replace(/\b(\d{15,22})\b/g, (id: string) => {
    if (!overrideId) overrideId = id;
    return '';
  });

  // Check {e:slotName} reference inside button template
  let resolvedSlot = defaultSlot;
  raw = raw.replace(/\{e:([a-z0-9_]+)\}/gi, (_m, slotName: string) => {
    resolvedSlot = slotName.toLowerCase();
    return '';
  });

  const cleanText = stripHtmlToPlain(raw).replace(/\s{2,}/g, ' ').trim() || key;
  const entry = map[resolvedSlot];
  const slotId = entry && /^\d{10,25}$/.test(entry.emoji_id) ? entry.emoji_id : undefined;
  const customEmojiId = overrideId || slotId;
  const fallback = overrideFb || (entry?.fallback || '').trim() || getSlotDefaultFallback(resolvedSlot, defaultFallback);

  return { text: cleanText, customEmojiId, fallback };
}

function makeTemplateBtn(
  key: string,
  defaultSlot: string,
  defaultFallback: string,
  callbackData: string,
  lang: 'en' | 'bn',
  style?: TgButtonStyle,
  emojiMap?: Record<string, BotCustomEmojiRow>,
): TgInlineBtn {
  const map = emojiMap ?? getEmojiMap();
  const cfg = resolveButtonTemplate(key, lang, defaultSlot, defaultFallback, map);
  if (cfg.customEmojiId) {
    return {
      text: cfg.text,
      callback_data: callbackData,
      icon_custom_emoji_id: cfg.customEmojiId,
      ...(style ? { style } : {}),
    };
  }
  const hasLeadingPictograph = /^\p{Extended_Pictographic}/u.test(cfg.text);
  return {
    text: cfg.fallback && !hasLeadingPictograph ? `${cfg.fallback} ${cfg.text}` : cfg.text,
    callback_data: callbackData,
    ...(style ? { style } : {}),
  };
}

function makeTemplateWebAppBtn(
  key: string,
  defaultSlot: string,
  defaultFallback: string,
  webAppUrl: string,
  lang: 'en' | 'bn',
  style?: TgButtonStyle,
  emojiMap?: Record<string, BotCustomEmojiRow>,
): TgInlineBtn {
  const map = emojiMap ?? getEmojiMap();
  const cfg = resolveButtonTemplate(key, lang, defaultSlot, defaultFallback, map);
  if (cfg.customEmojiId) {
    return {
      text: cfg.text,
      web_app: { url: webAppUrl },
      icon_custom_emoji_id: cfg.customEmojiId,
      ...(style ? { style } : {}),
    };
  }
  const hasLeadingPictograph = /^\p{Extended_Pictographic}/u.test(cfg.text);
  return {
    text: cfg.fallback && !hasLeadingPictograph ? `${cfg.fallback} ${cfg.text}` : cfg.text,
    web_app: { url: webAppUrl },
    ...(style ? { style } : {}),
  };
}

function getRawTemplateText(key: string, lang: 'en' | 'bn'): string {
  const saved = getBotMessageTemplates()[key];
  const meta = BOT_MESSAGE_TEMPLATES.find((m) => m.key === key);
  const raw = lang === 'bn' ? saved?.text_bn || meta?.defaultBn || '' : saved?.text_en || meta?.defaultEn || '';
  return raw;
}

function sanitizeBareAmpersands(text: string): string {
  return text.replace(/&(?!(?:amp|lt|gt|quot|#\d+|#x[0-9a-f]+);)/gi, '&amp;');
}

function renderBotTemplate(
  key: string,
  lang: 'en' | 'bn',
  vars: Record<string, string | number> = {},
  emojiMap?: Record<string, BotCustomEmojiRow>,
  depth = 0,
): string {
  const map = emojiMap ?? getEmojiMap();
  let out = getRawTemplateText(key, lang);
  if (!out) return '';

  // Resolve nested {brand} and {developer} automatically unless overridden in vars
  const mergedVars: Record<string, string | number> = { ...vars };
  if (depth < 2) {
    if (mergedVars.brand === undefined && key !== 'brand_name') {
      mergedVars.brand = escapeHtml(stripHtmlToPlain(getRawTemplateText('brand_name', lang)).trim() || '𝐓𝐑𝐀𝐃𝐄𝐑 𝐄𝐘𝐀𝐒𝐈𝐍 𝐗 𝐏𝐑𝐎');
    }
    if (mergedVars.developer === undefined && key !== 'developer_line') {
      mergedVars.developer = renderBotTemplate('developer_line', lang, { brand: mergedVars.brand || '𝐓𝐑𝐀𝐃𝐄𝐑 𝐄𝐘𝐀𝐒𝐈𝐍 𝐗 𝐏𝐑𝐎' }, map, depth + 1);
    }
  }

  // Replace {e:slot} emoji tokens dynamically
  out = out.replace(/\{e:([a-z0-9_]+)\}/gi, (_m, slotName: string) => {
    const slotKey = slotName.toLowerCase();
    return ce(slotKey, getSlotDefaultFallback(slotKey), map);
  });

  // Replace {varName} variables
  out = out.replace(/\{([a-z0-9_]+)\}/gi, (match, varName: string) => {
    if (Object.prototype.hasOwnProperty.call(mergedVars, varName)) {
      return String(mergedVars[varName]);
    }
    return match;
  });

  // Resolve inline {emoji:ID|fallback}, {id:ID}, or pasted bare 16-22 digit custom emoji IDs
  out = resolveInlineCustomEmojis(out);

  return sanitizeBareAmpersands(out);
}

function renderBotButtonLabel(key: string, lang: 'en' | 'bn', vars: Record<string, string | number> = {}, emojiMap?: Record<string, BotCustomEmojiRow>): string {
  return stripHtmlToPlain(renderBotTemplate(key, lang, vars, emojiMap)).trim() || key;
}

function getBotToken(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  return token && token.length > 10 ? token : null;
}

async function callTelegramApiRaw<T>(
  method: string,
  body?: Record<string, unknown>,
  timeoutMs = 32000,
): Promise<{ ok: boolean; result: T | null; description?: string; errorCode?: number }> {
  const token = getBotToken();
  if (!token) return { ok: false, result: null, description: 'Missing TELEGRAM_BOT_TOKEN' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const rawText = await res.text();
    let json: {
      ok: boolean;
      result?: T;
      error_code?: number;
      description?: string;
    };
    try {
      json = JSON.parse(rawText) as {
        ok: boolean;
        result?: T;
        error_code?: number;
        description?: string;
      };
    } catch {
      const desc = `HTTP ${res.status} non-JSON response`;
      if (method === 'getUpdates') {
        return { ok: false, result: null, description: 'POLL_TRANSIENT_RETRY' };
      }
      return { ok: false, result: null, errorCode: res.status, description: desc };
    }
    if (!json.ok) {
      if (json.error_code === 409) {
        throw new Error('TELEGRAM_CONFLICT_409');
      }
      const desc = json.description || `HTTP ${res.status}`;
      const lowerDesc = desc.toLowerCase();
      const isBenignAnswerError =
        method === 'answerCallbackQuery' &&
        (lowerDesc.includes('query is too old') || lowerDesc.includes('query id is invalid'));
      if (!lowerDesc.includes('message is not modified') && method !== 'setMessageReaction' && !isBenignAnswerError) {
        console.error(`[TelegramBot API] ${method} failed (${json.error_code ?? res.status}): ${desc}`);
      }
      return {
        ok: false,
        result: null,
        errorCode: json.error_code,
        description: desc,
      };
    }
    return { ok: true, result: json.result ?? null };
  } catch (err) {
    if (err instanceof Error && err.message === 'TELEGRAM_CONFLICT_409') {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'Network error';
    if (method === 'getUpdates') {
      return { ok: false, result: null, description: 'POLL_TRANSIENT_RETRY' };
    }
    if (method !== 'setMessageReaction') {
      console.error(`[TelegramBot API] ${method} exception: ${msg}`);
    }
    return { ok: false, result: null, description: msg };
  } finally {
    clearTimeout(timer);
  }
}

async function callTelegramApi<T>(method: string, body?: Record<string, unknown>): Promise<T | null> {
  const res = await callTelegramApiRaw<T>(method, body);
  return res.ok ? res.result : null;
}

function reactTelegramMessage(chatId: number, messageId: number, emoji: string): void {
  void callTelegramApiRaw('setMessageReaction', {
    chat_id: chatId,
    message_id: messageId,
    reaction: [{ type: 'emoji', emoji }],
    is_big: true,
  });
}

function maybeRecordEmojiFailure(htmlText: string, replyMarkup: Record<string, unknown> | undefined, desc?: string): void {
  if (!desc) return;
  const hasCustom = htmlText.includes('<tg-emoji') || JSON.stringify(replyMarkup ?? {}).includes('icon_custom_emoji_id');
  if (hasCustom && /emoji|document|icon|style|right|premium|fragment|custom_emoji|forbidden/i.test(desc)) {
    botState.lastEmojiError = desc;
  }
}

async function sendOrEditMessage(
  chatId: number,
  htmlText: string,
  replyMarkup?: Record<string, unknown>,
  editMessageId?: number,
  messageEffectId?: string,
): Promise<{ message_id?: number } | null> {
  const hasCustom = htmlText.includes('<tg-emoji') || JSON.stringify(replyMarkup ?? {}).includes('icon_custom_emoji_id');

  if (editMessageId) {
    const editRes = await callTelegramApiRaw<{ message_id?: number }>('editMessageText', {
      chat_id: chatId,
      message_id: editMessageId,
      text: htmlText,
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (editRes.ok) {
      if (hasCustom) botState.lastEmojiError = null;
      return editRes.result ?? { message_id: editMessageId };
    }
    if (editRes.description && editRes.description.toLowerCase().includes('message is not modified')) {
      return { message_id: editMessageId };
    }
    maybeRecordEmojiFailure(htmlText, replyMarkup, editRes.description);

    // Tier 2A edit: keep <tg-emoji> in text, strip button custom icons only
    const textEmojiEdit = await callTelegramApiRaw<{ message_id?: number }>('editMessageText', {
      chat_id: chatId,
      message_id: editMessageId,
      text: htmlText,
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: stripButtonCustomIcons(replyMarkup) } : {}),
    });
    if (textEmojiEdit.ok) {
      return textEmojiEdit.result ?? { message_id: editMessageId };
    }

    // Tier 2B edit: strip <tg-emoji> in text, keep button custom icons
    const btnEmojiEdit = await callTelegramApiRaw<{ message_id?: number }>('editMessageText', {
      chat_id: chatId,
      message_id: editMessageId,
      text: stripTgEmojiTags(htmlText),
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (btnEmojiEdit.ok) {
      return btnEmojiEdit.result ?? { message_id: editMessageId };
    }

    // Tier 3 edit: strip both custom emoji tags & button icons
    const safeEdit = await callTelegramApiRaw<{ message_id?: number }>('editMessageText', {
      chat_id: chatId,
      message_id: editMessageId,
      text: stripTgEmojiTags(htmlText),
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: stripButtonCustomIcons(replyMarkup) } : {}),
    });
    if (safeEdit.ok) {
      return safeEdit.result ?? { message_id: editMessageId };
    }
    if (safeEdit.description && safeEdit.description.toLowerCase().includes('message is not modified')) {
      return { message_id: editMessageId };
    }
    // Tier 4 edit: strip button style & custom icons
    const plainBtnEdit = await callTelegramApiRaw<{ message_id?: number }>('editMessageText', {
      chat_id: chatId,
      message_id: editMessageId,
      text: stripTgEmojiTags(htmlText),
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: stripButtonStylesAndIcons(replyMarkup) } : {}),
    });
    if (plainBtnEdit.ok) {
      return plainBtnEdit.result ?? { message_id: editMessageId };
    }
  }

  // Tier 1 send
  const sendRes = await callTelegramApiRaw<{ message_id?: number }>('sendMessage', {
    chat_id: chatId,
    text: htmlText,
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    ...(messageEffectId ? { message_effect_id: messageEffectId } : {}),
  });
  if (sendRes.ok) {
    if (hasCustom) botState.lastEmojiError = null;
    return sendRes.result;
  }
  maybeRecordEmojiFailure(htmlText, replyMarkup, sendRes.description);

  // Tier 2A send: keep <tg-emoji> in text, strip button custom icons
  const textOnlyRes = await callTelegramApiRaw<{ message_id?: number }>('sendMessage', {
    chat_id: chatId,
    text: htmlText,
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: stripButtonCustomIcons(replyMarkup) } : {}),
  });
  if (textOnlyRes.ok) return textOnlyRes.result;

  // Tier 2B send: strip <tg-emoji> in text, keep button custom icons
  const btnOnlyRes = await callTelegramApiRaw<{ message_id?: number }>('sendMessage', {
    chat_id: chatId,
    text: stripTgEmojiTags(htmlText),
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  if (btnOnlyRes.ok) return btnOnlyRes.result;

  // Tier 3 send: strip custom emoji tags/icons & message_effect_id
  const retryRes = await callTelegramApiRaw<{ message_id?: number }>('sendMessage', {
    chat_id: chatId,
    text: stripTgEmojiTags(htmlText),
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: stripButtonCustomIcons(replyMarkup) } : {}),
  });
  if (retryRes.ok) return retryRes.result;

  // Tier 4 send: strip button style & custom icons (keeps HTML)
  const safeStyledRes = await callTelegramApiRaw<{ message_id?: number }>('sendMessage', {
    chat_id: chatId,
    text: stripTgEmojiTags(htmlText),
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: stripButtonStylesAndIcons(replyMarkup) } : {}),
  });
  if (safeStyledRes.ok) return safeStyledRes.result;

  // Tier 5 send: plain text fallback
  const plainRes = await callTelegramApiRaw<{ message_id?: number }>('sendMessage', {
    chat_id: chatId,
    text: stripHtmlToPlain(htmlText),
    ...(replyMarkup ? { reply_markup: stripButtonStylesAndIcons(replyMarkup) } : {}),
  });
  if (plainRes.ok) return plainRes.result;

  return null;
}

async function sendTelegramPhotoPng(
  chatId: number,
  pngBuffer: Buffer,
  filename: string,
  htmlCaption: string,
  replyMarkup?: Record<string, unknown>,
  replyToMessageId?: number,
  messageEffectId?: string,
): Promise<{ ok: boolean; messageId: number | null }> {
  const token = getBotToken();
  if (!token) return { ok: false, messageId: null };

  const attemptSend = async (
    withEffect: boolean,
    withHtml: boolean,
    captionText: string,
    markup?: Record<string, unknown>,
  ) => {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', withHtml ? prepareTelegramPhotoCaption(captionText, 1000) : captionText.slice(0, 1000));
    if (withHtml) {
      form.append('parse_mode', 'HTML');
    }
    if (replyToMessageId) {
      form.append('reply_to_message_id', String(replyToMessageId));
    }
    if (withEffect && messageEffectId) {
      form.append('message_effect_id', messageEffectId);
    }
    if (markup) {
      form.append('reply_markup', JSON.stringify(markup));
    }
    form.append('photo', new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }), `${filename}.png`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      const json = (await res.json()) as {
        ok: boolean;
        error_code?: number;
        description?: string;
        result?: { message_id?: number };
      };
      if (!json.ok) {
        console.error(`[TelegramBot API] sendPhoto failed (${json.error_code ?? res.status}): ${json.description || 'Unknown'}`);
        maybeRecordEmojiFailure(captionText, markup, json.description);
      }
      return {
        ok: Boolean(json.ok),
        messageId: typeof json.result?.message_id === 'number' ? json.result.message_id : null,
      };
    } catch (err) {
      console.error(`[TelegramBot API] sendPhoto exception: ${err instanceof Error ? err.message : 'Unknown'}`);
      return { ok: false, messageId: null };
    } finally {
      clearTimeout(timer);
    }
  };

  const hasCustom = htmlCaption.includes('<tg-emoji') || JSON.stringify(replyMarkup ?? {}).includes('icon_custom_emoji_id');

  const first = await attemptSend(Boolean(messageEffectId), true, htmlCaption, replyMarkup);
  if (first.ok) {
    if (hasCustom) botState.lastEmojiError = null;
    return first;
  }

  if (messageEffectId) {
    const withoutEffect = await attemptSend(false, true, htmlCaption, replyMarkup);
    if (withoutEffect.ok) {
      if (hasCustom) botState.lastEmojiError = null;
      return withoutEffect;
    }
  }

  const textEmojiOnly = await attemptSend(false, true, htmlCaption, stripButtonCustomIcons(replyMarkup));
  if (textEmojiOnly.ok) return textEmojiOnly;

  const btnEmojiOnly = await attemptSend(false, true, stripTgEmojiTags(htmlCaption), replyMarkup);
  if (btnEmojiOnly.ok) return btnEmojiOnly;

  const withoutCustom = await attemptSend(false, true, stripTgEmojiTags(htmlCaption), stripButtonCustomIcons(replyMarkup));
  if (withoutCustom.ok) return withoutCustom;

  const withoutStyle = await attemptSend(false, true, stripTgEmojiTags(htmlCaption), stripButtonStylesAndIcons(replyMarkup));
  if (withoutStyle.ok) return withoutStyle;

  return attemptSend(false, false, stripHtmlToPlain(htmlCaption), stripButtonStylesAndIcons(replyMarkup));
}

// Bottom persistent bar: ONLY Start Bot (Sky Blue) & Get Unlimited (Green), supporting custom Premium Emoji icons & edited labels
function getBottomReplyKeyboard(lang: 'en' | 'bn' = 'en') {
  const emojiMap = getEmojiMap();
  const startCfg = resolveButtonTemplate('btn_start_bot', lang, 'brand', '⚡', emojiMap);
  const vipCfg = resolveButtonTemplate('btn_get_unlimited', lang, 'crown', '👑', emojiMap);

  const startHasEmoji = /^\p{Extended_Pictographic}/u.test(startCfg.text);
  const vipHasEmoji = /^\p{Extended_Pictographic}/u.test(vipCfg.text);

  const startBtn: TgReplyBtn = startCfg.customEmojiId
    ? { text: startCfg.text, style: 'primary', icon_custom_emoji_id: startCfg.customEmojiId }
    : { text: !startHasEmoji && startCfg.fallback ? `${startCfg.fallback} ${startCfg.text}` : startCfg.text, style: 'primary' };

  const vipBtn: TgReplyBtn = vipCfg.customEmojiId
    ? { text: vipCfg.text, style: 'success', icon_custom_emoji_id: vipCfg.customEmojiId }
    : { text: !vipHasEmoji && vipCfg.fallback ? `${vipCfg.fallback} ${vipCfg.text}` : vipCfg.text, style: 'success' };

  return {
    keyboard: [[startBtn, vipBtn]],
    resize_keyboard: true,
    is_persistent: true,
  };
}

// Layered color-graded inline tool grid inside chat (Admin Panel shown ONLY to Bot Owner)
function getToolsInlineKeyboard(lang: 'en' | 'bn', isOwner = false): { inline_keyboard: TgInlineBtn[][] } {
  const map = getEmojiMap();
  const miniAppUrl = getMiniAppUrl();
  const miniAppFutureUrl = getMiniAppTabUrl('FUTURE');
  const rows: TgInlineBtn[][] = [];

  if (miniAppUrl) {
    rows.push([
      makeTemplateWebAppBtn('btn_open_miniapp', 'miniapp', '🚀', miniAppUrl, lang, 'danger', map),
    ]);
  }

  const futureRow: TgInlineBtn[] = [
    makeTemplateBtn('btn_future_signal', 'future', '🔮', 'TOOL:FUTURE', lang, 'success', map),
  ];
  if (miniAppFutureUrl) {
    futureRow.push(
      makeTemplateWebAppBtn('btn_future_miniapp', 'miniapp_future', '📲', miniAppFutureUrl, lang, 'primary', map),
    );
  }

  rows.push(
    [
      makeTemplateBtn('btn_live_signal', 'live', '⚡', 'TOOL:LIVE', lang, 'primary', map),
      makeTemplateBtn('btn_auto_signal', 'auto', '🤖', 'TOOL:AUTO', lang, 'success', map),
    ],
    futureRow,
    [
      makeTemplateBtn('btn_checker', 'checker', '🔍', 'TOOL:CHECKER', lang, 'primary', map),
      makeTemplateBtn('btn_perf', 'perf', '🏆', 'TOOL:PERF', lang, 'primary', map),
    ],
    [
      makeTemplateBtn('btn_volatility', 'volatility', '📊', 'TOOL:VOLATILITY', lang, 'primary', map),
      makeTemplateBtn('btn_pulse', 'pulse', '📡', 'TOOL:PULSE', lang, 'primary', map),
    ],
    [
      makeTemplateBtn('btn_results', 'results', '📈', 'TOOL:RESULTS', lang, 'success', map),
    ],
    [
      makeTemplateBtn('btn_pair', 'pair', '🎯', 'TOOL:PAIR', lang, 'primary', map),
      makeTemplateBtn('btn_payouts', 'payout', '💰', 'TOOL:PAYOUTS', lang, 'primary', map),
    ],
    [
      makeTemplateBtn('btn_news', 'news', '📰', 'TOOL:NEWS', lang, 'primary', map),
      makeTemplateBtn('btn_aiscan', 'aiscan', '📸', 'TOOL:AISCAN', lang, 'primary', map),
    ],
    [
      makeTemplateBtn('btn_plans', 'crown', '👑', 'TOOL:PLANS', lang, 'success', map),
    ],
    [
      makeTemplateBtn('btn_settings', 'settings', '⚙️', 'TOOL:SETTINGS', lang, 'primary', map),
      makeTemplateBtn('btn_refresh_menu', 'refresh', '🔄', 'TOOL:MENU', lang, 'danger', map),
    ],
  );

  if (isOwner) {
    rows.push([
      makeTemplateBtn('btn_channel_auto', 'channel', '📢', 'ADMIN:CHANNELS', lang, 'primary', map),
      makeTemplateBtn('btn_owner_admin', 'shield', '🛡️', 'TOOL:ADMIN', lang, 'danger', map),
    ]);
  }

  return { inline_keyboard: rows };
}

function isMembershipActive(user: UserRow): boolean {
  return (
    user.membership_status === 'ACTIVE' &&
    user.membership_expires_at !== null &&
    user.membership_expires_at > Date.now()
  );
}

function getMtgLabel(user: UserRow): string {
  return (user.preferred_mtg ?? 1) === 1 ? '1-Step MTG' : 'No MTG';
}

function parseOwnerIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{4,20}$/.test(s));
}

export function getBotOwnerIds(): string[] {
  const set = new Set<string>([
    ...parseOwnerIds(process.env.OWNER_TELEGRAM_ID),
    ...parseOwnerIds(getBotSetting('bot_owner_tg_id')),
    ...parseOwnerIds(getBotSetting('emoji_owner_tg_id')),
  ]);
  return Array.from(set);
}

export function getBotOwnerId(): string | null {
  return getBotOwnerIds()[0] ?? null;
}

export function isBotOwner(tgId: string): boolean {
  return getBotOwnerIds().includes(tgId);
}

export async function syncOwnerTelegramCommands(ownerTgId?: string | null): Promise<void> {
  if (!getBotToken()) return;
  const targets = ownerTgId ? parseOwnerIds(ownerTgId) : getBotOwnerIds();
  for (const targetId of targets) {
    await callTelegramApiRaw('setMyCommands', {
      scope: { type: 'chat', chat_id: Number(targetId) },
      commands: [
        { command: 'start', description: 'Open TRADER EYASIN X PRO tools' },
        { command: 'profile', description: 'View membership status and signal accuracy' },
        { command: 'plans', description: 'View Weekly ($7) and Monthly ($15) plans' },
        { command: 'admin', description: 'Owner-Only Admin Panel' },
        { command: 'channels', description: 'Owner-Only Channel Auto Signal Manager' },
        { command: 'addchannel', description: 'Connect a Telegram channel for auto signals' },
        { command: 'emoji', description: 'Owner-Only Premium Emoji Studio' },
      ],
    });
  }
}

export async function setBotOwnerId(tgId: string): Promise<void> {
  setBotSetting('bot_owner_tg_id', tgId);
  setBotSetting('emoji_owner_tg_id', tgId);
  await syncOwnerTelegramCommands(tgId);
}

export async function addBotOwnerId(tgId: string): Promise<void> {
  if (!/^\d{4,20}$/.test(tgId)) return;
  const current = new Set<string>([
    ...parseOwnerIds(getBotSetting('bot_owner_tg_id')),
    ...parseOwnerIds(getBotSetting('emoji_owner_tg_id')),
    tgId,
  ]);
  const joined = Array.from(current).join(',');
  setBotSetting('bot_owner_tg_id', joined);
  setBotSetting('emoji_owner_tg_id', joined);
  await syncOwnerTelegramCommands(tgId);
}

function compareBestAnalysis(a: MarketAnalysisDiagnostics, b: MarketAnalysisDiagnostics): number {
  if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
  if (a.freshness.fresh !== b.freshness.fresh) return a.freshness.fresh ? -1 : 1;
  const aMtfAligned =
    (a.direction === 'CALL' && a.indicators.mtfTrend === 'BULLISH') ||
    (a.direction === 'PUT' && a.indicators.mtfTrend === 'BEARISH');
  const bMtfAligned =
    (b.direction === 'CALL' && b.indicators.mtfTrend === 'BULLISH') ||
    (b.direction === 'PUT' && b.indicators.mtfTrend === 'BEARISH');
  if (aMtfAligned !== bMtfAligned) return aMtfAligned ? -1 : 1;
  if (b.score !== a.score) return b.score - a.score;
  if (b.indicators.consensusPct !== a.indicators.consensusPct) return b.indicators.consensusPct - a.indicators.consensusPct;
  if (b.directionalMargin !== a.directionalMargin) return b.directionalMargin - a.directionalMargin;
  if (b.payout !== a.payout) return b.payout - a.payout;
  return a.freshness.lagSeconds - b.freshness.lagSeconds;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function animateTouchFrame(
  chatId: number,
  editMessageId: number | undefined,
  htmlFrame: string,
): Promise<number | undefined> {
  const res = await sendOrEditMessage(chatId, htmlFrame, undefined, editMessageId);
  return res?.message_id ?? editMessageId;
}

async function sendToolsMenu(
  chatId: number,
  lang: 'en' | 'bn',
  withBottomBar = false,
  user?: UserRow,
  editMessageId?: number,
): Promise<void> {
  const map = getEmojiMap();
  const brandIcon = ce('brand', '💎', map);
  const crownIcon = ce('crown', '👑', map);
  const liveIcon = ce('live', '⚡', map);
  const futureIcon = ce('future', '🔮', map);
  const settingsIcon = ce('settings', '⚙️', map);
  const resultsIcon = ce('results', '📊', map);
  const isOwner = user ? isBotOwner(user.telegram_id) : false;

  if (withBottomBar) {
    const startText = renderBotTemplate('welcome_banner', lang, {}, map);
    const bottomKb = getBottomReplyKeyboard(lang);
    const barRes = await callTelegramApiRaw('sendMessage', {
      chat_id: chatId,
      text: startText,
      parse_mode: 'HTML',
      reply_markup: bottomKb,
    });
    if (!barRes.ok) {
      const retryBar = await callTelegramApiRaw('sendMessage', {
        chat_id: chatId,
        text: stripTgEmojiTags(startText),
        parse_mode: 'HTML',
        reply_markup: stripButtonCustomIcons(bottomKb),
      });
      if (!retryBar.ok) {
        await callTelegramApiRaw('sendMessage', {
          chat_id: chatId,
          text: stripTgEmojiTags(startText),
          parse_mode: 'HTML',
          reply_markup: stripButtonStylesAndIcons(bottomKb),
        });
      }
    }
  }

  let cardHtml = `<blockquote><b>${brandIcon} ${escapeHtml(stripHtmlToPlain(getRawTemplateText('brand_name', lang)).trim() || '𝐓𝐑𝐀𝐃𝐄𝐑 𝐄𝐘𝐀𝐒𝐈𝐍 𝐗 𝐏𝐑𝐎')}</b></blockquote>`;
  if (user) {
    const q = getUserDailyQuota(user);
    const today = getUserTodayOutcomeSummary(user.telegram_id);
    const tfLabel = formatTimeframeLabel(user.preferred_tf || 60).toUpperCase();
    const filterLabel = user.preferred_market_filter || 'ALL';
    const mtgLabel = getMtgLabel(user);
    const quotaIcon = ce('quota', '🆓', map);
    const planLine = q.isPaid
      ? `${crownIcon} <b>𝐏𝐥𝐚𝐧 :</b> <code>${escapeHtml(user.membership_plan)} PRO</code> · ✨ <code>UNLIMITED</code>`
      : `${quotaIcon} <b>𝐏𝐥𝐚𝐧 :</b> <code>FREE</code> · ${liveIcon} 𝐋𝐢𝐯𝐞 <code>${q.liveRemaining}/${FREE_DAILY_LIMITS.LIVE}</code> · ${futureIcon} 𝐅𝐮𝐭𝐮𝐫𝐞 <code>${q.futureRemaining}/${FREE_DAILY_LIMITS.FUTURE}</code>`;
    const setupLine = `${settingsIcon} <b>𝐒𝐞𝐭𝐮𝐩 :</b> <code>${escapeHtml(tfLabel)}</code> · <code>${escapeHtml(filterLabel)}</code> · <code>${escapeHtml(mtgLabel)}</code>`;
    const todayLine = `${resultsIcon} <b>𝐓𝐨𝐝𝐚𝐲 :</b> <code>${today.wins}W - ${today.losses}L</code>`;
    cardHtml = renderBotTemplate('main_menu_card', lang, {
      plan_line: planLine,
      setup_line: setupLine,
      today_line: todayLine,
    }, map);
  }

  const promptLine = renderBotTemplate('main_menu_prompt', lang, {}, map);
  await sendOrEditMessage(chatId, `${cardHtml}\n\n${promptLine}`, getToolsInlineKeyboard(lang, isOwner), editMessageId);
}

async function sendMembershipGateMessage(
  chatId: number,
  user: UserRow,
  lang: 'en' | 'bn',
  reason?: 'LIVE_LIMIT' | 'FUTURE_LIMIT' | 'PRO_TOOL' | 'SUSPENDED',
  editMessageId?: number,
): Promise<void> {
  const isBn = lang === 'bn';
  const q = getUserDailyQuota(user);
  const map = getEmojiMap();
  const crownIcon = ce('crown', '👑', map);

  const header =
    reason === 'SUSPENDED'
      ? isBn
        ? '🚫 <b>আপনার অ্যাকাউন্ট সাসপেন্ড করা হয়েছে</b>'
        : '🚫 <b>Account Suspended</b>'
      : reason === 'LIVE_LIMIT'
        ? renderBotTemplate('quota_limit_live', lang, { limit: FREE_DAILY_LIMITS.LIVE }, map)
        : reason === 'FUTURE_LIMIT'
          ? renderBotTemplate('quota_limit_future', lang, { limit: FREE_DAILY_LIMITS.FUTURE }, map)
          : isBn
            ? `${crownIcon} <b>আনলিমিটেড প্রো মেম্বারশিপ প্ল্যান</b>`
            : `${crownIcon} <b>Unlimited Pro Membership Plans</b>`;

  const planCode = user.membership_plan === 'NONE' ? 'FREE' : user.membership_plan;
  const plansBody = renderBotTemplate(
    'plans_body',
    lang,
    {
      live_limit: FREE_DAILY_LIMITS.LIVE,
      future_limit: FREE_DAILY_LIMITS.FUTURE,
      weekly_price: MEMBERSHIP_PLANS.WEEKLY.priceUsd,
      monthly_price: MEMBERSHIP_PLANS.MONTHLY.priceUsd,
    },
    map,
  );

  const text = [
    `<blockquote>${header}`,
    `🆔 <b>𝐓𝐆 𝐈𝐃 :</b> <code>${escapeHtml(user.telegram_id)}</code>`,
    `${ce('shield', '🛡️', map)} <b>𝐒𝐭𝐚𝐭𝐮𝐬 :</b> <code>${escapeHtml(user.membership_status)}</code> · <code>${escapeHtml(planCode)}</code>`,
    `${ce('volatility', '📊', map)} <b>${isBn ? 'আজকের ফ্রি কোটা' : '𝐓𝐨𝐝𝐚𝐲 𝐐𝐮𝐨𝐭𝐚'} :</b> 𝐋𝐢𝐯𝐞 <code>${q.liveRemaining ?? '∞'}/${FREE_DAILY_LIMITS.LIVE}</code> · 𝐅𝐮𝐭𝐮𝐫𝐞 <code>${q.futureRemaining ?? '∞'}/${FREE_DAILY_LIMITS.FUTURE}</code></blockquote>`,
    '',
    plansBody,
  ].join('\n');

  const markup: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: [
      [
        makeBtn('brand', `𝐑𝐞𝐪𝐮𝐞𝐬𝐭 𝐖𝐞𝐞𝐤𝐥𝐲 ($${MEMBERSHIP_PLANS.WEEKLY.priceUsd})`, '💎', 'REQ_PLAN:WEEKLY', 'primary', map),
        makeBtn('crown', `𝐑𝐞𝐪𝐮𝐞𝐬𝐭 𝐌𝐨𝐧𝐭𝐡𝐥𝐲 ($${MEMBERSHIP_PLANS.MONTHLY.priceUsd})`, '👑', 'REQ_PLAN:MONTHLY', 'success', map),
      ],
      [makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)],
    ],
  };

  await sendOrEditMessage(chatId, text, markup, editMessageId);
}

async function sendSettingsMenu(chatId: number, user: UserRow, editMessageId?: number): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const tf = user.preferred_tf || 60;
  const filter = user.preferred_market_filter || 'ALL';
  const mtg = (user.preferred_mtg ?? 1) === 1 ? 1 : 0;
  const geminiOn = user.gemini_enabled === 1;
  const map = getEmojiMap();
  const settingsIcon = ce('settings', '⚙️', map);
  const shieldIcon = ce('shield', '🛡', map);
  const clockIcon = ce('clock', '⏱', map);
  const customCount = Object.keys(map).length;
  const devLine = renderBotTemplate('developer_line', lang, {}, map);

  const isOwner = isBotOwner(user.telegram_id);
  const text =
    lang === 'bn'
      ? [
          `<blockquote>${settingsIcon} <b>সেটিংস ও পছন্দসমূহ</b>`,
          '━━━━━━━━━━━━━━━',
          '🌐 <b>ভাষা :</b> <code>বাংলা</code>',
          `${clockIcon} <b>টাইমফ্রেম :</b> <code>${escapeHtml(formatTimeframeLabel(tf).toUpperCase())}</code>`,
          `📊 <b>মার্কেট ফিল্টার :</b> <code>${escapeHtml(filter)}</code>`,
          `${shieldIcon} <b>𝐌𝐓𝐆 মোড :</b> <code>${mtg === 1 ? '1-Step MTG' : 'No MTG'}</code>`,
          `✨ <b>𝐀𝐈 ইঞ্জিন :</b> <code>${geminiOn ? 'Gemini AI + Local (ON)' : 'Local 75-Strategy (OFF)'}</code>`,
          ...(isOwner ? [`✨ <b>𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢 :</b> <code>${customCount}/${BOT_EMOJI_SLOTS.length} টি সেট করা</code>`] : []),
          '━━━━━━━━━━━━━━━',
          `${devLine}</blockquote>`,
          '',
          '👇 <i>যেকোনো অপশন পরিবর্তন করতে ট্যাপ করুন:</i>',
        ].join('\n')
      : [
          `<blockquote>${settingsIcon} <b>𝐒𝐞𝐭𝐭𝐢𝐧𝐠𝐬 &amp; 𝐏𝐫𝐞𝐟𝐞𝐫𝐞𝐧𝐜𝐞𝐬</b>`,
          '━━━━━━━━━━━━━━━',
          '🌐 <b>𝐋𝐚𝐧𝐠𝐮𝐚𝐠𝐞 :</b> <code>English</code>',
          `${clockIcon} <b>𝐓𝐢𝐦𝐞𝐟𝐫𝐚𝐦𝐞 :</b> <code>${escapeHtml(formatTimeframeLabel(tf).toUpperCase())}</code>`,
          `📊 <b>𝐌𝐚𝐫𝐤𝐞𝐭 𝐅𝐢𝐥𝐭𝐞𝐫 :</b> <code>${escapeHtml(filter)}</code>`,
          `${shieldIcon} <b>𝐌𝐓𝐆 𝐌𝐨𝐝𝐞 :</b> <code>${mtg === 1 ? '1-Step MTG' : 'No MTG'}</code>`,
          `✨ <b>𝐀𝐈 𝐄𝐧𝐠𝐢𝐧𝐞 :</b> <code>${geminiOn ? 'Gemini AI + Local (ON)' : 'Local 75-Strategy (OFF)'}</code>`,
          ...(isOwner ? [`✨ <b>𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢𝐬 :</b> <code>${customCount}/${BOT_EMOJI_SLOTS.length} active</code>`] : []),
          '━━━━━━━━━━━━━━━',
          `${devLine}</blockquote>`,
          '',
          '👇 <i>𝐓𝐚𝐩 𝐚𝐧𝐲 𝐛𝐮𝐭𝐭𝐨𝐧 𝐛𝐞𝐥𝐨𝐰 𝐭𝐨 𝐮𝐩𝐝𝐚𝐭𝐞 𝐢𝐧𝐬𝐭𝐚𝐧𝐭𝐥𝐲 :</i>',
        ].join('\n');

  const inlineRows: TgInlineBtn[][] = [
    [
      { text: lang === 'en' ? '✓ 𝐄𝐧𝐠𝐥𝐢𝐬𝐡' : '𝐄𝐧𝐠𝐥𝐢𝐬𝐡', callback_data: 'SET_LANG:en', style: lang === 'en' ? 'success' : 'primary' },
      { text: lang === 'bn' ? '✓ বাংলা' : 'বাংলা', callback_data: 'SET_LANG:bn', style: lang === 'bn' ? 'success' : 'primary' },
    ],
    [
      { text: tf === 60 ? '✓ 𝐌𝟏' : '𝐌𝟏', callback_data: 'SET_TF:60', style: tf === 60 ? 'success' : 'primary' },
      { text: tf === 120 ? '✓ 𝐌𝟐' : '𝐌𝟐', callback_data: 'SET_TF:120', style: tf === 120 ? 'success' : 'primary' },
      { text: tf === 300 ? '✓ 𝐌𝟓' : '𝐌𝟓', callback_data: 'SET_TF:300', style: tf === 300 ? 'success' : 'primary' },
      { text: tf === 900 ? '✓ 𝐌𝟏𝟓' : '𝐌𝟏𝟓', callback_data: 'SET_TF:900', style: tf === 900 ? 'success' : 'primary' },
    ],
    [
      { text: filter === 'ALL' ? '✓ 𝐀𝐋𝐋' : '𝐀𝐋𝐋', callback_data: 'SET_FILTER:ALL', style: filter === 'ALL' ? 'success' : 'primary' },
      { text: filter === 'OTC' ? '✓ 𝐎𝐓𝐂' : '𝐎𝐓𝐂', callback_data: 'SET_FILTER:OTC', style: filter === 'OTC' ? 'success' : 'primary' },
      { text: filter === 'REAL' ? '✓ 𝐑𝐄𝐀𝐋' : '𝐑𝐄𝐀𝐋', callback_data: 'SET_FILTER:REAL', style: filter === 'REAL' ? 'success' : 'primary' },
    ],
    [
      { text: mtg === 1 ? '✓ 𝟏-𝐒𝐭𝐞𝐩 𝐌𝐓𝐆' : '𝟏-𝐒𝐭𝐞𝐩 𝐌𝐓𝐆', callback_data: 'SET_MTG:1', style: mtg === 1 ? 'success' : 'primary' },
      { text: mtg === 0 ? '✓ 𝐍𝐨 𝐌𝐓𝐆' : '𝐍𝐨 𝐌𝐓𝐆', callback_data: 'SET_MTG:0', style: mtg === 0 ? 'success' : 'primary' },
    ],
    [
      { text: geminiOn ? '✓ ✨ 𝐆𝐞𝐦𝐢𝐧𝐢 𝐀𝐈 (𝐎𝐍)' : '✨ 𝐆𝐞𝐦𝐢𝐧𝐢 𝐀𝐈 (𝐎𝐍)', callback_data: 'SET_GEMINI:1', style: geminiOn ? 'success' : 'primary' },
      { text: !geminiOn ? '✓ ⚙️ 𝐋𝐨𝐜𝐚𝐥 𝐎𝐧𝐥𝐲' : '⚙️ 𝐋𝐨𝐜𝐚𝐥 𝐎𝐧𝐥𝐲', callback_data: 'SET_GEMINI:0', style: !geminiOn ? 'success' : 'primary' },
    ],
  ];

  if (isOwner) {
    inlineRows.push([
      makeBtn('brand', lang === 'bn' ? '𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢 স্টুডিও' : '𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢 𝐒𝐭𝐮𝐝𝐢𝐨', '✨', 'TOOL:EMOJIS', 'success', map),
      makeBtn('shield', lang === 'bn' ? 'এডমিন প্যানেল' : '𝐀𝐝𝐦𝐢𝐧 𝐏𝐚𝐧𝐞𝐥', '🛡', 'TOOL:ADMIN', 'danger', map),
    ]);
  }

  inlineRows.push([makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)]);

  await sendOrEditMessage(chatId, text, { inline_keyboard: inlineRows }, editMessageId);
}

// Premium Emoji Studio inside Telegram Bot — strictly Owner-only
async function sendEmojiStudioMenu(chatId: number, user: UserRow, editMessageId?: number): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const tgId = user.telegram_id;
  const map = getEmojiMap();

  if (!isBotOwner(tgId)) {
    await sendToolsMenu(chatId, lang, false, user, editMessageId);
    return;
  }

  const activeSlot = pendingEmojiSlotByUser.get(tgId);
  const activeCount = Object.keys(map).length;
  const previewLine = BOT_EMOJI_SLOTS.slice(0, 10)
    .map((s) => ce(s.slot, s.defaultFallback, map))
    .join(' ');

  const text =
    lang === 'bn'
      ? [
          `<blockquote>✨ <b>প্রিমিয়াম ইমোজি স্টুডিও (${activeCount}/${BOT_EMOJI_SLOTS.length} সক্রিয়)</b>`,
          `🎨 <b>বর্তমান প্রিভিউ :</b> ${previewLine}</blockquote>`,
          '',
          activeSlot
            ? `🎯 <b>সিলেক্টেড স্লট :</b> <code>${escapeHtml(activeSlot)}</code>\n<i>এখন এই চ্যাটে আপনার পছন্দের ১টি Telegram Premium Emoji পাঠান!</i>`
            : '👇 <b>কিভাবে প্রিমিয়াম ইমোজি সেট করবেন (৩টি সহজ উপায়) :</b>\n• ১টি বা একাধিক <b>Telegram Premium Emoji</b> একসাথে চ্যাটে পাঠান — অটো সেট হয়ে যাবে!\n• অথবা আপনার ইমোজি প্যাকের লিংক পাঠান (যেমন: <code>t.me/addemoji/PackName</code>)\n• অথবা নিচের যেকোনো বাটন ট্যাপ করে আলাদা ইমোজি সেট করুন:',
        ].join('\n')
      : [
          `<blockquote>✨ <b>𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢 𝐒𝐭𝐮𝐝𝐢𝐨 (${activeCount}/${BOT_EMOJI_SLOTS.length} 𝐚𝐜𝐭𝐢𝐯𝐞)</b>`,
          `🎨 <b>𝐂𝐮𝐫𝐫𝐞𝐧𝐭 𝐏𝐫𝐞𝐯𝐢𝐞𝐰 :</b> ${previewLine}</blockquote>`,
          '',
          activeSlot
            ? `🎯 <b>𝐖𝐚𝐢𝐭𝐢𝐧𝐠 𝐟𝐨𝐫 𝐬𝐥𝐨𝐭 :</b> <code>${escapeHtml(activeSlot)}</code>\n<i>𝐒𝐞𝐧𝐝 𝐚𝐧𝐲 𝟏 𝐓𝐞𝐥𝐞𝐠𝐫𝐚𝐦 𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢 𝐢𝐧 𝐭𝐡𝐢𝐬 𝐜𝐡𝐚𝐭 𝐫𝐢𝐠𝐡𝐭 𝐧𝐨𝐰!</i>`
            : '👇 <b>𝟑 𝐄𝐚𝐬𝐲 𝐖𝐚𝐲𝐬 𝐭𝐨 𝐋𝐨𝐚𝐝 𝐘𝐨𝐮𝐫 𝐓𝐞𝐥𝐞𝐠𝐫𝐚𝐦 𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢𝐬 :</b>\n• 𝐒𝐞𝐧𝐝 <b>𝟏 𝐨𝐫 𝐦𝐮𝐥𝐭𝐢𝐩𝐥𝐞 𝐏𝐫𝐞𝐦𝐢𝐮𝐦 𝐄𝐦𝐨𝐣𝐢𝐬</b> 𝐝𝐢𝐫𝐞𝐜𝐭𝐥𝐲 𝐢𝐧 𝐜𝐡𝐚𝐭 — 𝐚𝐮𝐭𝐨-𝐦𝐚𝐩𝐩𝐞𝐝 𝐢𝐧𝐬𝐭𝐚𝐧𝐭𝐥𝐲!\n• 𝐎𝐫 𝐬𝐞𝐧𝐝 𝐚 𝐩𝐚𝐜𝐤 𝐥𝐢𝐧𝐤 (e.g. <code>t.me/addemoji/PackName</code>)\n• 𝐎𝐫 𝐭𝐚𝐩 𝐚𝐧𝐲 𝐬𝐥𝐨𝐭 𝐛𝐞𝐥𝐨𝐰 𝐭𝐨 𝐚𝐬𝐬𝐢𝐠𝐧 𝐚 𝐬𝐩𝐞𝐜𝐢𝐟𝐢𝐜 𝐛𝐮𝐭𝐭𝐨𝐧/𝐢𝐜𝐨𝐧:',
        ].join('\n');

  const rows: TgInlineBtn[][] = [];
  for (let i = 0; i < BOT_EMOJI_SLOTS.length; i += 2) {
    const pair = BOT_EMOJI_SLOTS.slice(i, i + 2).map((s) => {
      const assigned = Boolean(map[s.slot]);
      const isSelected = activeSlot === s.slot;
      const cleanName = s.label.replace(/^[^\w]+/, '').trim();
      return makeBtn(
        s.slot,
        isSelected ? `▶ ${cleanName}` : assigned ? `✓ ${cleanName}` : cleanName,
        s.defaultFallback,
        `EMOJI_SLOT:${s.slot}`,
        isSelected ? 'danger' : assigned ? 'success' : 'primary',
        map,
      );
    });
    rows.push(pair);
  }

  rows.push([
    makeBtn('brand', lang === 'bn' ? 'প্রিভিউ মেনু' : '𝐏𝐫𝐞𝐯𝐢𝐞𝐰 𝐌𝐞𝐧𝐮', '👀', 'TOOL:MENU', 'success', map),
    { text: lang === 'bn' ? '🗑 সব রিসেট' : '🗑 𝐑𝐞𝐬𝐞𝐭 𝐀𝐥𝐥', callback_data: 'EMOJI_RESET', style: 'danger' },
  ]);
  rows.push([makeTemplateBtn('btn_back', 'back', '⬅️', 'TOOL:SETTINGS', lang, 'danger', map)]);

  await sendOrEditMessage(chatId, text, { inline_keyboard: rows }, editMessageId);
}

// Step 1 of Live Signal flow: Select Market Type (OTC vs LIVE)
async function sendLiveMarketTypeMenu(chatId: number, user: UserRow, editMessageId?: number): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const tfLabel = formatTimeframeLabel(user.preferred_tf || 60).toUpperCase();
  const mtgLabel = getMtgLabel(user);
  const map = getEmojiMap();

  const text = renderBotTemplate(
    'market_type_menu',
    lang,
    {
      tf: escapeHtml(tfLabel),
      mtg: escapeHtml(mtgLabel),
    },
    map,
  );

  const markup: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: [
      [makeTemplateBtn('btn_otc_markets', 'otc', '🔥', 'LIVE_MKT:OTC', lang, 'primary', map)],
      [makeTemplateBtn('btn_real_markets', 'real_market', '📈', 'LIVE_MKT:REAL', lang, 'success', map)],
      [makeTemplateBtn('btn_settings', 'settings', '⚙️', 'TOOL:SETTINGS', lang, 'primary', map)],
      [makeTemplateBtn('btn_back', 'back', '⬅️', 'TOOL:MENU', lang, 'danger', map)],
    ],
  };

  await sendOrEditMessage(chatId, text, markup, editMessageId);
}

// Step 2 of Live Signal flow: Auto Detect #1 Pairs vs Select Manual Pairs
async function sendAnalysisModeMenu(
  chatId: number,
  user: UserRow,
  marketType: 'OTC' | 'REAL',
  editMessageId?: number,
): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const tfLabel = formatTimeframeLabel(user.preferred_tf || 60).toUpperCase();
  const mtgLabel = getMtgLabel(user);
  const marketLabel = marketType === 'OTC' ? 'OTC' : 'LIVE';
  const map = getEmojiMap();

  const text = renderBotTemplate(
    'analysis_mode_menu',
    lang,
    {
      market_label: marketLabel,
      tf: escapeHtml(tfLabel),
      mtg: escapeHtml(mtgLabel),
    },
    map,
  );

  const markup: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: [
      [makeTemplateBtn('btn_auto_detect_pairs', 'live', '⚡', `SCAN_AUTO:${marketType}`, lang, 'success', map)],
      [makeTemplateBtn('btn_manual_pairs', 'volatility', '📊', `PAIRS:${marketType}:0`, lang, 'primary', map)],
      [makeTemplateBtn('btn_back', 'back', '⬅️', 'TOOL:LIVE', lang, 'danger', map)],
    ],
  };

  await sendOrEditMessage(chatId, text, markup, editMessageId);
}

// Step 3a of Live Signal flow: Browse Manual Pairs sorted by highest payout
async function sendManualPairsGrid(
  chatId: number,
  user: UserRow,
  marketType: 'OTC' | 'REAL',
  page: number,
  editMessageId?: number,
): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const { markets } = await fetchMarkets();
  const filtered = markets.filter((m) => m.marketType === marketType).sort((a, b) => b.payout - a.payout);

  if (filtered.length === 0) {
    await sendOrEditMessage(
      chatId,
      lang === 'bn'
        ? `⚠️ <b>বর্তমানে কোনো ${marketType} পেয়ার চালু নেই।</b>`
        : `⚠️ <b>No active ${marketType} pairs available right now.</b>`,
      {
        inline_keyboard: [[makeBtn('back', 'Back', '⬅️', `LIVE_MKT:${marketType}`, 'danger', map)]],
      },
      editMessageId,
    );
    return;
  }

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = filtered.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const keyboardRows: TgInlineBtn[][] = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row: TgInlineBtn[] = slice.slice(i, i + 2).map((m) => ({
      text: `${m.name} (${m.payout}%)`,
      callback_data: `ANALYZE_PAIR:${m.symbol}`,
      style: m.payout >= 88 ? 'success' : m.payout >= 80 ? 'primary' : 'danger',
    }));
    keyboardRows.push(row);
  }

  const navRow: TgInlineBtn[] = [];
  if (safePage > 0) navRow.push({ text: '⬅️ 𝐏𝐫𝐞𝐯', callback_data: `PAIRS:${marketType}:${safePage - 1}`, style: 'primary' });
  if (safePage < totalPages - 1) navRow.push({ text: '𝐍𝐞𝐱𝐭 ➡️', callback_data: `PAIRS:${marketType}:${safePage + 1}`, style: 'primary' });
  if (navRow.length > 0) keyboardRows.push(navRow);

  keyboardRows.push([makeTemplateBtn('btn_back', 'back', '⬅️', `LIVE_MKT:${marketType}`, lang, 'danger', map)]);

  const highPayoutCount = filtered.filter((m) => m.payout >= 80).length;
  const volIcon = ce('volatility', '📊', map);
  const brandIcon = ce('brand', '💎', map);
  const text =
    lang === 'bn'
      ? [
          `<blockquote>${volIcon} <b>একটি ${marketType} পেয়ার নির্বাচন করুন</b>`,
          `${brandIcon} <b>মোট পেয়ার :</b> <code>${filtered.length}</code> · <b>80%+ পেআউট :</b> <code>${highPayoutCount}</code> · <b>পেজ :</b> <code>${safePage + 1}/${totalPages}</code></blockquote>`,
        ].join('\n')
      : [
          `<blockquote>${volIcon} <b>𝐒𝐞𝐥𝐞𝐜𝐭 𝐚 ${marketType} 𝐏𝐚𝐢𝐫</b>`,
          `${brandIcon} <b>𝐓𝐨𝐭𝐚𝐥 𝐏𝐚𝐢𝐫𝐬 :</b> <code>${filtered.length}</code> · <b>𝟖𝟎%+ 𝐏𝐚𝐲𝐨𝐮𝐭 :</b> <code>${highPayoutCount}</code> · <b>𝐏𝐚𝐠𝐞 :</b> <code>${safePage + 1}/${totalPages}</code></blockquote>`,
        ].join('\n');

  await sendOrEditMessage(chatId, text, { inline_keyboard: keyboardRows }, editMessageId);
}

function describeTrendSummary(a: MarketAnalysisDiagnostics): string {
  if (a.indicators.trendBias === 'BULLISH') return 'Uptrend';
  if (a.indicators.trendBias === 'BEARISH') return 'Downtrend';
  return 'Ranging';
}

function formatCompactNewsNote(rawNote: string): string {
  let clean = (rawNote || 'Neutral Macro')
    .replace(/^News\s+(?:Bullish|Bearish|Mixed|Neutral)\s*(?:\([^)]+\))?\s*:\s*/i, '')
    .replace(/\s*\((?:BULLISH|BEARISH)\)\s*$/i, '')
    .trim();
  if (!clean) clean = 'Safe · No Impact';
  if (clean.length > 42) {
    clean = `${clean.slice(0, 39).trim()}…`;
  }
  return clean;
}

function formatCompactAnalysisNote(best: MarketAnalysisDiagnostics, includeStrategies = true): string {
  const parts: string[] = [];
  if (includeStrategies) {
    parts.push(`${best.indicators.agreedStrategies}/${best.indicators.totalStrategies} (${best.indicators.consensusPct}%)`);
  }
  if (best.indicators.geminiVerified) {
    parts.push(`Gemini ${best.indicators.geminiVerdict || 'OK'}`);
  }
  const pattern = (best.indicators.patternDetected || 'Price Action').replace(/\s+Candles?/i, '');
  parts.push(pattern);
  parts.push(`ADX ${best.indicators.adx14.toFixed(0)}`);
  parts.push(`RSI ${best.indicators.rsi14.toFixed(0)}`);
  parts.push(`MTF ${best.indicators.mtfTrend}`);
  const out = parts.join(' · ');
  return out.length > 78 ? `${out.slice(0, 75).trim()}…` : out;
}

function buildSignalCaption(params: {
  best: MarketAnalysisDiagnostics;
  mode: 'AUTO' | 'MANUAL' | 'FUTURE';
  higherTfLabel?: string;
  entryTimeSec: number;
  mtgLabel: string;
  afterQuota: ReturnType<typeof getUserDailyQuota>;
  signalId: string;
  lang?: 'en' | 'bn';
}): string {
  const { best, mode, higherTfLabel, entryTimeSec, mtgLabel, afterQuota, signalId, lang = 'en' } = params;
  const map = getEmojiMap();
  const crownIcon = ce('crown', '👑', map);
  const quotaIcon = ce('quota', '🆓', map);
  const dirIcon =
    best.direction === 'CALL'
      ? `${ce('call', '🟢', map)} 𝐂𝐀𝐋𝐋 ▲`
      : `${ce('put', '🔴', map)} 𝐏𝐔𝐓 ▼`;

  const entryHHMM = formatBdHHMM(entryTimeSec);
  const tfText =
    mode === 'FUTURE' && higherTfLabel
      ? `${best.timeframeLabel.toUpperCase()}+${higherTfLabel.toUpperCase()}`
      : best.timeframeLabel.toUpperCase();

  const quotaLine = !afterQuota.isPaid
    ? mode === 'FUTURE'
      ? `${quotaIcon} <b>𝐅𝐫𝐞𝐞 𝐐𝐮𝐨𝐭𝐚 :</b> <code>${afterQuota.futureRemaining}/${FREE_DAILY_LIMITS.FUTURE}</code> 𝐅𝐮𝐭𝐮𝐫𝐞`
      : `${quotaIcon} <b>𝐅𝐫𝐞𝐞 𝐐𝐮𝐨𝐭𝐚 :</b> <code>${afterQuota.liveRemaining}/${FREE_DAILY_LIMITS.LIVE}</code> 𝐋𝐢𝐯𝐞`
    : `${crownIcon} <b>𝐏𝐥𝐚𝐧 :</b> <code>UNLIMITED PRO</code>`;

  const analysisNote = formatCompactAnalysisNote(best, true);
  const newsEmoji =
    best.indicators.fundamentalBias === 'BULLISH'
      ? ce('call', '🟢', map)
      : best.indicators.fundamentalBias === 'BEARISH'
        ? ce('put', '🔴', map)
        : ce('news', '📰', map);
  const newsLine = `${newsEmoji} <b>𝐍𝐞𝐰𝐬 :</b> <code>${escapeHtml(formatCompactNewsNote(best.indicators.fundamentalNote))}</code>`;
  const modeLabel = mode === 'FUTURE' ? '𝐅𝐔𝐓𝐔𝐑𝐄 𝐒𝐈𝐆𝐍𝐀𝐋' : mode === 'MANUAL' ? '𝐌𝐀𝐍𝐔𝐀𝐋 𝐒𝐈𝐆𝐍𝐀𝐋' : '𝐀𝐔𝐓𝐎 #𝟏 𝐒𝐈𝐆𝐍𝐀𝐋';

  return renderBotTemplate(
    'signal_card',
    lang,
    {
      mode: modeLabel,
      asset: escapeHtml(best.name),
      signal: dirIcon,
      trend: escapeHtml(describeTrendSummary(best)),
      score: best.score,
      category: best.category === 'SURE_SHOT' ? 'SURE SHOT' : 'STANDARD',
      agreed: best.indicators.agreedStrategies,
      total_strategies: best.indicators.totalStrategies,
      payout: best.payout,
      price: best.price.toFixed(best.precision),
      timeframe: escapeHtml(tfText),
      entry_time: escapeHtml(entryHHMM),
      mtg: escapeHtml(mtgLabel),
      id: escapeHtml(signalId),
      news: newsLine,
      analysis: escapeHtml(analysisNote),
      quota: quotaLine,
    },
    map,
  );
}

async function deliverQualifiedSignal(params: {
  chatId: number;
  user: UserRow;
  best: MarketAnalysisDiagnostics;
  mode: 'AUTO' | 'MANUAL' | 'FUTURE';
  tfSec: number;
  higherTf?: number;
  againCallback: string;
}): Promise<void> {
  const { chatId, user, best, mode, tfSec, higherTf, againCallback } = params;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  if (best.direction === 'NEUTRAL') return;

  await verifyLiveSignalWithGemini(best, mode, { geminiEnabled: user.gemini_enabled === 1 });

  const nowSec = Math.floor(Date.now() / 1000);
  const latestTime = best.freshness.latestCandleTime || 0;
  const entryTime = computeNextEntryCandleSec(latestTime, tfSec, nowSec);
  const prefix = mode === 'FUTURE' ? 'FUT' : mode === 'MANUAL' ? 'MAN' : 'SIG';
  const signalId = `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const svg = buildSignalScreenshot(best, signalId, entryTime);
  const pngBuffer = renderScreenshotPng(svg);

  const tfLabelFull =
    mode === 'FUTURE' && higherTf
      ? `${best.timeframeLabel} + ${formatTimeframeLabel(higherTf)} HTF`
      : best.timeframeLabel;

  insertSignal({
    id: signalId,
    telegram_id: user.telegram_id,
    mode,
    market_symbol: best.symbol,
    market_name: best.name,
    market_type: best.marketType,
    direction: best.direction,
    timeframe_sec: tfSec,
    timeframe_label: tfLabelFull,
    reference_price: best.price,
    precision: best.precision,
    payout: best.payout,
    score: best.score,
    category: best.category,
    indicators_json: JSON.stringify({
      breakdown: best.breakdown,
      indicators: best.indicators,
      supportingEvidence: best.supportingEvidence,
    }),
    screenshot_svg: svg,
    entry_candle_time: entryTime,
    expiry_candle_time: entryTime + tfSec,
    status: 'PENDING_VERIFICATION',
    created_at: Date.now(),
  });

  const afterQuota = getUserDailyQuota(user);
  const caption = buildSignalCaption({
    best,
    mode,
    higherTfLabel: higherTf ? formatTimeframeLabel(higherTf) : undefined,
    entryTimeSec: entryTime,
    mtgLabel: getMtgLabel(user),
    afterQuota,
    signalId,
    lang,
  });

  const map = getEmojiMap();
  const miniAppTargetUrl = mode === 'FUTURE' ? getMiniAppTabUrl('FUTURE') : getMiniAppUrl();
  const signalActionRows: TgInlineBtn[][] = [
    [makeTemplateBtn('btn_analysis_again', 'refresh', '🔄', againCallback, lang, 'success', map)],
    [
      makeTemplateBtn('btn_check_result', 'checker', '🔍', `CHECK_SIG:${signalId}`, lang, 'primary', map),
      makeTemplateBtn('btn_change_pair', 'volatility', '📊', 'TOOL:LIVE', lang, 'primary', map),
    ],
  ];
  if (miniAppTargetUrl) {
    signalActionRows.push([
      mode === 'FUTURE'
        ? makeTemplateWebAppBtn('btn_future_miniapp', 'miniapp_future', '📲', miniAppTargetUrl, lang, 'primary', map)
        : makeTemplateWebAppBtn('btn_open_miniapp', 'miniapp', '🚀', miniAppTargetUrl, lang, 'primary', map),
    ]);
  }
  signalActionRows.push([makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)]);
  const actionKeyboard: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: signalActionRows,
  };

  const sentPhoto = await sendTelegramPhotoPng(
    chatId,
    pngBuffer,
    `${best.symbol}_${signalId}`,
    caption,
    actionKeyboard,
  );

  if (sentPhoto.ok && sentPhoto.messageId) {
    setSignalTelegramMessage(signalId, chatId, sentPhoto.messageId);
    if (best.category === 'SURE_SHOT') {
      reactTelegramMessage(chatId, sentPhoto.messageId, '🔥');
    }
  } else if (!sentPhoto.ok) {
    const fallback = await sendOrEditMessage(chatId, caption, actionKeyboard);
    if (fallback?.message_id) {
      setSignalTelegramMessage(signalId, chatId, fallback.message_id);
    }
  }
}

async function runBotScanner(
  chatId: number,
  user: UserRow,
  mode: 'AUTO' | 'FUTURE',
  overrideFilter?: 'ALL' | 'OTC' | 'REAL',
  editMessageId?: number,
): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const quota = getUserDailyQuota(user);
  if (quota.isSuspended) {
    await sendMembershipGateMessage(chatId, user, lang, 'SUSPENDED', editMessageId);
    return;
  }
  if (!quota.isPaid) {
    if (mode === 'AUTO' && (quota.liveRemaining ?? 0) <= 0) {
      await sendMembershipGateMessage(chatId, user, lang, 'LIVE_LIMIT', editMessageId);
      return;
    }
    if (mode === 'FUTURE' && (quota.futureRemaining ?? 0) <= 0) {
      await sendMembershipGateMessage(chatId, user, lang, 'FUTURE_LIMIT', editMessageId);
      return;
    }
  }
  if (!isNxeConfigured()) {
    await sendOrEditMessage(
      chatId,
      lang === 'bn' ? '⚠️ <b>NXE_API_KEY সার্ভারে সেট করা নেই।</b>' : '⚠️ <b>NXE_API_KEY is not configured on the server.</b>',
      { inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]] },
      editMessageId,
    );
    return;
  }

  const tfSec = user.preferred_tf || 60;
  const marketFilter = overrideFilter || (user.preferred_market_filter as 'ALL' | 'OTC' | 'REAL') || 'ALL';
  const config = getScannerConfig();

  const quotaProgress = !quota.isPaid
    ? mode === 'FUTURE'
      ? `<code>${quota.futureUsedToday + 1}/${FREE_DAILY_LIMITS.FUTURE}</code> · <code>${(quota.futureRemaining ?? 1) - 1}</code> left after`
      : `<code>${quota.liveUsedToday + 1}/${FREE_DAILY_LIMITS.LIVE}</code> · <code>${(quota.liveRemaining ?? 1) - 1}</code> left after`
    : '<code>UNLIMITED PRO</code>';

  const frame1 = renderBotTemplate(
    'scan_progress_1',
    lang,
    {
      market_filter: escapeHtml(marketFilter),
      quota: quotaProgress,
    },
    map,
  );

  let statusMsgId = await animateTouchFrame(chatId, editMessageId, frame1);

  try {
    const { markets } = await fetchMarkets();
    const byType = markets.filter((m) => (marketFilter === 'ALL' ? true : m.marketType === marketFilter));
    const highPayout = byType.filter((m) => m.payout >= config.min_payout);
    const pool = (highPayout.length > 0 ? highPayout : byType).sort((a, b) => b.payout - a.payout);
    const target = mode === 'FUTURE' ? pool.slice(0, 24) : pool;
    const symbols = target.map((m) => m.symbol);

    const frame2 = renderBotTemplate(
      'scan_progress_2',
      lang,
      { count: target.length },
      map,
    );

    const higherTf = getHigherTimeframeSec(tfSec);
    const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
    let analyses: MarketAnalysisDiagnostics[] = [];
    if (mode === 'FUTURE') {
      const futureTargetMs = Date.now() + tfSec * 1000;
      const [baseMap, htfMap, updatedStatusId] = await Promise.all([
        fetchMultiCandles(symbols, tfSec, 150),
        fetchMultiCandles(symbols, higherTf, 70),
        animateTouchFrame(chatId, statusMsgId, frame2),
        getEconomicCalendar(false).catch(() => null),
      ]);
      statusMsgId = updatedStatusId ?? statusMsgId;
      for (const m of target) {
        const data = baseMap.get(m.symbol);
        if (!data) continue;
        const htf = htfMap.get(m.symbol);
        analyses.push(
          analyzeMarketCandles({
            market: m,
            candles: data.candles,
            precision: data.precision,
            currentPrice: data.price,
            tfSec,
            config,
            higherTfCandles: htf?.candles,
            cooldownLossAtMs: recentLossMap.get(m.symbol),
            targetTimestampMs: futureTargetMs,
          }),
        );
      }
      analyses.sort(compareBestAnalysis);
    } else {
      const [deepList, updatedStatusId] = await Promise.all([
        runDeepMultiPassAnalysis({
          markets: target,
          tfSec,
          config,
          fetchMultiCandlesFn: fetchMultiCandles,
          recentLossMap,
          candleLimit: 150,
          htfShortlistCount: 10,
        }),
        animateTouchFrame(chatId, statusMsgId, frame2),
      ]);
      statusMsgId = updatedStatusId ?? statusMsgId;
      analyses = deepList.sort(compareBestAnalysis);
    }

    const strictBest = analyses.find((a) => a.qualified && a.direction !== 'NEUTRAL') ?? null;
    const highConvictionFallback =
      strictBest ??
      (config.otc_strict_mode === 1
        ? null
        : analyses.find(
            (a) =>
              !recentLossMap.has(a.symbol) &&
              a.direction !== 'NEUTRAL' &&
              a.freshness.fresh &&
              a.completeness.valid &&
              a.indicators.volatilityRegime !== 'DEAD_FLAT' &&
              a.indicators.atrRatio <= 2.8 &&
              a.payout >= Math.max(40, config.min_payout - 10) &&
              a.directionalMargin >= 8 &&
              a.score >= Math.max(60, config.min_score - 12),
          ) ?? null);
    const best = highConvictionFallback;
    const againCallback = mode === 'FUTURE' ? 'TOOL:FUTURE' : overrideFilter ? `SCAN_AUTO:${overrideFilter}` : 'TOOL:AUTO';

    if (!best || best.direction === 'NEUTRAL') {
      const topDiag = [...analyses]
        .sort((a, b) => Number(b.freshness.fresh) - Number(a.freshness.fresh) || b.score - a.score)
        .slice(0, 4)
        .map((a) => `• <b>${escapeHtml(a.name)}</b> (<code>${a.payout}%</code>): Score <code>${a.score}</code> — <i>${escapeHtml(a.rejectionReasons[0] || 'Filtered')}</i>`)
        .join('\n');
      const msg = renderBotTemplate(
        'no_signal_auto',
        lang,
        {
          count: analyses.length,
          market_filter: escapeHtml(marketFilter),
          tf: escapeHtml(formatTimeframeLabel(tfSec).toUpperCase()),
          top_diagnostics: topDiag,
        },
        map,
      );

      const noSignalMiniAppUrl = mode === 'FUTURE' ? getMiniAppTabUrl('FUTURE') : getMiniAppUrl();
      const noSignalRows: TgInlineBtn[][] = [
        [makeTemplateBtn('btn_analysis_again', 'refresh', '🔄', againCallback, lang, 'success', map)],
      ];
      if (noSignalMiniAppUrl) {
        noSignalRows.push([
          mode === 'FUTURE'
            ? makeTemplateWebAppBtn('btn_future_miniapp', 'miniapp_future', '📲', noSignalMiniAppUrl, lang, 'primary', map)
            : makeTemplateWebAppBtn('btn_open_miniapp', 'miniapp', '🚀', noSignalMiniAppUrl, lang, 'primary', map),
        ]);
      }
      noSignalRows.push([makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)]);

      await sendOrEditMessage(
        chatId,
        msg,
        {
          inline_keyboard: noSignalRows,
        },
        statusMsgId,
      );
      return;
    }

    const frame3 = renderBotTemplate('scan_locked', lang, { asset: escapeHtml(best.name) }, map);
    statusMsgId = await animateTouchFrame(chatId, statusMsgId, frame3);

    await deliverQualifiedSignal({
      chatId,
      user,
      best,
      mode,
      tfSec,
      higherTf: mode === 'FUTURE' ? higherTf : undefined,
      againCallback,
    });

    if (statusMsgId) {
      void callTelegramApi('deleteMessage', { chat_id: chatId, message_id: statusMsgId });
    }
  } catch (err) {
    if (statusMsgId) {
      void callTelegramApi('deleteMessage', { chat_id: chatId, message_id: statusMsgId });
    }
    throw err;
  }
}

async function runManualPairSignal(
  chatId: number,
  user: UserRow,
  symbol: string,
  editMessageId?: number,
): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const quota = getUserDailyQuota(user);
  if (quota.isSuspended) {
    await sendMembershipGateMessage(chatId, user, lang, 'SUSPENDED', editMessageId);
    return;
  }
  if (!quota.isPaid && (quota.liveRemaining ?? 0) <= 0) {
    await sendMembershipGateMessage(chatId, user, lang, 'LIVE_LIMIT', editMessageId);
    return;
  }
  if (!isNxeConfigured()) {
    await sendOrEditMessage(
      chatId,
      lang === 'bn' ? '⚠️ <b>NXE_API_KEY সার্ভারে সেট করা নেই।</b>' : '⚠️ <b>NXE_API_KEY is not configured on the server.</b>',
      { inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]] },
      editMessageId,
    );
    return;
  }

  const { markets } = await fetchMarkets();
  const market = markets.find((m) => m.symbol === symbol);
  if (!market) {
    await sendOrEditMessage(
      chatId,
      `Pair <code>${escapeHtml(symbol)}</code> not found.`,
      { inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]] },
      editMessageId,
    );
    return;
  }

  const quotaProgress = !quota.isPaid
    ? `\n🆓 <code>${quota.liveUsedToday + 1}/${FREE_DAILY_LIMITS.LIVE}</code> · <code>${(quota.liveRemaining ?? 1) - 1}</code> left after`
    : `\n${ce('crown', '👑', map)} <code>UNLIMITED PRO</code>`;

  let statusMsgId = await animateTouchFrame(
    chatId,
    editMessageId,
    `${ce('live', '⚡', map)} <b>Analyzing ${escapeHtml(market.name)}...</b>\n<code>[█████░░░░░] 50%</code> · Fetching live candles${quotaProgress}`,
  );

  try {
    const tfSec = user.preferred_tf || 60;
    const higherTf = getHigherTimeframeSec(tfSec);
    const config = getScannerConfig();
    const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
    const [candleResp, htfResp] = await Promise.all([
      fetchCandles(symbol, tfSec, 150),
      fetchCandles(symbol, higherTf, 70).catch(() => null),
    ]);
    const analysis = analyzeMarketCandles({
      market,
      candles: candleResp.candles,
      precision: candleResp.precision,
      currentPrice: candleResp.price,
      tfSec,
      config,
      higherTfCandles: htfResp?.candles,
      cooldownLossAtMs: recentLossMap.get(symbol),
    });

    if (!analysis.qualified || analysis.direction === 'NEUTRAL') {
      const msg = renderBotTemplate(
        'no_signal_manual',
        lang,
        {
          asset: escapeHtml(analysis.name),
          score: analysis.score,
          min_score: config.min_score,
          payout: analysis.payout,
          reasons: escapeHtml(analysis.rejectionReasons.join(' · ') || 'No clear directional edge'),
        },
        map,
      );

      const manualMiniAppUrl = getMiniAppUrl();
      const manualNoSigRows: TgInlineBtn[][] = [
        [makeTemplateBtn('btn_analysis_again', 'refresh', '🔄', `ANALYZE_PAIR:${symbol}`, lang, 'success', map)],
        [makeTemplateBtn('btn_auto_detect_pairs', 'live', '⚡', `SCAN_AUTO:${market.marketType}`, lang, 'primary', map)],
        [makeTemplateBtn('btn_change_pair', 'volatility', '📊', `PAIRS:${market.marketType}:0`, lang, 'primary', map)],
      ];
      if (manualMiniAppUrl) {
        manualNoSigRows.push([
          makeTemplateWebAppBtn('btn_open_miniapp', 'miniapp', '🚀', manualMiniAppUrl, lang, 'primary', map),
        ]);
      }
      manualNoSigRows.push([makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)]);

      await sendOrEditMessage(
        chatId,
        msg,
        {
          inline_keyboard: manualNoSigRows,
        },
        statusMsgId,
      );
      return;
    }

    statusMsgId = await animateTouchFrame(
      chatId,
      statusMsgId,
      `${ce('pair', '🎯', map)} <b>Confirmed Setup: ${escapeHtml(analysis.name)}</b>\n<code>[██████████] 100%</code> · Generating HD Chart...`,
    );

    await deliverQualifiedSignal({
      chatId,
      user,
      best: analysis,
      mode: 'MANUAL',
      tfSec,
      againCallback: `ANALYZE_PAIR:${symbol}`,
    });

    if (statusMsgId) {
      void callTelegramApi('deleteMessage', { chat_id: chatId, message_id: statusMsgId });
    }
  } catch (err) {
    if (statusMsgId) {
      void callTelegramApi('deleteMessage', { chat_id: chatId, message_id: statusMsgId });
    }
    throw err;
  }
}

function computeEmaForChart(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function buildChannelInlineMarkup(): { inline_keyboard: TgInlineBtn[][] } | undefined {
  const botUsername = botState.botUsername;
  const map = getEmojiMap();
  const rows: TgInlineBtn[][] = [];
  if (botUsername) {
    const brandEntry = map.brand;
    const futureEntry = map.miniapp_future || map.future;
    const brandFallback = (brandEntry?.fallback || '💎').trim();
    const futureFallback = (futureEntry?.fallback || '🔮').trim();
    // Telegram Bot API 9.4 only renders icon_custom_emoji_id in Channels if the bot owns a Fragment Collectible Username.
    // Otherwise Telegram silently strips icon_custom_emoji_id while returning ok:true, leaving channel buttons with no emoji.
    const useChannelCustomButtonIcons = getBotSetting('channel_button_custom_icons') === '1';
    const brandCustom =
      useChannelCustomButtonIcons && brandEntry && /^\d{10,25}$/.test(brandEntry.emoji_id) ? brandEntry.emoji_id : undefined;
    const futureCustom =
      useChannelCustomButtonIcons && futureEntry && /^\d{10,25}$/.test(futureEntry.emoji_id) ? futureEntry.emoji_id : undefined;
    rows.push([
      brandCustom
        ? { text: `𝐎𝐩𝐞𝐧 @${botUsername}`, url: `https://t.me/${botUsername}`, icon_custom_emoji_id: brandCustom, style: 'success' }
        : { text: `${brandFallback} 𝐎𝐩𝐞𝐧 @${botUsername}`, url: `https://t.me/${botUsername}`, style: 'success' },
      futureCustom
        ? { text: '𝐅𝐮𝐭𝐮𝐫𝐞 𝐌𝐢𝐧𝐢 𝐀𝐩𝐩', url: `https://t.me/${botUsername}?start=future`, icon_custom_emoji_id: futureCustom, style: 'primary' }
        : { text: `${futureFallback} 𝐅𝐮𝐭𝐮𝐫𝐞 𝐌𝐢𝐧𝐢 𝐀𝐩𝐩`, url: `https://t.me/${botUsername}?start=future`, style: 'primary' },
    ]);
  }
  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
}

async function sendTradeResultCard(
  chatId: number,
  sig: SignalRow,
  lang: 'en' | 'bn',
  replyToMessageId?: number,
): Promise<void> {
  const map = getEmojiMap();
  const entryHHMM = formatBdHHMM(sig.entry_candle_time);
  const dirIcon =
    sig.direction === 'CALL'
      ? `${ce('call', '🟢', map)} 𝐂𝐀𝐋𝐋`
      : `${ce('put', '🔴', map)} 𝐏𝐔𝐓`;

  const outcomeShort: 'WIN' | 'LOSS' | 'DRAW' | 'MTG 1 WIN' =
    sig.status === 'ACCURATE'
      ? 'WIN'
      : sig.status === 'MTG_1_ACCURATE'
        ? 'MTG 1 WIN'
        : sig.status === 'DRAW'
          ? 'DRAW'
          : 'LOSS';

  const isWin = outcomeShort === 'WIN' || outcomeShort === 'MTG 1 WIN';

  const outcomeBanner =
    outcomeShort === 'WIN'
      ? renderBotTemplate('win_banner', lang, {}, map)
      : outcomeShort === 'MTG 1 WIN'
        ? renderBotTemplate('mtg_banner', lang, {}, map)
        : outcomeShort === 'DRAW'
          ? renderBotTemplate('draw_banner', lang, {}, map)
          : renderBotTemplate('loss_banner', lang, {}, map);

  const exitPrice = sig.mtg_1_price ?? sig.settlement_price ?? sig.reference_price;

  const caption = renderBotTemplate(
    'trade_result_card',
    lang,
    {
      outcome_banner: outcomeBanner,
      asset: escapeHtml(sig.market_name),
      signal: dirIcon,
      entry_time: escapeHtml(entryHHMM),
      entry_price: sig.reference_price.toFixed(sig.precision),
      exit_price: exitPrice.toFixed(sig.precision),
    },
    map,
  );

  let candles: Array<{ time: number; open: number; high: number; low: number; close: number }> = [];
  try {
    const resp = await fetchCandles(sig.market_symbol, sig.timeframe_sec, 60);
    candles = resp.candles;
  } catch {
    candles = [];
  }

  const closes = candles.map((c) => c.close);
  const ema9 = computeEmaForChart(closes, 9);
  const ema21 = computeEmaForChart(closes, 21);

  const svg = generateTradeResultScreenshotSvg({
    marketName: sig.market_name,
    direction: sig.direction,
    timeframeLabel: sig.timeframe_label,
    entryPrice: sig.reference_price,
    exitPrice,
    precision: sig.precision,
    outcomeLabel: outcomeShort,
    candles,
    ema9,
    ema21,
    targetCandleTime: sig.mtg_1_used === 1 ? sig.entry_candle_time + sig.timeframe_sec : sig.entry_candle_time,
    signalId: sig.id,
  });

  const pngBuffer = renderScreenshotPng(svg);
  const isChannelSignal = Boolean(sig.channel_id);
  const replyMarkup = isChannelSignal
    ? buildChannelInlineMarkup()
    : {
        inline_keyboard: [
          [makeBtn('live', lang === 'bn' ? 'পরের সেরা সিগন্যাল স্ক্যান' : '𝐒𝐜𝐚𝐧 𝐍𝐞𝐱𝐭 #𝟏 𝐒𝐢𝐠𝐧𝐚𝐥', '⚡', 'TOOL:AUTO', 'success', map)],
          [makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)],
        ],
      };

  const effectId = !isChannelSignal && isWin ? TG_EFFECT_WIN_CONFETTI : undefined;

  if (replyToMessageId && isWin && !isChannelSignal) {
    reactTelegramMessage(chatId, replyToMessageId, '🎉');
  }

  const sent = await sendTelegramPhotoPng(
    chatId,
    pngBuffer,
    `${sig.market_symbol}_RESULT_${sig.id}`,
    caption,
    replyMarkup,
    replyToMessageId,
    effectId,
  );

  if (!sent.ok) {
    await sendOrEditMessage(chatId, caption, replyMarkup, undefined, effectId);
  }

  markSignalTelegramResultSent(sig.id);
}

async function handleCheckSingleSignal(chatId: number, user: UserRow, signalId: string): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  await verifySignalsForUser(user.telegram_id);
  const sig = getSignalById(signalId);

  if (!sig || sig.telegram_id !== user.telegram_id) {
    await sendOrEditMessage(
      chatId,
      lang === 'bn' ? '⚠️ <b>সিগন্যাল রেকর্ড পাওয়া যায়নি।</b>' : '⚠️ <b>Signal record not found.</b>',
      {
        inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '➡️', 'TOOL:MENU', 'danger', map)]],
      },
    );
    return;
  }

  if (sig.status !== 'PENDING_VERIFICATION') {
    await sendTradeResultCard(chatId, sig, lang, sig.tg_message_id ?? undefined);
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const entryHHMM = formatBdHHMM(sig.entry_candle_time);
  const secsLeft = Math.max(0, sig.expiry_candle_time - nowSec);
  const waitText =
    lang === 'bn'
      ? `<blockquote>⏳ <b>${escapeHtml(sig.market_name)}</b> (<code>${sig.direction}</code> · <code>${entryHHMM}</code>)\nপ্রায় <code>${secsLeft}s</code> পর ক্যান্ডেল ক্লোজ হলে অটোমেটিক <b>WIN/LOSS</b> রেজাল্ট স্ক্রিনশট চলে আসবে।</blockquote>`
      : `<blockquote>⏳ <b>${escapeHtml(sig.market_name)}</b> (<code>${sig.direction}</code> · <code>${entryHHMM}</code>)\nWait ~<code>${secsLeft}s</code> — the <b>WIN/LOSS</b> Trade Result screenshot will auto-post once settled.</blockquote>`;

  await sendOrEditMessage(chatId, waitText, {
    inline_keyboard: [
      [makeBtn('checker', 'Refresh Result', '🔄', `CHECK_SIG:${sig.id}`, 'primary', map)],
      [makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '➡️', 'TOOL:MENU', 'danger', map)],
    ],
  });
}

async function handlePairInsight(
  chatId: number,
  user: UserRow,
  symbol?: string,
  editMessageId?: number,
): Promise<void> {
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  if (!isMembershipActive(user)) {
    await sendMembershipGateMessage(chatId, user, lang, 'PRO_TOOL', editMessageId);
    return;
  }

  const { markets } = await fetchMarkets();
  if (!symbol) {
    const topPairs = [...markets].sort((a, b) => b.payout - a.payout).slice(0, 10);
    const keyboardRows: TgInlineBtn[][] = [];
    for (let i = 0; i < topPairs.length; i += 2) {
      const row: TgInlineBtn[] = topPairs.slice(i, i + 2).map((m) => ({
        text: `${m.name} (${m.payout}%)`,
        callback_data: `PAIR:${m.symbol}`,
        style: m.payout >= 88 ? 'success' : 'primary',
      }));
      keyboardRows.push(row);
    }
    keyboardRows.push([makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]);
    await sendOrEditMessage(
      chatId,
      lang === 'bn'
        ? `<blockquote><b>${ce('pair', '🎯', map)} পেয়ার ইনসাইট</b>\n<i>বিশ্লেষণের জন্য একটি পেয়ার নির্বাচন করুন:</i></blockquote>`
        : `<blockquote><b>${ce('pair', '🎯', map)} Pair Insight</b>\n<i>Select a pair for deep technical insight:</i></blockquote>`,
      { inline_keyboard: keyboardRows },
      editMessageId,
    );
    return;
  }

  const market = markets.find((m) => m.symbol === symbol);
  if (!market) {
    await sendOrEditMessage(
      chatId,
      `Pair <code>${escapeHtml(symbol)}</code> not found.`,
      { inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]] },
      editMessageId,
    );
    return;
  }

  const activeEditId = await animateTouchFrame(
    chatId,
    editMessageId,
    `${ce('pair', '🎯', map)} <b>Inspecting ${escapeHtml(market.name)}...</b>\n<code>[██████░░░░] 65%</code>`,
  );

  const tfSec = user.preferred_tf || 60;
  const higherTf = getHigherTimeframeSec(tfSec);
  const config = getScannerConfig();
  const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
  const [candleResp, htfResp] = await Promise.all([
    fetchCandles(symbol, tfSec, 150),
    fetchCandles(symbol, higherTf, 70).catch(() => null),
  ]);
  const analysis = analyzeMarketCandles({
    market,
    candles: candleResp.candles,
    precision: candleResp.precision,
    currentPrice: candleResp.price,
    tfSec,
    config,
    higherTfCandles: htfResp?.candles,
    cooldownLossAtMs: recentLossMap.get(symbol),
  });

  if (analysis.direction !== 'NEUTRAL') {
    await verifyLiveSignalWithGemini(analysis, 'MANUAL', { geminiEnabled: user.gemini_enabled === 1 });
  }

  const caption = [
    `<b>${ce('pair', '🎯', map)} 𝐏𝐀𝐈𝐑 𝐈𝐍𝐒𝐈𝐆𝐇𝐓 — ${escapeHtml(analysis.name)}</b>`,
    `${ce('volatility', '📊', map)} <b>𝐒𝐢𝐠𝐧𝐚𝐥 :</b> <code>${analysis.direction}</code> · <code>${analysis.score}/100</code>`,
    `${ce('payout', '💰', map)} <b>𝐏𝐚𝐲𝐨𝐮𝐭 :</b> <code>${analysis.payout}%</code> · <b>𝐑𝐞𝐟 :</b> <code>${analysis.price.toFixed(analysis.precision)}</code>`,
    `${ce('results', '📈', map)} <b>𝐓𝐫𝐞𝐧𝐝 :</b> <code>${analysis.indicators.trendBias} / ${analysis.indicators.mtfTrend}</code>`,
    `<blockquote>${ce('analysis', '🧠', map)} <b>𝐀𝐧𝐚𝐥𝐲𝐬𝐢𝐬 :</b> <code>${escapeHtml(formatCompactAnalysisNote(analysis, false))}</code></blockquote>`,
    `${ce('news', '📰', map)} <b>𝐍𝐞𝐰𝐬 :</b> <code>${escapeHtml(formatCompactNewsNote(analysis.indicators.fundamentalNote))}</code>`,
  ].join('\n');

  const backMarkup: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: [[makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)]],
  };

  if (analysis.direction !== 'NEUTRAL') {
    const svg = buildSignalScreenshot(analysis, `INS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, Math.floor(Date.now() / 1000));
    const pngBuffer = renderScreenshotPng(svg);
    if (activeEditId) {
      void callTelegramApi('deleteMessage', { chat_id: chatId, message_id: activeEditId });
    }
    const sent = await sendTelegramPhotoPng(chatId, pngBuffer, `${analysis.symbol}_INSIGHT`, caption, backMarkup);
    if (sent.ok) return;
  }

  await sendOrEditMessage(chatId, caption, backMarkup, activeEditId);
}

async function dispatchTool(chatId: number, user: UserRow, tool: string, editMessageId?: number): Promise<void> {
  const tgId = user.telegram_id;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const menuBtn: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: [[makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)]],
  };

  if (tool === 'MENU') {
    await sendToolsMenu(chatId, lang, false, user, editMessageId);
    return;
  }

  if (tool === 'PLANS') {
    await sendMembershipGateMessage(chatId, user, lang, undefined, editMessageId);
    return;
  }

  if (tool === 'ADMIN') {
    if (!isBotOwner(tgId)) {
      await sendToolsMenu(chatId, lang, false, user, editMessageId);
      return;
    }
    await sendAdminDashboard(chatId, user, editMessageId);
    return;
  }

  if (tool === 'EMOJIS') {
    if (!isBotOwner(tgId)) {
      await sendToolsMenu(chatId, lang, false, user, editMessageId);
      return;
    }
    await sendEmojiStudioMenu(chatId, user, editMessageId);
    return;
  }

  if (tool === 'LIVE') {
    await sendLiveMarketTypeMenu(chatId, user, editMessageId);
    return;
  }

  if (tool === 'AUTO') {
    await runBotScanner(chatId, user, 'AUTO', undefined, editMessageId);
    return;
  }

  if (tool === 'FUTURE') {
    await runBotScanner(chatId, user, 'FUTURE', undefined, editMessageId);
    return;
  }

  if (tool === 'CHECKER') {
    const activeEditId = await animateTouchFrame(
      chatId,
      editMessageId,
      lang === 'bn'
        ? `${ce('checker', '🔍', map)} <b>সিগন্যাল রেজাল্ট যাচাই হচ্ছে...</b>\n<code>[██████░░░░] 60%</code>`
        : `${ce('checker', '🔍', map)} <b>Verifying Signal Outcomes...</b>\n<code>[██████░░░░] 60%</code>`,
    );
    const res = await verifySignalsForUser(tgId);
    const stats = getUserStats(tgId);
    const lines = [
      `<blockquote><b>${ce('checker', '🔍', map)} SIGNAL OUTCOME CHECKER</b>`,
      `✨ <b>Newly Verified:</b> <code>${res.verifiedCount}</code></blockquote>`,
      ...(res.results.length > 0
        ? res.results.map((r) => `• <b>${escapeHtml(r.market_name)}</b> (<code>${r.direction}</code>) → <code>${r.status}</code>`)
        : ['<i>No pending signals finished right now.</i>']),
      '',
      `${ce('volatility', '📊', map)} <b>Total:</b> <code>${stats.totalSignals}</code> · <b>Win:</b> <code>${stats.verifiedAccurate}</code> · <b>MTG 1:</b> <code>${stats.mtg1Accurate}</code> · <b>Loss:</b> <code>${stats.verifiedUnsuccessful}</code>`,
      `${ce('perf', '🏆', map)} <b>Accuracy:</b> <code>${stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—'}</code>`,
    ];
    await sendOrEditMessage(chatId, lines.join('\n'), menuBtn, activeEditId);
    return;
  }

  if (tool === 'VOLATILITY') {
    if (!isMembershipActive(user)) {
      await sendMembershipGateMessage(chatId, user, lang, 'PRO_TOOL', editMessageId);
      return;
    }
    const activeEditId = await animateTouchFrame(
      chatId,
      editMessageId,
      `${ce('volatility', '📊', map)} <b>Scanning Volatility Leaders...</b>\n<code>[██████░░░░] 60%</code>`,
    );
    const { markets } = await fetchMarkets();
    const sample = markets.slice(0, 15);
    const tfSec = user.preferred_tf || 60;
    const cfg = getScannerConfig();
    const multiMap = await fetchMultiCandles(sample.map((m) => m.symbol), tfSec, 80);
    const list = sample
      .map((m) => {
        const d = multiMap.get(m.symbol);
        return d ? analyzeMarketCandles({ market: m, candles: d.candles, precision: d.precision, currentPrice: d.price, tfSec, config: cfg }) : null;
      })
      .filter((x): x is MarketAnalysisDiagnostics => x !== null)
      .sort((a, b) => b.indicators.atrRatio - a.indicators.atrRatio)
      .slice(0, 8);

    const lines = [
      `<blockquote><b>${ce('volatility', '📊', map)} VOLATILITY SCANNER (${escapeHtml(formatTimeframeLabel(tfSec).toUpperCase())})</b></blockquote>`,
      ...list.map(
        (a) =>
          `• <b>${escapeHtml(a.name)}</b>: ATR <code>${a.indicators.atrRatio.toFixed(2)}x</code> · BB <code>${a.indicators.bbWidthPct.toFixed(3)}%</code> · <code>${a.payout}%</code>`,
      ),
    ];
    await sendOrEditMessage(chatId, lines.join('\n'), menuBtn, activeEditId);
    return;
  }

  if (tool === 'PULSE') {
    if (!isMembershipActive(user)) {
      await sendMembershipGateMessage(chatId, user, lang, 'PRO_TOOL', editMessageId);
      return;
    }
    const activeEditId = await animateTouchFrame(
      chatId,
      editMessageId,
      `${ce('pulse', '📡', map)} <b>Measuring Market Pulse...</b>\n<code>[██████░░░░] 60%</code>`,
    );
    const { markets } = await fetchMarkets();
    const sample = markets.slice(0, 15);
    const tfSec = user.preferred_tf || 60;
    const cfg = getScannerConfig();
    const multiMap = await fetchMultiCandles(sample.map((m) => m.symbol), tfSec, 80);
    let bull = 0;
    let bear = 0;
    let range = 0;
    for (const m of sample) {
      const d = multiMap.get(m.symbol);
      if (!d) continue;
      const a = analyzeMarketCandles({ market: m, candles: d.candles, precision: d.precision, currentPrice: d.price, tfSec, config: cfg });
      if (a.indicators.trendBias === 'BULLISH') bull += 1;
      else if (a.indicators.trendBias === 'BEARISH') bear += 1;
      else range += 1;
    }
    await sendOrEditMessage(
      chatId,
      [
        `<blockquote><b>${ce('pulse', '📡', map)} MARKET PULSE (${escapeHtml(formatTimeframeLabel(tfSec).toUpperCase())})</b>`,
        `${ce('call', '🟢', map)} <b>Bullish:</b> <code>${bull}</code> · ${ce('put', '🔴', map)} <b>Bearish:</b> <code>${bear}</code> · ⚪ <b>Ranging:</b> <code>${range}</code>`,
        `${ce('volatility', '📊', map)} <b>Sampled:</b> <code>${bull + bear + range}</code> markets</blockquote>`,
      ].join('\n'),
      menuBtn,
      activeEditId,
    );
    return;
  }

  if (tool === 'NEWS') {
    const activeEditId = await animateTouchFrame(
      chatId,
      editMessageId,
      lang === 'bn'
        ? '📰 <b>লাইভ ইকোনমিক নিউজ ও মার্কেট ডিরেকশন অ্যানালাইসিস হচ্ছে...</b>\n<code>[██████░░░░] 65%</code>'
        : '📰 <b>Analyzing Live Economic News & Currency Direction...</b>\n<code>[██████░░░░] 65%</code>',
    );
    const report = await getLiveNewsDirectionReport(true);
    const sections: string[] = [renderBotTemplate('news_header', lang, {}, map), ''];

    if (report.pairDirections.length > 0) {
      sections.push(`<b>🎯 ${lang === 'bn' ? 'নিউজ অনুযায়ী পেয়ার ডিরেকশন:' : 'News-Driven Pair Directions:'}</b>`);
      for (const p of report.pairDirections.slice(0, 6)) {
        const arrow = p.direction === 'CALL' ? '🟢 CALL ▲' : '🔴 PUT ▼';
        sections.push(`• <b>${escapeHtml(p.symbol)}</b> → <b>${arrow}</b> (<code>${p.conviction}%</code>)\n   <i>${escapeHtml(p.summary)}</i>`);
      }
      sections.push('');
    } else {
      sections.push(
        lang === 'bn'
          ? '<i>ℹ️ সাম্প্রতিক ২৪ ঘণ্টায় কোনো বড় ডেটা রিলিজ না থাকায় পেয়ারগুলো টেকনিক্যাল স্ট্রাকচারে চলছে।</i>\n'
          : '<i>ℹ️ No strong macro divergence in the last 16h — pairs are following technical price action.</i>\n',
      );
    }

    if (report.currencyScores.length > 0) {
      sections.push(`<b>💱 ${lang === 'bn' ? 'কারেন্সি শক্তি:' : 'Currency Strength:'}</b>`);
      sections.push(
        report.currencyScores
          .slice(0, 5)
          .map((c) => `${c.flag} <b>${c.currency}</b>: <code>${c.bias}</code>`)
          .join(' · '),
      );
      sections.push('');
    }

    if (report.upcomingHighImpact.length > 0) {
      sections.push(`<b>⚠️ ${lang === 'bn' ? 'আসন্ন হাই-ইমপ্যাক্ট নিউজ (ট্রেড সতর্কতা ±25m):' : 'Upcoming High-Impact News (±25m Blackout):'}</b>`);
      for (const ev of report.upcomingHighImpact.slice(0, 4)) {
        const when = ev.minutesAway > 0 ? `in ${ev.minutesAway}m` : `${Math.abs(ev.minutesAway)}m ago`;
        sections.push(`• ${ev.flag} <b>${escapeHtml(ev.currency)}</b> · ${escapeHtml(ev.title)} — <code>${escapeHtml(ev.timeLabel)}</code> (<code>${when}</code>)`);
      }
    }

    const newsMiniUrl = getMiniAppTabUrl('NEWS');
    const newsKeyboard: TgInlineBtn[][] = [
      ...(newsMiniUrl
        ? [[makeTemplateWebAppBtn('btn_news_miniapp', 'news', '📰', newsMiniUrl, lang, 'primary', map)]]
        : []),
      [
        makeBtn('refresh', lang === 'bn' ? 'রিফ্রেশ নিউজ' : '𝐑𝐞𝐟𝐫𝐞𝐬𝐡 𝐍𝐞𝐰𝐬', '🔄', 'TOOL:NEWS', 'success', map),
        makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map),
      ],
    ];
    await sendOrEditMessage(chatId, sections.join('\n'), { inline_keyboard: newsKeyboard }, activeEditId);
    return;
  }

  if (tool === 'AISCAN') {
    const aiMiniUrl = getMiniAppTabUrl('AISCAN');
    const isPaid = isMembershipActive(user) || isBotOwner(user.telegram_id);
    const body = renderBotTemplate(isPaid ? 'ai_scan_prompt_pro' : 'ai_scan_prompt_free', lang, {}, map);
    const aiKeyboard: TgInlineBtn[][] = [
      ...(aiMiniUrl ? [[makeTemplateWebAppBtn('btn_aiscan_miniapp', 'miniapp_ai', '🤖', aiMiniUrl, lang, 'primary', map)]] : []),
      ...(!isPaid ? [[makeTemplateBtn('btn_plans', 'crown', '👑', 'TOOL:PLANS', lang, 'success', map)]] : []),
      [makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)],
    ];
    await sendOrEditMessage(chatId, body, { inline_keyboard: aiKeyboard }, editMessageId);
    return;
  }

  if (tool === 'PAIR') {
    await handlePairInsight(chatId, user, undefined, editMessageId);
    return;
  }

  if (tool === 'PAYOUTS') {
    const activeEditId = await animateTouchFrame(
      chatId,
      editMessageId,
      `${ce('payout', '💰', map)} <b>Loading Top Live Payouts...</b>\n<code>[██████░░░░] 60%</code>`,
    );
    const { markets } = await fetchMarkets();
    const top = [...markets].sort((a, b) => b.payout - a.payout).slice(0, 15);
    const lines = [
      `<blockquote><b>${ce('payout', '💰', map)} LIVE PAYOUTS (${markets.length} Active Pairs)</b></blockquote>`,
      ...top.map((m) => `• <b>${escapeHtml(m.name)}</b> (<code>${m.marketType}</code>) — <code>${m.payout}%</code>`),
    ];
    await sendOrEditMessage(chatId, lines.join('\n'), menuBtn, activeEditId);
    return;
  }

  if (tool === 'RESULTS' || tool === 'PERF') {
    const activeEditId = await animateTouchFrame(
      chatId,
      editMessageId,
      lang === 'bn'
        ? `${ce('results', '📈', map)} <b>আপনার পারফরম্যান্স ও রেজাল্ট লোড হচ্ছে...</b>`
        : `${ce('results', '📈', map)} <b>Loading Performance &amp; Results...</b>`,
    );
    await verifySignalsForUser(tgId);
    const freshUser = getUserByTelegramId(tgId) || user;
    const quota = getUserDailyQuota(freshUser);
    const stats = getUserStats(tgId);
    const recent = getUserSignals(tgId, 4);
    const expiry = freshUser.membership_expires_at
      ? formatBdDateTime(freshUser.membership_expires_at)
      : 'None';

    const devLine = renderBotTemplate('developer_line', lang, {}, map);
    const brandPlain = escapeHtml(stripHtmlToPlain(getRawTemplateText('brand_name', lang)).trim() || '𝐓𝐑𝐀𝐃𝐄𝐑 𝐄𝐘𝐀𝐒𝐈𝐍 𝐗 𝐏𝐑𝐎');
    const displayUser = freshUser.username ? `@${freshUser.username}` : freshUser.first_name || tgId;
    const lines = [
      `<blockquote><b>${ce('results', '📈', map)} ${brandPlain} — 𝐑𝐄𝐒𝐔𝐋𝐓𝐒</b>`,
      `👤 <b>𝐔𝐬𝐞𝐫 :</b> ${escapeHtml(displayUser)}`,
      `${ce('crown', '👑', map)} <b>𝐏𝐥𝐚𝐧 :</b> <code>${escapeHtml(freshUser.membership_plan === 'NONE' ? 'FREE' : freshUser.membership_plan)}</code> · <code>${escapeHtml(freshUser.membership_status)}</code>`,
      ...(quota.isPaid
        ? [`${ce('clock', '🕒', map)} <b>𝐄𝐱𝐩𝐢𝐫𝐲 :</b> <code>${escapeHtml(expiry)}</code>`]
        : [`${ce('quota', '🆓', map)} <b>𝐐𝐮𝐨𝐭𝐚 :</b> 𝐋𝐢𝐯𝐞 <code>${quota.liveRemaining}/${FREE_DAILY_LIMITS.LIVE}</code> · 𝐅𝐮𝐭𝐮𝐫𝐞 <code>${quota.futureRemaining}/${FREE_DAILY_LIMITS.FUTURE}</code>`]),
      '</blockquote>',
      '',
      `${ce('volatility', '📊', map)} <b>𝐓𝐨𝐭𝐚𝐥 :</b> <code>${stats.totalSignals}</code> · ${ce('pair', '🎯', map)} <b>𝐀𝐜𝐜𝐮𝐫𝐚𝐜𝐲 :</b> <code>${stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—'}</code>`,
      `${ce('win', '🏆', map)} <b>𝐖𝐢𝐧 :</b> <code>${stats.verifiedAccurate}</code> · ${ce('loss', '💔', map)} <b>𝐋𝐨𝐬𝐬 :</b> <code>${stats.verifiedUnsuccessful}</code> · ${ce('draw', '⚖️', map)} <b>𝐃𝐫𝐚𝐰 :</b> <code>${stats.drawSignals}</code>`,
      `${ce('shield', '🛡', map)} <b>𝐌𝐓𝐆 𝟏 :</b> <code>${stats.mtg1Accurate}/${stats.mtg1Total}</code> · ${ce('live', '⚡', map)} <b>𝐒𝐮𝐫𝐞 𝐒𝐡𝐨𝐭 :</b> <code>${stats.sureShotAccurate}/${stats.sureShotTotal}</code>`,
      ...(recent.length > 0
        ? [
            '',
            `${ce('clock', '🕒', map)} <b>𝐑𝐞𝐜𝐞𝐧𝐭 :</b>`,
            ...recent.map((r) => `• <b>${escapeHtml(r.market_name)}</b> <code>${r.direction}</code> → <code>${r.status}</code>`),
          ]
        : []),
      '',
      devLine,
    ];
    await sendOrEditMessage(chatId, lines.join('\n'), menuBtn, activeEditId);
    return;
  }

  if (tool === 'SETTINGS') {
    await sendSettingsMenu(chatId, user, editMessageId);
  }
}

// ============================================================================
// OWNER-ONLY TELEGRAM ADMIN PANEL (completely hidden from non-owners)
// ============================================================================

async function sendAdminDashboard(chatId: number, user: UserRow, editMessageId?: number): Promise<void> {
  if (!isBotOwner(user.telegram_id)) return;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const summary = getPlatformSummary();
  const cfg = getScannerConfig();
  const settled = summary.totalWins + summary.totalLosses;
  const winRate = settled > 0 ? `${((summary.totalWins / settled) * 100).toFixed(1)}%` : '—';

  const channels = listSignalChannels();
  const activeChannels = channels.filter((c) => c.is_admin === 1 && c.enabled === 1).length;

  const text =
    lang === 'bn'
      ? [
          `<blockquote><b>🛡 ওনার এডমিন প্যানেল — TRADER EYASIN X PRO</b>`,
          `👑 <b>Owner TG ID:</b> <code>${escapeHtml(user.telegram_id)}</code></blockquote>`,
          '',
          `👥 <b>মোট ইউজার:</b> <code>${summary.totalUsers}</code> · <b>PRO Active:</b> <code>${summary.activeProUsers}</code> · <b>Suspended:</b> <code>${summary.suspendedUsers}</code>`,
          `📢 <b>Channel Auto Signal:</b> <code>${activeChannels} Active</code> / <code>${channels.length} Total</code>`,
          `💳 <b>Pending Payments:</b> <code>${summary.pendingPayments}</code>`,
          `📊 <b>মোট সিগন্যাল:</b> <code>${summary.totalSignals}</code> · <b>W/L:</b> <code>${summary.totalWins}W - ${summary.totalLosses}L</code> (<code>${winRate}</code>)`,
          `⚙️ <b>স্ক্যানার রুলস:</b> Score ≥ <code>${cfg.min_score}</code> · Payout ≥ <code>${cfg.min_payout}%</code> · MTG1: <code>${cfg.allow_mtg1 ? 'ON' : 'OFF'}</code>`,
          '',
          '<i>⚡ কুইক কমান্ড: /addchannel @username · /activate &lt;tg_id&gt; WEEKLY|MONTHLY</i>',
        ].join('\n')
      : [
          `<blockquote><b>🛡 Owner Admin Panel — TRADER EYASIN X PRO</b>`,
          `👑 <b>Owner TG ID:</b> <code>${escapeHtml(user.telegram_id)}</code></blockquote>`,
          '',
          `👥 <b>Total Users:</b> <code>${summary.totalUsers}</code> · <b>Active PRO:</b> <code>${summary.activeProUsers}</code> · <b>Suspended:</b> <code>${summary.suspendedUsers}</code>`,
          `📢 <b>Channel Auto Signal:</b> <code>${activeChannels} Active</code> / <code>${channels.length} Total</code>`,
          `💳 <b>Pending Payments:</b> <code>${summary.pendingPayments}</code>`,
          `📊 <b>Total Signals:</b> <code>${summary.totalSignals}</code> · <b>W/L:</b> <code>${summary.totalWins}W - ${summary.totalLosses}L</code> (<code>${winRate}</code>)`,
          `⚙️ <b>Scanner Rules:</b> Score ≥ <code>${cfg.min_score}</code> · Payout ≥ <code>${cfg.min_payout}%</code> · MTG1: <code>${cfg.allow_mtg1 ? 'ON' : 'OFF'}</code>`,
          '',
          '<i>⚡ Shortcuts: /addchannel @username · /activate &lt;tg_id&gt; WEEKLY|MONTHLY</i>',
        ].join('\n');

  const markup: { inline_keyboard: TgInlineBtn[][] } = {
    inline_keyboard: [
      [
        makeBtn(
          'auto',
          lang === 'bn'
            ? `চ্যানেল অটো সিগন্যাল (${activeChannels}/${channels.length})`
            : `Channel Auto Signal (${activeChannels}/${channels.length})`,
          '📢',
          'ADMIN:CHANNELS',
          activeChannels > 0 ? 'success' : 'primary',
          map,
        ),
      ],
      [
        makeBtn(
          'payout',
          lang === 'bn'
            ? `পেমেন্ট রিকোয়েস্ট (${summary.pendingPayments})`
            : `Pending Payments (${summary.pendingPayments})`,
          '💳',
          'ADMIN:PAYS:0',
          summary.pendingPayments > 0 ? 'success' : 'primary',
          map,
        ),
      ],
      [
        makeBtn('results', lang === 'bn' ? 'ইউজার ম্যানেজার' : 'Users Manager', '👥', 'ADMIN:USERS:0', 'primary', map),
        makeBtn('settings', lang === 'bn' ? 'কোয়ালিটি রুলস' : 'Scanner Rules', '⚙️', 'ADMIN:CFG', 'primary', map),
      ],
      [
        makeBtn('brand', lang === 'bn' ? 'Premium Emoji স্টুডিও' : 'Premium Emoji Studio', '✨', 'TOOL:EMOJIS', 'success', map),
      ],
      [makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)],
    ],
  };

  await sendOrEditMessage(chatId, text, markup, editMessageId);
}

async function sendAdminPayments(chatId: number, user: UserRow, page = 0, editMessageId?: number): Promise<void> {
  if (!isBotOwner(user.telegram_id)) return;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const all = adminListPaymentRecords(150);
  const pending = all.filter((p) => p.status === 'PENDING_VERIFICATION');

  const pageSize = 4;
  const totalPages = Math.max(1, Math.ceil(pending.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = pending.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const lines: string[] = [
    `<blockquote><b>💳 ${lang === 'bn' ? 'পেন্ডিং পেমেন্ট রিকোয়েস্ট' : 'Pending Payment Requests'} (${pending.length})</b>`,
    `📄 <b>Page:</b> <code>${safePage + 1}/${totalPages}</code></blockquote>`,
    '',
  ];

  const rows: TgInlineBtn[][] = [];
  if (slice.length === 0) {
    lines.push(lang === 'bn' ? '✅ <i>কোনো পেন্ডিং পেমেন্ট রিকোয়েস্ট নেই।</i>' : '✅ <i>No pending payment requests right now.</i>');
    const recent = all.slice(0, 4);
    if (recent.length > 0) {
      lines.push('', '<b>🕒 Recent Processed:</b>');
      for (const r of recent) {
        lines.push(`• #${r.id} · <code>${escapeHtml(r.telegram_id)}</code> · <code>${r.plan}</code> ($${r.amount_usd}) → <code>${r.status}</code>`);
      }
    }
  } else {
    for (const p of slice) {
      const uname = p.username ? `@${p.username}` : p.first_name || p.telegram_id;
      lines.push(
        `• <b>#${p.id}</b> · ${escapeHtml(uname)} (<code>${escapeHtml(p.telegram_id)}</code>) — <b>${p.plan}</b> (<code>$${p.amount_usd}</code>)${p.reference_code ? ` · Ref: <code>${escapeHtml(p.reference_code)}</code>` : ''}`,
      );
      rows.push([
        {
          text: `✅ Approve #${p.id} (${p.plan})`,
          callback_data: `ADMIN:PAY_OK:${p.id}`,
          style: 'success',
        },
        {
          text: `❌ Reject #${p.id}`,
          callback_data: `ADMIN:PAY_NO:${p.id}`,
          style: 'danger',
        },
      ]);
    }
  }

  const nav: TgInlineBtn[] = [];
  if (safePage > 0) nav.push({ text: '⬅️ Prev', callback_data: `ADMIN:PAYS:${safePage - 1}`, style: 'primary' });
  if (safePage < totalPages - 1) nav.push({ text: 'Next ➡️', callback_data: `ADMIN:PAYS:${safePage + 1}`, style: 'primary' });
  if (nav.length > 0) rows.push(nav);

  rows.push([makeBtn('back', lang === 'bn' ? 'এডমিন প্যানেল' : 'Admin Panel', '⬅️', 'ADMIN:HOME', 'danger', map)]);
  await sendOrEditMessage(chatId, lines.join('\n'), { inline_keyboard: rows }, editMessageId);
}

async function sendAdminUsers(chatId: number, user: UserRow, page = 0, editMessageId?: number): Promise<void> {
  if (!isBotOwner(user.telegram_id)) return;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const users = adminSearchUsers('', 'ALL');
  const pageSize = 8;
  const totalPages = Math.max(1, Math.ceil(users.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const slice = users.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const lines = [
    `<blockquote><b>👥 ${lang === 'bn' ? 'ইউজার ম্যানেজার' : 'Users Manager'} (${users.length})</b>`,
    `📄 <b>Page:</b> <code>${safePage + 1}/${totalPages}</code></blockquote>`,
    '',
    lang === 'bn' ? '👇 <i>যেকোনো ইউজার ট্যাপ করে প্ল্যান পরিবর্তন / অ্যাক্টিভেট করুন:</i>' : '👇 <i>Tap any user to activate, extend, or suspend:</i>',
  ];

  const rows: TgInlineBtn[][] = [];
  for (let i = 0; i < slice.length; i += 2) {
    const pair = slice.slice(i, i + 2).map((u) => {
      const active = isMembershipActive(u);
      const badge = u.membership_status === 'SUSPENDED' ? '🚫' : active ? '👑' : '🆓';
      const label = u.username ? `@${u.username}` : u.first_name || u.telegram_id;
      return {
        text: `${badge} ${label.slice(0, 18)}`,
        callback_data: `ADMIN:USER:${u.telegram_id}`,
        style: u.membership_status === 'SUSPENDED' ? ('danger' as const) : active ? ('success' as const) : ('primary' as const),
      };
    });
    rows.push(pair);
  }

  const nav: TgInlineBtn[] = [];
  if (safePage > 0) nav.push({ text: '⬅️ Prev', callback_data: `ADMIN:USERS:${safePage - 1}`, style: 'primary' });
  if (safePage < totalPages - 1) nav.push({ text: 'Next ➡️', callback_data: `ADMIN:USERS:${safePage + 1}`, style: 'primary' });
  if (nav.length > 0) rows.push(nav);

  rows.push([makeBtn('back', lang === 'bn' ? 'এডমিন প্যানেল' : 'Admin Panel', '⬅️', 'ADMIN:HOME', 'danger', map)]);
  await sendOrEditMessage(chatId, lines.join('\n'), { inline_keyboard: rows }, editMessageId);
}

async function sendAdminUserDetail(
  chatId: number,
  ownerUser: UserRow,
  targetTgId: string,
  editMessageId?: number,
): Promise<void> {
  if (!isBotOwner(ownerUser.telegram_id)) return;
  const lang: 'en' | 'bn' = ownerUser.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const target = getUserByTelegramId(targetTgId);
  if (!target) {
    await sendAdminUsers(chatId, ownerUser, 0, editMessageId);
    return;
  }

  const stats = getUserStats(target.telegram_id);
  const quota = getUserDailyQuota(target);
  const uname = target.username ? `@${target.username}` : target.first_name || target.telegram_id;
  const expiry = target.membership_expires_at
    ? formatBdDateTime(target.membership_expires_at)
    : 'None';

  const lines = [
    `<blockquote><b>👤 User Details — ${escapeHtml(uname)}</b>`,
    `🆔 <b>TG ID:</b> <code>${escapeHtml(target.telegram_id)}</code>`,
    `👑 <b>Plan:</b> <code>${escapeHtml(target.membership_plan)}</code> · <b>Status:</b> <code>${escapeHtml(target.membership_status)}</code>`,
    `⏳ <b>Expiry:</b> <code>${escapeHtml(expiry)}</code></blockquote>`,
    '',
    `📊 <b>Signals:</b> <code>${stats.totalSignals}</code> · <b>W/L:</b> <code>${stats.verifiedAccurate + stats.mtg1Accurate}W - ${stats.verifiedUnsuccessful}L</code> (<code>${stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—'}</code>)`,
    quota.isPaid
      ? '✨ <b>Access:</b> <code>UNLIMITED PRO</code>'
      : `🆓 <b>Today Left:</b> Live <code>${quota.liveRemaining}/${FREE_DAILY_LIMITS.LIVE}</code> · Future <code>${quota.futureRemaining}/${FREE_DAILY_LIMITS.FUTURE}</code>`,
  ];

  const rows: TgInlineBtn[][] = [
    [
      { text: '✅ Activate Weekly (7d)', callback_data: `ADMIN:ACT:${target.telegram_id}:WEEKLY`, style: 'primary' },
      { text: '👑 Activate Monthly (30d)', callback_data: `ADMIN:ACT:${target.telegram_id}:MONTHLY`, style: 'success' },
    ],
    [
      { text: '⏳ Extend +7 Days', callback_data: `ADMIN:EXT:${target.telegram_id}:7`, style: 'success' },
      { text: '🔄 Set Free Plan', callback_data: `ADMIN:FREE:${target.telegram_id}`, style: 'primary' },
    ],
    [
      { text: '🚫 Suspend User', callback_data: `ADMIN:SUSP:${target.telegram_id}`, style: 'danger' },
      makeBtn('back', lang === 'bn' ? 'ইউজার লিস্ট' : 'Back to Users', '⬅️', 'ADMIN:USERS:0', 'primary', map),
    ],
    [makeBtn('shield', lang === 'bn' ? 'এডমিন হোম' : 'Admin Home', '🛡', 'ADMIN:HOME', 'danger', map)],
  ];

  await sendOrEditMessage(chatId, lines.join('\n'), { inline_keyboard: rows }, editMessageId);
}

async function sendAdminScannerConfig(chatId: number, user: UserRow, editMessageId?: number): Promise<void> {
  if (!isBotOwner(user.telegram_id)) return;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const cfg = getScannerConfig();

  const text = [
    `<blockquote><b>⚙️ ${lang === 'bn' ? 'স্ক্যানার কোয়ালিটি রুলস (75-Strategy)' : 'Scanner Quality Rules (75-Strategy)'}</b>`,
    `🎯 <b>Min Score:</b> <code>${cfg.min_score}/100</code> · <b>Sure Shot:</b> <code>${cfg.sure_shot_min_score}/100</code>`,
    `💰 <b>Min Payout:</b> <code>${cfg.min_payout}%</code> · <b>MTG 1:</b> <code>${cfg.allow_mtg1 ? 'ON' : 'OFF'}</code>`,
    `🛡️ <b>OTC Strict Algo:</b> <code>${cfg.otc_strict_mode ? 'ON' : 'OFF'}</code> · <b>Loss Cooldown:</b> <code>${cfg.loss_cooldown_min}m</code></blockquote>`,
    '',
    '💡 <i>Tip: Score 85 ★ + OTC Strict ON + 80% Payout = Max Sure-Shot Accuracy.</i>',
    '👇 <i>Tap any setting below to update live:</i>',
  ].join('\n');

  const rows: TgInlineBtn[][] = [
    [
      { text: cfg.min_score === 72 ? '✓ Score 72' : 'Score 72', callback_data: 'ADMIN:CFG_SET:min_score:72', style: cfg.min_score === 72 ? 'success' : 'primary' },
      { text: cfg.min_score === 76 ? '✓ Score 76' : 'Score 76', callback_data: 'ADMIN:CFG_SET:min_score:76', style: cfg.min_score === 76 ? 'success' : 'primary' },
      { text: cfg.min_score === 80 ? '✓ Score 80' : 'Score 80', callback_data: 'ADMIN:CFG_SET:min_score:80', style: cfg.min_score === 80 ? 'success' : 'primary' },
      { text: cfg.min_score === 85 ? '✓ 85 ★ Sure' : '85 ★ Sure', callback_data: 'ADMIN:CFG_SET:min_score:85', style: cfg.min_score === 85 ? 'success' : 'primary' },
    ],
    [
      { text: cfg.min_payout === 50 ? '✓ 50%' : '50%', callback_data: 'ADMIN:CFG_SET:min_payout:50', style: cfg.min_payout === 50 ? 'success' : 'primary' },
      { text: cfg.min_payout === 60 ? '✓ 60%' : '60%', callback_data: 'ADMIN:CFG_SET:min_payout:60', style: cfg.min_payout === 60 ? 'success' : 'primary' },
      { text: cfg.min_payout === 70 ? '✓ 70%' : '70%', callback_data: 'ADMIN:CFG_SET:min_payout:70', style: cfg.min_payout === 70 ? 'success' : 'primary' },
      { text: cfg.min_payout === 80 ? '✓ 80%' : '80%', callback_data: 'ADMIN:CFG_SET:min_payout:80', style: cfg.min_payout === 80 ? 'success' : 'primary' },
    ],
    [
      { text: cfg.otc_strict_mode ? '✓ OTC Strict: ON' : 'OTC Strict: ON', callback_data: 'ADMIN:CFG_SET:otc_strict_mode:1', style: cfg.otc_strict_mode ? 'success' : 'primary' },
      { text: !cfg.otc_strict_mode ? '✓ OTC Strict: OFF' : 'OTC Strict: OFF', callback_data: 'ADMIN:CFG_SET:otc_strict_mode:0', style: !cfg.otc_strict_mode ? 'danger' : 'primary' },
    ],
    [
      { text: cfg.loss_cooldown_min === 0 ? '✓ Cooldown: OFF' : 'Cooldown: OFF', callback_data: 'ADMIN:CFG_SET:loss_cooldown_min:0', style: cfg.loss_cooldown_min === 0 ? 'danger' : 'primary' },
      { text: cfg.loss_cooldown_min === 12 ? '✓ 12m Wait' : '12m Wait', callback_data: 'ADMIN:CFG_SET:loss_cooldown_min:12', style: cfg.loss_cooldown_min === 12 ? 'success' : 'primary' },
      { text: cfg.loss_cooldown_min === 20 ? '✓ 20m Wait' : '20m Wait', callback_data: 'ADMIN:CFG_SET:loss_cooldown_min:20', style: cfg.loss_cooldown_min === 20 ? 'success' : 'primary' },
    ],
    [
      { text: cfg.allow_mtg1 ? '✓ MTG 1: ON' : 'MTG 1: ON', callback_data: 'ADMIN:CFG_SET:allow_mtg1:1', style: cfg.allow_mtg1 ? 'success' : 'primary' },
      { text: !cfg.allow_mtg1 ? '✓ MTG 1: OFF' : 'MTG 1: OFF', callback_data: 'ADMIN:CFG_SET:allow_mtg1:0', style: !cfg.allow_mtg1 ? 'danger' : 'primary' },
    ],
    [makeBtn('back', lang === 'bn' ? 'এডমিন প্যানেল' : 'Admin Panel', '⬅️', 'ADMIN:HOME', 'danger', map)],
  ];

  await sendOrEditMessage(chatId, text, { inline_keyboard: rows }, editMessageId);
}

// ============================================================================
// CHANNEL AUTO SIGNAL ENGINE & ADMIN MANAGEMENT
// ============================================================================

function ensureChannelSystemUser(): void {
  upsertTelegramUser({
    telegram_id: 'CHANNEL_AUTO',
    username: 'channel_broadcast',
    first_name: 'Channel Auto Broadcast',
  });
}

function formatChannelIntervalLabel(intervalMin: number): string {
  return intervalMin <= 0 ? 'After Result (1-by-1)' : `${intervalMin}m`;
}

function buildChannelWelcomeText(ch: SignalChannelRow): string {
  const map = getEmojiMap();
  const tfLabel = formatTimeframeLabel(ch.tf_sec).toUpperCase();
  const gapLabel = formatChannelIntervalLabel(ch.interval_min);
  return renderBotTemplate(
    'channel_welcome',
    'en',
    {
      channel_title: escapeHtml(ch.title),
      tf: escapeHtml(tfLabel),
      market_filter: escapeHtml(ch.market_filter),
      pace: escapeHtml(gapLabel),
      mtg: ch.allow_mtg ? '1-Step MTG' : 'Direct Only',
      auto_results: ch.post_results ? 'ON' : 'OFF',
    },
    map,
  );
}

function buildChannelSignalCaption(
  best: MarketAnalysisDiagnostics,
  ch: SignalChannelRow,
  entryTimeSec: number,
  signalId: string,
): string {
  const map = getEmojiMap();
  const dirIcon =
    best.direction === 'CALL'
      ? `${ce('call', '🟢', map)} 𝐂𝐀𝐋𝐋 ▲`
      : `${ce('put', '🔴', map)} 𝐏𝐔𝐓 ▼`;

  const entryHHMM = formatBdHHMM(entryTimeSec);
  const analysisNote = formatCompactAnalysisNote(best, false);
  const mtgLabel = ch.allow_mtg ? '1-Step MTG' : 'Direct Only';

  return renderBotTemplate(
    'channel_signal_card',
    'en',
    {
      asset: escapeHtml(best.name),
      signal: dirIcon,
      trend: escapeHtml(describeTrendSummary(best)),
      score: best.score,
      category: best.category === 'SURE_SHOT' ? 'SURE SHOT' : 'STANDARD',
      payout: best.payout,
      price: best.price.toFixed(best.precision),
      timeframe: escapeHtml(best.timeframeLabel.toUpperCase()),
      entry_time: escapeHtml(entryHHMM),
      mtg: escapeHtml(mtgLabel),
      id: escapeHtml(signalId),
      news: escapeHtml(formatCompactNewsNote(best.indicators.fundamentalNote)),
      analysis: escapeHtml(analysisNote),
    },
    map,
  );
}

async function deliverChannelSignal(
  ch: SignalChannelRow,
  best: MarketAnalysisDiagnostics,
  opts?: { requireEnabled?: boolean; expectedEpoch?: number },
): Promise<{ ok: boolean; signalId?: string; error?: string }> {
  if (best.direction === 'NEUTRAL') {
    return { ok: false, error: 'Neutral direction' };
  }
  if (opts?.requireEnabled) {
    const freshCheck = getSignalChannel(ch.chat_id);
    if (
      !freshCheck ||
      freshCheck.is_admin !== 1 ||
      freshCheck.enabled !== 1 ||
      (opts.expectedEpoch !== undefined && getChannelSessionEpoch(ch.chat_id) !== opts.expectedEpoch)
    ) {
      return { ok: false, error: 'Session closed' };
    }
  }
  ensureChannelSystemUser();

  const numericChatId = Number(ch.chat_id);
  if (!Number.isFinite(numericChatId)) {
    return { ok: false, error: 'Invalid channel chat ID' };
  }

  if (!best.indicators.geminiVerified) {
    await verifyLiveSignalWithGemini(best, 'AUTO');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const entryTime = computeNextEntryCandleSec(best.freshness.latestCandleTime || 0, ch.tf_sec, nowSec);
  const signalId = `CH-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const svg = buildSignalScreenshot(best, signalId, entryTime);
  const pngBuffer = renderScreenshotPng(svg);

  const caption = buildChannelSignalCaption(best, ch, entryTime, signalId);
  const markup = buildChannelInlineMarkup();

  if (opts?.requireEnabled) {
    const beforeSend = getSignalChannel(ch.chat_id);
    if (
      !beforeSend ||
      beforeSend.is_admin !== 1 ||
      beforeSend.enabled !== 1 ||
      (opts.expectedEpoch !== undefined && getChannelSessionEpoch(ch.chat_id) !== opts.expectedEpoch)
    ) {
      return { ok: false, error: 'Session closed' };
    }
  }

  const sentPhoto = await sendTelegramPhotoPng(
    numericChatId,
    pngBuffer,
    `${best.symbol}_${signalId}`,
    caption,
    markup,
  );

  let sentMsgId = sentPhoto.messageId;
  if (!sentPhoto.ok) {
    const fallback = await sendOrEditMessage(numericChatId, caption, markup);
    if (!fallback?.message_id) {
      const errMsg = 'Failed to post to channel — check bot admin & Post Messages permission';
      markChannelError(ch.chat_id, errMsg);
      return { ok: false, error: errMsg };
    }
    sentMsgId = fallback.message_id;
  }

  insertSignal({
    id: signalId,
    telegram_id: 'CHANNEL_AUTO',
    channel_id: ch.chat_id,
    mode: 'AUTO',
    market_symbol: best.symbol,
    market_name: best.name,
    market_type: best.marketType,
    direction: best.direction,
    timeframe_sec: ch.tf_sec,
    timeframe_label: best.timeframeLabel,
    reference_price: best.price,
    precision: best.precision,
    payout: best.payout,
    score: best.score,
    category: best.category,
    indicators_json: JSON.stringify({
      breakdown: best.breakdown,
      indicators: best.indicators,
      supportingEvidence: best.supportingEvidence,
    }),
    screenshot_svg: svg,
    entry_candle_time: entryTime,
    expiry_candle_time: entryTime + ch.tf_sec,
    status: 'PENDING_VERIFICATION',
    created_at: Date.now(),
  });

  if (sentMsgId) {
    setSignalTelegramMessage(signalId, numericChatId, sentMsgId);
  }
  markChannelSignalDispatched(ch.chat_id, best.symbol);
  return { ok: true, signalId };
}

export async function triggerImmediateChannelSignal(
  chatId: string,
  opts?: { silentIfNone?: boolean; allowSessionFallback?: boolean; requireEnabled?: boolean; expectedEpoch?: number },
): Promise<{ ok: boolean; status: 'SENT' | 'NO_VALID_SIGNAL' | 'ERROR'; message: string }> {
  const ch = getSignalChannel(chatId);
  if (!ch) return { ok: false, status: 'ERROR', message: 'Channel not found' };
  if (!ch.is_admin) return { ok: false, status: 'ERROR', message: 'Bot must be Channel Admin first' };
  if (opts?.requireEnabled && ch.enabled !== 1) {
    return { ok: false, status: 'NO_VALID_SIGNAL', message: 'Session is closed.' };
  }
  const expectedEpoch = opts?.expectedEpoch ?? getChannelSessionEpoch(chatId);
  if (!getBotToken()) return { ok: false, status: 'ERROR', message: 'Telegram bot token not configured' };
  if (!isNxeConfigured()) return { ok: false, status: 'ERROR', message: 'NXE_API_KEY not configured' };

  try {
    const config = getScannerConfig();
    const { markets } = await fetchMarkets();
    const byType = markets.filter((m) => (ch.market_filter === 'ALL' ? true : m.marketType === ch.market_filter));
    const highPayout = byType.filter((m) => m.payout >= config.min_payout);
    const pool = (highPayout.length > 0 ? highPayout : byType).sort((a, b) => b.payout - a.payout);
    if (pool.length === 0) {
      return { ok: false, status: 'NO_VALID_SIGNAL', message: `No active ${ch.market_filter} markets available right now.` };
    }

    const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
    const analyses = await runDeepMultiPassAnalysis({
      markets: pool,
      tfSec: ch.tf_sec,
      config,
      fetchMultiCandlesFn: fetchMultiCandles,
      recentLossMap,
      candleLimit: 150,
      htfShortlistCount: 10,
    });
    analyses.sort(compareBestAnalysis);
    const strictQualified = analyses.filter((a) => a.qualified && a.direction !== 'NEUTRAL');
    const sessionFallbackMinScore = Math.max(58, config.min_score - 14);
    const sessionCandidates =
      strictQualified.length > 0
        ? strictQualified
        : opts?.allowSessionFallback && config.otc_strict_mode !== 1
          ? analyses.filter(
              (a) =>
                !recentLossMap.has(a.symbol) &&
                a.direction !== 'NEUTRAL' &&
                a.freshness.fresh &&
                a.completeness.valid &&
                a.payout >= Math.max(50, config.min_payout - 10) &&
                a.score >= sessionFallbackMinScore,
            )
          : [];
    const orderedCandidates = [
      ...sessionCandidates.filter((a) => a.symbol !== ch.last_symbol),
      ...sessionCandidates.filter((a) => a.symbol === ch.last_symbol),
    ];
    let chosen = orderedCandidates[0] ?? null;

    if (!chosen) {
      return {
        ok: false,
        status: 'NO_VALID_SIGNAL',
        message: opts?.silentIfNone ? '' : 'No pair qualified above strict 75-strategy & OTC accuracy gates right now.',
      };
    }

    const aiRes1 = await verifyLiveSignalWithGemini(chosen, 'AUTO');
    if (aiRes1.contradicted && orderedCandidates.length > 1) {
      const backup = orderedCandidates[1];
      const aiRes2 = await verifyLiveSignalWithGemini(backup, 'AUTO');
      if (!aiRes2.contradicted) {
        chosen = backup;
      }
    }

    if (opts?.requireEnabled) {
      const latestCh = getSignalChannel(chatId);
      if (
        !latestCh ||
        latestCh.is_admin !== 1 ||
        latestCh.enabled !== 1 ||
        getChannelSessionEpoch(chatId) !== expectedEpoch
      ) {
        return { ok: false, status: 'NO_VALID_SIGNAL', message: 'Session was closed before dispatch.' };
      }
    }

    const delivered = await deliverChannelSignal(ch, chosen, {
      requireEnabled: opts?.requireEnabled,
      expectedEpoch,
    });
    if (!delivered.ok) {
      return { ok: false, status: 'ERROR', message: delivered.error || 'Failed to post signal to channel' };
    }
    return { ok: true, status: 'SENT', message: `Sent ${chosen.name} (${chosen.direction}) to ${ch.title}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Scan error';
    return { ok: false, status: 'ERROR', message: msg };
  }
}

export async function triggerDirectionalChannelSignal(
  chatId: string,
  targetDirection: 'CALL' | 'PUT',
): Promise<{ ok: boolean; status: 'SENT' | 'NO_VALID_SIGNAL' | 'ERROR'; message: string }> {
  const ch = getSignalChannel(chatId);
  if (!ch) return { ok: false, status: 'ERROR', message: 'Channel not found' };
  if (!ch.is_admin) return { ok: false, status: 'ERROR', message: 'Bot must be Channel Admin first' };
  if (!getBotToken()) return { ok: false, status: 'ERROR', message: 'Telegram bot token not configured' };
  if (!isNxeConfigured()) return { ok: false, status: 'ERROR', message: 'NXE_API_KEY not configured' };

  try {
    const config = getScannerConfig();
    const { markets } = await fetchMarkets();
    const byType = markets.filter((m) => (ch.market_filter === 'ALL' ? true : m.marketType === ch.market_filter));
    const highPayout = byType.filter((m) => m.payout >= config.min_payout);
    const pool = (highPayout.length > 0 ? highPayout : byType).sort((a, b) => b.payout - a.payout);
    if (pool.length === 0) {
      return { ok: false, status: 'NO_VALID_SIGNAL', message: `No active ${ch.market_filter} markets available right now.` };
    }

    const recentLossMap = getRecentUnsuccessfulSymbols(config.loss_cooldown_min);
    const analyses = await runDeepMultiPassAnalysis({
      markets: pool,
      tfSec: ch.tf_sec,
      config,
      fetchMultiCandlesFn: fetchMultiCandles,
      recentLossMap,
      candleLimit: 150,
      htfShortlistCount: 10,
    });
    analyses.sort(compareBestAnalysis);
    const strictMatches = analyses.filter((a) => a.qualified && a.direction === targetDirection);
    const fallbackMatches =
      config.otc_strict_mode === 1
        ? []
        : analyses.filter(
            (a) =>
              !recentLossMap.has(a.symbol) &&
              a.direction === targetDirection &&
              a.freshness.fresh &&
              a.completeness.valid &&
              a.score >= 52,
          );
    const candidates = strictMatches.length > 0 ? strictMatches : fallbackMatches;
    const chosen = candidates.find((a) => a.symbol !== ch.last_symbol) ?? candidates[0] ?? null;

    if (!chosen) {
      const label = targetDirection === 'CALL' ? 'UP (CALL)' : 'DOWN (PUT)';
      return {
        ok: false,
        status: 'NO_VALID_SIGNAL',
        message: `No clean ${label} market found right now. Try again in a moment.`,
      };
    }

    const delivered = await deliverChannelSignal(ch, chosen);
    if (!delivered.ok) {
      return { ok: false, status: 'ERROR', message: delivered.error || 'Failed to post signal to channel' };
    }
    const dirLabel = targetDirection === 'CALL' ? 'UP 🟢 CALL' : 'DOWN 🔴 PUT';
    return { ok: true, status: 'SENT', message: `Sent ${dirLabel} · ${chosen.name} (${chosen.score}/100) to ${ch.title}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Directional scan error';
    return { ok: false, status: 'ERROR', message: msg };
  }
}

export async function startChannelSession(
  chatId: string,
): Promise<{ ok: boolean; message: string }> {
  const ch = getSignalChannel(chatId);
  if (!ch) return { ok: false, message: 'Channel not found' };
  if (!ch.is_admin) return { ok: false, message: 'Bot must be Channel Admin first' };

  const numericChatId = Number(ch.chat_id);
  if (!Number.isFinite(numericChatId)) return { ok: false, message: 'Invalid channel ID' };

  const nowMs = Date.now();
  const epoch = bumpChannelSessionEpoch(ch.chat_id);
  const updated = updateSignalChannelSettings(ch.chat_id, {
    enabled: 1,
    session_started_at: nowMs,
    last_error: null,
  }) ?? ch;

  const map = getEmojiMap();
  const bdTime = formatBdHHMM(Math.floor(nowMs / 1000));
  const tfLabel = formatTimeframeLabel(updated.tf_sec).toUpperCase();
  const mtgLabel = updated.allow_mtg ? '1-Step MTG Allowed' : 'Direct Entry Only';
  const gapLabel = updated.interval_min <= 0 ? 'After Each Result (1-by-1)' : `Every ${updated.interval_min}m (Continuous)`;

  const text = renderBotTemplate(
    'channel_session_start',
    'en',
    {
      market_filter: escapeHtml(updated.market_filter),
      tf: escapeHtml(tfLabel),
      pace: escapeHtml(gapLabel),
      mtg: escapeHtml(mtgLabel),
      started_at: escapeHtml(bdTime),
    },
    map,
  );

  const res = await callTelegramApiRaw('sendMessage', {
    chat_id: numericChatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });

  if (!res.ok) {
    markChannelError(updated.chat_id, res.description || 'Failed to send session start banner');
    return { ok: false, message: res.description || 'Failed to post session start banner' };
  }

  // Dispatch Signal #1 asynchronously so Close Session is never blocked in chatQueues
  void triggerImmediateChannelSignal(updated.chat_id, {
    silentIfNone: true,
    allowSessionFallback: true,
    requireEnabled: true,
    expectedEpoch: epoch,
  });

  return {
    ok: true,
    message: `🚀 Session STARTED (${gapLabel}) in ${updated.title} — posting 1st signal now!`,
  };
}

export async function closeChannelSession(
  chatId: string,
): Promise<{ ok: boolean; message: string }> {
  const ch = getSignalChannel(chatId);
  if (!ch) return { ok: false, message: 'Channel not found' };

  // Immediately invalidate any in-flight scans and persist enabled = 0 BEFORE awaiting Telegram API
  bumpChannelSessionEpoch(ch.chat_id);
  updateSignalChannelSettings(ch.chat_id, { enabled: 0, session_started_at: null });

  const numericChatId = Number(ch.chat_id);
  const nowMs = Date.now();
  const startOfDayMs = getBdStartOfDayMs(nowMs);
  const sinceMs = ch.session_started_at && ch.session_started_at > 0 ? ch.session_started_at : startOfDayMs;
  const stats = getChannelSessionStats(ch.chat_id, sinceMs);

  if (!ch.is_admin || !Number.isFinite(numericChatId)) {
    return { ok: true, message: `🏁 Session closed for ${ch.title}` };
  }

  const map = getEmojiMap();
  const bdTime = formatBdHHMM(Math.floor(nowMs / 1000));
  const totalWins = stats.directWins + stats.mtgWins;
  const wrText = stats.winRatePct !== null ? `${stats.winRatePct}%` : 'N/A';

  const text = renderBotTemplate(
    'channel_session_close',
    'en',
    {
      closed_at: escapeHtml(bdTime),
      total: stats.total,
      total_wins: totalWins,
      direct_wins: stats.directWins,
      mtg_wins: stats.mtgWins,
      losses: stats.losses,
      draws: stats.draws,
      win_rate: escapeHtml(wrText),
    },
    map,
  );

  const res = await callTelegramApiRaw('sendMessage', {
    chat_id: numericChatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });

  if (!res.ok) {
    return { ok: false, message: `Auto signal stopped, but recap send failed: ${res.description || 'error'}` };
  }
  return { ok: true, message: `🏁 Session CLOSED (${totalWins}W/${stats.losses}L) & auto signals turned OFF for ${ch.title}` };
}

async function runChannelAutoSignalTick(): Promise<void> {
  if (channelTickRunning || !getBotToken() || !isNxeConfigured()) return;
  const activeChannels = listActiveSignalChannels();
  if (activeChannels.length === 0) return;

  const nowMs = Date.now();
  const dueChannels = activeChannels.filter((ch) => {
    if (!ch.last_signal_at) return true;
    if (ch.interval_min <= 0) {
      // Sequential (After Result) mode: wait until previous signal finishes, then fire next immediately
      const maxPendingAgeSec = Math.max(180, ch.tf_sec * 3 + 60);
      return !hasPendingChannelSignal(ch.chat_id, maxPendingAgeSec) && nowMs - ch.last_signal_at >= 6000;
    }
    // Fixed interval mode (1m fires every ~54-60s cleanly without drift skipping a minute)
    const targetGapMs = ch.interval_min === 1 ? 54_000 : ch.interval_min * 60_000 - 4_000;
    return nowMs - ch.last_signal_at >= targetGapMs;
  });
  if (dueChannels.length === 0) return;

  const epochMap = new Map<string, number>();
  for (const ch of dueChannels) {
    epochMap.set(ch.chat_id, getChannelSessionEpoch(ch.chat_id));
  }

  channelTickRunning = true;
  try {
    const config = getScannerConfig();
    const { markets } = await fetchMarkets();
    if (markets.length === 0) return;

    const groups = new Map<string, SignalChannelRow[]>();
    for (const ch of dueChannels) {
      const key = `${ch.tf_sec}:${ch.market_filter}`;
      const list = groups.get(key) || [];
      list.push(ch);
      groups.set(key, list);
    }

    for (const [, chList] of groups.entries()) {
      const sample = chList[0];
      const byType = markets.filter((m) =>
        sample.market_filter === 'ALL' ? true : m.marketType === sample.market_filter,
      );
      const highPayout = byType.filter((m) => m.payout >= config.min_payout);
      const pool = (highPayout.length > 0 ? highPayout : byType).sort((a, b) => b.payout - a.payout);
      if (pool.length === 0) continue;

      const candleMap = await fetchMultiCandles(
        pool.map((m) => m.symbol),
        sample.tf_sec,
        100,
      );

      const analyses: MarketAnalysisDiagnostics[] = [];
      for (const m of pool) {
        const data = candleMap.get(m.symbol);
        if (!data) continue;
        analyses.push(
          analyzeMarketCandles({
            market: m,
            candles: data.candles,
            precision: data.precision,
            currentPrice: data.price,
            tfSec: sample.tf_sec,
            config,
          }),
        );
      }

      analyses.sort(compareBestAnalysis);
      const strictQualified = analyses.filter((a) => a.qualified && a.direction !== 'NEUTRAL');
      const continuousFallback = analyses.filter(
        (a) =>
          a.direction !== 'NEUTRAL' &&
          a.freshness.fresh &&
          a.completeness.valid &&
          a.indicators.volatilityRegime !== 'DEAD_FLAT' &&
          a.directionalMargin >= 10 &&
          a.payout >= Math.max(50, config.min_payout - 10) &&
          a.score >= Math.max(64, config.min_score - 8),
      );
      const candidates = strictQualified.length > 0 ? strictQualified : continuousFallback;
      if (candidates.length === 0) continue;

      for (const ch of chList) {
        // Re-verify channel wasn't closed mid-scan
        const expectedEpoch = epochMap.get(ch.chat_id);
        const latestCh = getSignalChannel(ch.chat_id);
        if (
          !latestCh ||
          latestCh.enabled !== 1 ||
          latestCh.is_admin !== 1 ||
          (expectedEpoch !== undefined && getChannelSessionEpoch(ch.chat_id) !== expectedEpoch)
        ) {
          continue;
        }
        const chosen = candidates.find((a) => a.symbol !== latestCh.last_symbol) ?? candidates[0];
        if (!chosen) continue;
        await deliverChannelSignal(latestCh, chosen, {
          requireEnabled: true,
          expectedEpoch,
        });
      }
    }
  } catch (err) {
    console.error('[ChannelAutoSignal] Tick error:', err instanceof Error ? err.message : err);
  } finally {
    channelTickRunning = false;
  }
}

async function notifyOwnersChannelActivated(ch: SignalChannelRow): Promise<void> {
  const owners = getBotOwnerIds();
  const map = getEmojiMap();
  const handle = ch.username ? `@${ch.username}` : `ID ${ch.chat_id}`;
  const text = [
    `<blockquote><b>📢 Channel Auto Signal Started Automatically!</b>`,
    `📌 <b>Channel:</b> ${escapeHtml(ch.title)} (<code>${escapeHtml(handle)}</code>)`,
    `⚙️ <b>Setup:</b> <code>${escapeHtml(formatTimeframeLabel(ch.tf_sec).toUpperCase())}</code> · <code>${escapeHtml(ch.market_filter)}</code> · <code>${escapeHtml(formatChannelIntervalLabel(ch.interval_min))}</code> · <code>${ch.allow_mtg ? '1-Step MTG' : 'Direct'}</code></blockquote>`,
    '',
    '<i>Bot was promoted to Channel Admin — automatic live signals &amp; WIN/LOSS results are now running 24/7!</i>',
  ].join('\n');

  for (const ownerId of owners) {
    const numId = Number(ownerId);
    if (!Number.isFinite(numId)) continue;
    await sendOrEditMessage(numId, text, {
      inline_keyboard: [
        [makeBtn('settings', `Manage ${ch.title.slice(0, 18)}`, '⚙️', `ADMIN:CH:${ch.chat_id}`, 'success', map)],
        [makeBtn('auto', 'All Channels', '📢', 'ADMIN:CHANNELS', 'primary', map)],
      ],
    });
  }
}

export async function addOrVerifyTelegramChannel(
  rawIdentifier: string,
  addedByTgId?: string,
): Promise<{ ok: boolean; channel?: SignalChannelRow; newlyActivated?: boolean; error?: string }> {
  const token = getBotToken();
  if (!token) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
  }

  let target = rawIdentifier.trim();
  const linkMatch = target.match(/(?:https?:\/\/)?t\.me\/([A-Za-z0-9_]{4,})/i);
  if (linkMatch) {
    target = `@${linkMatch[1]}`;
  } else if (!target.startsWith('@') && !/^-?\d+$/.test(target)) {
    target = `@${target.replace(/^@+/, '')}`;
  }

  const chatRes = await callTelegramApiRaw<TelegramChatObj>('getChat', { chat_id: target });
  if (!chatRes.ok || !chatRes.result) {
    return {
      ok: false,
      error: `Channel not reachable (${chatRes.description || 'Not found'}). Add @${botState.botUsername || 'tbs_zone_bot'} to the channel as Admin first.`,
    };
  }

  const chat = chatRes.result;
  if (chat.type !== 'channel' && chat.type !== 'supergroup' && chat.type !== 'group') {
    return { ok: false, error: 'Target must be a Telegram Channel or Group.' };
  }

  if (!botSelfId) {
    const me = await callTelegramApi<{ id?: number; username?: string }>('getMe');
    if (me?.id) botSelfId = me.id;
    if (me?.username) botState.botUsername = me.username;
  }

  let isAdmin = false;
  if (botSelfId) {
    const memberRes = await callTelegramApiRaw<{ status?: string; can_post_messages?: boolean }>('getChatMember', {
      chat_id: chat.id,
      user_id: botSelfId,
    });
    if (memberRes.ok && memberRes.result) {
      const st = memberRes.result.status;
      const canPost = chat.type === 'channel' ? memberRes.result.can_post_messages !== false : true;
      isAdmin = st === 'creator' || (st === 'administrator' && canPost);
    }
  }

  const { channel, newlyActivated } = upsertSignalChannel({
    chat_id: String(chat.id),
    username: chat.username ?? null,
    title: chat.title || chat.username || String(chat.id),
    chat_type: chat.type || 'channel',
    added_by_tg_id: addedByTgId ?? null,
    is_admin: isAdmin ? 1 : 0,
    last_error: isAdmin ? null : 'Bot needs Admin rights with Post Messages enabled',
  });

  if (newlyActivated) {
    const epoch = bumpChannelSessionEpoch(channel.chat_id);
    await sendOrEditMessage(chat.id, buildChannelWelcomeText(channel), buildChannelInlineMarkup());
    void notifyOwnersChannelActivated(channel);
    void triggerImmediateChannelSignal(channel.chat_id, {
      silentIfNone: true,
      allowSessionFallback: true,
      requireEnabled: true,
      expectedEpoch: epoch,
    });
  }

  return { ok: true, channel, newlyActivated };
}

async function handleMyChatMemberUpdate(update: TelegramUpdate): Promise<void> {
  const m = update.my_chat_member;
  if (!m?.chat || !m.new_chat_member) return;
  const chat = m.chat;
  if (chat.type !== 'channel' && chat.type !== 'supergroup' && chat.type !== 'group') return;

  const status = m.new_chat_member.status || '';
  const canPost = chat.type === 'channel' ? m.new_chat_member.can_post_messages !== false : true;
  const isAdmin = status === 'creator' || (status === 'administrator' && canPost);
  const chatIdStr = String(chat.id);
  const existing = getSignalChannel(chatIdStr);

  if (!isAdmin && !existing) {
    // Still register pending channel when added as member or without post permissions so owner sees it
    if (status === 'administrator' || status === 'member' || status === 'restricted') {
      upsertSignalChannel({
        chat_id: chatIdStr,
        username: chat.username ?? null,
        title: chat.title || chat.username || chatIdStr,
        chat_type: chat.type || 'channel',
        added_by_tg_id: m.from ? String(m.from.id) : null,
        is_admin: 0,
        last_error: 'Give Admin + Post Messages permission to auto-start signals',
      });
    }
    return;
  }

  const { channel, newlyActivated } = upsertSignalChannel({
    chat_id: chatIdStr,
    username: chat.username ?? null,
    title: chat.title || chat.username || chatIdStr,
    chat_type: chat.type || 'channel',
    added_by_tg_id: m.from ? String(m.from.id) : null,
    is_admin: isAdmin ? 1 : 0,
    last_error: isAdmin ? null : `Bot status is "${status}" (Admin required)`,
  });

  if (newlyActivated) {
    const epoch = bumpChannelSessionEpoch(channel.chat_id);
    await sendOrEditMessage(chat.id, buildChannelWelcomeText(channel), buildChannelInlineMarkup());
    await notifyOwnersChannelActivated(channel);
    void triggerImmediateChannelSignal(channel.chat_id, {
      silentIfNone: true,
      allowSessionFallback: true,
      requireEnabled: true,
      expectedEpoch: epoch,
    });
  } else if (!isAdmin && existing && existing.is_admin === 1) {
    const owners = getBotOwnerIds();
    for (const ownerId of owners) {
      const numId = Number(ownerId);
      if (!Number.isFinite(numId)) continue;
      await sendOrEditMessage(
        numId,
        `⚠️ <b>Channel Auto Signal Paused:</b> <b>${escapeHtml(channel.title)}</b> (<code>${escapeHtml(channel.chat_id)}</code>) — Bot Admin permission was removed (<code>${escapeHtml(status)}</code>).`,
      );
    }
  }
}

async function handleChannelPostDiscovery(post: NonNullable<TelegramUpdate['channel_post']>): Promise<void> {
  if (!post.chat || (post.chat.type !== 'channel' && post.chat.type !== 'supergroup')) return;
  const chatIdStr = String(post.chat.id);
  const existing = getSignalChannel(chatIdStr);
  if (existing && existing.is_admin === 1) return;
  await addOrVerifyTelegramChannel(chatIdStr);
}

async function sendAdminChannelsList(
  chatId: number,
  user: UserRow,
  editMessageId?: number,
  notice?: string,
): Promise<void> {
  if (!isBotOwner(user.telegram_id)) return;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const channels = listSignalChannels();
  const activeCount = channels.filter((c) => c.is_admin === 1 && c.enabled === 1).length;
  const botHandle = botState.botUsername ? `@${botState.botUsername}` : 'this bot';

  const lines: string[] = [
    `<blockquote><b>📢 ${lang === 'bn' ? 'চ্যানেল অটো সিগন্যাল' : 'Channel Auto Signal'} (${activeCount}/${channels.length} Active)</b>`,
    lang === 'bn'
      ? `✨ যেকোনো চ্যানেলে <code>${escapeHtml(botHandle)}</code> কে <b>Admin (Post Messages)</b> দিলেই অটো সিগন্যাল চালু হয়ে যাবে!`
      : `✨ Add <code>${escapeHtml(botHandle)}</code> as <b>Admin (Post Messages)</b> to any channel and Auto Signal starts automatically!</blockquote>`,
  ];

  if (!lines[1].endsWith('</blockquote>')) {
    lines[1] += '</blockquote>';
  }
  if (notice) {
    lines.push('', `ℹ️ <i>${escapeHtml(notice)}</i>`);
  }

  const rows: TgInlineBtn[][] = [];
  if (channels.length === 0) {
    lines.push(
      '',
      lang === 'bn'
        ? `<i>এখনো কোনো চ্যানেল যুক্ত হয়নি।\nচ্যানেল এড করতে বটে <code>${escapeHtml(botHandle)}</code>-কে আপনার চ্যানেলে Admin দিন অথবা লিখুন: <code>/addchannel @channelname</code></i>`
        : `<i>No channels connected yet.\nPromote <code>${escapeHtml(botHandle)}</code> as Admin in your channel, forward a channel post here, or send <code>/addchannel @channelname</code>.</i>`,
    );
  } else {
    lines.push('');
    for (const ch of channels) {
      const stateBadge = !ch.is_admin ? '🔒 Need Admin' : ch.enabled ? '🟢 LIVE 24/7' : '⏸ Paused';
      const tfLabel = formatTimeframeLabel(ch.tf_sec).toUpperCase();
      lines.push(
        `• <b>${escapeHtml(ch.title)}</b> — <code>${stateBadge}</code> · <code>${tfLabel}</code> · <code>${ch.market_filter}</code> · <code>${escapeHtml(formatChannelIntervalLabel(ch.interval_min))}</code> · Sent: <code>${ch.signals_sent}</code>`,
      );
      rows.push([
        {
          text: `${ch.enabled && ch.is_admin ? '🟢' : ch.is_admin ? '⏸' : '🔒'} ${ch.title.slice(0, 26)} (${ch.signals_sent})`,
          callback_data: `ADMIN:CH:${ch.chat_id}`,
          style: ch.enabled && ch.is_admin ? 'success' : ch.is_admin ? 'primary' : 'danger',
        },
      ]);
    }
  }

  rows.push([
    makeBtn('back', lang === 'bn' ? 'এডমিন প্যানেল' : 'Admin Panel', '⬅️', 'ADMIN:HOME', 'danger', map),
  ]);

  await sendOrEditMessage(chatId, lines.join('\n'), { inline_keyboard: rows }, editMessageId);
}

async function sendAdminChannelDetail(
  chatId: number,
  user: UserRow,
  channelId: string,
  editMessageId?: number,
  notice?: string,
): Promise<void> {
  if (!isBotOwner(user.telegram_id)) return;
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const map = getEmojiMap();
  const ch = getSignalChannel(channelId);
  if (!ch) {
    await sendAdminChannelsList(chatId, user, editMessageId);
    return;
  }

  const tfLabel = formatTimeframeLabel(ch.tf_sec).toUpperCase();
  const statusText = !ch.is_admin
    ? '🔒 Needs Bot Admin'
    : ch.enabled
      ? '🟢 LIVE 24/7 (Runs Until Close)'
      : '⏸ Off / Paused';
  const lastAt = ch.last_signal_at
    ? formatBdHHMM(Math.floor(ch.last_signal_at / 1000))
    : 'Never';
  const gapText = formatChannelIntervalLabel(ch.interval_min);

  const lines = [
    `<blockquote><b>📢 ${escapeHtml(ch.title)}</b>`,
    `🆔 <b>Chat ID:</b> <code>${escapeHtml(ch.chat_id)}</code>${ch.username ? ` (<code>@${escapeHtml(ch.username)}</code>)` : ''}`,
    `⚡ <b>Status:</b> <code>${statusText}</code> · <b>Sent:</b> <code>${ch.signals_sent}</code> · <b>Last:</b> <code>${lastAt}</code>`,
    `⚙️ <b>Config:</b> <code>${tfLabel}</code> · <code>${ch.market_filter}</code> · Pace <code>${escapeHtml(gapText)}</code> · <code>${ch.allow_mtg ? 'MTG 1' : 'Direct'}</code> · Results <code>${ch.post_results ? 'ON' : 'OFF'}</code></blockquote>`,
  ];

  if (ch.last_error) {
    lines.push('', `⚠️ <i>${escapeHtml(ch.last_error)}</i>`);
  }
  if (notice) {
    lines.push('', `ℹ️ <b>${escapeHtml(notice)}</b>`);
  }

  const rows: TgInlineBtn[][] = [
    [
      {
        text: '🚀 Start Session',
        callback_data: `ADMIN:CH_START_SESSION:${ch.chat_id}`,
        style: 'success',
      },
      {
        text: '🏁 Close Session',
        callback_data: `ADMIN:CH_CLOSE_SESSION:${ch.chat_id}`,
        style: 'danger',
      },
    ],
    [
      {
        text: '🟢 Send UP (CALL)',
        callback_data: `ADMIN:CH_UP:${ch.chat_id}`,
        style: 'success',
      },
      {
        text: '🔴 Send DOWN (PUT)',
        callback_data: `ADMIN:CH_DOWN:${ch.chat_id}`,
        style: 'danger',
      },
    ],
    [
      {
        text: ch.enabled && ch.is_admin ? '⏸ Pause Auto' : '▶ Auto ON',
        callback_data: `ADMIN:CH_TOGGLE:${ch.chat_id}`,
        style: ch.enabled && ch.is_admin ? 'danger' : 'success',
      },
      {
        text: '⚡ Auto Signal Now',
        callback_data: `ADMIN:CH_NOW:${ch.chat_id}`,
        style: 'primary',
      },
    ],
    [
      { text: ch.tf_sec === 60 ? '✓ M1' : 'M1', callback_data: `ADMIN:CH_TF:${ch.chat_id}:60`, style: ch.tf_sec === 60 ? 'success' : 'primary' },
      { text: ch.tf_sec === 120 ? '✓ M2' : 'M2', callback_data: `ADMIN:CH_TF:${ch.chat_id}:120`, style: ch.tf_sec === 120 ? 'success' : 'primary' },
      { text: ch.tf_sec === 300 ? '✓ M5' : 'M5', callback_data: `ADMIN:CH_TF:${ch.chat_id}:300`, style: ch.tf_sec === 300 ? 'success' : 'primary' },
      { text: ch.tf_sec === 900 ? '✓ M15' : 'M15', callback_data: `ADMIN:CH_TF:${ch.chat_id}:900`, style: ch.tf_sec === 900 ? 'success' : 'primary' },
    ],
    [
      { text: ch.market_filter === 'ALL' ? '✓ ALL' : 'ALL', callback_data: `ADMIN:CH_MKT:${ch.chat_id}:ALL`, style: ch.market_filter === 'ALL' ? 'success' : 'primary' },
      { text: ch.market_filter === 'OTC' ? '✓ OTC' : 'OTC', callback_data: `ADMIN:CH_MKT:${ch.chat_id}:OTC`, style: ch.market_filter === 'OTC' ? 'success' : 'primary' },
      { text: ch.market_filter === 'REAL' ? '✓ REAL' : 'REAL', callback_data: `ADMIN:CH_MKT:${ch.chat_id}:REAL`, style: ch.market_filter === 'REAL' ? 'success' : 'primary' },
    ],
    [
      { text: ch.interval_min === 0 ? '✓ After Result' : '🔄 After Result', callback_data: `ADMIN:CH_INT:${ch.chat_id}:0`, style: ch.interval_min === 0 ? 'success' : 'primary' },
      { text: ch.interval_min === 1 ? '✓ 1m' : '1m', callback_data: `ADMIN:CH_INT:${ch.chat_id}:1`, style: ch.interval_min === 1 ? 'success' : 'primary' },
      { text: ch.interval_min === 2 ? '✓ 2m' : '2m', callback_data: `ADMIN:CH_INT:${ch.chat_id}:2`, style: ch.interval_min === 2 ? 'success' : 'primary' },
      { text: ch.interval_min === 5 ? '✓ 5m' : '5m', callback_data: `ADMIN:CH_INT:${ch.chat_id}:5`, style: ch.interval_min === 5 ? 'success' : 'primary' },
      { text: ch.interval_min === 10 ? '✓ 10m' : '10m', callback_data: `ADMIN:CH_INT:${ch.chat_id}:10`, style: ch.interval_min === 10 ? 'success' : 'primary' },
    ],
    [
      {
        text: ch.allow_mtg ? '✓ MTG 1: ON' : 'MTG 1: OFF',
        callback_data: `ADMIN:CH_MTG:${ch.chat_id}`,
        style: ch.allow_mtg ? 'success' : 'primary',
      },
      {
        text: ch.post_results ? '✓ Auto Result: ON' : 'Auto Result: OFF',
        callback_data: `ADMIN:CH_RES:${ch.chat_id}`,
        style: ch.post_results ? 'success' : 'primary',
      },
    ],
    [
      { text: '🔄 Verify Admin', callback_data: `ADMIN:CH_VERIFY:${ch.chat_id}`, style: 'primary' },
      { text: '🗑 Remove', callback_data: `ADMIN:CH_DEL:${ch.chat_id}`, style: 'danger' },
    ],
    [makeBtn('back', lang === 'bn' ? 'চ্যানেল লিস্ট' : 'All Channels', '⬅️', 'ADMIN:CHANNELS', 'danger', map)],
  ];

  await sendOrEditMessage(chatId, lines.join('\n'), { inline_keyboard: rows }, editMessageId);
}

async function notifyUserMembershipActivated(targetTgId: string, plan: string, durationDays: number): Promise<void> {
  const numericId = Number(targetTgId);
  if (!Number.isFinite(numericId)) return;
  const map = getEmojiMap();
  const crownIcon = ce('crown', '👑', map);
  await sendOrEditMessage(
    numericId,
    [
      `<blockquote><b>${crownIcon} UNLIMITED PRO ACTIVATED!</b>`,
      `📦 <b>Plan:</b> <code>${escapeHtml(plan)} PRO</code>`,
      `⏳ <b>Duration:</b> <code>${durationDays} Days (Unlimited Signals)</code></blockquote>`,
      '',
      '✨ <i>Your Unlimited Pro membership is now active!</i>',
    ].join('\n'),
    {
      inline_keyboard: [[makeBtn('live', 'Start Trading Now', '⚡', 'TOOL:MENU', 'success', map)]],
    },
    undefined,
    TG_EFFECT_WIN_CONFETTI,
  );
}

function normalizeEmojiChar(raw: string): string {
  return (raw || '').replace(/\uFE0F/g, '').trim();
}

function matchEmojiSlotByFallback(fallbackChar: string, alreadyUsed: Set<string>): string | null {
  const clean = normalizeEmojiChar(fallbackChar);
  for (const meta of BOT_EMOJI_SLOTS) {
    if (alreadyUsed.has(meta.slot)) continue;
    const candidates = [meta.defaultFallback, ...meta.matchFallbacks].map(normalizeEmojiChar);
    if (candidates.includes(clean)) {
      return meta.slot;
    }
  }
  return null;
}

// Top-tier glowing Luxury, Trading, Neon, Crown, Gold & Crypto Animated Packs first (no monochrome/gray/static packs)
const STYLISH_LUXURY_EMOJI_PACKS = [
  'TONEmoji',
  'FinanceEmoji',
  'CrownMojis',
  'TFE_Trade',
  'NeonEmoji',
  'EndCrypto',
  'Gold_coins',
  'Diamonds1_by_Nadya',
  'VIPs_Channels',
  'Crypto_Emojis',
  'EmojiAnimations',
  'Cretive_Emoji',
  'MoneyUsir',
  'cryptocurrency_tokens',
  'BTCbyKoylli',
];

const FALLBACK_SYSTEM_EMOJI_PACKS = ['RestrictedEmoji', 'tgiosicons'];

export async function autoDiscoverAndPopulatePremiumEmojis(opts?: {
  onlyEmptySlots?: boolean;
}): Promise<{
  totalSlots: number;
  filledCount: number;
  newlyUpdated: number;
  packsUsed: string[];
  slotSources: Record<string, { packName: string; isAnimated: boolean }>;
  emojis: Record<string, BotCustomEmojiRow>;
}> {
  if (!getBotToken()) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
  }

  const existing = getBotCustomEmojis();
  const onlyEmpty = Boolean(opts?.onlyEmptySlots);
  const missingCount = BOT_EMOJI_SLOTS.filter((s) => !/^\d{10,25}$/.test(existing[s.slot]?.emoji_id || '')).length;
  if (onlyEmpty && missingCount === 0) {
    let savedSources: Record<string, { packName: string; isAnimated: boolean }> = {};
    try {
      savedSources = JSON.parse(getBotSetting('premium_emoji_sources_json') || '{}') as Record<
        string,
        { packName: string; isAnimated: boolean }
      >;
    } catch {
      savedSources = {};
    }
    return {
      totalSlots: BOT_EMOJI_SLOTS.length,
      filledCount: BOT_EMOJI_SLOTS.length,
      newlyUpdated: 0,
      packsUsed: [],
      slotSources: savedSources,
      emojis: existing,
    };
  }

  type StickerEntry = {
    custom_emoji_id: string;
    emoji: string;
    packName: string;
    packPriority: number;
    isAnimated: boolean;
    tier: 'LUXURY' | 'FALLBACK';
  };
  const byEmoji = new Map<string, StickerEntry[]>();
  const luxuryStickers: StickerEntry[] = [];
  const allStickers: StickerEntry[] = [];
  const packsUsed: string[] = [];

  const fetchPacks = async (packList: string[], tier: 'LUXURY' | 'FALLBACK') => {
    const results = await Promise.all(
      packList.map(async (packName, idx) => {
        try {
          const res = await callTelegramApiRaw<{
            sticker_type?: string;
            stickers?: Array<{
              custom_emoji_id?: string;
              emoji?: string;
              is_animated?: boolean;
              is_video?: boolean;
            }>;
          }>('getStickerSet', { name: packName });
          if (!res.ok || !res.result || !Array.isArray(res.result.stickers)) return null;
          const customStickers = res.result.stickers.filter((s) => Boolean(s.custom_emoji_id));
          if (customStickers.length === 0) return null;
          return { packName, packPriority: idx, customStickers };
        } catch {
          return null;
        }
      }),
    );

    for (const packData of results) {
      if (!packData) continue;
      const { packName, packPriority, customStickers } = packData;
      packsUsed.push(packName);
      for (const st of customStickers) {
        if (!st.custom_emoji_id) continue;
        const fb = (st.emoji || '✨').trim();
        const isAnimated = Boolean(st.is_animated || st.is_video);
        const entry: StickerEntry = {
          custom_emoji_id: st.custom_emoji_id,
          emoji: fb,
          packName,
          packPriority,
          isAnimated,
          tier,
        };
        allStickers.push(entry);
        if (tier === 'LUXURY') luxuryStickers.push(entry);
        const norm = normalizeEmojiChar(fb);
        const arr = byEmoji.get(norm) || [];
        arr.push(entry);
        byEmoji.set(norm, arr);
      }
    }
  };

  // Query glowing Luxury / Trading / Neon / Crown / Gold / Crypto packs first
  await fetchPacks(STYLISH_LUXURY_EMOJI_PACKS, 'LUXURY');

  // Query fallback animated packs only for symbols missing in luxury packs
  const needsFallback = BOT_EMOJI_SLOTS.some((slotMeta) => {
    const candidates = [slotMeta.defaultFallback, ...slotMeta.matchFallbacks].map(normalizeEmojiChar);
    return !candidates.some((c) => byEmoji.get(c)?.some((s) => s.isAnimated));
  });
  if (needsFallback) {
    await fetchPacks(FALLBACK_SYSTEM_EMOJI_PACKS, 'FALLBACK');
  }

  let newlyUpdated = 0;
  const usedStickerIds = new Set<string>();
  const slotSources: Record<string, { packName: string; isAnimated: boolean }> = {};

  const sortByPriority = (arr: StickerEntry[]): StickerEntry[] =>
    [...arr].sort((a, b) => a.packPriority - b.packPriority);

  const pickBestFromList = (list: StickerEntry[] | undefined): StickerEntry | null => {
    if (!list || list.length === 0) return null;
    // Prefer: (1) Luxury + animated + unused, (2) animated + unused, (3) Luxury + unused, (4) unused, (5) Luxury + animated
    const pools = [
      sortByPriority(list.filter((i) => i.tier === 'LUXURY' && i.isAnimated && !usedStickerIds.has(i.custom_emoji_id))),
      sortByPriority(list.filter((i) => i.isAnimated && !usedStickerIds.has(i.custom_emoji_id))),
      sortByPriority(list.filter((i) => i.tier === 'LUXURY' && !usedStickerIds.has(i.custom_emoji_id))),
      sortByPriority(list.filter((i) => !usedStickerIds.has(i.custom_emoji_id))),
      sortByPriority(list.filter((i) => i.tier === 'LUXURY' && i.isAnimated)),
      sortByPriority(list.filter((i) => i.tier === 'LUXURY')),
      sortByPriority(list),
    ];
    for (const pool of pools) {
      if (pool.length > 0) return pool[0];
    }
    return null;
  };

  // Pass 1: semantic exact match per slot (Luxury animated packs strictly prioritized over generic fallback)
  for (const slotMeta of BOT_EMOJI_SLOTS) {
    const cur = existing[slotMeta.slot];
    if (onlyEmpty && cur && /^\d{10,25}$/.test(cur.emoji_id || '')) {
      usedStickerIds.add(cur.emoji_id);
      continue;
    }
    const candidates = [slotMeta.defaultFallback, ...slotMeta.matchFallbacks];
    let matched: StickerEntry | null = null;
    for (const candidate of candidates) {
      const candidateList = byEmoji.get(normalizeEmojiChar(candidate));
      const picked = pickBestFromList(candidateList);
      if (picked && ((picked.tier === 'LUXURY' && picked.isAnimated) || !matched || (picked.isAnimated && !matched.isAnimated))) {
        matched = picked;
        if (picked.tier === 'LUXURY' && picked.isAnimated) break;
      }
    }
    if (matched) {
      const cleanFallback = slotMeta.defaultFallback || matched.emoji || '✨';
      setBotCustomEmoji(slotMeta.slot, matched.custom_emoji_id, cleanFallback);
      usedStickerIds.add(matched.custom_emoji_id);
      slotSources[slotMeta.slot] = { packName: matched.packName, isAnimated: matched.isAnimated };
      newlyUpdated += 1;
    }
  }

  // Pass 2: fill any still-empty slots with glowing animated luxury stickers
  const afterPass1 = getBotCustomEmojis();
  for (const slotMeta of BOT_EMOJI_SLOTS) {
    const cur = afterPass1[slotMeta.slot];
    if (onlyEmpty && cur && /^\d{10,25}$/.test(cur.emoji_id || '')) continue;
    if (slotSources[slotMeta.slot]) continue;

    const thematicFallbacks = ['✨', '⚡', '💎', '🔥', '👑', '🚀', '📈', '🏆', '💰', '🪙', '🎯', '🌟', '💠'];
    let picked: StickerEntry | null = null;
    for (const fb of thematicFallbacks) {
      const list = byEmoji.get(normalizeEmojiChar(fb))?.filter((s) => s.tier === 'LUXURY');
      const cand = pickBestFromList(list);
      if (cand && !usedStickerIds.has(cand.custom_emoji_id)) {
        picked = cand;
        break;
      }
    }
    if (!picked) {
      picked =
        luxuryStickers.find((s) => s.isAnimated && !usedStickerIds.has(s.custom_emoji_id)) ||
        luxuryStickers.find((s) => !usedStickerIds.has(s.custom_emoji_id)) ||
        allStickers.find((s) => s.isAnimated && !usedStickerIds.has(s.custom_emoji_id)) ||
        allStickers.find((s) => !usedStickerIds.has(s.custom_emoji_id)) ||
        allStickers[0] ||
        null;
    }
    if (picked) {
      setBotCustomEmoji(slotMeta.slot, picked.custom_emoji_id, slotMeta.defaultFallback || picked.emoji || '✨');
      usedStickerIds.add(picked.custom_emoji_id);
      slotSources[slotMeta.slot] = { packName: picked.packName, isAnimated: picked.isAnimated };
      newlyUpdated += 1;
    }
  }

  setBotSetting('premium_emoji_sources_json', JSON.stringify(slotSources));
  const finalMap = getBotCustomEmojis();
  const filledCount = BOT_EMOJI_SLOTS.filter((s) => /^\d{10,25}$/.test(finalMap[s.slot]?.emoji_id || '')).length;
  console.log(
    `[Telegram Premium Emojis] Luxury 3D fill ${filledCount}/${BOT_EMOJI_SLOTS.length} slots (updated=${newlyUpdated}) from packs: ${packsUsed.join(', ') || 'none'}`,
  );

  return {
    totalSlots: BOT_EMOJI_SLOTS.length,
    filledCount,
    newlyUpdated,
    packsUsed,
    slotSources,
    emojis: finalMap,
  };
}

async function importCustomEmojiPack(packShortName: string): Promise<{ imported: number; total: number }> {
  const res = await callTelegramApi<{
    sticker_type?: string;
    stickers?: Array<{ custom_emoji_id?: string; emoji?: string }>;
  }>('getStickerSet', { name: packShortName });
  if (!res || !Array.isArray(res.stickers)) {
    throw new Error(`Emoji pack "${packShortName}" not found or inaccessible.`);
  }
  const customStickers = res.stickers.filter((s) => s.custom_emoji_id);
  if (customStickers.length === 0) {
    throw new Error(`"${packShortName}" is a regular sticker pack, not a custom_emoji pack.`);
  }

  const used = new Set<string>();
  let imported = 0;

  // Pass 1: exact emoji match
  for (const st of customStickers) {
    if (!st.custom_emoji_id) continue;
    const fb = st.emoji || '✨';
    const slot = matchEmojiSlotByFallback(fb, used);
    if (slot) {
      setBotCustomEmoji(slot, st.custom_emoji_id, fb);
      used.add(slot);
      imported += 1;
    }
  }

  // Pass 2: fill any remaining empty slots cleanly
  for (const st of customStickers) {
    if (!st.custom_emoji_id) continue;
    const nextEmpty = BOT_EMOJI_SLOTS.find((m) => !used.has(m.slot) && !getBotCustomEmojis()[m.slot]);
    if (!nextEmpty) break;
    setBotCustomEmoji(nextEmpty.slot, st.custom_emoji_id, st.emoji || nextEmpty.defaultFallback);
    used.add(nextEmpty.slot);
    imported += 1;
  }

  return { imported, total: customStickers.length };
}

export async function verifyTelegramCustomEmoji(rawId: string): Promise<{
  valid: boolean;
  cleanId: string | null;
  emoji?: string;
  setName?: string | null;
  error?: string;
}> {
  const cleanId = extractCustomEmojiId(rawId);
  if (!cleanId) {
    return { valid: false, cleanId: null, error: 'Invalid custom_emoji_id format (expected 10–25 digits).' };
  }
  if (!getBotToken()) {
    return { valid: true, cleanId };
  }
  const res = await callTelegramApiRaw<Array<{ custom_emoji_id?: string; emoji?: string; set_name?: string }>>(
    'getCustomEmojiStickers',
    { custom_emoji_ids: [cleanId] },
  );
  if (!res.ok) {
    return {
      valid: false,
      cleanId,
      error: res.description || 'Telegram could not verify this custom_emoji_id.',
    };
  }
  if (!Array.isArray(res.result) || res.result.length === 0) {
    return {
      valid: false,
      cleanId,
      error: `No Telegram custom emoji exists with ID ${cleanId}. Copy the 17–19 digit custom_emoji_id or send the emoji directly in chat to @${botState.botUsername || 'bot'}.`,
    };
  }
  return {
    valid: true,
    cleanId,
    emoji: res.result[0]?.emoji || '✨',
    setName: res.result[0]?.set_name ?? null,
  };
}

export async function importCustomEmojiPackFromInput(input: string): Promise<{
  packName: string;
  imported: number;
  total: number;
  emojis: Record<string, BotCustomEmojiRow>;
}> {
  const trimmed = input.trim();
  const match = trimmed.match(/(?:t\.me\/addemoji\/)?([A-Za-z0-9_]{3,64})/i);
  if (!match) {
    throw new Error('Provide a valid pack name or t.me/addemoji/PackName link.');
  }
  const packName = match[1];
  const res = await importCustomEmojiPack(packName);
  return {
    packName,
    ...res,
    emojis: getBotCustomEmojis(),
  };
}

export async function testCustomEmojiInTelegram(slot?: string): Promise<{
  ok: boolean;
  textEmojiOk: boolean;
  buttonEmojiOk: boolean;
  message?: string;
  error?: string;
}> {
  if (!getBotToken()) {
    return { ok: false, textEmojiOk: false, buttonEmojiOk: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
  }
  const owners = getBotOwnerIds();
  const targetOwnerId = owners[0];
  if (!targetOwnerId) {
    return {
      ok: false,
      textEmojiOk: false,
      buttonEmojiOk: false,
      error: 'Set your Bot Owner Telegram ID first so the bot knows which chat to test in.',
    };
  }
  const emojis = getBotCustomEmojis();
  const entry = (slot && emojis[slot]) || Object.values(emojis)[0];
  if (!entry) {
    return {
      ok: false,
      textEmojiOk: false,
      buttonEmojiOk: false,
      error: 'Save at least one custom emoji or fallback emoji first before testing.',
    };
  }
  const chatId = Number(targetOwnerId);
  const slotMeta = BOT_EMOJI_SLOTS.find((s) => s.slot === entry.slot);
  const label = slotMeta ? slotMeta.label.replace(/^[^\w\s]+\s*/, '').trim() || entry.slot : entry.slot;
  const hasPremiumId = /^\d{10,25}$/.test(entry.emoji_id || '');
  const textHtml = hasPremiumId
    ? `🧪 <b>Premium Emoji Test (<code>${escapeHtml(entry.slot)}</code>):</b> <tg-emoji emoji-id="${entry.emoji_id}">${escapeHtml(entry.fallback)}</tg-emoji>`
    : `🧪 <b>Manual Emoji Test (<code>${escapeHtml(entry.slot)}</code>):</b> ${escapeHtml(entry.fallback)}`;
  const markup = {
    inline_keyboard: [
      [
        hasPremiumId
          ? {
              text: label,
              callback_data: 'TOOL:MENU',
              icon_custom_emoji_id: entry.emoji_id,
              style: 'success',
            }
          : {
              text: `${entry.fallback} ${label}`,
              callback_data: 'TOOL:MENU',
              style: 'success',
            },
      ],
    ],
  };

  const fullRes = await callTelegramApiRaw('sendMessage', {
    chat_id: chatId,
    text: textHtml,
    parse_mode: 'HTML',
    reply_markup: markup,
  });
  if (fullRes.ok) {
    botState.lastEmojiError = null;
    return {
      ok: true,
      textEmojiOk: true,
      buttonEmojiOk: true,
      message: hasPremiumId
        ? `Live test sent to TG ID ${targetOwnerId}! Note: In DMs, Creator Telegram Premium renders animated emojis; in Channels, Telegram additionally requires a Fragment Collectible Username linked to @${botState.botUsername || 'your_bot'}.`
        : `Manual emoji test sent to TG ID ${targetOwnerId}!`,
    };
  }

  // Probe text <tg-emoji> vs button icon separately to pinpoint Telegram restriction
  const textOnlyRes = await callTelegramApiRaw('sendMessage', {
    chat_id: chatId,
    text: textHtml,
    parse_mode: 'HTML',
  });
  const btnOnlyRes = await callTelegramApiRaw('sendMessage', {
    chat_id: chatId,
    text: `🧪 Button Icon Test (${escapeHtml(entry.slot)}):`,
    reply_markup: markup,
  });

  const rawErr = fullRes.description || btnOnlyRes.description || textOnlyRes.description || 'Telegram rejected custom emoji';
  const needsPremiumHint = /emoji|document|right|premium|fragment|icon/i.test(rawErr)
    ? ' — Note: Telegram only allows bots to display Premium Emojis if the @BotFather creator account has active Telegram Premium OR the bot owns a Fragment collectible username.'
    : '';
  botState.lastEmojiError = `${rawErr}${needsPremiumHint}`;

  return {
    ok: Boolean(textOnlyRes.ok || btnOnlyRes.ok),
    textEmojiOk: Boolean(textOnlyRes.ok),
    buttonEmojiOk: Boolean(btnOnlyRes.ok),
    message: textOnlyRes.ok
      ? `Text <tg-emoji> works, but button icon failed (${btnOnlyRes.description || rawErr}).`
      : btnOnlyRes.ok
        ? `Button icon works, but inline <tg-emoji> failed (${textOnlyRes.description || rawErr}).`
        : undefined,
    error: botState.lastEmojiError,
  };
}

export async function testBotMessageTemplateInTelegram(
  key: string,
  lang: 'en' | 'bn' = 'en',
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const targetOwnerId = getBotOwnerId();
  if (!targetOwnerId || !/^\d{4,20}$/.test(targetOwnerId)) {
    return { ok: false, error: 'Set your Bot Owner Telegram ID first in the Emojis tab.' };
  }
  const map = getEmojiMap();
  const sampleVars: Record<string, string | number> = {
    plan_line: `${ce('crown', '👑', map)} <b>𝐏𝐥𝐚𝐧 :</b> <code>MONTHLY PRO</code> · ✨ <code>UNLIMITED</code>`,
    setup_line: `${ce('settings', '⚙️', map)} <b>𝐒𝐞𝐭𝐮𝐩 :</b> <code>M1</code> · <code>OTC</code> · <code>1-Step MTG</code>`,
    today_line: `${ce('results', '📈', map)} <b>𝐓𝐨𝐝𝐚𝐲 :</b> <code>14W - 1L</code>`,
    market_filter: 'OTC',
    market_label: 'OTC',
    quota: 'UNLIMITED PRO',
    count: 24,
    asset: 'EURUSD OTC',
    mode: '𝐀𝐔𝐓𝐎 #𝟏 𝐒𝐈𝐆𝐍𝐀𝐋',
    signal: `${ce('call', '🟢', map)} 𝐂𝐀𝐋𝐋 ▲`,
    trend: 'Uptrend Follow',
    score: 91,
    category: 'SURE SHOT',
    agreed: 54,
    total_strategies: 60,
    payout: 92,
    price: '1.08420',
    timeframe: 'M1',
    entry_time: '21:15 UTC+6',
    mtg: '1-Step MTG',
    id: 'SIG-PREVIEW',
    news: `${ce('news', '📰', map)} <b>𝐍𝐞𝐰𝐬 :</b> <code>Bullish USD bias</code>`,
    analysis: '54/60 (90%) · Bullish Engulfing · ADX 34 · RSI 58 · MTF BULLISH',
    channel_title: 'VIP Signals Channel',
    tf: 'M1',
    pace: '1m',
    auto_results: 'ON',
    started_at: '21:00 UTC+6',
    closed_at: '22:00 UTC+6',
    total: 15,
    total_wins: 14,
    direct_wins: 11,
    mtg_wins: 3,
    losses: 1,
    draws: 0,
    win_rate: '93.3%',
    top_diagnostics: '• <b>EUR/USD OTC</b> (<code>91%</code>): Score <code>68</code> — <i>Ranging filter</i>',
    min_score: 72,
    reasons: 'Score below threshold',
    outcome_banner: renderBotTemplate('win_banner', lang, {}, map),
    entry_price: '1.08420',
    exit_price: '1.08465',
    engine: 'GEMINI VISION AI',
    pair: 'EURUSD OTC',
    direction: '🟢 CALL ▲',
    confidence: 88,
    pattern: 'Bullish Pinbar',
    sr: 'Strong Support 1.0840',
    entry: 'Next M1 Candle CALL',
    summary: 'Strong buyer rejection from demand zone aligned with EMA 9/21 crossover.',
    highlights: '\n• Clean higher low\n• Volume spike on breakout',
    notice: '',
    limit: 5,
    live_limit: FREE_DAILY_LIMITS.LIVE,
    future_limit: FREE_DAILY_LIMITS.FUTURE,
    weekly_price: MEMBERSHIP_PLANS.WEEKLY.priceUsd,
    monthly_price: MEMBERSHIP_PLANS.MONTHLY.priceUsd,
    plan: 'MONTHLY',
    payment_id: 108,
    tg_id: targetOwnerId,
  };

  if (key.startsWith('btn_')) {
    const btnSlotMap: Record<string, { slot: string; fb: string }> = {
      btn_start_bot: { slot: 'brand', fb: '⚡' },
      btn_get_unlimited: { slot: 'crown', fb: '👑' },
      btn_open_miniapp: { slot: 'miniapp', fb: '🚀' },
      btn_future_miniapp: { slot: 'miniapp_future', fb: '📲' },
      btn_aiscan_miniapp: { slot: 'miniapp_ai', fb: '🤖' },
      btn_news_miniapp: { slot: 'news', fb: '📰' },
      btn_otc_markets: { slot: 'otc', fb: '🔥' },
      btn_real_markets: { slot: 'real_market', fb: '📈' },
      btn_auto_detect_pairs: { slot: 'live', fb: '⚡' },
      btn_manual_pairs: { slot: 'volatility', fb: '📊' },
      btn_live_signal: { slot: 'live', fb: '⚡' },
      btn_auto_signal: { slot: 'auto', fb: '🤖' },
      btn_future_signal: { slot: 'future', fb: '🔮' },
      btn_checker: { slot: 'checker', fb: '🔍' },
      btn_perf: { slot: 'perf', fb: '🏆' },
      btn_volatility: { slot: 'volatility', fb: '📊' },
      btn_pulse: { slot: 'pulse', fb: '📡' },
      btn_results: { slot: 'results', fb: '📈' },
      btn_pair: { slot: 'pair', fb: '🎯' },
      btn_payouts: { slot: 'payout', fb: '💰' },
      btn_news: { slot: 'news', fb: '📰' },
      btn_aiscan: { slot: 'aiscan', fb: '📸' },
      btn_plans: { slot: 'crown', fb: '👑' },
      btn_settings: { slot: 'settings', fb: '⚙️' },
      btn_refresh_menu: { slot: 'refresh', fb: '🔄' },
      btn_main_menu: { slot: 'back', fb: '🏠' },
      btn_back: { slot: 'back', fb: '⬅️' },
      btn_analysis_again: { slot: 'refresh', fb: '🔄' },
      btn_check_result: { slot: 'checker', fb: '🔍' },
      btn_change_pair: { slot: 'volatility', fb: '📊' },
      btn_channel_auto: { slot: 'channel', fb: '📢' },
      btn_owner_admin: { slot: 'shield', fb: '🛡️' },
    };
    const meta = btnSlotMap[key] ?? { slot: 'brand', fb: '✨' };
    const previewBtn = makeTemplateBtn(key, meta.slot, meta.fb, 'TOOL:MENU', lang, 'primary', map);
    const res = await sendOrEditMessage(
      Number(targetOwnerId),
      `🧪 <b>𝐁𝐮𝐭𝐭𝐨𝐧 𝐏𝐫𝐞𝐯𝐢𝐞𝐰 (<code>${escapeHtml(key)}</code> · ${lang.toUpperCase()}) :</b>`,
      { inline_keyboard: [[previewBtn]] },
    );
    if (res) {
      return { ok: true, message: `Button preview sent to Owner TG ID ${targetOwnerId}!` };
    }
    return { ok: false, error: 'Failed to send button preview to Telegram.' };
  }

  const rendered = renderBotTemplate(key, lang, sampleVars, map);
  const res = await sendOrEditMessage(Number(targetOwnerId), `🧪 <b>𝐏𝐫𝐞𝐯𝐢𝐞𝐰 (<code>${escapeHtml(key)}</code> · ${lang.toUpperCase()}) :</b>\n\n${rendered}`);
  if (res) {
    return { ok: true, message: `Preview sent to Owner TG ID ${targetOwnerId}!` };
  }
  return { ok: false, error: 'Failed to send preview message to Telegram.' };
}

async function handleOwnerCustomEmojiMessage(
  chatId: number,
  user: UserRow,
  text: string,
  entities: TgMessageEntity[],
): Promise<boolean> {
  const customEntities = entities.filter((e) => e.type === 'custom_emoji' && e.custom_emoji_id);
  if (customEntities.length === 0) return false;
  const tgId = user.telegram_id;
  if (!isBotOwner(tgId)) return false;

  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
  const targetSlot = pendingEmojiSlotByUser.get(tgId);

  if (targetSlot && customEntities.length === 1) {
    const ent = customEntities[0];
    const fb = text.slice(ent.offset, ent.offset + ent.length) || '✨';
    setBotCustomEmoji(targetSlot, ent.custom_emoji_id!, fb);
    pendingEmojiSlotByUser.delete(tgId);
    await sendEmojiStudioMenu(chatId, user);
    return true;
  }

  const used = new Set<string>();
  const assignedList: string[] = [];

  for (const ent of customEntities) {
    const id = ent.custom_emoji_id!;
    const fb = text.slice(ent.offset, ent.offset + ent.length) || '✨';
    let slot = targetSlot && !used.has(targetSlot) ? targetSlot : matchEmojiSlotByFallback(fb, used);
    if (!slot) {
      const existing = getBotCustomEmojis();
      const emptySlot = BOT_EMOJI_SLOTS.find((m) => !used.has(m.slot) && !existing[m.slot]);
      const anyUnused = BOT_EMOJI_SLOTS.find((m) => !used.has(m.slot));
      slot = (emptySlot || anyUnused)?.slot ?? null;
    }
    if (slot) {
      setBotCustomEmoji(slot, id, fb);
      used.add(slot);
      assignedList.push(`• <code>${escapeHtml(slot)}</code> → <tg-emoji emoji-id="${id}">${escapeHtml(fb)}</tg-emoji>`);
    }
  }
  pendingEmojiSlotByUser.delete(tgId);

  const map = getEmojiMap();
  const confirmHtml =
    lang === 'bn'
      ? `<blockquote><b>✅ ${assignedList.length}টি Telegram Premium Emoji সেট হয়েছে!</b></blockquote>\n\n${assignedList.join('\n')}`
      : `<blockquote><b>✅ Applied ${assignedList.length} Telegram Premium Emoji(s)!</b></blockquote>\n\n${assignedList.join('\n')}`;

  await sendOrEditMessage(chatId, confirmHtml, {
    inline_keyboard: [
      [makeBtn('brand', lang === 'bn' ? 'প্রিভিউ মেনু দেখুন' : 'Open Updated Menu', '💎', 'TOOL:MENU', 'success', map)],
      [makeBtn('settings', lang === 'bn' ? 'ইমোজি স্টুডিও' : 'Emoji Studio', '✨', 'TOOL:EMOJIS', 'primary', map)],
    ],
  });
  return true;
}

function getCallbackTouchToast(data: string): string | undefined {
  if (data === 'ADMIN:CHANNELS') return '📢 Loading Channels...';
  if (data.startsWith('ADMIN:CH_START_SESSION:')) return '🚀 Starting session & announcing...';
  if (data.startsWith('ADMIN:CH_CLOSE_SESSION:')) return '🏁 Closing session & sending recap...';
  if (data.startsWith('ADMIN:CH_UP:')) return '🟢 Scanning best UP (CALL) signal...';
  if (data.startsWith('ADMIN:CH_DOWN:')) return '🔴 Scanning best DOWN (PUT) signal...';
  if (data.startsWith('ADMIN:CH_NOW:')) return '⚡ Scanning & broadcasting signal...';
  if (data.startsWith('ADMIN:CH_VERIFY:')) return '🔄 Checking bot admin status...';
  if (data.startsWith('ADMIN:CH')) return '📢 Updating channel...';
  if (data === 'TOOL:MENU') return '✨ Menu updated';
  if (data === 'TOOL:LIVE') return '🌐 Select market type';
  if (data === 'TOOL:AUTO') return '⚡ Launching Auto #1 Scanner...';
  if (data === 'TOOL:FUTURE') return '🔮 Launching Future AI...';
  if (data === 'TOOL:NEWS') return '📰 Checking Live Economic News...';
  if (data === 'TOOL:AISCAN') return '🤖 AI Chart Scan Ready';
  if (data === 'TOOL:ADMIN' || data === 'ADMIN:HOME') return '🛡 Admin Panel';
  if (data === 'TOOL:EMOJIS') return '✨ Opening Premium Emoji Studio...';
  if (data.startsWith('SCAN_AUTO:')) return '⚡ Scanning #1 setup...';
  if (data.startsWith('ANALYZE_PAIR:')) return '📊 Analyzing pair...';
  if (data.startsWith('SET_LANG:')) return '✓ Language updated';
  if (data.startsWith('SET_TF:')) return '✓ Timeframe updated';
  if (data.startsWith('SET_FILTER:')) return '✓ Market filter updated';
  if (data.startsWith('SET_MTG:')) return '✓ MTG mode updated';
  if (data.startsWith('SET_GEMINI:')) return '✓ AI Engine updated';
  if (data.startsWith('CHECK_SIG:')) return '🔍 Checking trade result...';
  if (data.startsWith('EMOJI_SLOT:')) return '🎯 Send 1 Premium Emoji in chat';
  return undefined;
}

function ackCallbackQueryImmediately(cq?: TelegramUpdate['callback_query']): void {
  if (!cq?.id || answeredCallbackIds.has(cq.id)) return;
  answeredCallbackIds.add(cq.id);
  if (answeredCallbackIds.size > 500) {
    const first = answeredCallbackIds.values().next().value;
    if (first !== undefined) answeredCallbackIds.delete(first);
  }
  const tgId = cq.from?.id ? String(cq.from.id) : '';
  const data = cq.data || '';
  const isOwnerScoped = data.startsWith('ADMIN:') || data === 'TOOL:ADMIN' || data === 'TOOL:EMOJIS';
  const toast = isOwnerScoped
    ? (tgId && isBotOwner(tgId) ? getCallbackTouchToast(data) : undefined)
    : getCallbackTouchToast(data);

  void callTelegramApiRaw('answerCallbackQuery', {
    callback_query_id: cq.id,
    ...(toast ? { text: toast, show_alert: false } : {}),
  });
}

export async function handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
  if (update.my_chat_member) {
    await handleMyChatMemberUpdate(update);
    return;
  }

  if (update.channel_post) {
    await handleChannelPostDiscovery(update.channel_post);
    return;
  }

  if (update.callback_query && update.callback_query.from) {
    const cq = update.callback_query;
    ackCallbackQueryImmediately(cq);

    const fromUser = update.callback_query.from;
    const tgId = String(fromUser.id);
    const chatId = cq.message?.chat?.id ?? fromUser.id;
    const isPhotoMessage = Array.isArray(cq.message?.photo) && cq.message.photo.length > 0;
    const editMsgId = !isPhotoMessage ? cq.message?.message_id : undefined;
    const data = cq.data || '';

    const user = upsertTelegramUser({
      telegram_id: tgId,
      username: fromUser.username ?? null,
      first_name: fromUser.first_name ?? null,
      last_name: fromUser.last_name ?? null,
    });

    try {
      if (data.startsWith('ADMIN:')) {
        if (!isBotOwner(tgId)) return;
        const parts = data.split(':');
        const action = parts[1];
        if (action === 'HOME') {
          await sendAdminDashboard(chatId, user, editMsgId);
          return;
        }
        if (action === 'PAYS') {
          const pg = Number(parts[2] || 0);
          await sendAdminPayments(chatId, user, Number.isFinite(pg) ? pg : 0, editMsgId);
          return;
        }
        if (action === 'PAY_OK') {
          const payId = Number(parts[2]);
          const pay = adminListPaymentRecords(150).find((p) => p.id === payId);
          if (pay && pay.status === 'PENDING_VERIFICATION') {
            const res = adminActivateMembership({
              telegram_id: pay.telegram_id,
              plan: pay.plan,
              payment_id: pay.id,
              processed_by: `tg_owner:${tgId}`,
              notes: 'Approved via Telegram Owner Panel',
            });
            await notifyUserMembershipActivated(res.user.telegram_id, pay.plan, res.payment.duration_days);
          }
          await sendAdminPayments(chatId, user, 0, editMsgId);
          return;
        }
        if (action === 'PAY_NO') {
          const payId = Number(parts[2]);
          if (Number.isFinite(payId)) {
            adminRejectPayment(payId, `tg_owner:${tgId}`);
          }
          await sendAdminPayments(chatId, user, 0, editMsgId);
          return;
        }
        if (action === 'USERS') {
          const pg = Number(parts[2] || 0);
          await sendAdminUsers(chatId, user, Number.isFinite(pg) ? pg : 0, editMsgId);
          return;
        }
        if (action === 'USER') {
          const targetId = parts[2];
          if (targetId) await sendAdminUserDetail(chatId, user, targetId, editMsgId);
          return;
        }
        if (action === 'ACT') {
          const targetId = parts[2];
          const plan = parts[3] === 'WEEKLY' ? 'WEEKLY' : 'MONTHLY';
          if (targetId) {
            const res = adminActivateMembership({
              telegram_id: targetId,
              plan,
              processed_by: `tg_owner:${tgId}`,
              notes: 'Activated via Telegram Owner Panel',
            });
            await notifyUserMembershipActivated(targetId, plan, res.payment.duration_days);
            await sendAdminUserDetail(chatId, user, targetId, editMsgId);
          }
          return;
        }
        if (action === 'EXT') {
          const targetId = parts[2];
          const days = Number(parts[3] || 7);
          if (targetId) {
            adminExtendMembership({
              telegram_id: targetId,
              add_days: Number.isFinite(days) ? days : 7,
              processed_by: `tg_owner:${tgId}`,
            });
            await sendAdminUserDetail(chatId, user, targetId, editMsgId);
          }
          return;
        }
        if (action === 'FREE') {
          const targetId = parts[2];
          if (targetId) {
            adminChangePlan({ telegram_id: targetId, plan: 'NONE' });
            await sendAdminUserDetail(chatId, user, targetId, editMsgId);
          }
          return;
        }
        if (action === 'SUSP') {
          const targetId = parts[2];
          if (targetId) {
            adminSuspendMembership({ telegram_id: targetId, reason: 'Suspended by owner in Telegram' });
            await sendAdminUserDetail(chatId, user, targetId, editMsgId);
          }
          return;
        }
        if (action === 'CFG') {
          await sendAdminScannerConfig(chatId, user, editMsgId);
          return;
        }
        if (action === 'CFG_SET') {
          const field = parts[2];
          const val = Number(parts[3]);
          if (field === 'min_score' && Number.isFinite(val)) {
            updateScannerConfig({ min_score: val });
          } else if (field === 'min_payout' && Number.isFinite(val)) {
            updateScannerConfig({ min_payout: val });
          } else if (field === 'allow_mtg1' && Number.isFinite(val)) {
            updateScannerConfig({ allow_mtg1: val ? 1 : 0 });
          } else if (field === 'otc_strict_mode' && Number.isFinite(val)) {
            updateScannerConfig({ otc_strict_mode: val ? 1 : 0 });
          } else if (field === 'loss_cooldown_min' && Number.isFinite(val)) {
            updateScannerConfig({ loss_cooldown_min: val });
          }
          await sendAdminScannerConfig(chatId, user, editMsgId);
          return;
        }
        if (action === 'CHANNELS') {
          await sendAdminChannelsList(chatId, user, editMsgId);
          return;
        }
        if (action === 'CH') {
          const channelId = parts[2];
          if (channelId) await sendAdminChannelDetail(chatId, user, channelId, editMsgId);
          return;
        }
        if (action === 'CH_TOGGLE') {
          const channelId = parts[2];
          const ch = channelId ? getSignalChannel(channelId) : null;
          if (ch) {
            if (!ch.is_admin) {
              const verified = await addOrVerifyTelegramChannel(ch.chat_id, tgId);
              await sendAdminChannelDetail(
                chatId,
                user,
                ch.chat_id,
                editMsgId,
                verified.channel?.is_admin ? 'Verified Admin & Auto Signal Activated!' : verified.error || 'Bot is still not Admin in this channel.',
              );
            } else {
              const nextEnabled = ch.enabled ? 0 : 1;
              bumpChannelSessionEpoch(ch.chat_id);
              updateSignalChannelSettings(ch.chat_id, {
                enabled: nextEnabled,
                session_started_at: nextEnabled ? (ch.session_started_at ?? Date.now()) : null,
              });
              if (nextEnabled) {
                void runChannelAutoSignalTick();
              }
              await sendAdminChannelDetail(
                chatId,
                user,
                ch.chat_id,
                editMsgId,
                nextEnabled ? '🟢 Auto Signal STARTED (Running 24/7)' : '⏸ Auto Signal OFF',
              );
            }
          }
          return;
        }
        if (action === 'CH_TF') {
          const channelId = parts[2];
          const tf = Number(parts[3]);
          if (channelId && Number.isFinite(tf)) {
            updateSignalChannelSettings(channelId, { tf_sec: tf });
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId);
          }
          return;
        }
        if (action === 'CH_MKT') {
          const channelId = parts[2];
          const mkt = parts[3] === 'OTC' || parts[3] === 'REAL' ? parts[3] : 'ALL';
          if (channelId) {
            updateSignalChannelSettings(channelId, { market_filter: mkt });
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId);
          }
          return;
        }
        if (action === 'CH_INT') {
          const channelId = parts[2];
          const mins = Number(parts[3]);
          if (channelId && Number.isFinite(mins)) {
            updateSignalChannelSettings(channelId, { interval_min: mins });
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId);
          }
          return;
        }
        if (action === 'CH_MTG') {
          const channelId = parts[2];
          const ch = channelId ? getSignalChannel(channelId) : null;
          if (ch) {
            updateSignalChannelSettings(channelId, { allow_mtg: ch.allow_mtg ? 0 : 1 });
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId);
          }
          return;
        }
        if (action === 'CH_RES') {
          const channelId = parts[2];
          const ch = channelId ? getSignalChannel(channelId) : null;
          if (ch) {
            updateSignalChannelSettings(channelId, { post_results: ch.post_results ? 0 : 1 });
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId);
          }
          return;
        }
        if (action === 'CH_VERIFY') {
          const channelId = parts[2];
          if (channelId) {
            const res = await addOrVerifyTelegramChannel(channelId, tgId);
            await sendAdminChannelDetail(
              chatId,
              user,
              channelId,
              editMsgId,
              res.channel?.is_admin
                ? 'Verified: Bot is Channel Admin'
                : res.error || 'Bot does not have Admin + Post Messages yet',
            );
          }
          return;
        }
        if (action === 'CH_START_SESSION') {
          const channelId = parts[2];
          if (channelId) {
            const res = await startChannelSession(channelId);
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId, res.message);
          }
          return;
        }
        if (action === 'CH_CLOSE_SESSION') {
          const channelId = parts[2];
          if (channelId) {
            const res = await closeChannelSession(channelId);
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId, res.message);
          }
          return;
        }
        if (action === 'CH_UP') {
          const channelId = parts[2];
          if (channelId) {
            const res = await triggerDirectionalChannelSignal(channelId, 'CALL');
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId, res.message);
          }
          return;
        }
        if (action === 'CH_DOWN') {
          const channelId = parts[2];
          if (channelId) {
            const res = await triggerDirectionalChannelSignal(channelId, 'PUT');
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId, res.message);
          }
          return;
        }
        if (action === 'CH_NOW') {
          const channelId = parts[2];
          if (channelId) {
            const res = await triggerImmediateChannelSignal(channelId, { allowSessionFallback: true });
            await sendAdminChannelDetail(chatId, user, channelId, editMsgId, res.message);
          }
          return;
        }
        if (action === 'CH_DEL') {
          const channelId = parts[2];
          if (channelId) {
            bumpChannelSessionEpoch(channelId);
            deleteSignalChannel(channelId);
            await sendAdminChannelsList(chatId, user, editMsgId, 'Channel removed from auto-signal list.');
          }
          return;
        }
        return;
      }

      if (data.startsWith('TOOL:')) {
        await dispatchTool(chatId, user, data.slice(5), editMsgId);
        return;
      }

      if (data.startsWith('EMOJI_SLOT:')) {
        if (isBotOwner(tgId)) {
          const slot = data.slice('EMOJI_SLOT:'.length);
          pendingEmojiSlotByUser.set(tgId, slot);
          await sendEmojiStudioMenu(chatId, user, editMsgId);
        }
        return;
      }

      if (data === 'EMOJI_RESET') {
        if (isBotOwner(tgId)) {
          resetBotCustomEmojis();
          pendingEmojiSlotByUser.delete(tgId);
          await sendEmojiStudioMenu(chatId, user, editMsgId);
        }
        return;
      }

      if (data.startsWith('LIVE_MKT:')) {
        const mkt = data.split(':')[1] === 'REAL' ? 'REAL' : 'OTC';
        await sendAnalysisModeMenu(chatId, user, mkt, editMsgId);
        return;
      }

      if (data.startsWith('SCAN_AUTO:')) {
        const filter = data.split(':')[1] === 'REAL' ? 'REAL' : data.split(':')[1] === 'OTC' ? 'OTC' : 'ALL';
        await runBotScanner(chatId, user, 'AUTO', filter, editMsgId);
        return;
      }

      if (data.startsWith('PAIRS:')) {
        const parts = data.split(':');
        const mkt = parts[1] === 'REAL' ? 'REAL' : 'OTC';
        const page = Number(parts[2] || 0);
        await sendManualPairsGrid(chatId, user, mkt, Number.isFinite(page) ? page : 0, editMsgId);
        return;
      }

      if (data.startsWith('ANALYZE_PAIR:')) {
        const symbol = data.slice('ANALYZE_PAIR:'.length);
        await runManualPairSignal(chatId, user, symbol, editMsgId);
        return;
      }

      if (data.startsWith('CHECK_SIG:')) {
        const sigId = data.slice('CHECK_SIG:'.length);
        await handleCheckSingleSignal(chatId, user, sigId);
        return;
      }

      if (data.startsWith('SET_LANG:')) {
        const lang: 'en' | 'bn' = data.split(':')[1] === 'bn' ? 'bn' : 'en';
        const updated = updateUserPreferences(tgId, { preferred_lang: lang }) || user;
        await sendSettingsMenu(chatId, updated, editMsgId);
        return;
      }

      if (data.startsWith('SET_TF:')) {
        const tf = Number(data.split(':')[1]);
        const updated = updateUserPreferences(tgId, { preferred_tf: tf }) || user;
        await sendSettingsMenu(chatId, updated, editMsgId);
        return;
      }

      if (data.startsWith('SET_FILTER:')) {
        const filter = data.split(':')[1] as 'ALL' | 'OTC' | 'REAL';
        const updated = updateUserPreferences(tgId, { preferred_market_filter: filter }) || user;
        await sendSettingsMenu(chatId, updated, editMsgId);
        return;
      }

      if (data.startsWith('SET_MTG:')) {
        const mtg = data.split(':')[1] === '0' ? 0 : 1;
        const updated = updateUserPreferences(tgId, { preferred_mtg: mtg }) || user;
        await sendSettingsMenu(chatId, updated, editMsgId);
        return;
      }

      if (data.startsWith('SET_GEMINI:')) {
        const gemOn = data.split(':')[1] === '1' ? 1 : 0;
        const updated = updateUserPreferences(tgId, { gemini_enabled: gemOn }) || user;
        await sendSettingsMenu(chatId, updated, editMsgId);
        return;
      }

      if (data.startsWith('PAIR:')) {
        await handlePairInsight(chatId, user, data.slice(5), editMsgId);
        return;
      }

      if (data.startsWith('REQ_PLAN:')) {
        const plan = data.split(':')[1] === 'WEEKLY' ? 'WEEKLY' : 'MONTHLY';
        const rec = createPaymentRequest({
          telegram_id: tgId,
          plan,
          notes: 'Requested via Telegram Bot chat',
        });
        const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';
        const map = getEmojiMap();
        await sendOrEditMessage(
          chatId,
          renderBotTemplate(
            'plan_request_confirm',
            lang,
            {
              plan,
              payment_id: rec.id,
              tg_id: escapeHtml(tgId),
            },
            map,
          ),
          {
            inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]],
          },
          editMsgId,
        );
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'Unexpected error';
      await sendOrEditMessage(chatId, `⚠️ <b>${escapeHtml(errText)}</b>`);
    }
    return;
  }

  const msg = update?.message;
  if (!msg || !msg.chat || !msg.from) return;
  if (msg.chat.type && msg.chat.type !== 'private') return;

  const tgId = String(msg.from.id);
  const user = upsertTelegramUser({
    telegram_id: tgId,
    username: msg.from.username ?? null,
    first_name: msg.from.first_name ?? null,
    last_name: msg.from.last_name ?? null,
  });
  const lang: 'en' | 'bn' = user.preferred_lang === 'bn' ? 'bn' : 'en';

  if (msg.message_id) {
    reactTelegramMessage(msg.chat.id, msg.message_id, '⚡');
  }

  // Handle chart screenshot photos (or uncompressed image documents) sent directly to the bot using Gemini Vision AI
  const docImageFileId =
    msg.document?.file_id &&
    typeof msg.document.mime_type === 'string' &&
    msg.document.mime_type.toLowerCase().startsWith('image/') &&
    (!msg.document.file_size || msg.document.file_size <= 10 * 1024 * 1024)
      ? msg.document.file_id
      : null;

  if ((Array.isArray(msg.photo) && msg.photo.length > 0) || docImageFileId) {
    const map = getEmojiMap();
    if (!isMembershipActive(user) && !isBotOwner(tgId)) {
      await sendMembershipGateMessage(msg.chat.id, user, lang, 'PRO_TOOL');
      return;
    }
    const token = getBotToken();
    const bestPhotoFileId =
      Array.isArray(msg.photo) && msg.photo.length > 0 ? msg.photo[msg.photo.length - 1]?.file_id : docImageFileId;
    if (!token || !bestPhotoFileId) {
      await sendOrEditMessage(msg.chat.id, '⚠️ Unable to read uploaded photo.');
      return;
    }
    const statusId = await animateTouchFrame(
      msg.chat.id,
      undefined,
      lang === 'bn'
        ? '🤖 <b>Gemini Vision AI চার্ট স্ক্রিনশট স্ক্যান করছে...</b>\n<code>[█████░░░░░] 55%</code>'
        : '🤖 <b>Gemini Vision AI scanning chart screenshot...</b>\n<code>[█████░░░░░] 55%</code>',
    );
    try {
      const fileMeta = await callTelegramApi<{ file_path?: string }>('getFile', { file_id: bestPhotoFileId });
      if (!fileMeta?.file_path) {
        throw new Error('Could not download Telegram photo file.');
      }
      const imgRes = await fetch(`https://api.telegram.org/file/bot${token}/${fileMeta.file_path}`);
      if (!imgRes.ok) {
        throw new Error(`Telegram file download failed (${imgRes.status})`);
      }
      const arrBuf = await imgRes.arrayBuffer();
      const base64 = Buffer.from(arrBuf).toString('base64');
      const ext = fileMeta.file_path.toLowerCase();
      const mimeType =
        msg.document?.mime_type?.toLowerCase().startsWith('image/')
          ? msg.document.mime_type
          : ext.endsWith('.png')
            ? 'image/png'
            : ext.endsWith('.webp')
              ? 'image/webp'
              : 'image/jpeg';
      const captionHint = (msg.caption || '').trim().toUpperCase().match(/\b[A-Z]{6}(?:_?OTC)?\b/)?.[0];

      const analysis = await analyzeChartScreenshotWithFallback({
        base64Data: base64,
        mimeType,
        engineMode: 'AUTO',
        geminiEnabled: user.gemini_enabled === 1,
        optionalSymbol: captionHint,
        optionalTfSec: 60,
      });
      incrementUserAiScanCount(tgId);

      const dirBadge =
        analysis.direction === 'CALL'
          ? '🟢 CALL ▲'
          : analysis.direction === 'PUT'
            ? '🔴 PUT ▼'
            : '⚪ NEUTRAL';
      const engineBadge =
        analysis.engineUsed === 'GEMINI_AI'
          ? `✨ GEMINI VISION AI (${escapeHtml(analysis.modelUsed || 'gemini')})`
          : '⚙️ LOCAL QUANT ENGINE';
      const highlightsBlock =
        analysis.strategyHighlights && analysis.strategyHighlights.length > 0
          ? `\n\n<b>📌 Key Points:</b>\n${analysis.strategyHighlights.slice(0, 4).map((h) => `• ${escapeHtml(h)}`).join('\n')}`
          : '';
      const noticeLine = analysis.fallbackNotice
        ? `\n\nℹ️ <i>${escapeHtml(analysis.fallbackNotice)}</i>`
        : '';

      const replyHtml = renderBotTemplate(
        'ai_scan_result',
        lang,
        {
          engine: engineBadge,
          pair: escapeHtml(analysis.detectedPair),
          tf: escapeHtml(analysis.detectedTimeframe),
          direction: dirBadge,
          confidence: analysis.confidence,
          trend: escapeHtml(analysis.trend),
          pattern: escapeHtml(analysis.pattern),
          sr: escapeHtml(analysis.supportResistance),
          entry: escapeHtml(analysis.entryAdvice),
          summary: escapeHtml(analysis.summary),
          highlights: highlightsBlock,
          notice: noticeLine,
        },
        map,
      );

      const aiMiniUrl = getMiniAppTabUrl('AISCAN');
      await sendOrEditMessage(
        msg.chat.id,
        replyHtml,
        {
          inline_keyboard: [
            ...(aiMiniUrl ? [[makeTemplateWebAppBtn('btn_aiscan_miniapp', 'miniapp_ai', '🤖', aiMiniUrl, lang, 'primary', map)]] : []),
            [makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)],
          ],
        },
        statusId,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unable to analyze chart photo.';
      await sendOrEditMessage(
        msg.chat.id,
        `⚠️ <b>AI Chart Scan Failed:</b> ${escapeHtml(errMsg)}`,
        {
          inline_keyboard: [[makeBtn('back', lang === 'bn' ? 'মেইন মেনু' : 'Main Menu', '🏠', 'TOOL:MENU', 'danger', map)]],
        },
        statusId,
      );
    }
    return;
  }

  if (typeof msg.text !== 'string') return;
  const text = msg.text.trim();

  try {
    // Owner-only /admin command (claims passcode on first setup if unclaimed, or verifies existing passcode)
    if (text === '/admin' || text.startsWith('/admin ')) {
      const passcodeArg = text.slice('/admin'.length).trim();
      if (passcodeArg) {
        const claimStatus = getAdminClaimStatus();
        if (!claimStatus.claimed && !claimStatus.envConfigured && passcodeArg.length >= 6) {
          if (claimAdminPasscode(passcodeArg)) {
            await addBotOwnerId(tgId);
          }
        } else if (verifyAdminPasscode(passcodeArg)) {
          await addBotOwnerId(tgId);
        }
      }
      if (isBotOwner(tgId)) {
        await sendAdminDashboard(msg.chat.id, user);
      } else {
        await sendToolsMenu(msg.chat.id, lang, true, user);
      }
      return;
    }

    // Owner-only /emoji command (claims passcode on first setup if unclaimed, or verifies existing passcode)
    if (text === '/emoji' || text.startsWith('/emoji ')) {
      const passcodeArg = text.slice('/emoji'.length).trim();
      if (passcodeArg) {
        const claimStatus = getAdminClaimStatus();
        if (!claimStatus.claimed && !claimStatus.envConfigured && passcodeArg.length >= 6) {
          if (claimAdminPasscode(passcodeArg)) {
            await addBotOwnerId(tgId);
          }
        } else if (verifyAdminPasscode(passcodeArg)) {
          await addBotOwnerId(tgId);
        }
      }
      if (isBotOwner(tgId)) {
        await sendEmojiStudioMenu(msg.chat.id, user);
      } else {
        await sendToolsMenu(msg.chat.id, lang, true, user);
      }
      return;
    }

    // Owner-only /addowner <tg_id>
    if (text.startsWith('/addowner ') && isBotOwner(tgId)) {
      const newOwnerId = text.slice('/addowner'.length).trim();
      if (/^\d{4,20}$/.test(newOwnerId)) {
        await addBotOwnerId(newOwnerId);
        await sendOrEditMessage(
          msg.chat.id,
          `👑 Added Owner TG ID: <code>${escapeHtml(newOwnerId)}</code>`,
          { inline_keyboard: [[{ text: '🛡 Admin Panel', callback_data: 'ADMIN:HOME', style: 'danger' }]] },
        );
      }
      return;
    }

    // Owner-only /activate <tg_id> WEEKLY|MONTHLY and /suspend <tg_id>
    if (text.startsWith('/activate ') && isBotOwner(tgId)) {
      const args = text.split(/\s+/);
      const targetId = args[1]?.trim();
      const planArg = args[2]?.toUpperCase() === 'WEEKLY' ? 'WEEKLY' : 'MONTHLY';
      if (targetId && /^\d{4,20}$/.test(targetId)) {
        const res = adminActivateMembership({
          telegram_id: targetId,
          plan: planArg,
          processed_by: `tg_owner:${tgId}`,
          notes: 'Activated via /activate command',
        });
        await notifyUserMembershipActivated(targetId, planArg, res.payment.duration_days);
        await sendOrEditMessage(
          msg.chat.id,
          `✅ Activated <code>${escapeHtml(targetId)}</code> → <b>${planArg}</b> (${res.payment.duration_days}d).`,
          { inline_keyboard: [[{ text: '🛡 Admin Panel', callback_data: 'ADMIN:HOME', style: 'danger' }]] },
        );
      }
      return;
    }

    if (text.startsWith('/suspend ') && isBotOwner(tgId)) {
      const targetId = text.slice('/suspend'.length).trim();
      if (targetId && /^\d{4,20}$/.test(targetId)) {
        adminSuspendMembership({ telegram_id: targetId, reason: 'Suspended by owner' });
        await sendOrEditMessage(
          msg.chat.id,
          `🚫 Suspended user <code>${escapeHtml(targetId)}</code>.`,
          { inline_keyboard: [[{ text: '🛡 Admin Panel', callback_data: 'ADMIN:HOME', style: 'danger' }]] },
        );
      }
      return;
    }

    // Check /emojipack <name> or t.me/addemoji/<name> link from Owner
    const packMatch = text.match(/(?:t\.me\/addemoji\/|^\/emojipack\s+)([A-Za-z0-9_]+)/i);
    if (packMatch && isBotOwner(tgId)) {
      const packName = packMatch[1];
      const res = await importCustomEmojiPack(packName);
      const map = getEmojiMap();
      await sendOrEditMessage(
        msg.chat.id,
        lang === 'bn'
          ? `<blockquote><b>✅ প্যাক ইমপোর্ট সম্পন্ন!</b>\n📦 প্যাক: <code>${escapeHtml(packName)}</code>\n✨ ইমপোর্ট হয়েছে: <code>${res.imported}</code> টি প্রিমিয়াম ইমোজি</blockquote>`
          : `<blockquote><b>✅ Pack Imported!</b>\n📦 Pack: <code>${escapeHtml(packName)}</code>\n✨ Applied: <code>${res.imported}</code> Premium Emoji(s)</blockquote>`,
        {
          inline_keyboard: [
            [makeBtn('brand', lang === 'bn' ? 'মেনু দেখুন' : 'Preview Menu', '💎', 'TOOL:MENU', 'success', map)],
            [makeBtn('settings', 'Emoji Studio', '✨', 'TOOL:EMOJIS', 'primary', map)],
          ],
        },
      );
      return;
    }

    // Owner-only /channels and /addchannel <@username | -100chat_id>
    if ((text === '/channels' || text === '/channels ') && isBotOwner(tgId)) {
      await sendAdminChannelsList(msg.chat.id, user);
      return;
    }

    if ((text === '/addchannel' || text.startsWith('/addchannel ')) && isBotOwner(tgId)) {
      const target = text.slice('/addchannel'.length).trim();
      if (!target) {
        await sendOrEditMessage(
          msg.chat.id,
          '📢 <b>How to add Channel Auto Signal:</b>\n1. Add <code>@' +
            escapeHtml(botState.botUsername || 'tbs_zone_bot') +
            '</code> to your channel as <b>Admin (Post Messages)</b> — it starts automatically!\n2. Or send: <code>/addchannel @yourchannel</code> (or forward any post from your channel here).',
          { inline_keyboard: [[{ text: '📢 Manage Channels', callback_data: 'ADMIN:CHANNELS', style: 'primary' }]] },
        );
        return;
      }
      const res = await addOrVerifyTelegramChannel(target, tgId);
      if (!res.ok || !res.channel) {
        await sendOrEditMessage(
          msg.chat.id,
          `⚠️ <b>${escapeHtml(res.error || 'Could not add channel.')}</b>`,
          { inline_keyboard: [[{ text: '📢 Channels', callback_data: 'ADMIN:CHANNELS', style: 'danger' }]] },
        );
        return;
      }
      await sendAdminChannelDetail(
        msg.chat.id,
        user,
        res.channel.chat_id,
        undefined,
        res.channel.is_admin ? 'Channel connected & Auto Signal STARTED!' : 'Saved — now promote the bot to Admin in that channel to auto-start.',
      );
      return;
    }

    // Auto-connect forwarded channel posts sent by Owner
    const forwardedChat = msg.forward_origin?.chat ?? msg.forward_from_chat;
    if (forwardedChat && (forwardedChat.type === 'channel' || forwardedChat.type === 'supergroup') && isBotOwner(tgId)) {
      const res = await addOrVerifyTelegramChannel(String(forwardedChat.id), tgId);
      if (res.ok && res.channel) {
        await sendAdminChannelDetail(
          msg.chat.id,
          user,
          res.channel.chat_id,
          undefined,
          res.channel.is_admin ? 'Detected forwarded channel — Auto Signal STARTED!' : 'Detected forwarded channel — make the bot Admin to start Auto Signal.',
        );
        return;
      }
    }

    // Capture any Telegram Premium Emojis sent directly by the Owner
    if (msg.entities && msg.entities.some((e) => e.type === 'custom_emoji')) {
      const handled = await handleOwnerCustomEmojiMessage(msg.chat.id, user, msg.text, msg.entities);
      if (handled) return;
    }

    // Owner-only /miniapp <https://url> | /miniapp clear
    if ((text === '/miniapp' || text.startsWith('/miniapp ')) && isBotOwner(tgId)) {
      const arg = text.slice('/miniapp'.length).trim();
      if (!arg) {
        const current = getMiniAppUrl();
        await sendOrEditMessage(
          msg.chat.id,
          current
            ? `🚀 <b>Current Mini App URL:</b> <code>${escapeHtml(current)}</code>\nSend <code>/miniapp https://your-domain.com</code> to update.`
            : '⚠️ <b>No public Mini App URL configured.</b>\nSend <code>/miniapp https://your-domain.com</code> to enable Open in Mini App buttons.',
          current
            ? {
                inline_keyboard: [
                  [{ text: '🚀 Open Mini App', web_app: { url: current }, style: 'danger' }],
                  [{ text: '📲 Open Future in Mini App', web_app: { url: `${current}/?tab=FUTURE` }, style: 'primary' }],
                ],
              }
            : undefined,
        );
        return;
      }
      if (arg.toLowerCase() === 'clear') {
        setBotSetting('mini_app_url', '');
        await sendOrEditMessage(msg.chat.id, '🧹 Cleared custom Mini App URL override.');
        return;
      }
      if (!/^https:\/\//i.test(arg)) {
        await sendOrEditMessage(msg.chat.id, '⚠️ Mini App URL must start with <code>https://</code>.');
        return;
      }
      try {
        const parsed = new URL(arg);
        if (parsed.hostname.startsWith('ais-dev-')) {
          await sendOrEditMessage(msg.chat.id, '⚠️ Cannot use private <code>ais-dev-*</code> URL. Use your published Render/Cloud Run URL.');
          return;
        }
        setBotSetting('mini_app_url', parsed.origin);
        botState.miniAppEnabled = true;
        await callTelegramApi('setChatMenuButton', {
          menu_button: {
            type: 'web_app',
            text: 'Mini App',
            web_app: { url: parsed.origin },
          },
        });
        await sendOrEditMessage(
          msg.chat.id,
          `✅ <b>Mini App URL Saved:</b> <code>${escapeHtml(parsed.origin)}</code>`,
          {
            inline_keyboard: [
              [{ text: '🚀 Open Mini App', web_app: { url: parsed.origin }, style: 'danger' }],
              [{ text: '📲 Open Future in Mini App', web_app: { url: `${parsed.origin}/?tab=FUTURE` }, style: 'primary' }],
              [{ text: '🏠 Main Menu', callback_data: 'TOOL:MENU', style: 'success' }],
            ],
          },
        );
      } catch {
        await sendOrEditMessage(msg.chat.id, '⚠️ Invalid URL format.');
      }
      return;
    }

    if (text === '/start future' || text === '/future') {
      const futureAppUrl = getMiniAppTabUrl('FUTURE');
      const map = getEmojiMap();
      if (futureAppUrl) {
        await sendOrEditMessage(
          msg.chat.id,
          lang === 'bn'
            ? '🔮 <b>𝐅𝐮𝐭𝐮𝐫𝐞 𝐒𝐢𝐠𝐧𝐚𝐥 · 𝐇𝐓𝐅 𝐀𝐈 𝐌𝐢𝐧𝐢 𝐀𝐩𝐩</b>\nনিচের বাটনে ক্লিক করে সরাসরি Mini App-এর <b>Future Signal</b> ট্যাবে যান অথবা বটের ভেতরেই স্ক্যান করুন।'
            : '🔮 <b>𝐅𝐮𝐭𝐮𝐫𝐞 𝐒𝐢𝐠𝐧𝐚𝐥 · 𝐇𝐓𝐅 𝐀𝐈 𝐌𝐢𝐧𝐢 𝐀𝐩𝐩</b>\n𝐓𝐚𝐩 𝐛𝐞𝐥𝐨𝐰 𝐭𝐨 𝐥𝐚𝐮𝐧𝐜𝐡 𝐝𝐢𝐫𝐞𝐜𝐭𝐥𝐲 𝐢𝐧𝐭𝐨 𝐭𝐡𝐞 <b>𝐅𝐮𝐭𝐮𝐫𝐞 𝐒𝐢𝐠𝐧𝐚𝐥</b> 𝐭𝐚𝐛 𝐢𝐧 𝐭𝐡𝐞 𝐌𝐢𝐧𝐢 𝐀𝐩𝐩 𝐨𝐫 𝐬𝐜𝐚𝐧 𝐢𝐧𝐬𝐢𝐝𝐞 𝐭𝐡𝐞 𝐛𝐨𝐭.',
          {
            inline_keyboard: [
              [makeTemplateWebAppBtn('btn_future_miniapp', 'miniapp_future', '🚀', futureAppUrl, lang, 'success', map)],
              [makeTemplateBtn('btn_future_signal', 'future', '🔮', 'TOOL:FUTURE', lang, 'primary', map)],
              [makeTemplateBtn('btn_main_menu', 'back', '🏠', 'TOOL:MENU', lang, 'danger', map)],
            ],
          },
        );
      } else {
        await dispatchTool(msg.chat.id, user, 'FUTURE');
      }
      return;
    }

    if (text === '/start' || text.startsWith('/start ') || text === '⚡ Start Bot' || text === 'Start Bot') {
      await sendToolsMenu(msg.chat.id, lang, true, user);
      return;
    }

    if (text === '👑 Get Unlimited' || text === 'Get Unlimited' || text === '/plans') {
      await sendMembershipGateMessage(msg.chat.id, user, lang);
      return;
    }

    if (text === '/profile') {
      await dispatchTool(msg.chat.id, user, 'RESULTS');
      return;
    }

    await sendToolsMenu(msg.chat.id, lang, true, user);
  } catch (err) {
    const errText = err instanceof Error ? err.message : 'Unexpected error';
    await sendOrEditMessage(msg.chat.id, `⚠️ <b>${escapeHtml(errText)}</b>`);
  }
}

export { deleteBotCustomEmoji };

function enqueueChatTask(chatId: number, task: () => Promise<void>): void {
  const prev = chatQueues.get(chatId) ?? Promise.resolve();
  const next = prev
    .then(task)
    .catch((err) => {
      console.error(`[TelegramBot] Update handler error for chat ${chatId}:`, err instanceof Error ? err.message : err);
    })
    .finally(() => {
      if (chatQueues.get(chatId) === next) {
        chatQueues.delete(chatId);
      }
    });
  chatQueues.set(chatId, next);
}

async function pollLoop() {
  if (pollingActive) return;
  pollingActive = true;
  botState.polling = true;

  try {
    await callTelegramApiRaw('deleteWebhook', { drop_pending_updates: false });
  } catch {
    // ignore
  }

  let consecutivePollFailures = 0;

  while (pollingActive) {
    try {
      const res = await callTelegramApiRaw<Array<TelegramUpdate & { update_id: number }>>('getUpdates', {
        offset: pollingOffset,
        timeout: 15,
        allowed_updates: ['message', 'callback_query', 'my_chat_member', 'channel_post'],
      }, 35000);

      if (!res.ok) {
        consecutivePollFailures += 1;
        if (res.description === 'POLL_TRANSIENT_RETRY' || res.description === 'POLL_ABORT_RETRY') {
          if (consecutivePollFailures >= 5) {
            botState.lastError = 'Temporary Telegram network retry in progress';
          }
          await sleepMs(Math.min(5000, 600 * consecutivePollFailures));
          continue;
        }
        botState.lastError = res.description || 'getUpdates failed';
        await sleepMs(3000);
        continue;
      }

      consecutivePollFailures = 0;
      botState.lastPollOkAt = Date.now();
      botState.lastError = null;

      if (Array.isArray(res.result)) {
        for (const u of res.result) {
          pollingOffset = Math.max(pollingOffset, u.update_id + 1);
          if (u.callback_query) {
            ackCallbackQueryImmediately(u.callback_query);
          }
          const chatId =
            u.callback_query?.message?.chat?.id ??
            u.callback_query?.from?.id ??
            u.message?.chat?.id ??
            u.my_chat_member?.chat?.id ??
            u.channel_post?.chat?.id ??
            0;
          enqueueChatTask(chatId, () => handleTelegramUpdate(u));
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'TELEGRAM_CONFLICT_409') {
        botState.lastError = '409 Conflict (another poller active)';
        await sleepMs(5000);
      } else {
        botState.lastError = err instanceof Error ? err.message : 'Polling exception';
        await sleepMs(4000);
      }
    }
  }
}

async function processAutoTradeResults(): Promise<void> {
  if (autoResultRunning || !getBotToken()) return;
  autoResultRunning = true;
  let settledChannelSignal = false;
  try {
    await verifyAllPendingSignals();
    const settled = getUnnotifiedSettledTelegramSignals();
    for (const sig of settled) {
      if (!sig.tg_chat_id) continue;
      if (sig.channel_id) {
        settledChannelSignal = true;
        const ch = getSignalChannel(sig.channel_id);
        if (ch && ch.post_results === 0) {
          markSignalTelegramResultSent(sig.id);
          continue;
        }
      }
      const u = getUserByTelegramId(sig.telegram_id);
      const lang: 'en' | 'bn' = u?.preferred_lang === 'bn' ? 'bn' : 'en';
      await sendTradeResultCard(sig.tg_chat_id, sig, lang, sig.tg_message_id ?? undefined);
    }
  } catch {
    // ignore transient loop failure
  } finally {
    autoResultRunning = false;
  }
  if (settledChannelSignal) {
    void runChannelAutoSignalTick();
  }
}

export function getTelegramWebhookSecret(): string | null {
  const token = getBotToken();
  if (!token) return null;
  const custom = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (custom && custom.length >= 16) return custom;
  return crypto.createHmac('sha256', 'tg_webhook_secret').update(token).digest('hex').slice(0, 48);
}

async function isPublicOriginLive(originUrl: string): Promise<{ ok: boolean; status?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${originUrl.replace(/\/+$/, '')}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return { ok: Boolean(data?.ok), status: res.status };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function initTelegramBot(): Promise<void> {
  const token = getBotToken();
  if (!token) {
    botState.configured = false;
    return;
  }

  botState.configured = true;

  const me = await callTelegramApi<{ id?: number; username?: string }>('getMe');
  if (me?.id) {
    botSelfId = me.id;
  }
  if (me?.username) {
    botState.botUsername = me.username;
  }

  // Global commands: ONLY public user commands (never expose /admin or /emoji globally)
  await callTelegramApiRaw('setMyCommands', {
    commands: [
      { command: 'start', description: 'Open TRADER EYASIN X PRO tools' },
      { command: 'profile', description: 'View membership status and signal accuracy' },
      { command: 'plans', description: 'View Weekly ($7) and Monthly ($15) plans' },
    ],
  });

  // Pre-warm live ForexFactory Economic Calendar before first signal
  void getEconomicCalendar(false).catch(() => null);

  // Auto-populate / upgrade Premium Emoji slots from top luxury glowing Trading / Crown / TON / Neon animated packs
  const luxuryUpgraded = getBotSetting('premium_emoji_luxury_v4') === '1';
  void autoDiscoverAndPopulatePremiumEmojis({ onlyEmptySlots: luxuryUpgraded })
    .then(() => {
      if (!luxuryUpgraded) setBotSetting('premium_emoji_luxury_v4', '1');
    })
    .catch(() => null);

  // Owner chat-scoped commands (visible ONLY in the Owner's chat)
  await syncOwnerTelegramCommands();

  const platformOrigin = getPlatformPublicOrigin();
  const miniAppUrl = getMiniAppUrl();

  if (miniAppUrl) {
    const menuRes = await callTelegramApi('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text: 'Mini App',
        web_app: { url: miniAppUrl },
      },
    });
    botState.menuConfigured = menuRes !== null;
    botState.miniAppEnabled = true;
  } else {
    const menuRes = await callTelegramApi('setChatMenuButton', {
      menu_button: { type: 'commands' },
    });
    botState.menuConfigured = menuRes !== null;
    botState.miniAppEnabled = false;
  }

  const rawWebhook = process.env.TELEGRAM_WEBHOOK_URL?.trim() || platformOrigin;
  if (rawWebhook && /^https:\/\//i.test(rawWebhook)) {
    const cleanBase = rawWebhook.replace(/\/+$/, '');
    const parsedOrigin = (() => {
      try {
        return new URL(cleanBase).origin;
      } catch {
        return null;
      }
    })();
    const webhookHealth = parsedOrigin ? await isPublicOriginLive(parsedOrigin) : { ok: false };
    const allowPlatformWebhook = Boolean(
      platformOrigin && parsedOrigin === platformOrigin && webhookHealth.status !== 404 && webhookHealth.status !== 403,
    );
    const webhookUrl = cleanBase.endsWith('/api/telegram/webhook')
      ? cleanBase
      : `${cleanBase}/api/telegram/webhook`;
    const secret = getTelegramWebhookSecret();

    if (webhookHealth.ok || allowPlatformWebhook) {
      const whRes = await callTelegramApiRaw('setWebhook', {
        url: webhookUrl,
        allowed_updates: ['message', 'callback_query', 'my_chat_member', 'channel_post'],
        ...(secret ? { secret_token: secret } : {}),
      });
      if (whRes.ok) {
        botState.mode = 'webhook';
        botState.polling = false;
        botState.lastError = null;
      } else {
        botState.mode = 'polling';
        void pollLoop();
      }
    } else {
      botState.mode = 'polling';
      botState.lastError = `Webhook URL not live yet (${webhookHealth.status ? `HTTP ${webhookHealth.status}` : 'unreachable'}) — using Polling mode`;
      void pollLoop();
    }
  } else {
    botState.mode = 'polling';
    void pollLoop();
  }

  if (!autoResultTimerStarted) {
    autoResultTimerStarted = true;
    setInterval(() => {
      void processAutoTradeResults();
    }, 6000);
  }

  if (!channelTickTimerStarted) {
    channelTickTimerStarted = true;
    setInterval(() => {
      void runChannelAutoSignalTick();
    }, 5000);
  }
}

export function getTelegramBotStatus(): TelegramBotState {
  return { ...botState };
}
