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

interface RawTvEvent {
  id?: string;
  title?: string;
  country?: string;
  currency?: string;
  date?: string;
  importance?: number;
  actual?: number | string | null;
  forecast?: number | string | null;
  previous?: number | string | null;
  unit?: string | null;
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

interface RawNasdaqRow {
  gmt?: string;
  country?: string;
  eventName?: string;
  actual?: string;
  consensus?: string;
  previous?: string;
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

const COUNTRY_NAME_TO_CURRENCY: Record<string, string> = {
  'united states': 'USD',
  us: 'USD',
  usa: 'USD',
  'euro area': 'EUR',
  'euro zone': 'EUR',
  eurozone: 'EUR',
  germany: 'EUR',
  france: 'EUR',
  italy: 'EUR',
  spain: 'EUR',
  eu: 'EUR',
  'united kingdom': 'GBP',
  uk: 'GBP',
  gb: 'GBP',
  japan: 'JPY',
  jp: 'JPY',
  canada: 'CAD',
  ca: 'CAD',
  australia: 'AUD',
  au: 'AUD',
  'new zealand': 'NZD',
  nz: 'NZD',
  switzerland: 'CHF',
  ch: 'CHF',
  china: 'CNY',
  cn: 'CNY',
};

const CACHE_TTL_MS = 8 * 60 * 1000;
let cachedCalendar: EconomicCalendarPayload | null = null;

function parseNumericValue(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed || trimmed === '—' || trimmed === '-') return null;
  let multiplier = 1;
  if (trimmed.endsWith('T')) multiplier = 1e12;
  else if (trimmed.endsWith('B')) multiplier = 1e9;
  else if (trimmed.endsWith('M')) multiplier = 1e6;
  else if (trimmed.endsWith('K')) multiplier = 1e3;

  const cleaned = trimmed.replace(/[^0-9.\-+]/g, '');
  if (!cleaned) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val * multiplier : null;
}

function formatStatValue(val: number | string | null | undefined, unit?: string | null): string {
  if (val === null || val === undefined || val === '') return '—';
  const s = String(val).trim();
  if (!s) return '—';
  const u = (unit || '').trim();
  if (u === '%' && !s.endsWith('%')) return `${s}%`;
  return s;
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
      note: 'Waiting for actual data release. Watch volatility & chart structure.',
    };
  }

  const lowerTitle = title.toLowerCase();
  const isInverse =
    lowerTitle.includes('unemployment') ||
    lowerTitle.includes('jobless') ||
    lowerTitle.includes('claimant') ||
    lowerTitle.includes('layoff') ||
    lowerTitle.includes('job cuts') ||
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

function stripCdata(s: string): string {
  return s.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1').trim();
}

function parseFfXmlTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? stripCdata(m[1]) : '';
}

function parseFfXmlTimestampMs(dateStr: string, timeStr: string): number | null {
  // dateStr like "12-16-2026", timeStr like "7:00am" or "1:30pm"
  const dm = dateStr.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!dm) return null;
  const month = Number(dm[1]);
  const day = Number(dm[2]);
  const year = Number(dm[3]);
  let hour = 0;
  let minute = 0;
  const tm = timeStr.toLowerCase().match(/^(\d{1,2}):(\d{2})(am|pm)$/);
  if (tm) {
    hour = Number(tm[1]) % 12;
    if (tm[3] === 'pm') hour += 12;
    minute = Number(tm[2]);
  }
  return Date.UTC(year, month - 1, day, hour, minute, 0);
}

async function fetchTradingViewCalendar(now: number): Promise<EconomicNewsItem[]> {
  const fromIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const toIso = new Date(now + 6 * 24 * 60 * 60 * 1000).toISOString();
  const url = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US,EU,GB,JP,AU,CA,CH,NZ,CN`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        Origin: 'https://www.tradingview.com',
        Referer: 'https://www.tradingview.com/',
        'User-Agent': 'Mozilla/5.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`TradingView calendar HTTP ${res.status}`);
    const data = (await res.json()) as { status?: string; result?: RawTvEvent[] };
    const rows = Array.isArray(data?.result) ? data.result : [];
    const out: EconomicNewsItem[] = [];

    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i];
      if (!raw?.title || !raw?.date) continue;
      const ts = Date.parse(raw.date);
      if (!Number.isFinite(ts)) continue;
      const cur = (
        raw.currency ||
        COUNTRY_NAME_TO_CURRENCY[(raw.country || '').trim().toLowerCase()] ||
        'USD'
      )
        .trim()
        .toUpperCase();
      if (!CURRENCY_META[cur]) continue;

      const meta = CURRENCY_META[cur];
      const impact: NewsImpact =
        raw.importance === 1 ? 'High' : raw.importance === 0 ? 'Medium' : 'Low';
      const previous = formatStatValue(raw.previous, raw.unit);
      const forecast = formatStatValue(raw.forecast, raw.unit);
      const actual = formatStatValue(raw.actual, raw.unit);
      const { timeLabel, dateKey, dateHeading } = formatBdDateParts(ts);
      const { outlook, note } = evaluateOutlook(
        raw.title,
        actual === '—' ? '' : actual,
        forecast === '—' ? '' : forecast,
        previous === '—' ? '' : previous,
      );

      out.push({
        id: `TV-${cur}-${ts}-${i}`,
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
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNasdaqCalendar(): Promise<EconomicNewsItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://api.nasdaq.com/api/calendar/economicevents', {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Nasdaq calendar HTTP ${res.status}`);
    const payload = (await res.json()) as {
      data?: { asOf?: string; rows?: RawNasdaqRow[] };
    };
    const rows = Array.isArray(payload?.data?.rows) ? payload.data.rows : [];
    const baseDateMs = payload?.data?.asOf ? Date.parse(payload.data.asOf) : Date.now();
    const baseDate = new Date(Number.isFinite(baseDateMs) ? baseDateMs : Date.now());
    const y = baseDate.getUTCFullYear();
    const m = baseDate.getUTCMonth();
    const d = baseDate.getUTCDate();

    const out: EconomicNewsItem[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r?.eventName || !r?.country) continue;
      const cur = COUNTRY_NAME_TO_CURRENCY[r.country.trim().toLowerCase()];
      if (!cur || !CURRENCY_META[cur]) continue;

      const tm = (r.gmt || '').match(/^(\d{1,2}):(\d{2})$/);
      const hh = tm ? Number(tm[1]) : 12;
      const mm = tm ? Number(tm[2]) : 0;
      const ts = Date.UTC(y, m, d, hh, mm, 0);

      const meta = CURRENCY_META[cur];
      const previous = (r.previous || '').trim() || '—';
      const forecast = (r.consensus || '').trim() || '—';
      const actual = (r.actual || '').trim() || '—';
      const lowerName = r.eventName.toLowerCase();
      const impact: NewsImpact =
        lowerName.includes('cpi') ||
        lowerName.includes('inflation') ||
        lowerName.includes('rate decision') ||
        lowerName.includes('fomc') ||
        lowerName.includes('payroll') ||
        lowerName.includes('gdp') ||
        lowerName.includes('pmi')
          ? 'High'
          : 'Medium';
      const { timeLabel, dateKey, dateHeading } = formatBdDateParts(ts);
      const { outlook, note } = evaluateOutlook(
        r.eventName,
        actual === '—' ? '' : actual,
        forecast === '—' ? '' : forecast,
        previous === '—' ? '' : previous,
      );

      out.push({
        id: `NQ-${cur}-${ts}-${i}`,
        title: r.eventName.trim(),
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
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchForexFactoryXmlCalendar(): Promise<EconomicNewsItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.xml', {
      headers: { Accept: 'application/xml, text/xml', 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`FF XML HTTP ${res.status}`);
    const xml = await res.text();
    if (!xml.includes('<event>')) throw new Error('Invalid FF XML feed');

    const blocks = xml.split('<event>').slice(1);
    const out: EconomicNewsItem[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const title = parseFfXmlTag(block, 'title');
      const cur = parseFfXmlTag(block, 'country').toUpperCase();
      const dateStr = parseFfXmlTag(block, 'date');
      const timeStr = parseFfXmlTag(block, 'time');
      const impactRaw = parseFfXmlTag(block, 'impact');
      if (!title || !cur || !dateStr) continue;
      if (impactRaw.toLowerCase() === 'holiday' || impactRaw.toLowerCase() === 'non-economic') continue;

      const ts = parseFfXmlTimestampMs(dateStr, timeStr);
      if (ts === null) continue;
      const meta = CURRENCY_META[cur] ?? { countryCode: cur, flag: '🌐' };
      const impact = normalizeImpact(impactRaw);
      const previous = parseFfXmlTag(block, 'previous') || '—';
      const forecast = parseFfXmlTag(block, 'forecast') || '—';
      const actual = parseFfXmlTag(block, 'actual') || '—';
      const { timeLabel, dateKey, dateHeading } = formatBdDateParts(ts);
      const { outlook, note } = evaluateOutlook(
        title,
        actual === '—' ? '' : actual,
        forecast === '—' ? '' : forecast,
        previous === '—' ? '' : previous,
      );

      out.push({
        id: `FF-${cur}-${ts}-${i}`,
        title,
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
    return out;
  } finally {
    clearTimeout(timer);
  }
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

  const settled = await Promise.allSettled([
    fetchTradingViewCalendar(now),
    fetchNasdaqCalendar(),
    fetchForexFactoryXmlCalendar(),
  ]);

  const allEvents: EconomicNewsItem[] = [];
  const activeSources: string[] = [];
  let fetchError: string | undefined;

  const sourceLabels = ['TradingView Calendar', 'Nasdaq Macro', 'ForexFactory XML'];
  settled.forEach((res, idx) => {
    if (res.status === 'fulfilled' && res.value.length > 0) {
      activeSources.push(sourceLabels[idx]);
      allEvents.push(...res.value);
    } else if (res.status === 'rejected') {
      fetchError = res.reason instanceof Error ? res.reason.message : 'Calendar feed unavailable';
    }
  });

  // Sort chronologically and deduplicate (prefer entries that have actual prints & higher specificity)
  const dedupMap = new Map<string, EconomicNewsItem>();
  for (const ev of allEvents.sort((a, b) => a.timestampMs - b.timestampMs)) {
    const normTitle = ev.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
    const bucketHour = Math.round(ev.timestampMs / (30 * 60 * 1000));
    const k = `${ev.currency}|${bucketHour}|${normTitle}`;
    const existing = dedupMap.get(k);
    if (!existing) {
      dedupMap.set(k, ev);
    } else if (existing.actual === '—' && ev.actual !== '—') {
      dedupMap.set(k, ev);
    } else if (existing.impact !== 'High' && ev.impact === 'High') {
      dedupMap.set(k, { ...existing, impact: 'High' });
    }
  }

  const deduped = Array.from(dedupMap.values()).sort((a, b) => a.timestampMs - b.timestampMs);

  // Keep last 24h + upcoming 7 days for richer directional macro context
  const windowStart = now - 24 * 60 * 60 * 1000;
  const relevant = deduped.filter((ev) => ev.timestampMs >= windowStart);
  const events = relevant.length > 0 ? relevant : deduped.slice(-50);

  if (events.length === 0 && cachedCalendar && cachedCalendar.events.length > 0) {
    return {
      ...cachedCalendar,
      nextHighImpact: cachedCalendar.events.find((e) => e.impact === 'High' && e.timestampMs > now) ?? null,
    };
  }

  const nextHighImpact = events.find((e) => e.impact === 'High' && e.timestampMs > now) ?? null;

  const payload: EconomicCalendarPayload = {
    updatedAt: now,
    source: activeSources.length > 0 ? activeSources.join(' + ') : 'Economic Calendar',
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
  conviction: number;
  highImpactWindow: boolean;
  bullPoints: number;
  bearPoints: number;
  summary: string;
  headline?: string;
}

const KNOWN_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'CNY'] as const;

function extractBaseQuoteCurrencies(symbol: string): { base: string | null; quote: string | null } {
  const clean = symbol.toUpperCase().replace(/_?OTC$/i, '').replace(/[^A-Z0-9]/g, '');
  if (clean.includes('XAU') || clean.includes('GOLD')) return { base: 'XAU', quote: 'USD' };
  if (clean.includes('XAG') || clean.includes('SILVER')) return { base: 'XAG', quote: 'USD' };
  if (clean.includes('BTC') || clean.includes('ETH') || clean.includes('SOL') || clean.includes('XRP')) {
    return { base: clean.slice(0, 3), quote: 'USD' };
  }
  if (clean.includes('BRENT') || clean.includes('CRUDE') || clean.includes('WTI') || clean.includes('OIL')) {
    return { base: 'OIL', quote: 'USD' };
  }
  if (clean.includes('US30') || clean.includes('US100') || clean.includes('SPX') || clean.includes('NAS') || clean.includes('DOW')) {
    return { base: 'USD', quote: null };
  }
  if (clean.includes('DE30') || clean.includes('DE40') || clean.includes('DAX') || clean.includes('EU50')) {
    return { base: 'EUR', quote: null };
  }
  if (clean.includes('UK100') || clean.includes('FTSE')) return { base: 'GBP', quote: null };
  if (clean.includes('JP225') || clean.includes('NIKKEI')) return { base: 'JPY', quote: null };

  const alpha = clean.replace(/[^A-Z]/g, '');
  for (const b of KNOWN_CURRENCIES) {
    if (alpha.startsWith(b)) {
      const rest = alpha.slice(b.length);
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

export function getFundamentalAssessment(
  symbol: string,
  marketType: 'OTC' | 'REAL',
  targetTimestampMs = Date.now(),
): FundamentalAssessment {
  if (!cachedCalendar || cachedCalendar.events.length === 0) {
    return {
      bias: 'NEUTRAL',
      conviction: 0,
      highImpactWindow: false,
      bullPoints: 3,
      bearPoints: 3,
      summary: marketType === 'OTC' ? 'OTC algorithmic feed · Neutral macro' : 'Economic calendar syncing',
    };
  }

  const refMs = targetTimestampMs;
  const { base, quote } = extractBaseQuoteCurrencies(symbol);
  if (!base && !quote) {
    return {
      bias: 'NEUTRAL',
      conviction: 0,
      highImpactWindow: false,
      bullPoints: 3,
      bearPoints: 3,
      summary: marketType === 'OTC' ? 'Synthetic OTC index · Neutral macro' : 'No mapped macro currency events',
    };
  }

  const relevantCurrencies = new Set([base, quote].filter((c): c is string => Boolean(c)));

  // High-impact news blackout window: 25m before to 15m after scheduled release
  const activeHighImpact = cachedCalendar.events.find(
    (ev) =>
      ev.impact === 'High' &&
      relevantCurrencies.has(ev.currency) &&
      ev.timestampMs >= refMs - 15 * 60 * 1000 &&
      ev.timestampMs <= refMs + 25 * 60 * 1000,
  );

  if (activeHighImpact) {
    const mins = Math.round((activeHighImpact.timestampMs - refMs) / 60000);
    const whenText = mins > 0 ? `in ${mins}m` : `${Math.abs(mins)}m ago`;
    const releasedDir =
      activeHighImpact.actual !== '—' && activeHighImpact.outlook !== 'NEUTRAL'
        ? ` (${activeHighImpact.outlook})`
        : '';
    return {
      bias: 'NEUTRAL',
      conviction: 0,
      highImpactWindow: marketType === 'REAL',
      bullPoints: 0,
      bearPoints: 0,
      headline: `${activeHighImpact.currency} ${activeHighImpact.title}${releasedDir}`,
      summary: `High-Impact ${activeHighImpact.currency} (${activeHighImpact.title}${releasedDir}) ${whenText}`,
    };
  }

  // Evaluate recent 20h macro releases for directional fundamental tilt with recency decay
  let netPairScore = 0;
  let strongBullScore = 0;
  let strongBullLabel: string | null = null;
  let strongBearScore = 0;
  let strongBearLabel: string | null = null;

  for (const ev of cachedCalendar.events) {
    if (!relevantCurrencies.has(ev.currency)) continue;
    const ageMs = refMs - ev.timestampMs;
    if (ageMs < 0 || ageMs > 20 * 60 * 60 * 1000) continue;
    if (ev.outlook === 'NEUTRAL') continue;

    const impactWeight = ev.impact === 'High' ? 4 : ev.impact === 'Medium' ? 2.5 : 1;
    const recencyWeight = ageMs <= 4 * 60 * 60 * 1000 ? 1.5 : ageMs <= 12 * 60 * 60 * 1000 ? 1.0 : 0.7;
    const weighted = impactWeight * recencyWeight;
    const dir = ev.outlook === 'BULLISH' ? 1 : -1;

    let pairContribution = 0;
    if (ev.currency === base) pairContribution += dir * weighted;
    if (ev.currency === quote) pairContribution -= dir * weighted;

    netPairScore += pairContribution;
    const actText = ev.actual !== '—' ? ` ${ev.actual} vs ${ev.forecast !== '—' ? ev.forecast : ev.previous}` : '';
    const label = `${ev.currency} ${ev.title}${actText} (${ev.outlook})`;
    if (pairContribution > 0 && pairContribution >= strongBullScore) {
      strongBullScore = pairContribution;
      strongBullLabel = label;
    } else if (pairContribution < 0 && Math.abs(pairContribution) >= strongBearScore) {
      strongBearScore = Math.abs(pairContribution);
      strongBearLabel = label;
    }
  }

  const absScore = Math.abs(netPairScore);
  const conviction = Math.min(98, Math.round((absScore / 6.5) * 100));

  if (netPairScore >= 1.5) {
    const pts = marketType === 'REAL' ? Math.min(10, Math.round(5 + absScore)) : Math.min(6, Math.round(3 + absScore * 0.5));
    return {
      bias: 'BULLISH',
      conviction,
      highImpactWindow: false,
      bullPoints: pts,
      bearPoints: 0,
      headline: strongBullLabel ?? undefined,
      summary: strongBullLabel
        ? `News Bullish (CALL): ${strongBullLabel}`
        : 'Macro news bias supportive for CALL',
    };
  }
  if (netPairScore <= -1.5) {
    const pts = marketType === 'REAL' ? Math.min(10, Math.round(5 + absScore)) : Math.min(6, Math.round(3 + absScore * 0.5));
    return {
      bias: 'BEARISH',
      conviction,
      highImpactWindow: false,
      bullPoints: 0,
      bearPoints: pts,
      headline: strongBearLabel ?? undefined,
      summary: strongBearLabel
        ? `News Bearish (PUT): ${strongBearLabel}`
        : 'Macro news bias supportive for PUT',
    };
  }

  return {
    bias: 'NEUTRAL',
    conviction: 0,
    highImpactWindow: false,
    bullPoints: 3,
    bearPoints: 3,
    summary: marketType === 'OTC' ? 'OTC synthetic session · Clean macro window' : 'No active high-conviction macro bias',
  };
}

export interface LiveNewsDirectionReport {
  updatedAt: number;
  currencyScores: Array<{
    currency: string;
    flag: string;
    score: number;
    bias: NewsOutlook;
    latestEvent: string;
  }>;
  pairDirections: Array<{
    symbol: string;
    direction: 'CALL' | 'PUT';
    conviction: number;
    summary: string;
  }>;
  upcomingHighImpact: Array<{
    currency: string;
    flag: string;
    title: string;
    timeLabel: string;
    minutesAway: number;
  }>;
  recentReleases: EconomicNewsItem[];
}

const TRACKED_NEWS_PAIRS = [
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'USDCHF',
  'USDCAD',
  'AUDUSD',
  'NZDUSD',
  'EURGBP',
  'EURJPY',
  'GBPJPY',
  'XAUUSD',
];

export async function getLiveNewsDirectionReport(forceRefresh = false): Promise<LiveNewsDirectionReport> {
  const calendar = await getEconomicCalendar(forceRefresh);
  const now = Date.now();

  const curScoreMap = new Map<string, { score: number; latestEvent: string }>();
  const recentReleases: EconomicNewsItem[] = [];

  for (const ev of calendar.events) {
    const ageMs = now - ev.timestampMs;
    if (ageMs >= 0 && ageMs <= 20 * 60 * 60 * 1000 && ev.actual !== '—') {
      recentReleases.push(ev);
      if (ev.outlook !== 'NEUTRAL') {
        const w = (ev.impact === 'High' ? 4 : ev.impact === 'Medium' ? 2.5 : 1) * (ageMs <= 4 * 3600 * 1000 ? 1.5 : 1.0);
        const signed = ev.outlook === 'BULLISH' ? w : -w;
        const prev = curScoreMap.get(ev.currency) ?? { score: 0, latestEvent: '' };
        curScoreMap.set(ev.currency, {
          score: Number((prev.score + signed).toFixed(2)),
          latestEvent: `${ev.title} (${ev.actual} vs ${ev.forecast !== '—' ? ev.forecast : ev.previous})`,
        });
      }
    }
  }

  const currencyScores = Array.from(curScoreMap.entries())
    .map(([currency, info]) => ({
      currency,
      flag: CURRENCY_META[currency]?.flag ?? '🌐',
      score: info.score,
      bias: (info.score >= 1.2 ? 'BULLISH' : info.score <= -1.2 ? 'BEARISH' : 'NEUTRAL') as NewsOutlook,
      latestEvent: info.latestEvent,
    }))
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score));

  const pairDirections: LiveNewsDirectionReport['pairDirections'] = [];
  for (const symbol of TRACKED_NEWS_PAIRS) {
    const a = getFundamentalAssessment(symbol, 'REAL', now);
    if (a.bias === 'NEUTRAL' || a.highImpactWindow || a.conviction < 35) continue;
    pairDirections.push({
      symbol,
      direction: a.bias === 'BULLISH' ? 'CALL' : 'PUT',
      conviction: a.conviction,
      summary: a.summary,
    });
  }
  pairDirections.sort((a, b) => b.conviction - a.conviction);

  const upcomingHighImpact = calendar.events
    .filter((ev) => ev.impact === 'High' && ev.timestampMs >= now - 10 * 60 * 1000 && ev.timestampMs <= now + 12 * 60 * 60 * 1000)
    .slice(0, 6)
    .map((ev) => ({
      currency: ev.currency,
      flag: ev.flag,
      title: ev.title,
      timeLabel: ev.timeLabel,
      minutesAway: Math.round((ev.timestampMs - now) / 60000),
    }));

  return {
    updatedAt: calendar.updatedAt,
    currencyScores,
    pairDirections: pairDirections.slice(0, 8),
    upcomingHighImpact,
    recentReleases: recentReleases.slice(-6).reverse(),
  };
}
