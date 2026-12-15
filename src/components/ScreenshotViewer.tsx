import { Download } from 'lucide-react';
import { useMemo } from 'react';

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export async function downloadScreenshotPng(svg: string, filename: string): Promise<void> {
  const img = new Image();
  const url = svgToDataUrl(svg);
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load SVG for export'));
    img.src = url;
  });

  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#05080F';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const pngUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = pngUrl;
  a.download = `${filename}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function ScreenshotViewer({
  svg,
  title,
  filename,
}: {
  svg: string;
  title: string;
  filename: string;
}) {
  const src = useMemo(() => (svg ? svgToDataUrl(svg) : ''), [svg]);

  if (!src) return null;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-400">Market Screenshot Snapshot</span>
        <button
          type="button"
          onClick={() => void downloadScreenshotPng(svg, filename)}
          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium text-cyan-300 bg-[#0F192E] border border-cyan-500/25 rounded-lg hover:bg-cyan-500/10 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Save PNG</span>
        </button>
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-800/90 bg-[#05080F]">
        <img
          src={src}
          alt={title}
          referrerPolicy="no-referrer"
          className="block w-full h-auto object-contain"
        />
      </div>
    </div>
  );
}
