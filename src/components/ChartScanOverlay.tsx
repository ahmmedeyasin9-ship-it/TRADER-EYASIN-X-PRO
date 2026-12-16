interface Props {
  active: boolean;
  label?: string;
}

/**
 * Translucent blue holographic chart scan overlay.
 * Keeps underlying candlesticks, price levels, and screenshots crisp and visible while scanning.
 */
export function ChartScanOverlay({ active, label = 'Scanning Chart' }: Props) {
  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
    >
      {/* Ultra-light translucent blue wash + technical blueprint grid (chart stays clearly visible) */}
      <div className="absolute inset-0 bg-blue-500/[0.08] chart-scan-grid" />

      {/* Outer translucent blue inner border */}
      <div className="absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-blue-400/45 shadow-[inset_0_0_24px_rgba(37,99,235,0.22)]" />

      {/* Sweeping vertical laser beam (top <-> bottom across candles) */}
      <div className="chart-scan-beam-y absolute inset-0">
        <div className="h-14 w-full bg-gradient-to-b from-transparent via-blue-500/20 to-cyan-400/45" />
        <div className="h-[2px] w-full bg-gradient-to-r from-blue-500/30 via-sky-300 to-blue-500/30 shadow-[0_0_14px_3px_rgba(56,189,248,0.85)]" />
        <div className="h-6 w-full bg-gradient-to-b from-blue-400/25 to-transparent" />
      </div>

      {/* Sweeping horizontal radar line (left <-> right across candles) */}
      <div className="chart-scan-beam-x absolute inset-0">
        <div className="h-full w-10 bg-gradient-to-r from-transparent via-blue-400/15 to-sky-400/35 border-r border-sky-300/65 shadow-[0_0_12px_rgba(59,130,246,0.55)]" />
      </div>

      {/* Four glowing blue HUD corner brackets */}
      <div className="chart-scan-corners absolute inset-2">
        <span className="absolute top-0 left-0 w-4 h-4 border-t-2 border-l-2 border-sky-300/90 rounded-tl-sm" />
        <span className="absolute top-0 right-0 w-4 h-4 border-t-2 border-r-2 border-sky-300/90 rounded-tr-sm" />
        <span className="absolute bottom-0 left-0 w-4 h-4 border-b-2 border-l-2 border-sky-300/90 rounded-bl-sm" />
        <span className="absolute bottom-0 right-0 w-4 h-4 border-b-2 border-r-2 border-sky-300/90 rounded-br-sm" />
      </div>

      {/* Lightweight translucent blue status badge tucked cleanly at top-left so chart center stays open */}
      <div className="absolute top-2.5 left-3 inline-flex items-center gap-1.5 rounded-md border border-blue-400/45 bg-blue-950/60 backdrop-blur-[2px] px-2.5 py-1 text-[10px] font-mono font-semibold tracking-wider text-sky-200 uppercase shadow-[0_0_12px_rgba(37,99,235,0.35)]">
        <span className="w-1.5 h-1.5 rounded-full bg-sky-300 animate-ping" />
        <span>{label}</span>
      </div>
    </div>
  );
}
