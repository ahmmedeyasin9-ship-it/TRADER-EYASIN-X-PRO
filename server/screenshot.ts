import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import type { NxeCandle } from './nxeClient.ts';

const BD_UTC_OFFSET_MS = 6 * 60 * 60 * 1000;

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateMarketScreenshotSvg(params: {
  symbol: string;
  marketName: string;
  direction: 'CALL' | 'PUT';
  timeframeLabel: string;
  price: number;
  precision: number;
  payout: number;
  score: number;
  category: 'STANDARD' | 'SURE_SHOT';
  candles: NxeCandle[];
  ema9: number[];
  ema21: number[];
  supportLevel: number | null;
  resistanceLevel: number | null;
  timestampSec: number;
  signalId: string;
}): string {
  const width = 640;
  const height = 360;
  const padLeft = 16;
  const padRight = 72;
  const padTop = 58;
  const padBottom = 42;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const sliceCount = Math.min(44, params.candles.length);
  const candles = params.candles.slice(-sliceCount);
  const ema9Slice = params.ema9.slice(-sliceCount);
  const ema21Slice = params.ema21.slice(-sliceCount);

  if (candles.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#05080F"/><text x="320" y="180" fill="#94A3B8" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="14">No Candle Data</text></svg>`;
  }

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of candles) {
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
  }
  if (params.supportLevel !== null && params.supportLevel >= minPrice * 0.995) {
    minPrice = Math.min(minPrice, params.supportLevel);
  }
  if (params.resistanceLevel !== null && params.resistanceLevel <= maxPrice * 1.005) {
    maxPrice = Math.max(maxPrice, params.resistanceLevel);
  }

  const rawRange = maxPrice - minPrice || 0.0001;
  minPrice -= rawRange * 0.08;
  maxPrice += rawRange * 0.08;
  const range = maxPrice - minPrice;

  const yOf = (p: number) => padTop + ((maxPrice - p) / range) * chartH;
  const stepX = chartW / Math.max(1, candles.length);
  const candleW = Math.max(4, Math.min(10, stepX * 0.65));

  const gridLines: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const p = minPrice + (range * i) / 4;
    const y = yOf(p);
    gridLines.push(
      `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="#162238" stroke-width="1" stroke-dasharray="2 3"/>`,
      `<text x="${width - padRight + 6}" y="${(y + 3.5).toFixed(1)}" fill="#64748B" font-family="DejaVu Sans Mono, monospace" font-size="10">${p.toFixed(params.precision)}</text>`,
    );
  }

  const timeLabels: string[] = [];
  const labelInterval = Math.max(6, Math.floor(candles.length / 6));
  candles.forEach((c, idx) => {
    if (idx % labelInterval === 0 || idx === candles.length - 1) {
      const cx = padLeft + idx * stepX + stepX / 2;
      const tStr = new Date(c.time * 1000 + BD_UTC_OFFSET_MS).toISOString().slice(11, 16);
      gridLines.push(
        `<line x1="${cx.toFixed(1)}" y1="${padTop}" x2="${cx.toFixed(1)}" y2="${height - padBottom}" stroke="#111C30" stroke-width="1"/>`,
      );
      timeLabels.push(
        `<text x="${cx.toFixed(1)}" y="${height - padBottom + 13}" fill="#64748B" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="9">${tStr}</text>`,
      );
    }
  });

  const srLines: string[] = [];
  if (params.supportLevel !== null && params.supportLevel >= minPrice && params.supportLevel <= maxPrice) {
    const sy = yOf(params.supportLevel);
    srLines.push(
      `<line x1="${padLeft}" y1="${sy.toFixed(1)}" x2="${width - padRight}" y2="${sy.toFixed(1)}" stroke="#10B981" stroke-width="1" stroke-dasharray="4 4" opacity="0.8"/>`,
      `<text x="${padLeft + 4}" y="${(sy - 4).toFixed(1)}" fill="#10B981" font-family="DejaVu Sans Mono, monospace" font-size="9">SUP ${params.supportLevel.toFixed(params.precision)}</text>`,
    );
  }
  if (params.resistanceLevel !== null && params.resistanceLevel >= minPrice && params.resistanceLevel <= maxPrice) {
    const ry = yOf(params.resistanceLevel);
    srLines.push(
      `<line x1="${padLeft}" y1="${ry.toFixed(1)}" x2="${width - padRight}" y2="${ry.toFixed(1)}" stroke="#F43F5E" stroke-width="1" stroke-dasharray="4 4" opacity="0.8"/>`,
      `<text x="${padLeft + 4}" y="${(ry + 11).toFixed(1)}" fill="#F43F5E" font-family="DejaVu Sans Mono, monospace" font-size="9">RES ${params.resistanceLevel.toFixed(params.precision)}</text>`,
    );
  }

  const candleNodes: string[] = [];
  candles.forEach((c, idx) => {
    const cx = padLeft + idx * stepX + stepX / 2;
    const isUp = c.close >= c.open;
    const color = isUp ? '#10B981' : '#F43F5E';
    const highY = yOf(c.high);
    const lowY = yOf(c.low);
    const openY = yOf(c.open);
    const closeY = yOf(c.close);
    const bodyTop = Math.min(openY, closeY);
    const bodyH = Math.max(1.5, Math.abs(closeY - openY));

    candleNodes.push(
      `<line x1="${cx.toFixed(1)}" y1="${highY.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="1.2"/>`,
      `<rect x="${(cx - candleW / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${candleW.toFixed(1)}" height="${bodyH.toFixed(1)}" fill="${color}" rx="0.8"/>`,
    );
  });

  const buildEmaPath = (series: number[]) => {
    const pts: string[] = [];
    series.forEach((val, idx) => {
      if (!Number.isFinite(val)) return;
      const cx = padLeft + idx * stepX + stepX / 2;
      const cy = yOf(val);
      pts.push(`${pts.length === 0 ? 'M' : 'L'}${cx.toFixed(1)},${cy.toFixed(1)}`);
    });
    return pts.join(' ');
  };

  const ema9Path = buildEmaPath(ema9Slice);
  const ema21Path = buildEmaPath(ema21Slice);

  const entryY = yOf(params.price);
  const dirColor = params.direction === 'CALL' ? '#10B981' : '#F43F5E';
  const dirBg = params.direction === 'CALL' ? '#064E3B' : '#881337';
  const timeStr = new Date(params.timestampSec * 1000 + BD_UTC_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 19) + ' UTC+6';
  const watermarkY = padTop + chartH / 2 + 8;
  const watermarkX = padLeft + chartW / 2;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="hdrGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#091122"/>
      <stop offset="50%" stop-color="#0F1C36"/>
      <stop offset="100%" stop-color="#091122"/>
    </linearGradient>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#060A14"/>
      <stop offset="100%" stop-color="#04070D"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bgGrad)"/>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="${dirColor}" stroke-opacity="0.35" stroke-width="1.2"/>
  <rect x="0" y="0" width="${width}" height="46" fill="url(#hdrGrad)"/>
  <line x1="0" y1="46" x2="${width}" y2="46" stroke="${dirColor}" stroke-opacity="0.55" stroke-width="1.2"/>
  <text x="16" y="20" fill="#22D3EE" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="11" letter-spacing="1.2">TRADER EYASIN X PRO</text>
  <text x="16" y="37" fill="#F8FAFC" font-family="DejaVu Sans, sans-serif" font-weight="600" font-size="13">${escapeXml(params.marketName)} · ${escapeXml(params.timeframeLabel.toUpperCase())}</text>
  <rect x="${width - 216}" y="7" width="200" height="20" fill="${dirBg}" stroke="${dirColor}" stroke-opacity="0.6" rx="4"/>
  <text x="${width - 116}" y="21" fill="${dirColor}" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-weight="700" font-size="11">${params.direction} · SCORE ${params.score.toFixed(0)}/100</text>
  <text x="${width - 16}" y="39" fill="#94A3B8" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-size="10">PAYOUT ${params.payout}% · REF ${params.price.toFixed(params.precision)} · ${params.category === 'SURE_SHOT' ? 'SURE SHOT' : 'STANDARD'}</text>
  <text x="${watermarkX.toFixed(1)}" y="${watermarkY.toFixed(1)}" fill="#94A3B8" opacity="0.06" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="26" letter-spacing="3">TRADER EYASIN X PRO</text>
  ${gridLines.join('\n  ')}
  ${srLines.join('\n  ')}
  ${ema21Path ? `<path d="${ema21Path}" fill="none" stroke="#F59E0B" stroke-width="1.3" opacity="0.85"/>` : ''}
  ${ema9Path ? `<path d="${ema9Path}" fill="none" stroke="#22D3EE" stroke-width="1.5" opacity="0.95"/>` : ''}
  ${candleNodes.join('\n  ')}
  ${timeLabels.join('\n  ')}
  <line x1="${padLeft}" y1="${entryY.toFixed(1)}" x2="${width - padRight}" y2="${entryY.toFixed(1)}" stroke="#22D3EE" stroke-width="1" stroke-dasharray="2 2"/>
  <rect x="${width - padRight + 2}" y="${(entryY - 9).toFixed(1)}" width="${padRight - 6}" height="18" fill="#0E7490" rx="2"/>
  <text x="${width - padRight + 6}" y="${(entryY + 3.5).toFixed(1)}" fill="#ECFEFF" font-family="DejaVu Sans Mono, monospace" font-weight="600" font-size="10">${params.price.toFixed(params.precision)}</text>
  <line x1="0" y1="${height - 24}" x2="${width}" y2="${height - 24}" stroke="#1E293B"/>
  <text x="16" y="${height - 8}" fill="#64748B" font-family="DejaVu Sans Mono, monospace" font-size="10">Developed by @tradereyasin7 · ID ${escapeXml(params.signalId)}</text>
  <text x="${width - 16}" y="${height - 8}" fill="#22D3EE" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-size="10">${escapeXml(timeStr)}</text>
</svg>`;
}

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
];

let cachedFontFiles: string[] | null = null;
function getAvailableFontFiles(): string[] {
  if (!cachedFontFiles) {
    cachedFontFiles = FONT_CANDIDATES.filter((p) => fs.existsSync(p));
  }
  return cachedFontFiles;
}

export function renderScreenshotPng(svg: string): Buffer {
  const fontFiles = getAvailableFontFiles();
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1280 },
    font: {
      fontFiles,
      loadSystemFonts: fontFiles.length === 0,
      defaultFontFamily: 'DejaVu Sans',
      sansSerifFamily: 'DejaVu Sans',
      monospaceFamily: 'DejaVu Sans Mono',
    },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

export function generateTradeResultScreenshotSvg(params: {
  marketName: string;
  direction: 'CALL' | 'PUT';
  timeframeLabel: string;
  entryPrice: number;
  exitPrice: number;
  precision: number;
  outcomeLabel: 'WIN' | 'LOSS' | 'DRAW' | 'MTG 1 WIN';
  candles: NxeCandle[];
  ema9: number[];
  ema21: number[];
  targetCandleTime: number;
  signalId: string;
}): string {
  const width = 640;
  const height = 360;
  const padLeft = 16;
  const padRight = 72;
  const padTop = 58;
  const padBottom = 42;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const sliceCount = Math.min(44, params.candles.length);
  const candles = params.candles.slice(-sliceCount);
  const ema9Slice = params.ema9.slice(-sliceCount);
  const ema21Slice = params.ema21.slice(-sliceCount);

  const outcomeColor =
    params.outcomeLabel === 'WIN' || params.outcomeLabel === 'MTG 1 WIN'
      ? '#10B981'
      : params.outcomeLabel === 'LOSS'
        ? '#F43F5E'
        : '#F59E0B';
  const dirColor = params.direction === 'CALL' ? '#10B981' : '#F43F5E';

  if (candles.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="${width}" height="${height}" fill="#05080F"/>
      <text x="320" y="160" fill="${outcomeColor}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="22">${escapeXml(params.outcomeLabel)}</text>
      <text x="320" y="190" fill="#94A3B8" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="13">${escapeXml(params.marketName)} · Entry ${params.entryPrice.toFixed(params.precision)} -> Exit ${params.exitPrice.toFixed(params.precision)}</text>
    </svg>`;
  }

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of candles) {
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
  }
  minPrice = Math.min(minPrice, params.entryPrice, params.exitPrice);
  maxPrice = Math.max(maxPrice, params.entryPrice, params.exitPrice);

  const rawRange = maxPrice - minPrice || 0.0001;
  minPrice -= rawRange * 0.08;
  maxPrice += rawRange * 0.08;
  const range = maxPrice - minPrice;

  const yOf = (p: number) => padTop + ((maxPrice - p) / range) * chartH;
  const stepX = chartW / Math.max(1, candles.length);
  const candleW = Math.max(4, Math.min(10, stepX * 0.65));

  const gridLines: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const p = minPrice + (range * i) / 4;
    const y = yOf(p);
    gridLines.push(
      `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="#162238" stroke-width="1" stroke-dasharray="2 3"/>`,
      `<text x="${width - padRight + 6}" y="${(y + 3.5).toFixed(1)}" fill="#64748B" font-family="DejaVu Sans Mono, monospace" font-size="10">${p.toFixed(params.precision)}</text>`,
    );
  }

  const timeLabels: string[] = [];
  const labelInterval = Math.max(6, Math.floor(candles.length / 6));
  candles.forEach((c, idx) => {
    if (idx % labelInterval === 0 || idx === candles.length - 1) {
      const cx = padLeft + idx * stepX + stepX / 2;
      const tStr = new Date(c.time * 1000 + BD_UTC_OFFSET_MS).toISOString().slice(11, 16);
      gridLines.push(
        `<line x1="${cx.toFixed(1)}" y1="${padTop}" x2="${cx.toFixed(1)}" y2="${height - padBottom}" stroke="#111C30" stroke-width="1"/>`,
      );
      timeLabels.push(
        `<text x="${cx.toFixed(1)}" y="${height - padBottom + 13}" fill="#64748B" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-size="9">${tStr}</text>`,
      );
    }
  });

  // Locate target settlement candle for golden highlight box
  let highlightIdx = candles.findIndex((c) => c.time >= params.targetCandleTime);
  if (highlightIdx === -1) highlightIdx = candles.length - 1;

  const candleNodes: string[] = [];
  candles.forEach((c, idx) => {
    const cx = padLeft + idx * stepX + stepX / 2;
    const isUp = c.close >= c.open;
    const color = isUp ? '#10B981' : '#F43F5E';
    const highY = yOf(c.high);
    const lowY = yOf(c.low);
    const openY = yOf(c.open);
    const closeY = yOf(c.close);
    const bodyTop = Math.min(openY, closeY);
    const bodyH = Math.max(1.5, Math.abs(closeY - openY));

    candleNodes.push(
      `<line x1="${cx.toFixed(1)}" y1="${highY.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="1.2"/>`,
      `<rect x="${(cx - candleW / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${candleW.toFixed(1)}" height="${bodyH.toFixed(1)}" fill="${color}" rx="0.8"/>`,
    );
  });

  const buildEmaPath = (series: number[]) => {
    const pts: string[] = [];
    series.forEach((val, idx) => {
      if (!Number.isFinite(val)) return;
      const cx = padLeft + idx * stepX + stepX / 2;
      const cy = yOf(val);
      pts.push(`${pts.length === 0 ? 'M' : 'L'}${cx.toFixed(1)},${cy.toFixed(1)}`);
    });
    return pts.join(' ');
  };

  const ema9Path = buildEmaPath(ema9Slice);
  const ema21Path = buildEmaPath(ema21Slice);

  const hx = padLeft + highlightIdx * stepX + stepX / 2;
  const boxW = Math.max(12, candleW + 6);
  const entryY = yOf(params.entryPrice);
  const exitY = yOf(params.exitPrice);
  const watermarkY = padTop + chartH / 2 + 8;
  const watermarkX = padLeft + chartW / 2;
  const arrowMark = params.direction === 'CALL' ? '▲' : '▼';

  const isWin = params.outcomeLabel === 'WIN' || params.outcomeLabel === 'MTG 1 WIN';
  const celebrationLayer = isWin
    ? `<g opacity="0.85">
    <circle cx="${width - 186}" cy="16" r="2.2" fill="#FACC15"/>
    <circle cx="${width - 196}" cy="28" r="1.4" fill="#34D399"/>
    <circle cx="${width - 12}" cy="12" r="2" fill="#FACC15"/>
    <circle cx="${hx.toFixed(1)}" cy="${(padTop + 10).toFixed(1)}" r="2.5" fill="#FACC15"/>
    <circle cx="${(hx - 14).toFixed(1)}" cy="${(padTop + 18).toFixed(1)}" r="1.6" fill="#34D399"/>
    <circle cx="${(hx + 14).toFixed(1)}" cy="${(padTop + 18).toFixed(1)}" r="1.6" fill="#FACC15"/>
  </g>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="resHdrGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#091122"/>
      <stop offset="60%" stop-color="#101D36"/>
      <stop offset="100%" stop-color="${isWin ? '#062C22' : params.outcomeLabel === 'LOSS' ? '#2A0B18' : '#261D08'}"/>
    </linearGradient>
    <linearGradient id="resBgGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#060A14"/>
      <stop offset="100%" stop-color="#04070D"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#resBgGrad)"/>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="${outcomeColor}" stroke-opacity="0.55" stroke-width="1.5"/>
  <rect x="0" y="0" width="${width}" height="46" fill="url(#resHdrGrad)"/>
  <line x1="0" y1="46" x2="${width}" y2="46" stroke="${outcomeColor}" stroke-opacity="0.65" stroke-width="1.3"/>
  <text x="16" y="19" fill="#F8FAFC" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="12">${escapeXml(params.marketName)} · TF: ${escapeXml(params.timeframeLabel.toUpperCase())}</text>
  <text x="16" y="36" fill="${dirColor}" font-family="DejaVu Sans Mono, monospace" font-weight="700" font-size="11">${arrowMark} ${params.direction} · ENTRY ${params.entryPrice.toFixed(params.precision)}</text>
  <rect x="${width - 178}" y="8" width="162" height="28" fill="${outcomeColor}" fill-opacity="0.2" stroke="${outcomeColor}" stroke-width="1.1" rx="6"/>
  <text x="${width - 97}" y="26" fill="${outcomeColor}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="13">${isWin ? `★ ${escapeXml(params.outcomeLabel)} ★` : escapeXml(params.outcomeLabel)}</text>
  <text x="${watermarkX.toFixed(1)}" y="${watermarkY.toFixed(1)}" fill="#94A3B8" opacity="0.06" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="26" letter-spacing="3">TRADER EYASIN X PRO</text>
  ${gridLines.join('\n  ')}
  <rect x="${(hx - boxW / 2).toFixed(1)}" y="${padTop}" width="${boxW.toFixed(1)}" height="${chartH}" fill="${isWin ? '#10B981' : '#EAB308'}" fill-opacity="0.11" stroke="${isWin ? '#FACC15' : '#EAB308'}" stroke-width="1.5" rx="2"/>
  ${ema21Path ? `<path d="${ema21Path}" fill="none" stroke="#F59E0B" stroke-width="1.3" opacity="0.85"/>` : ''}
  ${ema9Path ? `<path d="${ema9Path}" fill="none" stroke="#22D3EE" stroke-width="1.5" opacity="0.95"/>` : ''}
  ${candleNodes.join('\n  ')}
  ${timeLabels.join('\n  ')}
  <line x1="${padLeft}" y1="${entryY.toFixed(1)}" x2="${width - padRight}" y2="${entryY.toFixed(1)}" stroke="#94A3B8" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>
  <line x1="${padLeft}" y1="${exitY.toFixed(1)}" x2="${width - padRight}" y2="${exitY.toFixed(1)}" stroke="#0EA5E9" stroke-width="1.2" stroke-dasharray="2 2"/>
  <rect x="${width - padRight + 2}" y="${(exitY - 9).toFixed(1)}" width="${padRight - 6}" height="18" fill="#0284C7" rx="2"/>
  <text x="${width - padRight + 6}" y="${(exitY + 3.5).toFixed(1)}" fill="#F0F9FF" font-family="DejaVu Sans Mono, monospace" font-weight="700" font-size="10">${params.exitPrice.toFixed(params.precision)}</text>
  <text x="${hx.toFixed(1)}" y="${Math.min(height - padBottom - 4, Math.max(padTop + 12, entryY + 12)).toFixed(1)}" fill="#FACC15" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="11">${arrowMark}</text>
  ${celebrationLayer}
  <line x1="0" y1="${height - 24}" x2="${width}" y2="${height - 24}" stroke="#1E293B"/>
  <text x="16" y="${height - 8}" fill="#64748B" font-family="DejaVu Sans Mono, monospace" font-size="10">Developed by @tradereyasin7 · ID ${escapeXml(params.signalId)}</text>
  <text x="${width - 16}" y="${height - 8}" fill="${outcomeColor}" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-weight="700" font-size="10">EXIT ${params.exitPrice.toFixed(params.precision)} · ${escapeXml(params.outcomeLabel)}</text>
</svg>`;
}
