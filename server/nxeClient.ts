export interface NxeMarket {
  symbol: string;
  name: string;
  payout: number;
  category: string;
  marketType: 'OTC' | 'REAL';
}

export interface NxeCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface NxeCandlesResult {
  asset: string;
  symbol: string;
  tf: number;
  precision: number;
  price: number;
  direction?: string;
  remaining_sec?: number;
  server_time?: number;
  count: number;
  candles: NxeCandle[];
}

export class NxeConfigError extends Error {
  code = 'MISSING_API_KEY';
  constructor(message: string) {
    super(message);
    this.name = 'NxeConfigError';
  }
}

function getApiConfig(): { baseUrl: string; apiKey: string } {
  const baseUrl = (process.env.NXE_API_URL || 'http://138.252.125.215:8765').replace(/\/+$/, '');
  const apiKey = (process.env.NXE_API_KEY || '').trim();
  if (!apiKey) {
    throw new NxeConfigError(
      'NXE_API_KEY is not configured in server environment secrets. Add NXE_API_KEY in AI Studio Settings -> Secrets.',
    );
  }
  return { baseUrl, apiKey };
}

export function isNxeConfigured(): boolean {
  return Boolean((process.env.NXE_API_KEY || '').trim());
}

async function fetchJson<T>(url: string, apiKey: string, timeoutMs = 10000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'X-API-Key': apiKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`NxE API HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMarkets(): Promise<{ activeAsset: string | null; markets: NxeMarket[] }> {
  const { baseUrl, apiKey } = getApiConfig();
  const data = await fetchJson<{
    ok: boolean;
    active_asset?: string;
    markets?: Array<{ symbol: string; name: string; payout: number; category?: string }>;
  }>(`${baseUrl}/api/v1/markets`, apiKey, 10000);

  if (!data.ok || !Array.isArray(data.markets)) {
    throw new Error('Failed to retrieve markets from NxE QX Chart API');
  }

  const markets: NxeMarket[] = data.markets
    .filter((m) => m && typeof m.symbol === 'string')
    .map((m) => {
      const isOtc = m.symbol.toLowerCase().includes('_otc') || (m.name || '').toLowerCase().includes('otc');
      return {
        symbol: m.symbol,
        name: m.name || m.symbol,
        payout: typeof m.payout === 'number' ? m.payout : 0,
        category: m.category || 'currency',
        marketType: isOtc ? 'OTC' : 'REAL',
      };
    });

  return {
    activeAsset: data.active_asset || null,
    markets,
  };
}

export async function fetchCandles(asset: string, tfSec: number, limit = 120): Promise<NxeCandlesResult> {
  const { baseUrl, apiKey } = getApiConfig();
  const url = `${baseUrl}/api/v1/candles?asset=${encodeURIComponent(asset)}&tf=${encodeURIComponent(String(tfSec))}&limit=${encodeURIComponent(String(limit))}`;
  const data = await fetchJson<NxeCandlesResult & { ok: boolean }>(url, apiKey, 12000);
  if (!data.ok || !Array.isArray(data.candles)) {
    throw new Error(`Failed to fetch candles for ${asset}`);
  }
  return data;
}

export async function fetchMultiCandles(
  symbols: string[],
  tfSec: number,
  limit = 120,
): Promise<Map<string, { precision: number; price: number; candles: NxeCandle[] }>> {
  const { baseUrl, apiKey } = getApiConfig();
  const results = new Map<string, { precision: number; price: number; candles: NxeCandle[] }>();
  if (symbols.length === 0) return results;

  const chunkSize = 10;
  const chunks: string[][] = [];
  for (let i = 0; i < symbols.length; i += chunkSize) {
    chunks.push(symbols.slice(i, i + chunkSize));
  }

  const responses = await Promise.allSettled(
    chunks.map((chunk) => {
      const assetsParam = chunk.map((s) => encodeURIComponent(s)).join(',');
      const url = `${baseUrl}/api/v1/candles/multi?assets=${assetsParam}&tf=${encodeURIComponent(String(tfSec))}&limit=${encodeURIComponent(String(limit))}`;
      return fetchJson<{
        ok: boolean;
        tf: number;
        markets?: Record<
          string,
          { asset: string; precision: number; price: number; count: number; candles: NxeCandle[] }
        >;
      }>(url, apiKey, 12000);
    }),
  );

  for (const r of responses) {
    if (r.status === 'fulfilled' && r.value.ok && r.value.markets) {
      for (const [sym, payload] of Object.entries(r.value.markets)) {
        if (payload && Array.isArray(payload.candles)) {
          results.set(sym, {
            precision: typeof payload.precision === 'number' ? payload.precision : 5,
            price: typeof payload.price === 'number' ? payload.price : 0,
            candles: payload.candles,
          });
        }
      }
    }
  }

  return results;
}
