import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { EconomicCalendarResponse, EconomicNewsItem } from '../types';

type ImpactFilter = 'ALL' | 'High' | 'Medium' | 'Low';

const CURRENCIES = [
  { code: 'ALL', label: 'All currencies', flag: '' },
  { code: 'AUD', label: 'AUD', flag: '🇦🇺' },
  { code: 'CAD', label: 'CAD', flag: '🇨🇦' },
  { code: 'CHF', label: 'CHF', flag: '🇨🇭' },
  { code: 'EUR', label: 'EUR', flag: '🇪🇺' },
  { code: 'GBP', label: 'GBP', flag: '🇬🇧' },
  { code: 'JPY', label: 'JPY', flag: '🇯🇵' },
  { code: 'USD', label: 'USD', flag: '🇺🇸' },
  { code: 'NZD', label: 'NZD', flag: '🇳🇿' },
] as const;

function formatCountdown(targetMs: number, nowMs: number): string {
  const diffMin = Math.max(0, Math.floor((targetMs - nowMs) / 60000));
  const days = Math.floor(diffMin / (24 * 60));
  const hrs = Math.floor((diffMin % (24 * 60)) / 60);
  const mins = diffMin % 60;
  if (days > 0) return `${days}d ${hrs}h`;
  return `${hrs}h ${mins}m`;
}

function formatUpdatedAgo(updatedAt: number, nowMs: number): string {
  const mins = Math.max(0, Math.floor((nowMs - updatedAt) / 60000));
  if (mins < 1) return 'just now';
  return `${mins}m ago`;
}

export function NewsTab() {
  const [data, setData] = useState<EconomicCalendarResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [impactFilter, setImpactFilter] = useState<ImpactFilter>('ALL');
  const [currencyFilter, setCurrencyFilter] = useState<string>('ALL');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const loadNews = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getNews(forceRefresh);
      setData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch economic calendar.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadNews(false);
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [loadNews]);

  const counts = useMemo(() => {
    const events = data?.events ?? [];
    return {
      all: events.length,
      high: events.filter((e) => e.impact === 'High').length,
      medium: events.filter((e) => e.impact === 'Medium').length,
      low: events.filter((e) => e.impact === 'Low').length,
    };
  }, [data]);

  const groupedEvents = useMemo(() => {
    const events = data?.events ?? [];
    const filtered = events.filter((ev) => {
      if (impactFilter !== 'ALL' && ev.impact !== impactFilter) return false;
      if (currencyFilter !== 'ALL' && ev.currency !== currencyFilter) return false;
      return true;
    });

    const groups: Array<{ dateKey: string; heading: string; items: EconomicNewsItem[] }> = [];
    const byKey = new Map<string, { dateKey: string; heading: string; items: EconomicNewsItem[] }>();
    for (const ev of filtered) {
      let grp = byKey.get(ev.dateKey);
      if (!grp) {
        grp = { dateKey: ev.dateKey, heading: ev.dateHeading, items: [] };
        byKey.set(ev.dateKey, grp);
        groups.push(grp);
      }
      grp.items.push(ev);
    }
    return groups;
  }, [data, impactFilter, currencyFilter]);

  const nextHigh = data?.nextHighImpact ?? null;

  return (
    <div className="max-w-2xl mx-auto space-y-3.5">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-50">News</h1>
          <p className="text-xs text-slate-400">
            Economic calendar, impact levels &amp; market outlook
            {data ? ` · updated ${formatUpdatedAgo(data.updatedAt, nowMs)}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadNews(true)}
          disabled={refreshing}
          aria-label="Refresh news calendar"
          className="min-h-[40px] min-w-[40px] rounded-xl bg-[#0E1627] border border-slate-800 hover:border-blue-500/50 text-slate-300 flex items-center justify-center shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-blue-400' : ''}`} />
        </button>
      </div>

      {/* Next High-Impact Release Banner */}
      {nextHigh && (
        <section className="rounded-2xl border border-rose-500/25 bg-gradient-to-r from-rose-950/35 via-[#0E1627] to-[#0E1627] px-4 py-3 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-rose-400 uppercase">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
              NEXT HIGH-IMPACT RELEASE
            </span>
            <span className="text-xs font-mono font-bold text-slate-200 tabular-nums">
              {formatCountdown(nextHigh.timestampMs, nowMs)}
            </span>
          </div>
          <div className="text-xs font-medium text-slate-200 truncate">
            {nextHigh.countryCode} · {nextHigh.title}
          </div>
        </section>
      )}

      {/* Impact Filter Strip */}
      <div className="grid grid-cols-4 gap-1.5 p-1 rounded-2xl bg-[#0E1627] border border-slate-800">
        {(
          [
            { id: 'ALL', label: `All ${counts.all}`, dot: '' },
            { id: 'High', label: `High ${counts.high}`, dot: 'bg-rose-500' },
            { id: 'Medium', label: `Medium ${counts.medium}`, dot: 'bg-amber-400' },
            { id: 'Low', label: `Low ${counts.low}`, dot: 'bg-emerald-400' },
          ] as const
        ).map((tab) => {
          const active = impactFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setImpactFilter(tab.id)}
              className={`min-h-[36px] px-2 rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap ${
                active ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.dot && <span className={`w-1.5 h-1.5 rounded-full ${tab.dot}`} />}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Horizontal Currency Filter Chips */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
        {CURRENCIES.map((cur) => {
          const active = currencyFilter === cur.code;
          return (
            <button
              key={cur.code}
              type="button"
              onClick={() => setCurrencyFilter(cur.code)}
              className={`min-h-[36px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-blue-600 border-blue-500 text-white'
                  : 'bg-[#0E1627] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              {cur.flag && <span>{cur.flag}</span>}
              <span>{cur.label}</span>
            </button>
          );
        })}
      </div>

      {/* Calendar Content */}
      {loading && !data ? (
        <div className="rounded-2xl border border-slate-800 bg-[#0E1627] p-8 text-center text-xs text-slate-400">
          Loading economic calendar releases...
        </div>
      ) : errorMsg || data?.unavailableReason ? (
        <div className="rounded-2xl border border-amber-500/30 bg-[#0E1627] p-6 text-center space-y-2">
          <div className="text-xs text-amber-200">{errorMsg || data?.unavailableReason}</div>
          <button
            type="button"
            onClick={() => void loadNews(true)}
            className="min-h-[38px] px-4 rounded-xl bg-blue-600 text-white text-xs font-semibold"
          >
            Retry Feed
          </button>
        </div>
      ) : groupedEvents.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#0E1627] p-8 text-center text-xs text-slate-400">
          No economic releases match the selected currency &amp; impact filters.
        </div>
      ) : (
        <div className="space-y-4">
          {groupedEvents.map((grp) => (
            <div key={grp.dateKey} className="space-y-2.5">
              <div className="text-[11px] font-bold tracking-wider text-slate-400 uppercase px-1">
                {grp.heading}
              </div>

              <div className="space-y-2.5">
                {grp.items.map((ev) => {
                  const leftBorder =
                    ev.impact === 'High'
                      ? 'border-l-rose-500'
                      : ev.impact === 'Medium'
                        ? 'border-l-amber-400'
                        : 'border-l-emerald-500';
                  const impactText =
                    ev.impact === 'High'
                      ? 'text-rose-400'
                      : ev.impact === 'Medium'
                        ? 'text-amber-400'
                        : 'text-emerald-400';
                  const impactDots = ev.impact === 'High' ? 3 : ev.impact === 'Medium' ? 2 : 1;

                  return (
                    <article
                      key={ev.id}
                      className={`rounded-2xl border border-slate-800 border-l-4 ${leftBorder} bg-[#0E1627] p-4 space-y-3`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="text-sm">{ev.flag}</span>
                          <span className="font-bold text-slate-100">{ev.countryCode}</span>
                          <span className={`inline-flex items-center gap-1 font-medium ${impactText}`}>
                            <span className="tracking-tighter">{'●'.repeat(impactDots)}</span>
                            <span>{ev.impact} Impact</span>
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 font-mono text-slate-400 tabular-nums">
                          <Clock className="w-3 h-3" />
                          {ev.timeLabel}
                        </span>
                      </div>

                      <h3 className="text-sm font-semibold text-slate-100 leading-snug">{ev.title}</h3>

                      <div className="grid grid-cols-3 rounded-xl bg-[#070D19] border border-slate-800/80 divide-x divide-slate-800/80 text-center">
                        <div className="py-2 px-1">
                          <div className="text-[10px] text-slate-500 uppercase font-semibold">PREVIOUS</div>
                          <div className="text-xs font-mono font-semibold text-slate-200 mt-0.5 tabular-nums">
                            {ev.previous}
                          </div>
                        </div>
                        <div className="py-2 px-1">
                          <div className="text-[10px] text-slate-500 uppercase font-semibold">FORECAST</div>
                          <div className="text-xs font-mono font-semibold text-slate-200 mt-0.5 tabular-nums">
                            {ev.forecast}
                          </div>
                        </div>
                        <div className="py-2 px-1">
                          <div className="text-[10px] text-slate-500 uppercase font-semibold">ACTUAL</div>
                          <div className="text-xs font-mono font-semibold text-cyan-300 mt-0.5 tabular-nums">
                            {ev.actual}
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#070D19] border border-slate-800/70 px-3 py-2 space-y-0.5">
                        <div
                          className={`text-[10px] font-bold tracking-wider uppercase ${
                            ev.outlook === 'BULLISH'
                              ? 'text-emerald-400'
                              : ev.outlook === 'BEARISH'
                                ? 'text-rose-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {ev.outlook === 'BULLISH'
                            ? '▲ BULLISH OUTLOOK'
                            : ev.outlook === 'BEARISH'
                              ? '▼ BEARISH OUTLOOK'
                              : '— NEUTRAL OUTLOOK'}
                        </div>
                        <p className="text-[11px] text-slate-400 leading-relaxed">{ev.outlookNote}</p>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
