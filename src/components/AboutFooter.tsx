import type { AppLang } from '../i18n';

interface Props {
  lang: AppLang;
  onChangeLang: (lang: AppLang) => void;
}

export function AboutFooter({ lang, onChangeLang }: Props) {
  return (
    <footer className="border-t border-slate-800/80 bg-[#05080F] mt-10 pb-24 lg:pb-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-400">
        <div className="space-y-1">
          <div className="font-display font-semibold text-slate-200 tracking-wide">TRADER EYASIN X PRO</div>
          <p className="text-[11px] text-slate-500">
            {lang === 'bn'
              ? 'মাল্টি-মার্কেট ইন্টেলিজেন্ট অ্যানালাইসিস সিস্টেম · ক্যালিব্রেটেড স্কোর কোনো নিশ্চিত ফলাফল নয়।'
              : 'Multi-Market Intelligent Analysis System · Calibrated technical scores do not guarantee trading outcomes.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#0B1221] border border-slate-800">
            <button
              type="button"
              onClick={() => onChangeLang('en')}
              className={`min-h-[32px] px-2.5 text-xs font-medium rounded-md transition-colors ${
                lang === 'en' ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onChangeLang('bn')}
              className={`min-h-[32px] px-2.5 text-xs font-medium rounded-md transition-colors ${
                lang === 'bn' ? 'bg-cyan-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              বাংলা
            </button>
          </div>

          <div className="font-mono text-xs text-slate-300 flex flex-wrap items-center gap-2">
            <span className="text-slate-500">CONTRACT DEVELOPER:</span>
            <a
              href="https://t.me/tradereyasin7"
              target="_blank"
              rel="noopener noreferrer"
              className="text-cyan-300 hover:underline font-semibold"
            >
              👨‍💻 @tradereyasin7
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
