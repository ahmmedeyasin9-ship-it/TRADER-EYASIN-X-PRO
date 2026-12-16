import { useEffect } from 'react';
import { X } from 'lucide-react';

export interface WinCelebrationPayload {
  id: number;
  title: string;
  subtitle: string;
  badgeText: string;
}

interface Props {
  celebration: WinCelebrationPayload | null;
  onDone: () => void;
}

interface MoneyParticle {
  id: number;
  emoji: string;
  leftPct: number;
  delayMs: number;
  durationMs: number;
  sizePx: number;
  driftPx: number;
  spinDeg: number;
  kind: 'rain' | 'fountain';
}

const PARTICLES: MoneyParticle[] = Array.from({ length: 34 }, (_, idx) => {
  const icons = ['💸', '💵', '🪙', '💰', '💸', '💵', '✨'];
  const kind: 'rain' | 'fountain' = idx % 3 === 0 ? 'fountain' : 'rain';
  const leftPct = kind === 'fountain' ? 20 + ((idx * 13) % 60) : 3 + ((idx * 19) % 94);
  const driftPx = ((idx % 2 === 0 ? 1 : -1) * (24 + ((idx * 17) % 68)));
  const spinDeg = (idx % 2 === 0 ? 1 : -1) * (180 + ((idx * 47) % 240));
  return {
    id: idx,
    emoji: icons[idx % icons.length],
    leftPct,
    delayMs: (idx % 12) * 140,
    durationMs: kind === 'fountain' ? 2100 + (idx % 5) * 260 : 2500 + (idx % 6) * 320,
    sizePx: idx % 4 === 0 ? 30 : idx % 3 === 0 ? 26 : 22,
    driftPx,
    spinDeg,
    kind,
  };
});

export function WinMoneyCelebration({ celebration, onDone }: Props) {
  useEffect(() => {
    if (!celebration) return;
    try {
      const tg = (window as unknown as {
        Telegram?: { WebApp?: { HapticFeedback?: { notificationOccurred?: (type: 'success' | 'warning' | 'error') => void } } };
      }).Telegram?.WebApp;
      tg?.HapticFeedback?.notificationOccurred?.('success');
    } catch {
      // ignore haptic errors outside Telegram
    }
    const timer = setTimeout(onDone, 4800);
    return () => clearTimeout(timer);
  }, [celebration, onDone]);

  if (!celebration) return null;

  return (
    <div
      key={celebration.id}
      aria-live="polite"
      className="fixed inset-0 z-[80] pointer-events-none overflow-hidden"
    >
      {/* Subtle emerald/gold ambient flash */}
      <div className="absolute inset-0 bg-gradient-to-b from-emerald-500/10 via-transparent to-amber-500/5 animate-pulse" />

      {/* Flying Money Rain & Coin Fountain */}
      {PARTICLES.map((p) => (
        <span
          key={p.id}
          style={
            {
              left: `${p.leftPct}%`,
              fontSize: `${p.sizePx}px`,
              animationDelay: `${p.delayMs}ms`,
              animationDuration: `${p.durationMs}ms`,
              '--money-drift': `${p.driftPx}px`,
              '--money-spin': `${p.spinDeg}deg`,
            } as React.CSSProperties
          }
          className={p.kind === 'fountain' ? 'money-fountain-particle' : 'money-rain-particle'}
        >
          {p.emoji}
        </span>
      ))}

      {/* Celebratory Floating Cash-In Banner */}
      <div className="relative z-10 flex justify-center px-4 pt-16 sm:pt-20">
        <div className="pointer-events-auto win-banner-pop max-w-sm w-full rounded-2xl border border-emerald-400/55 bg-[#081523]/95 backdrop-blur-md px-4 py-3.5 shadow-[0_12px_40px_rgba(16,185,129,0.35)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-emerald-400/25 to-amber-400/20 border border-emerald-400/40 flex items-center justify-center text-2xl shrink-0">
              💸
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-display font-extrabold tracking-wide text-emerald-300 uppercase">
                  {celebration.title}
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-amber-400/20 border border-amber-400/40 text-[10px] font-mono font-bold text-amber-200">
                  {celebration.badgeText}
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-200 truncate mt-0.5">
                {celebration.subtitle}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onDone}
            aria-label="Close win celebration"
            className="w-8 h-8 rounded-lg bg-slate-800/80 text-slate-300 hover:text-white flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
