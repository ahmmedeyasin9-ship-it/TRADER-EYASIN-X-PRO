export type NewsImpact = 'High' | 'Medium' | 'Low';
export type NewsOutlook = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface EconomicNewsItem {
  id: string;
  title: string;
  currency: string;
  countryCode: string;
  flag: string;
  impact: NewsImpact;
  timestampMs: number;
  timeLabel: string;
  dateKey: string;
  dateHeading: string;
  previous: string;
  forecast: string;
  actual: string;
  outlook: NewsOutlook;
  outlookNote: string;
}

export interface EconomicCalendarPayload {
  updatedAt: number;
  source: string;
  nextHighImpact: EconomicNewsItem | null;
  events: EconomicNewsItem[];
  unavailableReason?: string;
}

interface RawFfEvent {
  title?: string;
  country?: string;
  date?: string;
  impact?: string;
  forecast?: string;
  previous?: string;
  actual?: string;
}

const CURRENCY_META: Record<string, { countryCode: string; flag: string }> = {
  USD: { countryCode: 'USA', flag: '🇺🇸' },
  EUR: { countryCode: 'EUR', flag: '🇪🇺' },
  GBP: { countryCode: 'GBP', flag: '🇬🇧' },
  JPY: { countryCode: 'JPY', flag: '🇯🇵' },
  CHF: { countryCode: 'CHF', flag: '🇨🇭' },
  CAD: { countryCode: 'CAD', flag: '🇨🇦' },
  AUD: { countryCode: 'AUD', flag: '🇦🇺' },
  NZD: { countryCode: 'NZD', flag: '🇳🇿' },
  CNY: { countryCode: 'CNY', flag: '🇨🇳' },
};

const CACHE_TTL_MS = 8 * 60 * 1000;
let cachedCalendar: EconomicCalendarPayload | null = null;

function parseNumericValue(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.\-+]/g, '');
  if (!cleaned) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

function evaluateOutlook(
  title: string,
  actualRaw: string,
  forecastRaw: string,
  previousRaw: string,
): { outlook: NewsOutlook; note: string } {
  const actual = parseNumericValue(actualRaw);
  const target = parseNumericValue(forecastRaw) ?? parseNumericValue(previousRaw);

  if (actual === null || target === null) {
    return {
      outlook: 'NEUTRAL',
      note: 'Not enough data to call a direction. Watch the chart after the release.',
    };
  }

  const lowerTitle = title.toLowerCase();
  const isInverse =
    lowerTitle.includes('unemployment') ||
    lowerTitle.includes('jobless claims') ||
    lowerTitle.includes('trade deficit');

  const diff = actual - target;
  if (Math.abs(diff) < 1e-6) {
    return {
      outlook: 'NEUTRAL',
      note: 'Actual print matched consensus forecast; expect range-bound or mixed initial reaction.',
    };
  }

  const bullishForCurrency = isInverse ? diff < 0 : diff > 0;
  if (bullishForCurrency) {
    return {
      outlook: 'BULLISH',
      note: `Actual (${actualRaw}) beat expectation (${forecastRaw || previousRaw}), supportive for currency strength.`,
    };
  }

  return {
    outlook: 'BEARISH',
    note: `Actual (${actualRaw}) came in softer than (${forecastRaw || previousRaw}), weighing on the currency.`,
  };
}

function formatBdDateParts(timestampMs: number): {
  timeLabel: string;
  dateKey: string;
  dateHeading: string;
} {
  // BD time is UTC+6
  const bdMs = timestampMs + 6 * 60 * 60 * 1000;
  const bd = new Date(bdMs);
  const hh = String(bd.getUTCHours()).padStart(2, '0');
  const mm = String(bd.getUTCMinutes()).padStart(2, '0');

  const nowBd = new Date(Date.now() + 6 * 60 * 60 * 1000);
  const key = `${bd.getUTCFullYear()}-${String(bd.getUTCMonth() + 1).padStart(2, '0')}-${String(bd.getUTCDate()).padStart(2, '0')}`;
  const todayKey = `${nowBd.getUTCFullYear()}-${String(nowBd.getUTCMonth() + 1).padStart(2, '0')}-${String(nowBd.getUTCDate()).padStart(2, '0')}`;
  const tomorrowDate = new Date(nowBd.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowKey = `${tomorrowDate.getUTCFullYear()}-${String(tomorrowDate.getUTCMonth() + 1).padStart(2, '0')}-${String(tomorrowDate.getUTCDate()).padStart(2, '0')}`;

  const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const fullDate = `${weekdays[bd.getUTCDay()]}, ${bd.getUTCDate()} ${months[bd.getUTCMonth()]}`;

  let prefix = fullDate;
  if (key === todayKey) prefix = `TODAY — ${fullDate}`;
  else if (key === tomorrowKey) prefix = `TOMORROW — ${fullDate}`;

  return {
    timeLabel: `${hh}:${mm} BD`,
    dateKey: key,
    dateHeading: prefix,
  };
}

function normalizeImpact(raw: string | undefined): NewsImpact {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'high') return 'High';
  if (s === 'medium') return 'Medium';
  return 'Low';
}

export async function getEconomicCalendar(forceRefresh = false): Promise<EconomicCalendarPayload> {
  const now = Date.now();
  if (!forceRefresh && cachedCalendar && now - cachedCalendar.updatedAt < CACHE_TTL_MS && cachedCalendar.events.length > 0) {
    const nextHigh =
      cachedCalendar.events.find((e) => e.impact === 'High' && e.timestampMs > now) ?? null;
    return {
      ...cachedCalendar,
      nextHighImpact: nextHigh,
    };
  }

  const urls = [
    'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
    'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
  ];

  const allEvents: EconomicNewsItem[] = [];
  let fetchError: string | undefined;

  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      try {
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as RawFfEvent[];
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      for (let i = 0; i < r.value.length; i++) {
        const raw = r.value[i];
        if (!raw || typeof raw.title !== 'string' || typeof raw.date !== 'string') continue;
        const ts = Date.parse(raw.date);
        if (!Number.isFinite(ts)) continue;
        const cur = (raw.country || 'USD').trim().toUpperCase();
        if (raw.impact?.toLowerCase() === 'holiday' || raw.impact?.toLowerCase() === 'non-economic') {
          continue;
        }
        const meta = CURRENCY_META[cur] ?? { countryCode: cur, flag: '🌐' };
        const impact = normalizeImpact(raw.impact);
        const previous = (raw.previous || '').trim() || '—';
        const forecast = (raw.forecast || '').trim() || '—';
        const actual = (raw.actual || '').trim() || '—';
        const { timeLabel, dateKey, dateHeading } = formatBdDateParts(ts);
        const { outlook, note } = evaluateOutlook(raw.title, actual === '—' ? '' : actual, forecast === '—' ? '' : forecast, previous === '—' ? '' : previous);

        allEvents.push({
          id: `${cur}-${ts}-${i}`,
          title: raw.title.trim(),
          currency: cur,
          countryCode: meta.countryCode,
          flag: meta.flag,
          impact,
          timestampMs: ts,
          timeLabel,
          dateKey,
          dateHeading,
          previous,
          forecast,
          actual,
          outlook,
          outlookNote: note,
        });
      }
    } else if (r.status === 'rejected') {
      fetchError = r.reason instanceof Error ? r.reason.message : 'Calendar feed unavailable';
    }
  }

  // Sort chronologically and deduplicate
  const seen = new Set<string>();
  const deduped = allEvents
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .filter((ev) => {
      const k = `${ev.currency}|${ev.timestampMs}|${ev.title}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

  // Show recent 12h + upcoming 7 days
  const windowStart = now - 12 * 60 * 60 * 1000;
  const relevant = deduped.filter((ev) => ev.timestampMs >= windowStart);
  const events = relevant.length > 0 ? relevant : deduped.slice(-40);

  if (events.length === 0 && cachedCalendar && cachedCalendar.events.length > 0) {
    return {
      ...cachedCalendar,
      nextHighImpact: cachedCalendar.events.find((e) => e.impact === 'High' && e.timestampMs > now) ?? null,
    };
  }

  const nextHighImpact = events.find((e) => e.impact === 'High' && e.timestampMs > now) ?? null;

  const payload: EconomicCalendarPayload = {
    updatedAt: now,
    source: 'ForexFactory Economic Calendar',
    nextHighImpact,
    events,
    ...(events.length === 0 ? { unavailableReason: fetchError || 'Unable to reach economic calendar feed.' } : {}),
  };

  if (events.length > 0) {
    cachedCalendar = payload;
  }

  return payload;
}

export interface FundamentalAssessment {
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  highImpactWindow: boolean;
  bullPoints: number;
  bearPoints: number;
  summary: string;
}

const KNOWN_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'CNY'] as const;

function extractBaseQuoteCurrencies(symbol: string): { base: string | null; quote: string | null } {
  const clean = symbol.toUpperCase().replace(/_?OTC$/i, '').replace(/[^A-Z]/g, '');
  if (clean.includes('XAU') || clean.includes('GOLD')) return { base: 'XAU', quote: 'USD' };
  if (clean.includes('XAG') || clean.includes('SILVER')) return { base: 'XAG', quote: 'USD' };
  if (clean.includes('BTC') || clean.includes('ETH')) return { base: clean.slice(0, 3), quote: 'USD' };

  for (const b of KNOWN_CURRENCIES) {
    if (clean.startsWith(b)) {
      const rest = clean.slice(b.length);
      for (const q of KNOWN_CURRENCIES) {
        if (rest.startsWith(q)) {
          return { base: b, quote: q };
        }
      }
      return { base: b, quote: null };
    }
  }
  return { base: null, quote: null };
}

export function warmEconomicCalendarCache(): void {
  const now = Date.now();
  if (cachedCalendar && now - cachedCalendar.updatedAt < CACHE_TTL_MS) return;
  void getEconomicCalendar(false).catch(() => {
    // non-fatal background cache warm
  });
}

export function getFundamentalAssessment(symbol: string, marketType: 'OTC' | 'REAL'): FundamentalAssessment {
  if (!cachedCalendar || cachedCalendar.events.length === 0) {
    return {
      bias: 'NEUTRAL',
      highImpactWindow: false,
      bullPoints: 3,
      bearPoints: 3,
      summary: marketType === 'OTC' ? 'OTC synthetic feed · Calendar neutral' : 'Economic calendar syncing',
    };
  }

  const now = Date.now();
  const { base, quote } = extractBaseQuoteCurrencies(symbol);
  if (!base && !quote) {
    return {
      bias: 'NEUTRAL',
      highImpactWindow: false,
      bullPoints: 3,
      bearPoints: 3,
      summary: marketType === 'OTC' ? 'Synthetic OTC index · Neutral macro' : 'No mapped macro currency events',
    };
  }

  const relevantCurrencies = new Set([base, quote].filter((c): c is string => Boolean(c)));

  // High-impact news window: 30m before to 20m after release
  const activeHighImpact = cachedCalendar.events.find(
    (ev) =>
      ev.impact === 'High' &&
      relevantCurrencies.has(ev.currency) &&
      ev.timestampMs >= now - 20 * 60 * 1000 &&
      ev.timestampMs <= now + 30 * 60 * 1000,
  );

  if (activeHighImpact) {
    const mins = Math.round((activeHighImpact.timestampMs - now) / 60000);
    const whenText = mins > 0 ? `in ${mins}m` : `${Math.abs(mins)}m ago`;
    return {
      bias: 'NEUTRAL',
      highImpactWindow: marketType === 'REAL',
      bullPoints: 0,
      bearPoints: 0,
      summary: `High-Impact ${activeHighImpact.currency} (${activeHighImpact.title}) ${whenText}`,
    };
  }

  // Evaluate recent 8h macro releases for directional fundamental tilt
  let netPairScore = 0;
  let lastHeadline: string | null = null;
  for (const ev of cachedCalendar.events) {
    if (!relevantCurrencies.has(ev.currency)) continue;
    if (ev.timestampMs > now || now - ev.timestampMs > 8 * 60 * 60 * 1000) continue;
    if (ev.outlook === 'NEUTRAL') continue;
    const weight = ev.impact === 'High' ? 3 : ev.impact === 'Medium' ? 2 : 1;
    const dir = ev.outlook === 'BULLISH' ? 1 : -1;
    if (ev.currency === base) netPairScore += dir * weight;
    if (ev.currency === quote) netPairScore -= dir * weight;
    lastHeadline = `${ev.currency} ${ev.title} (${ev.outlook})`;
  }

  if (netPairScore >= 2) {
    return {
      bias: 'BULLISH',
      highImpactWindow: false,
      bullPoints: marketType === 'REAL' ? 6 : 4,
      bearPoints: 1,
      summary: lastHeadline ? `Macro Bullish: ${lastHeadline}` : 'Fundamental bias supportive for CALL',
    };
  }
  if (netPairScore <= -2) {
    return {
      bias: 'BEARISH',
      highImpactWindow: false,
      bullPoints: 1,
      bearPoints: marketType === 'REAL' ? 6 : 4,
      summary: lastHeadline ? `Macro Bearish: ${lastHeadline}` : 'Fundamental bias supportive for PUT',
    };
  }

  return {
    bias: 'NEUTRAL',
    highImpactWindow: false,
    bullPoints: 3,
    bearPoints: 3,
    summary: marketType === 'OTC' ? 'OTC synthetic session · Clean macro window' : 'No active macro conflict window',
  };
}

