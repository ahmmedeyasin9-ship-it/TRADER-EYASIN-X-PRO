export const BD_TIMEZONE = 'Asia/Dhaka';
export const BD_UTC_OFFSET_MS = 6 * 60 * 60 * 1000;

let serverClockOffsetMs = 0;
let hasServerSync = false;

/**
 * Sync local browser clock against authoritative server epoch seconds.
 * Smoothly ignores sub-1.5s jitter after the first sync so polling never makes timers jump.
 */
export function syncServerTime(serverTimeSec?: number | null): void {
  if (typeof serverTimeSec !== 'number' || !Number.isFinite(serverTimeSec) || serverTimeSec < 1_000_000_000) {
    return;
  }
  const targetOffsetMs = serverTimeSec * 1000 - Date.now();
  if (!hasServerSync || Math.abs(targetOffsetMs - serverClockOffsetMs) > 1500) {
    serverClockOffsetMs = targetOffsetMs;
    hasServerSync = true;
  } else {
    // Gentle EMA smoothing to absorb network round-trip variation
    serverClockOffsetMs = serverClockOffsetMs * 0.8 + targetOffsetMs * 0.2;
  }
}

export function getSyncedNowMs(): number {
  return Date.now() + serverClockOffsetMs;
}

export function getSyncedNowSec(): number {
  return Math.floor(getSyncedNowMs() / 1000);
}

/** Formats epoch seconds as 24-hour HH:MM in Bangladesh Time (UTC+6). */
export function formatBdHHMM(epochSec: number): string {
  const d = new Date(epochSec * 1000 + BD_UTC_OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** Formats epoch seconds as 24-hour HH:MM:SS in Bangladesh Time (UTC+6). */
export function formatBdHHMMSS(epochSec: number): string {
  const d = new Date(epochSec * 1000 + BD_UTC_OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(
    d.getUTCSeconds(),
  ).padStart(2, '0')}`;
}

/** Formats epoch milliseconds as 12-hour time with seconds in Bangladesh Time (UTC+6). */
export function formatBdTime12(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleTimeString('en-GB', {
      timeZone: BD_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    return formatBdHHMMSS(Math.floor(epochMs / 1000));
  }
}

/** Formats epoch milliseconds as short date in Bangladesh Time (UTC+6). */
export function formatBdDate(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleDateString('en-GB', {
      timeZone: BD_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    const d = new Date(epochMs + BD_UTC_OFFSET_MS);
    return d.toISOString().slice(0, 10);
  }
}

/** Formats epoch milliseconds as date + time in Bangladesh Time (UTC+6). */
export function formatBdDateTime(epochMs: number): string {
  try {
    return `${new Date(epochMs).toLocaleString('en-GB', {
      timeZone: BD_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })} BD`;
  } catch {
    const d = new Date(epochMs + BD_UTC_OFFSET_MS);
    return `${d.toISOString().slice(0, 16).replace('T', ' ')} BD`;
  }
}

export function formatCountdownMMSS(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatCountdownShort(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
