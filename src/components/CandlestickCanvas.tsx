import { useEffect, useRef, useState } from 'react';
import type { CandlePoint } from '../types';

interface Props {
  candles: CandlePoint[];
  ema9Series?: number[];
  ema21Series?: number[];
  precision: number;
  referencePrice: number;
  remainingSec?: number | null;
  supportLevel?: number | null;
  resistanceLevel?: number | null;
  showOverlays?: boolean;
  analysing?: boolean;
  height?: number;
  direction?: 'CALL' | 'PUT' | 'NEUTRAL';
}

function formatBdTime(tsSec: number): string {
  const d = new Date((tsSec + 6 * 3600) * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function CandlestickCanvas({
  candles,
  ema9Series = [],
  ema21Series = [],
  precision,
  referencePrice,
  remainingSec = null,
  supportLevel = null,
  resistanceLevel = null,
  showOverlays = false,
  analysing = false,
  height = 250,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<CandlePoint | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || candles.length === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Background matching deep navy Mini App theme
    ctx.fillStyle = '#070D19';
    ctx.fillRect(0, 0, width, height);

    const visible = candles.slice(-46);
    const e9 = ema9Series.slice(-visible.length);
    const e21 = ema21Series.slice(-visible.length);

    const padLeft = 8;
    const padRight = 64;
    const padTop = 16;
    const padBottom = 22;
    const plotRight = width - padRight;
    // Leave breathing room on the right of latest candle for countdown badge like reference chart
    const candleAreaW = Math.max(40, (width - padLeft - padRight) * 0.78);
    const chartH = height - padTop - padBottom;

    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of visible) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    if (showOverlays) {
      if (supportLevel !== null && supportLevel >= minP * 0.992) minP = Math.min(minP, supportLevel);
      if (resistanceLevel !== null && resistanceLevel <= maxP * 1.008) maxP = Math.max(maxP, resistanceLevel);
    }

    const rawRange = maxP - minP || 0.0001;
    minP -= rawRange * 0.1;
    maxP += rawRange * 0.1;
    const range = maxP - minP;

    const yOf = (p: number) => padTop + ((maxP - p) / range) * chartH;
    const stepX = candleAreaW / Math.max(1, visible.length);
    const candleW = Math.max(3, Math.min(8, stepX * 0.62));

    // Horizontal grid lines + Y axis prices
    ctx.strokeStyle = '#111C30';
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#64748B';
    for (let i = 0; i <= 4; i++) {
      const p = minP + (range * i) / 4;
      const y = Math.round(yOf(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();
      ctx.fillText(p.toFixed(precision), plotRight + 5, y + 3.5);
    }

    // Vertical time ticks (every ~12 candles)
    ctx.fillStyle = '#475569';
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let i = 0; i < visible.length; i += 14) {
      const x = Math.round(padLeft + i * stepX + stepX / 2) + 0.5;
      ctx.strokeStyle = '#0F182A';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, height - padBottom);
      ctx.stroke();
      ctx.fillText(formatBdTime(visible[i].time), Math.max(padLeft, x - 14), height - 6);
    }

    // Subtle centered watermark
    ctx.save();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.09)';
    ctx.font = '700 18px "Outfit", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('TRADER EYASIN X PRO', plotRight / 2, height / 2 - 4);
    ctx.restore();

    // S/R dashed lines + crisp badges when signal analyzed
    if (showOverlays) {
      const drawZone = (price: number | null, color: string, bg: string, label: string) => {
        if (price === null || price < minP || price > maxP) return;
        const y = yOf(price);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(plotRight, y);
        ctx.stroke();

        const tag = `${label} ${price.toFixed(precision)}`;
        ctx.font = '700 9px "JetBrains Mono", monospace';
        const tw = ctx.measureText(tag).width + 10;
        const boxY = Math.max(padTop + 2, Math.min(height - padBottom - 16, y - 16));
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.roundRect(padLeft + 6, boxY, tw, 15, 4);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(tag, padLeft + 11, boxY + 10.5);
        ctx.restore();
      };
      drawZone(resistanceLevel, '#EF4444', 'rgba(220, 38, 38, 0.85)', 'RESISTANCE');
      drawZone(supportLevel, '#10B981', 'rgba(5, 150, 105, 0.85)', 'SUPPORT');

      // EMAs
      const drawEma = (series: number[], color: string) => {
        if (series.length === 0) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        series.forEach((val, i) => {
          if (!Number.isFinite(val)) return;
          const x = padLeft + i * stepX + stepX / 2;
          const y = yOf(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        });
        ctx.stroke();
        ctx.restore();
      };
      drawEma(e21, '#F97316');
      drawEma(e9, '#22D3EE');
    }

    // Candles
    visible.forEach((c, i) => {
      const cx = padLeft + i * stepX + stepX / 2;
      const isUp = c.close >= c.open;
      const color = isUp ? '#10B981' : '#EF4444';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.2;

      ctx.beginPath();
      ctx.moveTo(cx, yOf(c.high));
      ctx.lineTo(cx, yOf(c.low));
      ctx.stroke();

      const openY = yOf(c.open);
      const closeY = yOf(c.close);
      const top = Math.min(openY, closeY);
      const h = Math.max(1.5, Math.abs(closeY - openY));
      ctx.fillRect(cx - candleW / 2, top, candleW, h);
    });

    // Vertical entry line after latest candle if overlays active
    if (showOverlays && visible.length > 0) {
      const lastX = padLeft + (visible.length - 1) * stepX + stepX / 2;
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(lastX, padTop);
      ctx.lineTo(lastX, height - padBottom);
      ctx.stroke();
      ctx.restore();
    }

    // Current price dashed line + countdown timer pill + Y-axis price pill
    const activePrice = referencePrice > 0 ? referencePrice : visible[visible.length - 1]?.close ?? 0;
    if (activePrice > 0) {
      const clampedY = Math.max(padTop + 10, Math.min(height - padBottom - 10, yOf(activePrice)));
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(padLeft, clampedY);
      ctx.lineTo(plotRight, clampedY);
      ctx.stroke();
      ctx.restore();

      // Countdown timer pill left of axis
      if (remainingSec !== null) {
        const timerStr = formatCountdown(remainingSec);
        ctx.save();
        ctx.fillStyle = '#0B1324';
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(plotRight - 44, clampedY - 9, 40, 18, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#E2E8F0';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillText(timerStr, plotRight - 39, clampedY + 3.5);
        ctx.restore();
      }

      // Highlighted green price pill on Y axis
      ctx.save();
      ctx.fillStyle = '#10B981';
      ctx.beginPath();
      ctx.roundRect(plotRight + 2, clampedY - 9, padRight - 5, 18, 4);
      ctx.fill();
      ctx.fillStyle = '#04120C';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillText(activePrice.toFixed(precision), plotRight + 5, clampedY + 3.5);
      ctx.restore();
    }
  }, [candles, ema9Series, ema21Series, precision, referencePrice, remainingSec, supportLevel, resistanceLevel, showOverlays, height]);

  const handlePointerMove = (clientX: number) => {
    const container = containerRef.current;
    if (!container || candles.length === 0) return;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left - 8;
    const candleAreaW = Math.max(40, (rect.width - 72) * 0.78);
    const visible = candles.slice(-46);
    const idx = Math.floor((x / candleAreaW) * visible.length);
    if (idx >= 0 && idx < visible.length) {
      setHovered(visible[idx]);
    } else {
      setHovered(null);
    }
  };

  return (
    <div className="relative w-full overflow-hidden rounded-xl border border-slate-800/80 bg-[#070D19]">
      <div
        ref={containerRef}
        onMouseMove={(e) => handlePointerMove(e.clientX)}
        onMouseLeave={() => setHovered(null)}
        onTouchMove={(e) => {
          if (e.touches[0]) handlePointerMove(e.touches[0].clientX);
        }}
      >
        <canvas ref={canvasRef} className="block w-full" style={{ height }} />
      </div>

      {hovered && (
        <div className="pointer-events-none absolute top-2 left-2 rounded-md bg-[#0B1324]/90 border border-slate-800 px-2 py-1 text-[10px] font-mono tabular-nums text-slate-300">
          O {hovered.open.toFixed(precision)} · H {hovered.high.toFixed(precision)} · L {hovered.low.toFixed(precision)} · C{' '}
          {hovered.close.toFixed(precision)}
        </div>
      )}

      {analysing && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-blue-500/40 bg-[#0A1326]/95 px-3.5 py-1 text-[11px] font-semibold tracking-wider text-blue-300 shadow-lg">
            <span className="w-2 h-2 rounded-full bg-blue-400 animate-ping" />
            <span>ANALYSING MARKET</span>
          </div>
        </div>
      )}
    </div>
  );
}
