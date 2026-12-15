import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db, FREE_DAILY_LIMITS, getUserByTelegramId, getUserDailyQuota } from './db.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : EPHEMERAL_SECRET;
}

export interface SessionPayload {
  sub: string;
  role: 'user' | 'admin';
  exp: number;
}

export function signSessionToken(sub: string, role: 'user' | 'admin', ttlMs = 7 * 24 * 60 * 60 * 1000): string {
  const payload: SessionPayload = {
    sub,
    role,
    exp: Date.now() + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.sub || !payload.role || typeof payload.exp !== 'number') return null;
    if (payload.exp <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

export function requireUserAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'Authentication required', code: 'UNAUTHORIZED' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || payload.role !== 'user') {
    res.status(401).json({ ok: false, error: 'Invalid or expired session', code: 'UNAUTHORIZED' });
    return;
  }
  const user = getUserByTelegramId(payload.sub);
  if (!user) {
    res.status(401).json({ ok: false, error: 'User profile not found', code: 'UNAUTHORIZED' });
    return;
  }
  (req as Request & { authUserId?: string }).authUserId = user.telegram_id;
  next();
}

export function requireActiveMembership(req: Request, res: Response, next: NextFunction): void {
  const userId = (req as Request & { authUserId?: string }).authUserId;
  if (!userId) {
    res.status(401).json({ ok: false, error: 'Authentication required', code: 'UNAUTHORIZED' });
    return;
  }
  const user = getUserByTelegramId(userId);
  if (!user) {
    res.status(401).json({ ok: false, error: 'User not found', code: 'UNAUTHORIZED' });
    return;
  }
  if (user.membership_status === 'SUSPENDED') {
    res.status(403).json({
      ok: false,
      error: user.suspended_reason || 'Your membership has been suspended by an administrator.',
      code: 'MEMBERSHIP_SUSPENDED',
    });
    return;
  }
  if (user.membership_status === 'EXPIRED') {
    res.status(403).json({
      ok: false,
      error: 'Your membership has expired. Renew Weekly ($7) or Monthly ($15) to unlock unlimited scanning.',
      code: 'MEMBERSHIP_EXPIRED',
    });
    return;
  }
  if (
    user.membership_status !== 'ACTIVE' ||
    user.membership_expires_at === null ||
    user.membership_expires_at <= Date.now()
  ) {
    res.status(403).json({
      ok: false,
      error: 'An active Weekly ($7) or Monthly ($15) membership is required to access multi-market signals.',
      code: 'MEMBERSHIP_REQUIRED',
    });
    return;
  }
  next();
}

export function requireSignalAccess(kind: 'LIVE' | 'FUTURE') {
  return (req: Request, res: Response, next: NextFunction): void => {
    const userId = (req as Request & { authUserId?: string }).authUserId;
    if (!userId) {
      res.status(401).json({ ok: false, error: 'Authentication required', code: 'UNAUTHORIZED' });
      return;
    }
    const user = getUserByTelegramId(userId);
    if (!user) {
      res.status(401).json({ ok: false, error: 'User not found', code: 'UNAUTHORIZED' });
      return;
    }
    if (user.membership_status === 'SUSPENDED') {
      res.status(403).json({
        ok: false,
        error: user.suspended_reason || 'Your membership has been suspended by an administrator.',
        code: 'MEMBERSHIP_SUSPENDED',
      });
      return;
    }

    const quota = getUserDailyQuota(user);
    if (quota.isPaid) {
      next();
      return;
    }

    if (kind === 'LIVE' && (quota.liveRemaining ?? 0) <= 0) {
      res.status(403).json({
        ok: false,
        error: `Free plan daily Live Signal limit (${FREE_DAILY_LIMITS.LIVE}/day) reached. Upgrade to Weekly ($7) or Monthly ($15) for unlimited signals.`,
        code: 'FREE_LIMIT_REACHED',
        quota,
      });
      return;
    }

    if (kind === 'FUTURE' && (quota.futureRemaining ?? 0) <= 0) {
      res.status(403).json({
        ok: false,
        error: `Free plan daily Future Signal limit (${FREE_DAILY_LIMITS.FUTURE}/day) reached. Upgrade to Weekly ($7) or Monthly ($15) for unlimited signals.`,
        code: 'FREE_LIMIT_REACHED',
        quota,
      });
      return;
    }

    next();
  };
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'Admin authentication required', code: 'ADMIN_UNAUTHORIZED' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || payload.role !== 'admin') {
    res.status(403).json({ ok: false, error: 'Admin privileges required', code: 'ADMIN_FORBIDDEN' });
    return;
  }
  next();
}

export interface TelegramInitUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  photo_url?: string;
}

export function verifyTelegramInitData(initData: string): { valid: boolean; user: TelegramInitUser | null; verifiedCrypto: boolean } {
  const params = new URLSearchParams(initData);
  const userRaw = params.get('user');
  if (!userRaw) {
    return { valid: false, user: null, verifiedCrypto: false };
  }

  let parsedUser: TelegramInitUser;
  try {
    parsedUser = JSON.parse(userRaw) as TelegramInitUser;
    if (!parsedUser || typeof parsedUser.id !== 'number') {
      return { valid: false, user: null, verifiedCrypto: false };
    }
  } catch {
    return { valid: false, user: null, verifiedCrypto: false };
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const receivedHash = params.get('hash');
  if (!botToken) {
    // TELEGRAM_BOT_TOKEN not configured: allow parsed Mini App payload for local/preview usability
    return { valid: true, user: parsedUser, verifiedCrypto: false };
  }

  if (!receivedHash) {
    return { valid: false, user: null, verifiedCrypto: false };
  }

  const entries: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') entries.push(`${key}=${value}`);
  });
  entries.sort();
  const dataCheckString = entries.join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const a = Buffer.from(receivedHash, 'hex');
  const b = Buffer.from(computedHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, user: null, verifiedCrypto: false };
  }

  return { valid: true, user: parsedUser, verifiedCrypto: true };
}

export function getAdminClaimStatus(): { envConfigured: boolean; claimed: boolean } {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length > 0) {
    return { envConfigured: true, claimed: true };
  }
  const row = db.prepare('SELECT id FROM admin_credentials WHERE id = 1').get();
  return { envConfigured: false, claimed: Boolean(row) };
}

export function claimAdminPasscode(passcode: string): boolean {
  const status = getAdminClaimStatus();
  if (status.envConfigured || status.claimed) {
    return false;
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(passcode, salt, 64).toString('hex');
  db.prepare('INSERT INTO admin_credentials (id, passcode_hash, salt, claimed_at) VALUES (1, ?, ?, ?)').run(
    hash,
    salt,
    Date.now(),
  );
  return true;
}

export function verifyAdminPasscode(passcode: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length > 0) {
    const a = crypto.createHash('sha256').update(passcode).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const row = db.prepare('SELECT passcode_hash, salt FROM admin_credentials WHERE id = 1').get() as
    | { passcode_hash: string; salt: string }
    | undefined;
  if (!row) return false;
  const derived = crypto.scryptSync(passcode, row.salt, 64);
  const stored = Buffer.from(row.passcode_hash, 'hex');
  return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
}
