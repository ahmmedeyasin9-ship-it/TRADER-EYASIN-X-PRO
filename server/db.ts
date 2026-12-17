import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type MembershipPlan = 'NONE' | 'WEEKLY' | 'MONTHLY';
export type MembershipStatus = 'NONE' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';
export type SignalDirection = 'CALL' | 'PUT';
export type SignalMode = 'AUTO' | 'MANUAL' | 'FUTURE';
export type SignalCategory = 'STANDARD' | 'SURE_SHOT';
export type SignalStatus =
  | 'PENDING_VERIFICATION'
  | 'ACCURATE'
  | 'UNSUCCESSFUL'
  | 'DRAW'
  | 'MTG_1_ACCURATE';

export interface UserRow {
  telegram_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  photo_url: string | null;
  created_at: number;
  last_seen_at: number;
  membership_plan: MembershipPlan;
  membership_status: MembershipStatus;
  membership_expires_at: number | null;
  suspended_reason: string | null;
  preferred_lang?: string | null;
  preferred_tf?: number | null;
  preferred_market_filter?: string | null;
  preferred_mtg?: number | null;
}

export interface PaymentRecordRow {
  id: number;
  telegram_id: string;
  username?: string | null;
  first_name?: string | null;
  plan: 'WEEKLY' | 'MONTHLY';
  amount_usd: number;
  duration_days: number;
  provider: string;
  reference_code: string | null;
  notes: string | null;
  status: 'PENDING_VERIFICATION' | 'ACTIVATED' | 'EXTENDED' | 'REJECTED';
  created_at: number;
  processed_at: number | null;
  processed_by: string | null;
}

export interface SignalRow {
  id: string;
  telegram_id: string;
  mode: SignalMode;
  market_symbol: string;
  market_name: string;
  market_type: 'OTC' | 'REAL';
  direction: SignalDirection;
  timeframe_sec: number;
  timeframe_label: string;
  reference_price: number;
  precision: number;
  payout: number;
  score: number;
  category: SignalCategory;
  indicators_json: string;
  screenshot_svg: string;
  entry_candle_time: number;
  expiry_candle_time: number;
  status: SignalStatus;
  settlement_price: number | null;
  mtg_1_used: number;
  mtg_1_price: number | null;
  verified_at: number | null;
  created_at: number;
  tg_chat_id?: number | null;
  tg_message_id?: number | null;
  tg_result_sent?: number;
  channel_id?: string | null;
}

export interface SignalChannelRow {
  chat_id: string;
  username: string | null;
  title: string;
  chat_type: string;
  added_by_tg_id: string | null;
  is_admin: number;
  enabled: number;
  tf_sec: number;
  market_filter: 'ALL' | 'OTC' | 'REAL';
  interval_min: number;
  allow_mtg: number;
  post_results: number;
  last_signal_at: number | null;
  last_symbol: string | null;
  signals_sent: number;
  last_error: string | null;
  session_started_at?: number | null;
  created_at: number;
  updated_at: number;
}

export interface ScannerConfigRow {
  id: number;
  min_score: number;
  sure_shot_min_score: number;
  min_payout: number;
  min_candles: number;
  max_staleness_multiplier: number;
  allow_mtg1: number;
  otc_strict_mode: number;
  loss_cooldown_min: number;
  payment_gateway_mode: string;
  updated_at: number;
}

export interface UserStats {
  totalSignals: number;
  verifiedAccurate: number;
  verifiedUnsuccessful: number;
  drawSignals: number;
  pendingSignals: number;
  accuracyPct: number | null;
  directAccuracyPct: number | null;
  mtg1Total: number;
  mtg1Accurate: number;
  mtg1Unsuccessful: number;
  mtg1AccuracyPct: number | null;
  sureShotTotal: number;
  sureShotAccurate: number;
  sureShotDirectAccurate: number;
  sureShotUnsuccessful: number;
  sureShotDraw: number;
  sureShotAccuracyPct: number | null;
  aiScansCount: number;
}

const DATA_DIR = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'trader_eyasin.db');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    telegram_id TEXT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    last_name TEXT,
    photo_url TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    membership_plan TEXT NOT NULL DEFAULT 'NONE',
    membership_status TEXT NOT NULL DEFAULT 'NONE',
    membership_expires_at INTEGER,
    suspended_reason TEXT
  );

  CREATE TABLE IF NOT EXISTS payment_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT NOT NULL,
    plan TEXT NOT NULL,
    amount_usd REAL NOT NULL,
    duration_days INTEGER NOT NULL,
    provider TEXT NOT NULL DEFAULT 'MANUAL_ADMIN',
    reference_code TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    created_at INTEGER NOT NULL,
    processed_at INTEGER,
    processed_by TEXT,
    FOREIGN KEY (telegram_id) REFERENCES users(telegram_id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    market_symbol TEXT NOT NULL,
    market_name TEXT NOT NULL,
    market_type TEXT NOT NULL,
    direction TEXT NOT NULL,
    timeframe_sec INTEGER NOT NULL,
    timeframe_label TEXT NOT NULL,
    reference_price REAL NOT NULL,
    precision INTEGER NOT NULL,
    payout REAL NOT NULL,
    score REAL NOT NULL,
    category TEXT NOT NULL,
    indicators_json TEXT NOT NULL,
    screenshot_svg TEXT NOT NULL,
    entry_candle_time INTEGER NOT NULL,
    expiry_candle_time INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    settlement_price REAL,
    mtg_1_used INTEGER NOT NULL DEFAULT 0,
    mtg_1_price REAL,
    verified_at INTEGER,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (telegram_id) REFERENCES users(telegram_id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_signals_user_created ON signals(telegram_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status);
  CREATE INDEX IF NOT EXISTS idx_payments_user_created ON payment_records(telegram_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS scanner_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    min_score INTEGER NOT NULL DEFAULT 72,
    sure_shot_min_score INTEGER NOT NULL DEFAULT 85,
    min_payout INTEGER NOT NULL DEFAULT 80,
    min_candles INTEGER NOT NULL DEFAULT 50,
    max_staleness_multiplier REAL NOT NULL DEFAULT 2.5,
    allow_mtg1 INTEGER NOT NULL DEFAULT 1,
    otc_strict_mode INTEGER NOT NULL DEFAULT 1,
    loss_cooldown_min INTEGER NOT NULL DEFAULT 12,
    payment_gateway_mode TEXT NOT NULL DEFAULT 'MANUAL_ADMIN',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    passcode_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    claimed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bot_custom_emojis (
    slot TEXT PRIMARY KEY,
    emoji_id TEXT NOT NULL,
    fallback TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bot_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bot_message_templates (
    key TEXT PRIMARY KEY,
    text_en TEXT NOT NULL,
    text_bn TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS signal_channels (
    chat_id TEXT PRIMARY KEY,
    username TEXT,
    title TEXT NOT NULL,
    chat_type TEXT NOT NULL DEFAULT 'channel',
    added_by_tg_id TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 0,
    tf_sec INTEGER NOT NULL DEFAULT 60,
    market_filter TEXT NOT NULL DEFAULT 'ALL',
    interval_min INTEGER NOT NULL DEFAULT 1,
    allow_mtg INTEGER NOT NULL DEFAULT 1,
    post_results INTEGER NOT NULL DEFAULT 1,
    last_signal_at INTEGER,
    last_symbol TEXT,
    signals_sent INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
const userColNames = new Set(userCols.map((c) => c.name));
if (!userColNames.has('preferred_lang')) {
  db.exec("ALTER TABLE users ADD COLUMN preferred_lang TEXT DEFAULT 'en'");
}
if (!userColNames.has('preferred_tf')) {
  db.exec('ALTER TABLE users ADD COLUMN preferred_tf INTEGER DEFAULT 60');
}
if (!userColNames.has('preferred_market_filter')) {
  db.exec("ALTER TABLE users ADD COLUMN preferred_market_filter TEXT DEFAULT 'ALL'");
}
if (!userColNames.has('preferred_mtg')) {
  db.exec('ALTER TABLE users ADD COLUMN preferred_mtg INTEGER DEFAULT 1');
}
if (!userColNames.has('ai_scans_count')) {
  db.exec('ALTER TABLE users ADD COLUMN ai_scans_count INTEGER NOT NULL DEFAULT 0');
}

const signalCols = db.prepare('PRAGMA table_info(signals)').all() as Array<{ name: string }>;
const signalColNames = new Set(signalCols.map((c) => c.name));
if (!signalColNames.has('tg_chat_id')) {
  db.exec('ALTER TABLE signals ADD COLUMN tg_chat_id INTEGER');
}
if (!signalColNames.has('tg_message_id')) {
  db.exec('ALTER TABLE signals ADD COLUMN tg_message_id INTEGER');
}
if (!signalColNames.has('tg_result_sent')) {
  db.exec('ALTER TABLE signals ADD COLUMN tg_result_sent INTEGER NOT NULL DEFAULT 0');
}
if (!signalColNames.has('hidden_in_history')) {
  db.exec('ALTER TABLE signals ADD COLUMN hidden_in_history INTEGER NOT NULL DEFAULT 0');
}
if (!signalColNames.has('channel_id')) {
  db.exec('ALTER TABLE signals ADD COLUMN channel_id TEXT');
}

const channelCols = db.prepare('PRAGMA table_info(signal_channels)').all() as Array<{ name: string }>;
const channelColNames = new Set(channelCols.map((c) => c.name));
if (!channelColNames.has('session_started_at')) {
  db.exec('ALTER TABLE signal_channels ADD COLUMN session_started_at INTEGER');
}

const scannerCfgCols = db.prepare('PRAGMA table_info(scanner_config)').all() as Array<{ name: string }>;
const scannerCfgColNames = new Set(scannerCfgCols.map((c) => c.name));
if (!scannerCfgColNames.has('otc_strict_mode')) {
  db.exec('ALTER TABLE scanner_config ADD COLUMN otc_strict_mode INTEGER NOT NULL DEFAULT 1');
}
if (!scannerCfgColNames.has('loss_cooldown_min')) {
  db.exec('ALTER TABLE scanner_config ADD COLUMN loss_cooldown_min INTEGER NOT NULL DEFAULT 12');
}

const channel1mMigrated = db
  .prepare("SELECT value FROM bot_settings WHERE key = 'channel_default_1m_v1'")
  .get() as { value: string } | undefined;
if (!channel1mMigrated) {
  db.prepare('UPDATE signal_channels SET interval_min = 1 WHERE interval_min = 3').run();
  db.prepare(`
    INSERT INTO bot_settings (key, value, updated_at)
    VALUES ('channel_default_1m_v1', '1', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(Date.now());
}

db.prepare(`
  INSERT OR IGNORE INTO users (
    telegram_id, username, first_name, created_at, last_seen_at, membership_plan, membership_status
  ) VALUES ('CHANNEL_AUTO', 'channel_broadcast', 'Channel Auto Broadcast', ?, ?, 'MONTHLY', 'ACTIVE')
`).run(Date.now(), Date.now());

const existingConfig = db.prepare('SELECT id FROM scanner_config WHERE id = 1').get();
if (!existingConfig) {
  db.prepare(`
    INSERT INTO scanner_config (
      id, min_score, sure_shot_min_score, min_payout, min_candles,
      max_staleness_multiplier, allow_mtg1, otc_strict_mode, loss_cooldown_min, payment_gateway_mode, updated_at
    ) VALUES (1, 72, 85, 60, 50, 2.5, 1, 1, 12, 'MANUAL_ADMIN', ?)
  `).run(Date.now());
}

const payoutBelow80Migrated = db
  .prepare("SELECT value FROM bot_settings WHERE key = 'scanner_payout_60_v1'")
  .get() as { value: string } | undefined;
if (!payoutBelow80Migrated) {
  db.prepare('UPDATE scanner_config SET min_payout = 60 WHERE id = 1 AND min_payout > 60').run();
  db.prepare(`
    INSERT INTO bot_settings (key, value, updated_at)
    VALUES ('scanner_payout_60_v1', '1', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(Date.now());
}

export const MEMBERSHIP_PLANS = {
  WEEKLY: {
    id: 'WEEKLY' as const,
    name: 'Weekly Pro',
    priceUsd: 7,
    durationDays: 7,
  },
  MONTHLY: {
    id: 'MONTHLY' as const,
    name: 'Monthly Pro',
    priceUsd: 15,
    durationDays: 30,
  },
};

export const FREE_DAILY_LIMITS = {
  LIVE: 5,
  FUTURE: 2,
};

export interface DailySignalQuota {
  isPaid: boolean;
  isSuspended: boolean;
  liveUsedToday: number;
  liveLimit: number | null;
  liveRemaining: number | null;
  futureUsedToday: number;
  futureLimit: number | null;
  futureRemaining: number | null;
  resetsAtUtc: number;
}

export const BD_UTC_OFFSET_MS = 6 * 60 * 60 * 1000;

export function getBdStartOfDayMs(nowMs: number = Date.now()): number {
  const bdNow = new Date(nowMs + BD_UTC_OFFSET_MS);
  return Date.UTC(bdNow.getUTCFullYear(), bdNow.getUTCMonth(), bdNow.getUTCDate()) - BD_UTC_OFFSET_MS;
}

export function getUserDailyQuota(user: UserRow): DailySignalQuota {
  const dayStartMs = getBdStartOfDayMs();
  const resetsAtUtc = dayStartMs + 24 * 60 * 60 * 1000;
  const isSuspended = user.membership_status === 'SUSPENDED';
  const isPaid =
    user.membership_status === 'ACTIVE' &&
    user.membership_expires_at !== null &&
    user.membership_expires_at > Date.now();

  const row = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN mode IN ('AUTO', 'MANUAL') THEN 1 ELSE 0 END), 0) AS live_count,
        COALESCE(SUM(CASE WHEN mode = 'FUTURE' THEN 1 ELSE 0 END), 0) AS future_count
      FROM signals
      WHERE telegram_id = ? AND created_at >= ?
    `)
    .get(user.telegram_id, dayStartMs) as { live_count: number; future_count: number } | undefined;

  const liveUsedToday = Number(row?.live_count ?? 0);
  const futureUsedToday = Number(row?.future_count ?? 0);

  return {
    isPaid,
    isSuspended,
    liveUsedToday,
    liveLimit: isPaid ? null : FREE_DAILY_LIMITS.LIVE,
    liveRemaining: isPaid ? null : Math.max(0, FREE_DAILY_LIMITS.LIVE - liveUsedToday),
    futureUsedToday,
    futureLimit: isPaid ? null : FREE_DAILY_LIMITS.FUTURE,
    futureRemaining: isPaid ? null : Math.max(0, FREE_DAILY_LIMITS.FUTURE - futureUsedToday),
    resetsAtUtc,
  };
}

function toPlain<T>(row: unknown): T {
  return Object.assign({}, row) as T;
}

export function getScannerConfig(): ScannerConfigRow {
  const row = db.prepare('SELECT * FROM scanner_config WHERE id = 1').get();
  const plain = toPlain<ScannerConfigRow>(row);
  if (typeof plain.otc_strict_mode !== 'number') plain.otc_strict_mode = 1;
  if (typeof plain.loss_cooldown_min !== 'number') plain.loss_cooldown_min = 12;
  return plain;
}

export function updateScannerConfig(patch: Partial<Omit<ScannerConfigRow, 'id' | 'updated_at'>>): ScannerConfigRow {
  const current = getScannerConfig();
  const next = {
    min_score: typeof patch.min_score === 'number' ? Math.max(50, Math.min(98, Math.round(patch.min_score))) : current.min_score,
    sure_shot_min_score: typeof patch.sure_shot_min_score === 'number' ? Math.max(70, Math.min(99, Math.round(patch.sure_shot_min_score))) : current.sure_shot_min_score,
    min_payout: typeof patch.min_payout === 'number' ? Math.max(40, Math.min(99, Math.round(patch.min_payout))) : current.min_payout,
    min_candles: typeof patch.min_candles === 'number' ? Math.max(20, Math.min(300, Math.round(patch.min_candles))) : current.min_candles,
    max_staleness_multiplier: typeof patch.max_staleness_multiplier === 'number' ? Math.max(1.2, Math.min(10, patch.max_staleness_multiplier)) : current.max_staleness_multiplier,
    allow_mtg1: typeof patch.allow_mtg1 === 'number' ? (patch.allow_mtg1 ? 1 : 0) : current.allow_mtg1,
    otc_strict_mode: typeof patch.otc_strict_mode === 'number' ? (patch.otc_strict_mode ? 1 : 0) : current.otc_strict_mode,
    loss_cooldown_min: typeof patch.loss_cooldown_min === 'number' ? Math.max(0, Math.min(60, Math.round(patch.loss_cooldown_min))) : current.loss_cooldown_min,
    payment_gateway_mode: typeof patch.payment_gateway_mode === 'string' ? patch.payment_gateway_mode.slice(0, 40) : current.payment_gateway_mode,
    updated_at: Date.now(),
  };

  db.prepare(`
    UPDATE scanner_config
    SET min_score = ?, sure_shot_min_score = ?, min_payout = ?, min_candles = ?,
        max_staleness_multiplier = ?, allow_mtg1 = ?, otc_strict_mode = ?, loss_cooldown_min = ?,
        payment_gateway_mode = ?, updated_at = ?
    WHERE id = 1
  `).run(
    next.min_score,
    next.sure_shot_min_score,
    next.min_payout,
    next.min_candles,
    next.max_staleness_multiplier,
    next.allow_mtg1,
    next.otc_strict_mode,
    next.loss_cooldown_min,
    next.payment_gateway_mode,
    next.updated_at,
  );

  return getScannerConfig();
}

export function refreshUserMembershipExpiry(user: UserRow): UserRow {
  const now = Date.now();
  if (
    user.membership_status === 'ACTIVE' &&
    user.membership_expires_at !== null &&
    user.membership_expires_at <= now
  ) {
    db.prepare(`
      UPDATE users SET membership_status = 'EXPIRED' WHERE telegram_id = ?
    `).run(user.telegram_id);
    return { ...user, membership_status: 'EXPIRED' };
  }
  return user;
}

export function getUserByTelegramId(telegramId: string): UserRow | null {
  const row = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  if (!row) return null;
  return refreshUserMembershipExpiry(toPlain<UserRow>(row));
}

export function upsertTelegramUser(input: {
  telegram_id: string;
  username?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  photo_url?: string | null;
}): UserRow {
  const now = Date.now();
  const existing = getUserByTelegramId(input.telegram_id);
  if (existing) {
    db.prepare(`
      UPDATE users
      SET username = COALESCE(?, username),
          first_name = COALESCE(?, first_name),
          last_name = COALESCE(?, last_name),
          photo_url = COALESCE(?, photo_url),
          last_seen_at = ?
      WHERE telegram_id = ?
    `).run(
      input.username ?? null,
      input.first_name ?? null,
      input.last_name ?? null,
      input.photo_url ?? null,
      now,
      input.telegram_id,
    );
    return getUserByTelegramId(input.telegram_id)!;
  }

  db.prepare(`
    INSERT INTO users (
      telegram_id, username, first_name, last_name, photo_url,
      created_at, last_seen_at, membership_plan, membership_status, membership_expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'NONE', 'NONE', NULL)
  `).run(
    input.telegram_id,
    input.username ?? null,
    input.first_name ?? null,
    input.last_name ?? null,
    input.photo_url ?? null,
    now,
    now,
  );

  return getUserByTelegramId(input.telegram_id)!;
}

export function updateUserPreferences(
  telegramId: string,
  prefs: {
    preferred_lang?: 'en' | 'bn';
    preferred_tf?: number;
    preferred_market_filter?: 'ALL' | 'OTC' | 'REAL';
    preferred_mtg?: number;
  },
): UserRow | null {
  const existing = getUserByTelegramId(telegramId);
  if (!existing) return null;

  const nextLang = prefs.preferred_lang === 'bn' ? 'bn' : prefs.preferred_lang === 'en' ? 'en' : existing.preferred_lang || 'en';
  const nextTf = typeof prefs.preferred_tf === 'number' ? prefs.preferred_tf : existing.preferred_tf || 60;
  const nextFilter =
    prefs.preferred_market_filter === 'OTC' || prefs.preferred_market_filter === 'REAL' || prefs.preferred_market_filter === 'ALL'
      ? prefs.preferred_market_filter
      : existing.preferred_market_filter || 'ALL';
  const nextMtg =
    typeof prefs.preferred_mtg === 'number'
      ? prefs.preferred_mtg
        ? 1
        : 0
      : existing.preferred_mtg ?? 1;

  db.prepare(`
    UPDATE users
    SET preferred_lang = ?, preferred_tf = ?, preferred_market_filter = ?, preferred_mtg = ?
    WHERE telegram_id = ?
  `).run(nextLang, nextTf, nextFilter, nextMtg, telegramId);

  return getUserByTelegramId(telegramId);
}

export function getUserTodayOutcomeSummary(telegramId: string): { wins: number; losses: number; draws: number } {
  const dayStartMs = getBdStartOfDayMs();
  const rows = db
    .prepare('SELECT status FROM signals WHERE telegram_id = ? AND created_at >= ?')
    .all(telegramId, dayStartMs) as Array<{ status: SignalStatus }>;

  let wins = 0;
  let losses = 0;
  let draws = 0;
  for (const r of rows) {
    if (r.status === 'ACCURATE' || r.status === 'MTG_1_ACCURATE') wins += 1;
    else if (r.status === 'UNSUCCESSFUL') losses += 1;
    else if (r.status === 'DRAW') draws += 1;
  }
  return { wins, losses, draws };
}

export function getUserStats(telegramId: string): UserStats {
  const rows = db
    .prepare('SELECT status, category, mtg_1_used FROM signals WHERE telegram_id = ?')
    .all(telegramId) as Array<{ status: SignalStatus; category: SignalCategory; mtg_1_used: number }>;

  let totalSignals = 0;
  let verifiedAccurate = 0;
  let verifiedUnsuccessful = 0;
  let drawSignals = 0;
  let pendingSignals = 0;
  let mtg1Total = 0;
  let mtg1Accurate = 0;
  let mtg1Unsuccessful = 0;
  let sureShotTotal = 0;
  let sureShotAccurate = 0;
  let sureShotDirectAccurate = 0;
  let sureShotUnsuccessful = 0;
  let sureShotDraw = 0;

  for (const r of rows) {
    totalSignals += 1;
    if (r.status === 'ACCURATE') verifiedAccurate += 1;
    else if (r.status === 'MTG_1_ACCURATE') mtg1Accurate += 1;
    else if (r.status === 'UNSUCCESSFUL') verifiedUnsuccessful += 1;
    else if (r.status === 'DRAW') drawSignals += 1;
    else if (r.status === 'PENDING_VERIFICATION') pendingSignals += 1;

    if (r.mtg_1_used === 1) {
      mtg1Total += 1;
      if (r.status === 'UNSUCCESSFUL') mtg1Unsuccessful += 1;
    }

    if (r.category === 'SURE_SHOT') {
      sureShotTotal += 1;
      if (r.status === 'ACCURATE') {
        sureShotDirectAccurate += 1;
        sureShotAccurate += 1;
      } else if (r.status === 'MTG_1_ACCURATE') {
        sureShotAccurate += 1;
      } else if (r.status === 'UNSUCCESSFUL') {
        sureShotUnsuccessful += 1;
      } else if (r.status === 'DRAW') {
        sureShotDraw += 1;
      }
    }
  }

  const decidedTotal = verifiedAccurate + mtg1Accurate + verifiedUnsuccessful;
  const accuracyPct = decidedTotal > 0 ? Number((((verifiedAccurate + mtg1Accurate) / decidedTotal) * 100).toFixed(1)) : null;
  const directAccuracyPct = decidedTotal > 0 ? Number(((verifiedAccurate / decidedTotal) * 100).toFixed(1)) : null;

  const mtgDecided = mtg1Accurate + mtg1Unsuccessful;
  const mtg1AccuracyPct = mtgDecided > 0 ? Number(((mtg1Accurate / mtgDecided) * 100).toFixed(1)) : null;

  const sureShotDecided = sureShotAccurate + sureShotUnsuccessful;
  const sureShotAccuracyPct =
    sureShotDecided > 0 ? Number(((sureShotAccurate / sureShotDecided) * 100).toFixed(1)) : null;

  const scanRow = db.prepare('SELECT ai_scans_count FROM users WHERE telegram_id = ?').get(telegramId) as
    | { ai_scans_count?: number }
    | undefined;

  return {
    totalSignals,
    verifiedAccurate,
    verifiedUnsuccessful,
    drawSignals,
    pendingSignals,
    accuracyPct,
    directAccuracyPct,
    mtg1Total,
    mtg1Accurate,
    mtg1Unsuccessful,
    mtg1AccuracyPct,
    sureShotTotal,
    sureShotAccurate,
    sureShotDirectAccurate,
    sureShotUnsuccessful,
    sureShotDraw,
    sureShotAccuracyPct,
    aiScansCount: Number(scanRow?.ai_scans_count ?? 0),
  };
}

export function incrementUserAiScanCount(telegramId: string): void {
  db.prepare('UPDATE users SET ai_scans_count = COALESCE(ai_scans_count, 0) + 1 WHERE telegram_id = ?').run(telegramId);
}

export function insertSignal(
  signal: Omit<SignalRow, 'settlement_price' | 'mtg_1_used' | 'mtg_1_price' | 'verified_at'>,
): SignalRow {
  db.prepare(`
    INSERT INTO signals (
      id, telegram_id, mode, market_symbol, market_name, market_type, direction,
      timeframe_sec, timeframe_label, reference_price, precision, payout, score,
      category, indicators_json, screenshot_svg, entry_candle_time, expiry_candle_time,
      status, created_at, channel_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    signal.id,
    signal.telegram_id,
    signal.mode,
    signal.market_symbol,
    signal.market_name,
    signal.market_type,
    signal.direction,
    signal.timeframe_sec,
    signal.timeframe_label,
    signal.reference_price,
    signal.precision,
    signal.payout,
    signal.score,
    signal.category,
    signal.indicators_json,
    signal.screenshot_svg,
    signal.entry_candle_time,
    signal.expiry_candle_time,
    signal.status,
    signal.created_at,
    signal.channel_id ?? null,
  );
  const row = db.prepare('SELECT * FROM signals WHERE id = ?').get(signal.id);
  return toPlain<SignalRow>(row);
}

export function getUserSignals(telegramId: string, limitCount = 50): SignalRow[] {
  const rows = db
    .prepare('SELECT * FROM signals WHERE telegram_id = ? AND COALESCE(hidden_in_history, 0) = 0 ORDER BY created_at DESC LIMIT ?')
    .all(telegramId, limitCount);
  return rows.map((r) => toPlain<SignalRow>(r));
}

export function clearUserSignalsHistory(telegramId: string): void {
  db.prepare('UPDATE signals SET hidden_in_history = 1 WHERE telegram_id = ?').run(telegramId);
}

export function getSignalById(signalId: string): SignalRow | null {
  const row = db.prepare('SELECT * FROM signals WHERE id = ?').get(signalId);
  return row ? toPlain<SignalRow>(row) : null;
}

export function setSignalTelegramMessage(signalId: string, chatId: number, messageId: number): void {
  db.prepare('UPDATE signals SET tg_chat_id = ?, tg_message_id = ?, tg_result_sent = 0 WHERE id = ?').run(
    chatId,
    messageId,
    signalId,
  );
}

export function getUnnotifiedSettledTelegramSignals(): SignalRow[] {
  const rows = db
    .prepare(`
      SELECT * FROM signals
      WHERE tg_chat_id IS NOT NULL
        AND tg_result_sent = 0
        AND status != 'PENDING_VERIFICATION'
      ORDER BY verified_at ASC
      LIMIT 30
    `)
    .all();
  return rows.map((r) => toPlain<SignalRow>(r));
}

export function markSignalTelegramResultSent(signalId: string): void {
  db.prepare('UPDATE signals SET tg_result_sent = 1 WHERE id = ?').run(signalId);
}

export function getPendingSignals(telegramId?: string): SignalRow[] {
  const rows = telegramId
    ? db
        .prepare("SELECT * FROM signals WHERE telegram_id = ? AND status = 'PENDING_VERIFICATION' ORDER BY created_at ASC LIMIT 25")
        .all(telegramId)
    : db
        .prepare("SELECT * FROM signals WHERE status = 'PENDING_VERIFICATION' ORDER BY created_at ASC LIMIT 50")
        .all();
  return rows.map((r) => toPlain<SignalRow>(r));
}

export function updateSignalOutcome(params: {
  id: string;
  status: SignalStatus;
  settlement_price: number;
  mtg_1_used: number;
  mtg_1_price: number | null;
}): void {
  db.prepare(`
    UPDATE signals
    SET status = ?, settlement_price = ?, mtg_1_used = ?, mtg_1_price = ?, verified_at = ?
    WHERE id = ?
  `).run(
    params.status,
    params.settlement_price,
    params.mtg_1_used,
    params.mtg_1_price,
    Date.now(),
    params.id,
  );
}

export function getRecentUnsuccessfulSymbols(withinMinutes = 12): Map<string, number> {
  const result = new Map<string, number>();
  if (withinMinutes <= 0) return result;
  const cutoffMs = Date.now() - withinMinutes * 60 * 1000;
  const rows = db
    .prepare(`
      SELECT market_symbol, MAX(COALESCE(verified_at, created_at)) AS last_loss_ms
      FROM signals
      WHERE status = 'UNSUCCESSFUL'
        AND COALESCE(verified_at, created_at) >= ?
      GROUP BY market_symbol
    `)
    .all(cutoffMs) as Array<{ market_symbol: string; last_loss_ms: number }>;
  for (const r of rows) {
    if (r.market_symbol) {
      result.set(r.market_symbol, Number(r.last_loss_ms || Date.now()));
    }
  }
  return result;
}

export function createPaymentRequest(input: {
  telegram_id: string;
  plan: 'WEEKLY' | 'MONTHLY';
  reference_code?: string | null;
  notes?: string | null;
  provider?: string;
}): PaymentRecordRow {
  const planMeta = MEMBERSHIP_PLANS[input.plan];
  const now = Date.now();
  const result = db
    .prepare(`
      INSERT INTO payment_records (
        telegram_id, plan, amount_usd, duration_days, provider,
        reference_code, notes, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_VERIFICATION', ?)
    `)
    .run(
      input.telegram_id,
      input.plan,
      planMeta.priceUsd,
      planMeta.durationDays,
      input.provider || 'MANUAL_ADMIN',
      input.reference_code ?? null,
      input.notes ?? null,
      now,
    );

  const row = db.prepare('SELECT * FROM payment_records WHERE id = ?').get(result.lastInsertRowid);
  return toPlain<PaymentRecordRow>(row);
}

export function getUserPayments(telegramId: string): PaymentRecordRow[] {
  const rows = db
    .prepare('SELECT * FROM payment_records WHERE telegram_id = ? ORDER BY created_at DESC LIMIT 30')
    .all(telegramId);
  return rows.map((r) => toPlain<PaymentRecordRow>(r));
}

export function adminSearchUsers(queryText: string, statusFilter?: string): UserRow[] {
  const q = `%${queryText.trim()}%`;
  let rows: unknown[];
  if (statusFilter && statusFilter !== 'ALL') {
    rows = db
      .prepare(`
        SELECT * FROM users
        WHERE telegram_id != 'CHANNEL_AUTO'
          AND (telegram_id LIKE ? OR COALESCE(username, '') LIKE ? OR COALESCE(first_name, '') LIKE ?)
          AND membership_status = ?
        ORDER BY last_seen_at DESC
        LIMIT 100
      `)
      .all(q, q, q, statusFilter);
  } else {
    rows = db
      .prepare(`
        SELECT * FROM users
        WHERE telegram_id != 'CHANNEL_AUTO'
          AND (telegram_id LIKE ? OR COALESCE(username, '') LIKE ? OR COALESCE(first_name, '') LIKE ?)
        ORDER BY last_seen_at DESC
        LIMIT 100
      `)
      .all(q, q, q);
  }
  return rows.map((r) => refreshUserMembershipExpiry(toPlain<UserRow>(r)));
}

export function adminActivateMembership(params: {
  telegram_id: string;
  plan: 'WEEKLY' | 'MONTHLY';
  duration_days?: number;
  reference_code?: string | null;
  notes?: string | null;
  processed_by: string;
  payment_id?: number;
}): { user: UserRow; payment: PaymentRecordRow } {
  const user = getUserByTelegramId(params.telegram_id);
  if (!user) {
    throw new Error('User not found');
  }
  const planMeta = MEMBERSHIP_PLANS[params.plan];
  const days = params.duration_days && params.duration_days > 0 ? Math.min(365, Math.round(params.duration_days)) : planMeta.durationDays;
  const now = Date.now();
  const expiresAt = now + days * 24 * 60 * 60 * 1000;

  db.prepare(`
    UPDATE users
    SET membership_plan = ?, membership_status = 'ACTIVE', membership_expires_at = ?, suspended_reason = NULL
    WHERE telegram_id = ?
  `).run(params.plan, expiresAt, params.telegram_id);

  let paymentRow: PaymentRecordRow;
  if (params.payment_id) {
    db.prepare(`
      UPDATE payment_records
      SET status = 'ACTIVATED', processed_at = ?, processed_by = ?, notes = COALESCE(?, notes)
      WHERE id = ? AND telegram_id = ?
    `).run(now, params.processed_by, params.notes ?? null, params.payment_id, params.telegram_id);
    const updated = db.prepare('SELECT * FROM payment_records WHERE id = ?').get(params.payment_id);
    paymentRow = toPlain<PaymentRecordRow>(updated);
  } else {
    const res = db
      .prepare(`
        INSERT INTO payment_records (
          telegram_id, plan, amount_usd, duration_days, provider,
          reference_code, notes, status, created_at, processed_at, processed_by
        ) VALUES (?, ?, ?, ?, 'MANUAL_ADMIN', ?, ?, 'ACTIVATED', ?, ?, ?)
      `)
      .run(
        params.telegram_id,
        params.plan,
        planMeta.priceUsd,
        days,
        params.reference_code ?? null,
        params.notes ?? 'Manual admin activation',
        now,
        now,
        params.processed_by,
      );
    const inserted = db.prepare('SELECT * FROM payment_records WHERE id = ?').get(res.lastInsertRowid);
    paymentRow = toPlain<PaymentRecordRow>(inserted);
  }

  return {
    user: getUserByTelegramId(params.telegram_id)!,
    payment: paymentRow,
  };
}

export function adminExtendMembership(params: {
  telegram_id: string;
  add_days: number;
  notes?: string | null;
  processed_by: string;
}): { user: UserRow; payment: PaymentRecordRow } {
  const user = getUserByTelegramId(params.telegram_id);
  if (!user) {
    throw new Error('User not found');
  }
  const days = Math.max(1, Math.min(365, Math.round(params.add_days)));
  const now = Date.now();
  const baseTime =
    user.membership_status === 'ACTIVE' && user.membership_expires_at && user.membership_expires_at > now
      ? user.membership_expires_at
      : now;
  const newExpiry = baseTime + days * 24 * 60 * 60 * 1000;
  const plan: 'WEEKLY' | 'MONTHLY' =
    user.membership_plan === 'MONTHLY' || days >= 20 ? 'MONTHLY' : 'WEEKLY';

  db.prepare(`
    UPDATE users
    SET membership_plan = ?, membership_status = 'ACTIVE', membership_expires_at = ?, suspended_reason = NULL
    WHERE telegram_id = ?
  `).run(plan, newExpiry, params.telegram_id);

  const res = db
    .prepare(`
      INSERT INTO payment_records (
        telegram_id, plan, amount_usd, duration_days, provider,
        reference_code, notes, status, created_at, processed_at, processed_by
      ) VALUES (?, ?, ?, ?, 'MANUAL_ADMIN', NULL, ?, 'EXTENDED', ?, ?, ?)
    `)
    .run(
      params.telegram_id,
      plan,
      0,
      days,
      params.notes ?? `Extended by ${days} days`,
      now,
      now,
      params.processed_by,
    );

  const inserted = db.prepare('SELECT * FROM payment_records WHERE id = ?').get(res.lastInsertRowid);
  return {
    user: getUserByTelegramId(params.telegram_id)!,
    payment: toPlain<PaymentRecordRow>(inserted),
  };
}

export function adminSuspendMembership(params: {
  telegram_id: string;
  reason?: string | null;
}): UserRow {
  const user = getUserByTelegramId(params.telegram_id);
  if (!user) throw new Error('User not found');
  db.prepare(`
    UPDATE users SET membership_status = 'SUSPENDED', suspended_reason = ? WHERE telegram_id = ?
  `).run(params.reason ?? 'Suspended by administrator', params.telegram_id);
  return getUserByTelegramId(params.telegram_id)!;
}

export function adminChangePlan(params: {
  telegram_id: string;
  plan: MembershipPlan;
}): UserRow {
  const user = getUserByTelegramId(params.telegram_id);
  if (!user) throw new Error('User not found');

  if (params.plan === 'NONE') {
    db.prepare(`
      UPDATE users
      SET membership_plan = 'NONE', membership_status = 'NONE', membership_expires_at = NULL
      WHERE telegram_id = ?
    `).run(params.telegram_id);
  } else {
    db.prepare(`
      UPDATE users SET membership_plan = ? WHERE telegram_id = ?
    `).run(params.plan, params.telegram_id);
  }
  return getUserByTelegramId(params.telegram_id)!;
}

export function adminListPaymentRecords(limitCount = 100): PaymentRecordRow[] {
  const rows = db
    .prepare(`
      SELECT p.*, u.username, u.first_name
      FROM payment_records p
      LEFT JOIN users u ON p.telegram_id = u.telegram_id
      ORDER BY p.created_at DESC
      LIMIT ?
    `)
    .all(limitCount);
  return rows.map((r) => toPlain<PaymentRecordRow>(r));
}

export function adminRejectPayment(paymentId: number, processedBy: string): PaymentRecordRow {
  const now = Date.now();
  db.prepare(`
    UPDATE payment_records SET status = 'REJECTED', processed_at = ?, processed_by = ? WHERE id = ?
  `).run(now, processedBy, paymentId);
  const row = db.prepare('SELECT * FROM payment_records WHERE id = ?').get(paymentId);
  if (!row) throw new Error('Payment record not found');
  return toPlain<PaymentRecordRow>(row);
}

export interface BotEmojiSlotMeta {
  slot: string;
  label: string;
  usedIn: string;
  defaultFallback: string;
  matchFallbacks: string[];
}

export const BOT_EMOJI_SLOTS: BotEmojiSlotMeta[] = [
  { slot: 'brand', label: 'Brand / Start Bot', usedIn: 'Header, Start button, Signal & Result cards', defaultFallback: '💎', matchFallbacks: ['💎', '🚀', '✨', '💠'] },
  { slot: 'crown', label: 'VIP / Unlimited Pro', usedIn: 'Get Unlimited button, Plans, Pro badge', defaultFallback: '👑', matchFallbacks: ['👑', '🔥', '⭐', '🌟'] },
  { slot: 'live', label: 'Live Signal', usedIn: 'Live Signal button, Scanner loading bar', defaultFallback: '⚡', matchFallbacks: ['⚡', '🌩', '💥'] },
  { slot: 'auto', label: 'Auto Signal', usedIn: 'Auto Signal button, Channel Broadcast', defaultFallback: '🤖', matchFallbacks: ['🤖', '🧠', '🛸'] },
  { slot: 'future', label: 'Future Signal', usedIn: 'Future Signal button & HTF badge', defaultFallback: '🔮', matchFallbacks: ['🔮', '🪄', '🌙'] },
  { slot: 'aiscan', label: 'AI Chart Scan', usedIn: 'AI Chart Scan button & Vision Scan result', defaultFallback: '📸', matchFallbacks: ['📸', '📷', '🤖', '👁️'] },
  { slot: 'news', label: 'News Direction', usedIn: 'News Direction button, Signal news line, News header', defaultFallback: '📰', matchFallbacks: ['📰', '🗞', '🌐'] },
  { slot: 'checker', label: 'Signal Checker', usedIn: 'Checker button & Result Verification', defaultFallback: '🔍', matchFallbacks: ['🔍', '🔎', '🧪'] },
  { slot: 'perf', label: 'Performance / Trophy', usedIn: 'Bot Performance button & Accuracy stats', defaultFallback: '🏆', matchFallbacks: ['🏆', '🥇', '🎖'] },
  { slot: 'volatility', label: 'Volatility / Asset', usedIn: 'Volatility button & Asset label', defaultFallback: '📊', matchFallbacks: ['📊', '📉', '📶'] },
  { slot: 'pulse', label: 'Market Pulse', usedIn: 'Market Pulse button & Market select', defaultFallback: '📡', matchFallbacks: ['📡', '📻', '🌐'] },
  { slot: 'results', label: 'Results / Trend', usedIn: 'My Results button & Trend label', defaultFallback: '📈', matchFallbacks: ['📈', '💹', '🪙'] },
  { slot: 'pair', label: 'Pair Insight / Signal', usedIn: 'Pair Insight button & Signal direction line', defaultFallback: '🎯', matchFallbacks: ['🎯', '🧭', '📌'] },
  { slot: 'payout', label: 'Payouts', usedIn: 'Live Payouts button & Payout line', defaultFallback: '💰', matchFallbacks: ['💰', '💵', '💸', '🤑'] },
  { slot: 'settings', label: 'Settings', usedIn: 'Settings button & Setup status line', defaultFallback: '⚙️', matchFallbacks: ['⚙️', '⚙', '🔧', '🛠'] },
  { slot: 'back', label: 'Main Menu / Back', usedIn: 'Main Menu, Back & Refresh buttons', defaultFallback: '🏠', matchFallbacks: ['🏠', '⬅️', '🔙', '➡️'] },
  { slot: 'win', label: 'WIN Celebration', usedIn: 'WIN result card & Win stats', defaultFallback: '🏆', matchFallbacks: ['🏆', '🎉', '🥳', '✅'] },
  { slot: 'mtg', label: 'MTG 1 WIN', usedIn: 'MTG 1 Recovery Win result card', defaultFallback: '🪙', matchFallbacks: ['🪙', '🎖', '🥈', '🔄'] },
  { slot: 'loss', label: 'LOSS Result', usedIn: 'LOSS result card & Loss stats', defaultFallback: '💔', matchFallbacks: ['💔', '❌', '🥀'] },
  { slot: 'draw', label: 'DRAW Result', usedIn: 'DRAW result card', defaultFallback: '⚖️', matchFallbacks: ['⚖️', '➖', '🤝'] },
  { slot: 'call', label: 'CALL (Up)', usedIn: 'Green CALL signal & Bullish news', defaultFallback: '🟢', matchFallbacks: ['🟢', '✅', '🟩', '⬆️'] },
  { slot: 'put', label: 'PUT (Down)', usedIn: 'Red PUT signal & Bearish news', defaultFallback: '🔴', matchFallbacks: ['🔴', '🔻', '🟥', '⬇️'] },
  { slot: 'score', label: 'Score / Conviction', usedIn: 'Signal score & Sure Shot line', defaultFallback: '🔥', matchFallbacks: ['🔥', '💯', '⚡'] },
  { slot: 'clock', label: 'Entry Time / TF', usedIn: 'Entry Time & Timeframe lines', defaultFallback: '🕒', matchFallbacks: ['🕒', '⏱', '⏰', '⏳'] },
  { slot: 'shield', label: 'MTG Shield / Owner', usedIn: 'MTG label & Owner Admin button', defaultFallback: '🛡', matchFallbacks: ['🛡', '🛡️', '🔒'] },
  { slot: 'analysis', label: 'Quant Analysis', usedIn: 'Signal & AI analysis quote block', defaultFallback: '🧠', matchFallbacks: ['🧠', '📐', '💡'] },
  { slot: 'quota', label: 'Free Quota', usedIn: 'Free daily quota line on menu & signal', defaultFallback: '🆓', matchFallbacks: ['🆓', '🎫', '🎟'] },
  { slot: 'warning', label: 'Warning / No Signal', usedIn: 'No Valid Signal & Limit reached alerts', defaultFallback: '⚠️', matchFallbacks: ['⚠️', '⛔', '🚫'] },
  { slot: 'channel', label: 'Channel Auto Send', usedIn: 'Channel Auto Send button & Broadcasts', defaultFallback: '📢', matchFallbacks: ['📢', '📣', '📡'] },
  { slot: 'developer', label: 'Developer Badge', usedIn: 'Developer credit line in all messages', defaultFallback: '👨‍💻', matchFallbacks: ['👨‍💻', '🧑‍💻', '💼'] },
  { slot: 'money', label: 'Cash / Money', usedIn: 'WIN CASH IN banner decoration', defaultFallback: '💸', matchFallbacks: ['💸', '💵', '💰'] },
  { slot: 'miniapp', label: 'Mini App Launch', usedIn: 'Open Mini App inline buttons', defaultFallback: '🚀', matchFallbacks: ['🚀', '📲', '🌐'] },
];

export interface BotCustomEmojiRow {
  slot: string;
  emoji_id: string;
  fallback: string;
  updated_at: number;
}

export function getBotCustomEmojis(): Record<string, BotCustomEmojiRow> {
  const rows = db.prepare('SELECT slot, emoji_id, fallback, updated_at FROM bot_custom_emojis').all();
  const map: Record<string, BotCustomEmojiRow> = {};
  for (const r of rows) {
    const plain = toPlain<BotCustomEmojiRow>(r);
    map[plain.slot] = plain;
  }
  return map;
}

export function extractCustomEmojiId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{10,25}$/.test(trimmed)) return trimmed;
  const attrMatch = trimmed.match(/(?:emoji-id|id)\s*=\s*["']?(\d{10,25})["']?/i);
  if (attrMatch) return attrMatch[1];
  const anyDigits = trimmed.match(/(\d{10,25})/);
  return anyDigits ? anyDigits[1] : null;
}

export function setBotCustomEmoji(slot: string, emojiId: string, fallback: string): void {
  const trimmedId = (emojiId || '').trim();
  const cleanId = trimmedId ? extractCustomEmojiId(trimmedId) : '';
  const cleanFallback = (fallback || '✨').trim().slice(0, 12);
  if (trimmedId && !cleanId) {
    throw new Error('Invalid Telegram custom_emoji_id format (expected 10–25 digits)');
  }
  db.prepare(`
    INSERT INTO bot_custom_emojis (slot, emoji_id, fallback, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET
      emoji_id = excluded.emoji_id,
      fallback = excluded.fallback,
      updated_at = excluded.updated_at
  `).run(slot, cleanId || '', cleanFallback || '✨', Date.now());
}

export function deleteBotCustomEmoji(slot: string): void {
  db.prepare('DELETE FROM bot_custom_emojis WHERE slot = ?').run(slot);
}

export function resetBotCustomEmojis(): void {
  db.prepare('DELETE FROM bot_custom_emojis').run();
}

export type BotMessageCategory = 'BRAND' | 'BUTTONS' | 'SIGNALS' | 'RESULTS' | 'TOOLS' | 'PLANS';

export interface BotMessageTemplateMeta {
  key: string;
  category: BotMessageCategory;
  label: string;
  description: string;
  placeholders: string[];
  defaultEn: string;
  defaultBn: string;
}

export interface BotMessageTemplateCatalogItem extends BotMessageTemplateMeta {
  text_en: string;
  text_bn: string;
  isCustomized: boolean;
  updated_at: number | null;
}

export const BOT_MESSAGE_TEMPLATES: BotMessageTemplateMeta[] = [
  {
    key: 'brand_name',
    category: 'BRAND',
    label: 'Bot Brand Name',
    description: 'Master brand title inserted wherever {brand} is used across menus and signals.',
    placeholders: [],
    defaultEn: 'TRADER EYASIN X PRO',
    defaultBn: 'TRADER EYASIN X PRO',
  },
  {
    key: 'developer_line',
    category: 'BRAND',
    label: 'Developer / Admin Signature Line',
    description: 'Footer credit line inserted wherever {developer} appears.',
    placeholders: ['{e:brand}', '{e:developer}'],
    defaultEn: '{e:brand} <b>Developer:</b> {e:developer} @tradereyasin7',
    defaultBn: '{e:brand} <b>Developer:</b> {e:developer} @tradereyasin7',
  },
  {
    key: 'welcome_banner',
    category: 'BRAND',
    label: 'Start / Bottom-Bar Welcome Banner',
    description: 'Sent when the user sends /start or taps Start Bot.',
    placeholders: ['{e:brand}', '{brand}'],
    defaultEn: '<b>{e:brand} {brand}</b>\n<i>✨ Quantum Engine Connected — Select a tool below.</i>',
    defaultBn: '<b>{e:brand} {brand}</b>\n<i>✨ সিস্টেম কানেক্টেড — নিচের কন্ট্রোল প্যানেল থেকে শুরু করুন।</i>',
  },
  {
    key: 'main_menu_card',
    category: 'BRAND',
    label: 'Main Menu Status Card',
    description: 'Top summary card above the inline keyboard menu.',
    placeholders: ['{e:brand}', '{brand}', '{plan_line}', '{setup_line}', '{today_line}', '{developer}'],
    defaultEn: '<blockquote><b>{e:brand} {brand}</b>\n{plan_line}\n{setup_line}\n{today_line}\n{developer}</blockquote>',
    defaultBn: '<blockquote><b>{e:brand} {brand}</b>\n{plan_line}\n{setup_line}\n{today_line}\n{developer}</blockquote>',
  },
  {
    key: 'main_menu_prompt',
    category: 'BRAND',
    label: 'Main Menu Choose Tool Prompt',
    description: 'Short prompt right above the tool buttons.',
    placeholders: [],
    defaultEn: '👇 <b>Choose a tool below:</b>',
    defaultBn: '👇 <b>একটি টুল নির্বাচন করুন:</b>',
  },
  // BUTTONS
  {
    key: 'btn_start_bot',
    category: 'BUTTONS',
    label: 'Bottom Bar: Start Bot Button',
    description: 'Bottom keyboard left button text.',
    placeholders: [],
    defaultEn: 'Start Bot',
    defaultBn: 'Start Bot',
  },
  {
    key: 'btn_get_unlimited',
    category: 'BUTTONS',
    label: 'Bottom Bar: Get Unlimited Button',
    description: 'Bottom keyboard right button text.',
    placeholders: [],
    defaultEn: 'Get Unlimited',
    defaultBn: 'Get Unlimited',
  },
  {
    key: 'btn_open_miniapp',
    category: 'BUTTONS',
    label: 'Button: Open Mini App',
    description: 'Main Mini App launch button label.',
    placeholders: ['{e:miniapp}'],
    defaultEn: '{e:miniapp} Open Mini App',
    defaultBn: '{e:miniapp} Open Mini App',
  },
  {
    key: 'btn_live_signal',
    category: 'BUTTONS',
    label: 'Button: Live Signal',
    description: 'Main menu Live Signal button label.',
    placeholders: [],
    defaultEn: 'Live Signal',
    defaultBn: 'Live Signal',
  },
  {
    key: 'btn_auto_signal',
    category: 'BUTTONS',
    label: 'Button: Auto Signal',
    description: 'Main menu Auto Signal button label.',
    placeholders: [],
    defaultEn: 'Auto Signal',
    defaultBn: 'Auto Signal',
  },
  {
    key: 'btn_future_signal',
    category: 'BUTTONS',
    label: 'Button: Future Signal',
    description: 'Main menu Future Signal button label.',
    placeholders: [],
    defaultEn: 'Future Signal · HTF AI',
    defaultBn: 'Future Signal · HTF AI',
  },
  {
    key: 'btn_checker',
    category: 'BUTTONS',
    label: 'Button: Checker',
    description: 'Main menu Checker button label.',
    placeholders: [],
    defaultEn: 'Checker',
    defaultBn: 'Checker',
  },
  {
    key: 'btn_perf',
    category: 'BUTTONS',
    label: 'Button: Bot Performance',
    description: 'Main menu Bot Performance button label.',
    placeholders: [],
    defaultEn: 'Bot Performance',
    defaultBn: 'Bot Performance',
  },
  {
    key: 'btn_volatility',
    category: 'BUTTONS',
    label: 'Button: Volatility',
    description: 'Main menu Volatility button label.',
    placeholders: [],
    defaultEn: 'Volatility',
    defaultBn: 'Volatility',
  },
  {
    key: 'btn_pulse',
    category: 'BUTTONS',
    label: 'Button: Market Pulse',
    description: 'Main menu Market Pulse button label.',
    placeholders: [],
    defaultEn: 'Market Pulse',
    defaultBn: 'Market Pulse',
  },
  {
    key: 'btn_results',
    category: 'BUTTONS',
    label: 'Button: My Results',
    description: 'Main menu My Results button label.',
    placeholders: [],
    defaultEn: 'My Results & Win/Loss',
    defaultBn: 'My Results & Win/Loss',
  },
  {
    key: 'btn_pair',
    category: 'BUTTONS',
    label: 'Button: Pair Insight',
    description: 'Main menu Pair Insight button label.',
    placeholders: [],
    defaultEn: 'Pair Insight',
    defaultBn: 'Pair Insight',
  },
  {
    key: 'btn_payouts',
    category: 'BUTTONS',
    label: 'Button: Live Payouts',
    description: 'Main menu Live Payouts button label.',
    placeholders: [],
    defaultEn: 'Live Payouts',
    defaultBn: 'Live Payouts',
  },
  {
    key: 'btn_news',
    category: 'BUTTONS',
    label: 'Button: News Direction',
    description: 'Main menu News Direction button label.',
    placeholders: [],
    defaultEn: 'News Direction',
    defaultBn: 'News Direction',
  },
  {
    key: 'btn_aiscan',
    category: 'BUTTONS',
    label: 'Button: AI Chart Scan',
    description: 'Main menu AI Chart Scan button label.',
    placeholders: [],
    defaultEn: 'AI Chart Scan',
    defaultBn: 'AI Chart Scan',
  },
  {
    key: 'btn_plans',
    category: 'BUTTONS',
    label: 'Button: Upgrade Unlimited Pro',
    description: 'Main menu Upgrade Pro button label.',
    placeholders: [],
    defaultEn: 'Upgrade Unlimited Pro',
    defaultBn: 'আনলিমিটেড প্রো প্ল্যান নিন',
  },
  // SIGNALS
  {
    key: 'scan_progress_1',
    category: 'SIGNALS',
    label: 'Scanner Progress Step 1',
    description: 'Shown while initializing Auto / Future scan.',
    placeholders: ['{e:live}', '{e:volatility}', '{market_filter}', '{quota}'],
    defaultEn: '{e:live} <b>Initializing Quantum Scanner...</b>\n<code>[███░░░░░░░] 30%</code> · Syncing {market_filter} feed\n{e:volatility} {quota}',
    defaultBn: '{e:live} <b>কোয়ান্টাম স্ক্যানার চালু হচ্ছে...</b>\n<code>[███░░░░░░░] 30%</code> · {market_filter} মার্কেট ফিড\n{e:volatility} {quota}',
  },
  {
    key: 'scan_progress_2',
    category: 'SIGNALS',
    label: 'Scanner Progress Step 2',
    description: 'Shown during deep 60-strategy scan.',
    placeholders: ['{e:pulse}', '{count}'],
    defaultEn: '{e:pulse} <b>Deep Scanning {count} Markets (60-Strategy + Real HTF)...</b>\n<code>[███████░░░] 75%</code> · SMC · Quant · OTC Algo Guard',
    defaultBn: '{e:pulse} <b>{count}টি মার্কেট ডিপ-স্ক্যান হচ্ছে (60-Strategy + Real HTF)...</b>\n<code>[███████░░░] 75%</code> · SMC · Quant · OTC Algo Guard',
  },
  {
    key: 'scan_locked',
    category: 'SIGNALS',
    label: 'Scanner Setup Locked Status',
    description: 'Shown when #1 pair is selected and chart PNG is rendering.',
    placeholders: ['{e:pair}', '{asset}'],
    defaultEn: '{e:pair} <b>#1 Setup Locked: {asset}</b>\n<code>[██████████] 100%</code> · Rendering HD Chart...',
    defaultBn: '{e:pair} <b>#1 সেরা সেটআপ লক হয়েছে: {asset}</b>\n<code>[██████████] 100%</code> · HD চার্ট তৈরি হচ্ছে...',
  },
  {
    key: 'signal_card',
    category: 'SIGNALS',
    label: 'Bot Signal Card (Live / Auto / Manual / Future)',
    description: 'Full Telegram caption posted with signal chart PNG.',
    placeholders: ['{e:brand}', '{e:volatility}', '{e:pair}', '{e:results}', '{e:score}', '{e:payout}', '{e:clock}', '{e:shield}', '{e:analysis}', '{e:news}', '{brand}', '{mode}', '{asset}', '{signal}', '{trend}', '{score}', '{category}', '{agreed}', '{total_strategies}', '{payout}', '{price}', '{timeframe}', '{entry_time}', '{mtg}', '{id}', '{news}', '{analysis}', '{quota}', '{developer}'],
    defaultEn: '<b>{e:brand} {brand} · {mode}</b>\n\n{e:volatility} <b>Asset:</b> <code>{asset}</code>\n{e:pair} <b>Signal:</b> <b>{signal}</b>\n{e:results} <b>Trend:</b> <code>{trend}</code>\n{e:score} <b>Score:</b> <code>{score}/100 ({category})</code> · <code>{agreed}/{total_strategies}</code>\n{e:payout} <b>Payout:</b> <code>{payout}%</code> · <b>Ref:</b> <code>{price}</code>\n{e:clock} <b>Timeframe:</b> <code>{timeframe}</code>\n{e:clock} <b>Entry Time:</b> <code>{entry_time}</code>\n{e:shield} <b>MTG:</b> <code>{mtg}</code> · <b>ID:</b> <code>{id}</code>\n{news}\n\n<blockquote>{e:analysis} <b>Analysis:</b> {analysis}</blockquote>\n{quota}\n{developer}',
    defaultBn: '<b>{e:brand} {brand} · {mode}</b>\n\n{e:volatility} <b>Asset:</b> <code>{asset}</code>\n{e:pair} <b>Signal:</b> <b>{signal}</b>\n{e:results} <b>Trend:</b> <code>{trend}</code>\n{e:score} <b>Score:</b> <code>{score}/100 ({category})</code> · <code>{agreed}/{total_strategies}</code>\n{e:payout} <b>Payout:</b> <code>{payout}%</code> · <b>Ref:</b> <code>{price}</code>\n{e:clock} <b>Timeframe:</b> <code>{timeframe}</code>\n{e:clock} <b>Entry Time:</b> <code>{entry_time}</code>\n{e:shield} <b>MTG:</b> <code>{mtg}</code> · <b>ID:</b> <code>{id}</code>\n{news}\n\n<blockquote>{e:analysis} <b>Analysis:</b> {analysis}</blockquote>\n{quota}\n{developer}',
  },
  {
    key: 'channel_signal_card',
    category: 'SIGNALS',
    label: 'Channel Auto Broadcast Signal Card',
    description: 'Caption posted with auto-signals in connected Telegram Channels.',
    placeholders: ['{e:brand}', '{e:crown}', '{e:volatility}', '{e:pair}', '{e:results}', '{e:score}', '{e:payout}', '{e:clock}', '{e:shield}', '{e:analysis}', '{e:news}', '{brand}', '{asset}', '{signal}', '{trend}', '{score}', '{category}', '{payout}', '{price}', '{timeframe}', '{entry_time}', '{mtg}', '{id}', '{news}', '{analysis}', '{developer}'],
    defaultEn: '<b>{e:brand} {brand} · CHANNEL AUTO SIGNAL</b>\n\n{e:volatility} <b>Asset:</b> <code>{asset}</code>\n{e:pair} <b>Signal:</b> <b>{signal}</b>\n{e:results} <b>Trend:</b> <code>{trend}</code>\n{e:score} <b>Score:</b> <code>{score}/100 ({category})</code>\n{e:payout} <b>Payout:</b> <code>{payout}%</code> · <b>Ref:</b> <code>{price}</code>\n{e:clock} <b>Timeframe:</b> <code>{timeframe}</code>\n{e:clock} <b>Entry Time:</b> <code>{entry_time}</code>\n{e:shield} <b>MTG:</b> <code>{mtg}</code> · <b>ID:</b> <code>{id}</code>\n{e:news} <b>News Direction:</b> <code>{news}</code>\n\n<blockquote>{e:analysis} <b>Analysis:</b> {analysis}</blockquote>\n{e:crown} <b>Channel Broadcast:</b> <code>AUTO 24/7</code>\n{developer}',
    defaultBn: '<b>{e:brand} {brand} · CHANNEL AUTO SIGNAL</b>\n\n{e:volatility} <b>Asset:</b> <code>{asset}</code>\n{e:pair} <b>Signal:</b> <b>{signal}</b>\n{e:results} <b>Trend:</b> <code>{trend}</code>\n{e:score} <b>Score:</b> <code>{score}/100 ({category})</code>\n{e:payout} <b>Payout:</b> <code>{payout}%</code> · <b>Ref:</b> <code>{price}</code>\n{e:clock} <b>Timeframe:</b> <code>{timeframe}</code>\n{e:clock} <b>Entry Time:</b> <code>{entry_time}</code>\n{e:shield} <b>MTG:</b> <code>{mtg}</code> · <b>ID:</b> <code>{id}</code>\n{e:news} <b>News Direction:</b> <code>{news}</code>\n\n<blockquote>{e:analysis} <b>Analysis:</b> {analysis}</blockquote>\n{e:crown} <b>Channel Broadcast:</b> <code>AUTO 24/7</code>\n{developer}',
  },
  {
    key: 'channel_welcome',
    category: 'SIGNALS',
    label: 'Channel Activated Welcome Post',
    description: 'Posted to a channel when Admin promotes bot and enables auto-signals.',
    placeholders: ['{e:brand}', '{e:auto}', '{e:clock}', '{e:shield}', '{e:pulse}', '{brand}', '{channel_title}', '{tf}', '{market_filter}', '{pace}', '{mtg}', '{auto_results}', '{developer}'],
    defaultEn: '<b>{e:brand} {brand} — CHANNEL AUTO SIGNAL ACTIVATED!</b>\n\n<blockquote>{e:auto} <b>Channel:</b> {channel_title}\n✅ <b>Status:</b> <code>LIVE AUTO SIGNAL ON (24/7)</code>\n{e:clock} <b>Setup:</b> <code>{tf}</code> · <code>{market_filter}</code> · <code>{pace}</code>\n{e:shield} <b>MTG:</b> <code>{mtg}</code> · <b>Auto Results:</b> <code>{auto_results}</code></blockquote>\n\n{e:pulse} <i>Qualified high-probability #1 setups and verified WIN/LOSS screenshots will auto-post here 24/7.</i>\n{developer}',
    defaultBn: '<b>{e:brand} {brand} — CHANNEL AUTO SIGNAL ACTIVATED!</b>\n\n<blockquote>{e:auto} <b>Channel:</b> {channel_title}\n✅ <b>Status:</b> <code>LIVE AUTO SIGNAL ON (24/7)</code>\n{e:clock} <b>Setup:</b> <code>{tf}</code> · <code>{market_filter}</code> · <code>{pace}</code>\n{e:shield} <b>MTG:</b> <code>{mtg}</code> · <b>Auto Results:</b> <code>{auto_results}</code></blockquote>\n\n{e:pulse} <i>Qualified high-probability #1 setups and verified WIN/LOSS screenshots will auto-post here 24/7.</i>\n{developer}',
  },
  {
    key: 'channel_session_start',
    category: 'SIGNALS',
    label: 'Channel Session Started Post',
    description: 'Posted to a channel when Owner presses Start Session.',
    placeholders: ['{e:brand}', '{e:call}', '{e:volatility}', '{e:shield}', '{e:clock}', '{e:live}', '{brand}', '{market_filter}', '{tf}', '{pace}', '{mtg}', '{started_at}', '{developer}'],
    defaultEn: '<b>{e:brand} {brand} · SESSION STARTED</b>\n\n{e:call} <b>Status:</b> <code>LIVE 24/7 AUTO SIGNALS ON</code>\n{e:volatility} <b>Market Mode:</b> <code>{market_filter}</code> · <b>TF:</b> <code>{tf}</code> · <b>Pace:</b> <code>{pace}</code>\n{e:shield} <b>Risk Rule:</b> <code>{mtg}</code>\n{e:clock} <b>Started At:</b> <code>{started_at}</code>\n\n<blockquote>{e:live} <b>60-Strategy Quantum Scanner is LIVE!</b>\nSignals will keep dropping automatically until Close Session is pressed — WIN/LOSS results verify automatically.</blockquote>\n{developer}',
    defaultBn: '<b>{e:brand} {brand} · SESSION STARTED</b>\n\n{e:call} <b>Status:</b> <code>LIVE 24/7 AUTO SIGNALS ON</code>\n{e:volatility} <b>Market Mode:</b> <code>{market_filter}</code> · <b>TF:</b> <code>{tf}</code> · <b>Pace:</b> <code>{pace}</code>\n{e:shield} <b>Risk Rule:</b> <code>{mtg}</code>\n{e:clock} <b>Started At:</b> <code>{started_at}</code>\n\n<blockquote>{e:live} <b>60-Strategy Quantum Scanner is LIVE!</b>\nSignals will keep dropping automatically until Close Session is pressed — WIN/LOSS results verify automatically.</blockquote>\n{developer}',
  },
  {
    key: 'channel_session_close',
    category: 'SIGNALS',
    label: 'Channel Session Closed Recap',
    description: 'Posted to a channel when Owner presses Close Session.',
    placeholders: ['{e:brand}', '{e:put}', '{e:results}', '{e:crown}', '{e:shield}', '{brand}', '{closed_at}', '{total}', '{total_wins}', '{direct_wins}', '{mtg_wins}', '{losses}', '{draws}', '{win_rate}', '{developer}'],
    defaultEn: '<b>{e:brand} {brand} · SESSION CLOSED</b>\n\n{e:put} <b>Status:</b> <code>SESSION COMPLETED (AUTO OFF)</code> · 🕒 <b>Closed:</b> <code>{closed_at}</code>\n{e:results} <b>Total Signals:</b> <code>{total}</code>\n✅ <b>Total Wins:</b> <code>{total_wins}</code> (<code>{direct_wins}</code> Direct + <code>{mtg_wins}</code> MTG)\n❌ <b>Losses:</b> <code>{losses}</code> · ➖ <b>Draws:</b> <code>{draws}</code>\n{e:crown} <b>Session Win Rate:</b> <code>{win_rate}</code>\n\n<blockquote>{e:shield} <b>Stay Disciplined!</b> Book your profits &amp; wait for the next live session announcement.</blockquote>\n{developer}',
    defaultBn: '<b>{e:brand} {brand} · SESSION CLOSED</b>\n\n{e:put} <b>Status:</b> <code>SESSION COMPLETED (AUTO OFF)</code> · 🕒 <b>Closed:</b> <code>{closed_at}</code>\n{e:results} <b>Total Signals:</b> <code>{total}</code>\n✅ <b>Total Wins:</b> <code>{total_wins}</code> (<code>{direct_wins}</code> Direct + <code>{mtg_wins}</code> MTG)\n❌ <b>Losses:</b> <code>{losses}</code> · ➖ <b>Draws:</b> <code>{draws}</code>\n{e:crown} <b>Session Win Rate:</b> <code>{win_rate}</code>\n\n<blockquote>{e:shield} <b>Stay Disciplined!</b> Book your profits &amp; wait for the next live session announcement.</blockquote>\n{developer}',
  },
  {
    key: 'no_signal_auto',
    category: 'SIGNALS',
    label: 'No Valid Signal (Auto / Future Scan)',
    description: 'Sent when no pair meets strict quality & OTC filters.',
    placeholders: ['{e:warning}', '{e:checker}', '{count}', '{market_filter}', '{tf}', '{top_diagnostics}'],
    defaultEn: '<blockquote><b>{e:warning} NO VALID SIGNAL</b>\n{e:checker} <b>Scanned:</b> <code>{count}</code> markets (<code>{market_filter}</code> · <code>{tf}</code>)</blockquote>\n\n<i>No market satisfied all quality gates — signal safely withheld.</i>\n\n{top_diagnostics}',
    defaultBn: '<blockquote><b>{e:warning} NO VALID SIGNAL</b>\n{e:checker} <b>স্ক্যান করা হয়েছে:</b> <code>{count}</code> টি মার্কেট (<code>{market_filter}</code> · <code>{tf}</code>)</blockquote>\n\n<i>কোনো মার্কেট কোয়ালিটি থ্রেশহোল্ড পূরণ করেনি — নিরাপত্তার জন্য সিগন্যাল ফোর্স করা হয়নি।</i>\n\n{top_diagnostics}',
  },
  {
    key: 'no_signal_manual',
    category: 'SIGNALS',
    label: 'No Valid Signal (Manual Pair)',
    description: 'Sent when a manually selected pair does not pass quality rules.',
    placeholders: ['{e:warning}', '{e:volatility}', '{asset}', '{score}', '{min_score}', '{payout}', '{reasons}'],
    defaultEn: '<blockquote><b>{e:warning} NO VALID SIGNAL — {asset}</b>\n{e:volatility} <b>Score:</b> <code>{score}/100</code> (Min <code>{min_score}</code>) · <b>Payout:</b> <code>{payout}%</code></blockquote>\n\n<i>Reason: {reasons}</i>',
    defaultBn: '<blockquote><b>{e:warning} NO VALID SIGNAL — {asset}</b>\n{e:volatility} <b>স্কোর:</b> <code>{score}/100</code> (সর্বনিম্ন <code>{min_score}</code>) · <b>পেআউট:</b> <code>{payout}%</code></blockquote>\n\n<i>কারণ: {reasons}</i>',
  },
  // RESULTS
  {
    key: 'win_banner',
    category: 'RESULTS',
    label: 'WIN Celebration Banner',
    description: 'Headline shown inside direct WIN result cards.',
    placeholders: ['{e:money}', '{e:win}'],
    defaultEn: '{e:money} {e:win} <b>WIN · CASH IN!</b> {e:win} {e:money}',
    defaultBn: '{e:money} {e:win} <b>WIN · CASH IN!</b> {e:win} {e:money}',
  },
  {
    key: 'mtg_banner',
    category: 'RESULTS',
    label: 'MTG 1 WIN Banner',
    description: 'Headline shown inside 1-step MTG recovery WIN cards.',
    placeholders: ['{e:money}', '{e:mtg}', '{e:win}'],
    defaultEn: '{e:money} {e:mtg} <b>MTG 1 WIN · CASH IN!</b> {e:win} {e:money}',
    defaultBn: '{e:money} {e:mtg} <b>MTG 1 WIN · CASH IN!</b> {e:win} {e:money}',
  },
  {
    key: 'loss_banner',
    category: 'RESULTS',
    label: 'LOSS Result Banner',
    description: 'Headline shown inside LOSS result cards.',
    placeholders: ['{e:loss}'],
    defaultEn: '{e:loss} <b>LOSS</b> {e:loss}',
    defaultBn: '{e:loss} <b>LOSS</b> {e:loss}',
  },
  {
    key: 'draw_banner',
    category: 'RESULTS',
    label: 'DRAW Result Banner',
    description: 'Headline shown inside DRAW result cards.',
    placeholders: ['{e:draw}'],
    defaultEn: '{e:draw} <b>DRAW</b> {e:draw}',
    defaultBn: '{e:draw} <b>DRAW</b> {e:draw}',
  },
  {
    key: 'trade_result_card',
    category: 'RESULTS',
    label: 'Full Trade Result Card (DM & Channel)',
    description: 'Caption posted with auto-verified WIN / MTG 1 WIN / LOSS / DRAW result PNG.',
    placeholders: ['{e:volatility}', '{e:pair}', '{e:clock}', '{e:brand}', '{outcome_banner}', '{asset}', '{signal}', '{entry_time}', '{entry_price}', '{exit_price}', '{brand}', '{developer}'],
    defaultEn: '<b>🚩 TRADE RESULT</b>\n\n{e:volatility} <b>Asset:</b> <code>{asset}</code>\n{e:pair} <b>Signal:</b> <b>{signal}</b>\n{e:clock} <b>Entry Time:</b> <code>{entry_time}</code>\n\n<blockquote>{outcome_banner}\n📉 <b>Entry:</b> <code>{entry_price}</code>\n📈 <b>Exit:</b> <code>{exit_price}</code></blockquote>\n\n{developer}',
    defaultBn: '<b>🚩 TRADE RESULT</b>\n\n{e:volatility} <b>Asset:</b> <code>{asset}</code>\n{e:pair} <b>Signal:</b> <b>{signal}</b>\n{e:clock} <b>Entry Time:</b> <code>{entry_time}</code>\n\n<blockquote>{outcome_banner}\n📉 <b>Entry:</b> <code>{entry_price}</code>\n📈 <b>Exit:</b> <code>{exit_price}</code></blockquote>\n\n{developer}',
  },
  // TOOLS
  {
    key: 'news_header',
    category: 'TOOLS',
    label: 'Live News Direction Header',
    description: 'Header card displayed at top of News Direction report.',
    placeholders: ['{e:news}'],
    defaultEn: '<blockquote><b>{e:news} LIVE NEWS DIRECTION &amp; MACRO OUTLOOK</b>\n<i>Real-time Actual vs Forecast economic prints · Currency strength &amp; pair direction</i></blockquote>',
    defaultBn: '<blockquote><b>{e:news} LIVE NEWS DIRECTION &amp; MACRO OUTLOOK</b>\n<i>ফরেক্স ইকোনমিক ডেটা (Actual vs Forecast) বিশ্লেষণ করে পেয়ারের দিকনির্দেশনা ও হাই-ইমপ্যাক্ট ব্ল্যাকআউট সতর্কতা</i></blockquote>',
  },
  {
    key: 'ai_scan_prompt_pro',
    category: 'TOOLS',
    label: 'AI Chart Scan Prompt (Pro Users)',
    description: 'Instructions shown when user clicks AI Chart Scan.',
    placeholders: ['{e:aiscan}'],
    defaultEn: '<blockquote><b>{e:aiscan} GEMINI AI CHART SCAN</b>\nSend any trading chart screenshot <b>as a photo right here in chat</b> and Gemini Vision AI will scan candlestick patterns, S/R levels, and CALL/PUT direction instantly!</blockquote>',
    defaultBn: '<blockquote><b>{e:aiscan} GEMINI AI CHART SCAN</b>\nআপনার যেকোনো ট্রেডিং চার্টের স্ক্রিনশট <b>সরাসরি এই চ্যাটে ছবি হিসেবে পাঠান</b> — আমাদের Gemini Vision AI + 60-Strategy ইঞ্জিন সাথে সাথে ডিরেকশন (CALL / PUT), ট্রেন্ড, প্যাটার্ন এবং S/R লেভেল বলে দেবে!</blockquote>',
  },
  {
    key: 'ai_scan_prompt_free',
    category: 'TOOLS',
    label: 'AI Chart Scan Prompt (Free Users)',
    description: 'Upgrade message shown when Free user taps AI Chart Scan.',
    placeholders: ['{e:aiscan}'],
    defaultEn: '<blockquote><b>{e:aiscan} GEMINI AI CHART SCAN</b>\nThis is a <b>Pro feature</b>. Activate Weekly ($7) or Monthly ($15) to scan chart screenshots directly in chat.</blockquote>',
    defaultBn: '<blockquote><b>{e:aiscan} GEMINI AI CHART SCAN</b>\nএটি একটি <b>Pro ফিচার</b>। Weekly ($7) বা Monthly ($15) প্ল্যান অ্যাক্টিভ করলে চ্যাটে ছবি পাঠিয়ে সরাসরি Gemini AI Chart Scan ব্যবহার করতে পারবেন।</blockquote>',
  },
  {
    key: 'ai_scan_result',
    category: 'TOOLS',
    label: 'AI Chart Scan Photo Analysis Result',
    description: 'Reply posted when user sends a chart photo to the bot.',
    placeholders: ['{e:aiscan}', '{e:live}', '{e:volatility}', '{e:pair}', '{e:results}', '{e:clock}', '{e:analysis}', '{engine}', '{pair}', '{tf}', '{direction}', '{confidence}', '{trend}', '{pattern}', '{sr}', '{entry}', '{summary}', '{highlights}', '{notice}', '{developer}'],
    defaultEn: '<b>{e:aiscan} AI CHART SCAN RESULT</b>\n{e:live} <b>Engine:</b> <code>{engine}</code>\n\n{e:volatility} <b>Pair &amp; TF:</b> <code>{pair} · {tf}</code>\n{e:pair} <b>Direction:</b> <b>{direction}</b> (<code>{confidence}%</code>)\n{e:results} <b>Trend:</b> <code>{trend}</code>\n🕯 <b>Pattern:</b> <code>{pattern}</code>\n📍 <b>S/R:</b> <code>{sr}</code>\n{e:clock} <b>Entry:</b> <code>{entry}</code>\n\n<blockquote>{e:analysis} {summary}{highlights}</blockquote>{notice}\n\n{developer}',
    defaultBn: '<b>{e:aiscan} AI CHART SCAN RESULT</b>\n{e:live} <b>Engine:</b> <code>{engine}</code>\n\n{e:volatility} <b>Pair &amp; TF:</b> <code>{pair} · {tf}</code>\n{e:pair} <b>Direction:</b> <b>{direction}</b> (<code>{confidence}%</code>)\n{e:results} <b>Trend:</b> <code>{trend}</code>\n🕯 <b>Pattern:</b> <code>{pattern}</code>\n📍 <b>S/R:</b> <code>{sr}</code>\n{e:clock} <b>Entry:</b> <code>{entry}</code>\n\n<blockquote>{e:analysis} {summary}{highlights}</blockquote>{notice}\n\n{developer}',
  },
  // PLANS
  {
    key: 'quota_limit_live',
    category: 'PLANS',
    label: 'Free Daily Live Limit Reached Header',
    description: 'Header when free user exhausts daily live signals.',
    placeholders: ['{e:warning}', '{limit}'],
    defaultEn: '{e:warning} <b>Daily Free Live Limit ({limit}/{limit}) Reached</b>',
    defaultBn: '{e:warning} <b>আজকের ফ্রি Live Signal লিমিট ({limit}/{limit}) শেষ!</b>',
  },
  {
    key: 'quota_limit_future',
    category: 'PLANS',
    label: 'Free Daily Future Limit Reached Header',
    description: 'Header when free user exhausts daily future signals.',
    placeholders: ['{e:warning}', '{limit}'],
    defaultEn: '{e:warning} <b>Daily Free Future Limit ({limit}/{limit}) Reached</b>',
    defaultBn: '{e:warning} <b>আজকের ফ্রি Future Signal লিমিট ({limit}/{limit}) শেষ!</b>',
  },
  {
    key: 'plans_body',
    category: 'PLANS',
    label: 'Pro Membership Plans Body',
    description: 'Pricing & activation instructions below user status block.',
    placeholders: ['{e:crown}', '{e:quota}', '{live_limit}', '{future_limit}', '{weekly_price}', '{monthly_price}', '{developer}'],
    defaultEn: '{e:quota} <b>Free Plan:</b> <code>{live_limit}</code> Live &amp; <code>{future_limit}</code> Future Signals/day\n{e:crown} <b>Paid Unlimited Plans:</b>\n• <b>WEEKLY PRO:</b> <code>${weekly_price}</code> (7 days — Unlimited)\n• <b>MONTHLY PRO:</b> <code>${monthly_price}</code> (30 days — Unlimited)\n\n<i>Tap below to request instant activation or contact:</i> {developer}',
    defaultBn: '{e:quota} <b>ফ্রি প্ল্যান:</b> প্রতিদিন <code>{live_limit}</code>টি Live ও <code>{future_limit}</code>টি Future Signal\n{e:crown} <b>পেইড আনলিমিটেড প্ল্যান:</b>\n• <b>WEEKLY PRO:</b> <code>${weekly_price}</code> (৭ দিন — আনলিমিটেড)\n• <b>MONTHLY PRO:</b> <code>${monthly_price}</code> (৩০ দিন — আনলিমিটেড)\n\n<i>অ্যাক্টিভেশনের জন্য নিচের বাটনে চাপ দিন অথবা যোগাযোগ করুন:</i> {developer}',
  },
  {
    key: 'plan_request_confirm',
    category: 'PLANS',
    label: 'Plan Request Submitted Reply',
    description: 'Confirmation when user requests Weekly or Monthly Pro activation.',
    placeholders: ['{e:crown}', '{plan}', '{payment_id}', '{tg_id}', '{developer}'],
    defaultEn: '<blockquote>{e:crown} <b>{plan} activation request (#{payment_id}) submitted!</b>\n📌 Status: <code>PENDING_VERIFICATION</code>\n🆔 Your TG ID: <code>{tg_id}</code></blockquote>\n\nContact to activate your Unlimited Pro plan:\n{developer}',
    defaultBn: '<blockquote>{e:crown} <b>{plan} প্ল্যান রিকোয়েস্ট (#{payment_id}) জমা হয়েছে!</b>\n📌 স্ট্যাটাস: <code>PENDING_VERIFICATION</code>\n🆔 আপনার TG ID: <code>{tg_id}</code></blockquote>\n\nঅ্যাক্টিভেশনের জন্য যোগাযোগ করুন:\n{developer}',
  },
];

export interface BotMessageTemplateRow {
  key: string;
  text_en: string;
  text_bn: string;
  updated_at: number;
}

export function getBotMessageTemplates(): Record<string, BotMessageTemplateRow> {
  const rows = db.prepare('SELECT key, text_en, text_bn, updated_at FROM bot_message_templates').all();
  const map: Record<string, BotMessageTemplateRow> = {};
  for (const r of rows) {
    const plain = toPlain<BotMessageTemplateRow>(r);
    map[plain.key] = plain;
  }
  return map;
}

export function getBotMessageTemplateCatalog(): BotMessageTemplateCatalogItem[] {
  const saved = getBotMessageTemplates();
  return BOT_MESSAGE_TEMPLATES.map((meta) => {
    const row = saved[meta.key];
    return {
      ...meta,
      text_en: row?.text_en ?? meta.defaultEn,
      text_bn: row?.text_bn ?? meta.defaultBn,
      isCustomized: Boolean(row && (row.text_en !== meta.defaultEn || row.text_bn !== meta.defaultBn)),
      updated_at: row?.updated_at ?? null,
    };
  });
}

export function setBotMessageTemplate(key: string, textEn: string, textBn: string): BotMessageTemplateCatalogItem {
  const meta = BOT_MESSAGE_TEMPLATES.find((m) => m.key === key);
  if (!meta) {
    throw new Error(`Unknown message template key: ${key}`);
  }
  const cleanEn = (textEn ?? '').trim() || meta.defaultEn;
  const cleanBn = (textBn ?? '').trim() || meta.defaultBn;
  if (cleanEn === meta.defaultEn && cleanBn === meta.defaultBn) {
    db.prepare('DELETE FROM bot_message_templates WHERE key = ?').run(key);
  } else {
    db.prepare(`
      INSERT INTO bot_message_templates (key, text_en, text_bn, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        text_en = excluded.text_en,
        text_bn = excluded.text_bn,
        updated_at = excluded.updated_at
    `).run(key, cleanEn, cleanBn, Date.now());
  }
  return getBotMessageTemplateCatalog().find((m) => m.key === key)!;
}

export function resetBotMessageTemplate(key: string): void {
  db.prepare('DELETE FROM bot_message_templates WHERE key = ?').run(key);
}

export function resetAllBotMessageTemplates(): void {
  db.prepare('DELETE FROM bot_message_templates').run();
}

export function getBotSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setBotSetting(key: string, value: string): void {
  db.prepare(`
    INSERT INTO bot_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(key, value, Date.now());
}

export function getSignalChannel(chatId: string): SignalChannelRow | null {
  const row = db.prepare('SELECT * FROM signal_channels WHERE chat_id = ?').get(chatId);
  return row ? toPlain<SignalChannelRow>(row) : null;
}

export function listSignalChannels(): SignalChannelRow[] {
  const rows = db.prepare('SELECT * FROM signal_channels ORDER BY created_at DESC').all();
  return rows.map((r) => toPlain<SignalChannelRow>(r));
}

export function listActiveSignalChannels(): SignalChannelRow[] {
  const rows = db
    .prepare('SELECT * FROM signal_channels WHERE is_admin = 1 AND enabled = 1 ORDER BY created_at ASC')
    .all();
  return rows.map((r) => toPlain<SignalChannelRow>(r));
}

export function upsertSignalChannel(input: {
  chat_id: string;
  username?: string | null;
  title: string;
  chat_type?: string;
  added_by_tg_id?: string | null;
  is_admin: number;
  enabled?: number;
  last_error?: string | null;
}): { channel: SignalChannelRow; newlyActivated: boolean } {
  const now = Date.now();
  const cleanId = String(input.chat_id).trim();
  const isAdmin = input.is_admin ? 1 : 0;
  const existing = getSignalChannel(cleanId);

  if (existing) {
    const becameAdmin = existing.is_admin === 0 && isAdmin === 1;
    const nextEnabled = isAdmin === 0
      ? 0
      : input.enabled !== undefined
        ? (input.enabled ? 1 : 0)
        : becameAdmin
          ? 1
          : existing.enabled;

    db.prepare(`
      UPDATE signal_channels
      SET username = COALESCE(?, username),
          title = ?,
          chat_type = COALESCE(?, chat_type),
          added_by_tg_id = COALESCE(?, added_by_tg_id),
          is_admin = ?,
          enabled = ?,
          last_error = ?,
          updated_at = ?
      WHERE chat_id = ?
    `).run(
      input.username ?? null,
      input.title || existing.title,
      input.chat_type ?? existing.chat_type,
      input.added_by_tg_id ?? null,
      isAdmin,
      nextEnabled,
      isAdmin === 1 ? null : (input.last_error ?? existing.last_error),
      now,
      cleanId,
    );

    const updated = getSignalChannel(cleanId)!;
    return {
      channel: updated,
      newlyActivated: (becameAdmin || existing.enabled === 0) && updated.is_admin === 1 && updated.enabled === 1,
    };
  }

  const initialEnabled = isAdmin === 1 ? (input.enabled !== undefined ? (input.enabled ? 1 : 0) : 1) : 0;
  db.prepare(`
    INSERT INTO signal_channels (
      chat_id, username, title, chat_type, added_by_tg_id, is_admin, enabled,
      tf_sec, market_filter, interval_min, allow_mtg, post_results,
      last_signal_at, last_symbol, signals_sent, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 60, 'ALL', 1, 1, 1, NULL, NULL, 0, ?, ?, ?)
  `).run(
    cleanId,
    input.username ?? null,
    input.title || cleanId,
    input.chat_type || 'channel',
    input.added_by_tg_id ?? null,
    isAdmin,
    initialEnabled,
    isAdmin === 1 ? null : (input.last_error ?? null),
    now,
    now,
  );

  const created = getSignalChannel(cleanId)!;
  return {
    channel: created,
    newlyActivated: created.is_admin === 1 && created.enabled === 1,
  };
}

export function updateSignalChannelSettings(
  chatId: string,
  patch: {
    enabled?: number;
    tf_sec?: number;
    market_filter?: 'ALL' | 'OTC' | 'REAL';
    interval_min?: number;
    allow_mtg?: number;
    post_results?: number;
    is_admin?: number;
    last_error?: string | null;
    session_started_at?: number | null;
  },
): SignalChannelRow | null {
  const existing = getSignalChannel(chatId);
  if (!existing) return null;

  const allowedTfs = new Set([30, 60, 120, 300, 900, 3600]);
  const nextIsAdmin = typeof patch.is_admin === 'number' ? (patch.is_admin ? 1 : 0) : existing.is_admin;
  let nextEnabled = typeof patch.enabled === 'number' ? (patch.enabled ? 1 : 0) : existing.enabled;
  if (nextIsAdmin === 0) {
    nextEnabled = 0;
  }

  const nextTf = typeof patch.tf_sec === 'number' && allowedTfs.has(patch.tf_sec) ? patch.tf_sec : existing.tf_sec;
  const nextFilter =
    patch.market_filter === 'OTC' || patch.market_filter === 'REAL' || patch.market_filter === 'ALL'
      ? patch.market_filter
      : existing.market_filter;
  const nextInterval =
    typeof patch.interval_min === 'number' && Number.isFinite(patch.interval_min)
      ? Math.max(0, Math.min(60, Math.round(patch.interval_min)))
      : existing.interval_min;
  const nextMtg = typeof patch.allow_mtg === 'number' ? (patch.allow_mtg ? 1 : 0) : existing.allow_mtg;
  const nextPostResults = typeof patch.post_results === 'number' ? (patch.post_results ? 1 : 0) : existing.post_results;
  const nextError = patch.last_error !== undefined ? patch.last_error : existing.last_error;
  const nextSessionStartedAt =
    patch.session_started_at !== undefined ? patch.session_started_at : (existing.session_started_at ?? null);

  db.prepare(`
    UPDATE signal_channels
    SET is_admin = ?, enabled = ?, tf_sec = ?, market_filter = ?, interval_min = ?,
        allow_mtg = ?, post_results = ?, last_error = ?, session_started_at = ?, updated_at = ?
    WHERE chat_id = ?
  `).run(
    nextIsAdmin,
    nextEnabled,
    nextTf,
    nextFilter,
    nextInterval,
    nextMtg,
    nextPostResults,
    nextError,
    nextSessionStartedAt,
    Date.now(),
    chatId,
  );

  return getSignalChannel(chatId);
}

export interface ChannelSessionStats {
  total: number;
  directWins: number;
  mtgWins: number;
  losses: number;
  draws: number;
  pending: number;
  winRatePct: number | null;
}

export function getChannelSessionStats(chatId: string, sinceMs = 0): ChannelSessionStats {
  const row = db
    .prepare(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN status = 'ACCURATE' THEN 1 ELSE 0 END), 0) AS direct_wins,
        COALESCE(SUM(CASE WHEN status = 'MTG_1_ACCURATE' THEN 1 ELSE 0 END), 0) AS mtg_wins,
        COALESCE(SUM(CASE WHEN status = 'UNSUCCESSFUL' THEN 1 ELSE 0 END), 0) AS losses,
        COALESCE(SUM(CASE WHEN status = 'DRAW' THEN 1 ELSE 0 END), 0) AS draws,
        COALESCE(SUM(CASE WHEN status = 'PENDING_VERIFICATION' THEN 1 ELSE 0 END), 0) AS pending
      FROM signals
      WHERE channel_id = ? AND created_at >= ?
    `)
    .get(chatId, sinceMs) as {
    total: number;
    direct_wins: number;
    mtg_wins: number;
    losses: number;
    draws: number;
    pending: number;
  };

  const directWins = Number(row?.direct_wins ?? 0);
  const mtgWins = Number(row?.mtg_wins ?? 0);
  const losses = Number(row?.losses ?? 0);
  const draws = Number(row?.draws ?? 0);
  const pending = Number(row?.pending ?? 0);
  const total = Number(row?.total ?? 0);
  const decided = directWins + mtgWins + losses;
  const winRatePct = decided > 0 ? Math.round(((directWins + mtgWins) / decided) * 1000) / 10 : null;

  return {
    total,
    directWins,
    mtgWins,
    losses,
    draws,
    pending,
    winRatePct,
  };
}

export function hasPendingChannelSignal(channelId: string, maxAgeSec = 300): boolean {
  const minCreatedAt = Date.now() - Math.max(60, maxAgeSec) * 1000;
  const row = db
    .prepare(`
      SELECT id FROM signals
      WHERE channel_id = ?
        AND status = 'PENDING_VERIFICATION'
        AND created_at >= ?
      LIMIT 1
    `)
    .get(channelId, minCreatedAt);
  return Boolean(row);
}

export function markChannelSignalDispatched(chatId: string, symbol: string): void {
  const now = Date.now();
  db.prepare(`
    UPDATE signal_channels
    SET last_signal_at = ?, last_symbol = ?, signals_sent = signals_sent + 1, last_error = NULL, updated_at = ?
    WHERE chat_id = ?
  `).run(now, symbol, now, chatId);
}

export function markChannelError(chatId: string, errMsg: string | null): void {
  db.prepare('UPDATE signal_channels SET last_error = ?, updated_at = ? WHERE chat_id = ?').run(errMsg, Date.now(), chatId);
}

export function deleteSignalChannel(chatId: string): boolean {
  const res = db.prepare('DELETE FROM signal_channels WHERE chat_id = ?').run(chatId);
  return Number(res.changes ?? 0) > 0;
}

export interface PlatformSummary {
  totalUsers: number;
  activeProUsers: number;
  suspendedUsers: number;
  pendingPayments: number;
  totalSignals: number;
  totalWins: number;
  totalLosses: number;
  totalPendingSignals: number;
}

export function getPlatformSummary(): PlatformSummary {
  const now = Date.now();
  const userAgg = db
    .prepare(`
      SELECT
        COUNT(*) AS total_users,
        COALESCE(SUM(CASE WHEN membership_status = 'ACTIVE' AND membership_expires_at > ? THEN 1 ELSE 0 END), 0) AS active_pro,
        COALESCE(SUM(CASE WHEN membership_status = 'SUSPENDED' THEN 1 ELSE 0 END), 0) AS suspended
      FROM users
      WHERE telegram_id != 'CHANNEL_AUTO'
    `)
    .get(now) as { total_users: number; active_pro: number; suspended: number };

  const payAgg = db
    .prepare(`
      SELECT COALESCE(COUNT(*), 0) AS pending_payments
      FROM payment_records
      WHERE status = 'PENDING_VERIFICATION'
    `)
    .get() as { pending_payments: number };

  const sigAgg = db
    .prepare(`
      SELECT
        COUNT(*) AS total_signals,
        COALESCE(SUM(CASE WHEN status IN ('ACCURATE', 'MTG_1_ACCURATE') THEN 1 ELSE 0 END), 0) AS total_wins,
        COALESCE(SUM(CASE WHEN status = 'UNSUCCESSFUL' THEN 1 ELSE 0 END), 0) AS total_losses,
        COALESCE(SUM(CASE WHEN status = 'PENDING_VERIFICATION' THEN 1 ELSE 0 END), 0) AS total_pending
      FROM signals
    `)
    .get() as { total_signals: number; total_wins: number; total_losses: number; total_pending: number };

  return {
    totalUsers: Number(userAgg?.total_users ?? 0),
    activeProUsers: Number(userAgg?.active_pro ?? 0),
    suspendedUsers: Number(userAgg?.suspended ?? 0),
    pendingPayments: Number(payAgg?.pending_payments ?? 0),
    totalSignals: Number(sigAgg?.total_signals ?? 0),
    totalWins: Number(sigAgg?.total_wins ?? 0),
    totalLosses: Number(sigAgg?.total_losses ?? 0),
    totalPendingSignals: Number(sigAgg?.total_pending ?? 0),
  };
}

