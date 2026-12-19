import { useState } from 'react';
import { Check, ExternalLink, Send } from 'lucide-react';
import { api } from '../api';
import type { TranslationDict } from '../i18n';
import { formatBdDateTime } from '../time';
import type { PaymentRecord, UserProfile } from '../types';

interface Props {
  user: UserProfile;
  payments: PaymentRecord[];
  t: TranslationDict;
  onPaymentSubmitted: (payment: PaymentRecord) => void;
}

const INCLUDED_FEATURES = [
  'Unlimited Mini App access',
  'Unlimited market scanning access',
  'Auto analysis signal access',
  'Manual signal access',
  'Future analysis access',
  'Market screenshots',
  'Signal history',
  'Performance statistics',
];

export function MembershipView({ user, payments, t, onPaymentSubmitted }: Props) {
  const [selectedPlan, setSelectedPlan] = useState<'WEEKLY' | 'MONTHLY'>('MONTHLY');
  const [referenceCode, setReferenceCode] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await api.requestMembership({
        plan: selectedPlan,
        reference_code: referenceCode.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      onPaymentSubmitted(res.payment);
      setReferenceCode('');
      setNotes('');
      setFeedback(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit activation request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Current Subscription Status */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-slate-50">{t.membershipTitle}</h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Subscription expiry and feature access are strictly enforced on the backend.
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-300">
            Status: <span className="text-cyan-300 font-semibold">{user.membership_status === 'NONE' ? 'FREE' : user.membership_status}</span> · Plan:{' '}
            {user.membership_plan === 'NONE' ? 'FREE' : user.membership_plan}
          </div>
        </div>
        <div className="rounded-xl bg-[#05080F] border border-slate-800 p-3 text-xs text-slate-300 font-mono tabular-nums">
          FREE PLAN: 5 Live Signals / day · 2 Future Signals / day (Resets daily at 00:00 UTC+6)
        </div>
        <p className="text-xs text-slate-500">
          Unlimited means no artificial per-user signal quota during an active subscription, subject to reasonable API
          and infrastructure limits.
        </p>
      </section>

      {/* Plans Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(
          [
            {
              id: 'WEEKLY' as const,
              title: 'WEEKLY PLAN',
              audience: 'For short-term active sessions',
              price: '$7',
              duration: '7 days',
            },
            {
              id: 'MONTHLY' as const,
              title: 'MONTHLY PLAN',
              audience: 'For full-cycle multi-market traders',
              price: '$15',
              duration: '30 days',
            },
          ] as const
        ).map((plan) => {
          const isSelected = selectedPlan === plan.id;
          return (
            <div
              key={plan.id}
              className={`rounded-2xl border p-5 sm:p-6 flex flex-col justify-between gap-5 transition-colors ${
                isSelected ? 'border-cyan-400/70 bg-[#0F192E]' : 'border-slate-800/80 bg-[#0B1221]'
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-mono text-cyan-300">{plan.title}</div>
                    <div className="text-xs text-slate-400 mt-0.5">{plan.audience}</div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <div className="text-2xl font-bold text-slate-50">{plan.price}</div>
                    <div className="text-xs text-slate-400">{plan.duration}</div>
                  </div>
                </div>

                <ul className="space-y-2 text-xs text-slate-300">
                  {INCLUDED_FEATURES.map((feat) => (
                    <li key={feat} className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={() => setSelectedPlan(plan.id)}
                className={`w-full min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                  isSelected
                    ? 'bg-cyan-500 text-slate-950'
                    : 'bg-[#05080F] border border-slate-700 text-slate-200 hover:border-cyan-500/60'
                }`}
              >
                {isSelected ? `Selected: ${plan.title}` : `Select ${plan.title}`}
              </button>
            </div>
          );
        })}
      </div>

      {/* Activation Request Form (No Fake Instant Confirmation) */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">{t.submitRequestTitle}</h2>
            <p className="text-xs text-slate-400 mt-1">
              Payments are verified manually by the administrator (payment gateway integration remains configurable).
            </p>
          </div>
          <a
            href="https://t.me/tradereyasin7"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-cyan-500/30 bg-[#05080F] text-cyan-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:bg-cyan-500/10"
          >
            <span>👨‍💻 Message @tradereyasin7</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <form onSubmit={(e) => void handleRequestSubmit(e)} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">Payment Reference / TxID (Optional)</label>
            <input
              type="text"
              value={referenceCode}
              onChange={(e) => setReferenceCode(e.target.value)}
              placeholder="e.g. USDT TXID or Telegram receipt ref"
              maxLength={80}
              className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">Notes for Admin (Optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Paid via Binance Pay"
              maxLength={200}
              className="w-full min-h-[44px] px-3 rounded-lg bg-[#05080F] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="sm:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="text-xs font-mono text-slate-400">
              Selected: {selectedPlan} ({selectedPlan === 'WEEKLY' ? '$7 · 7 days' : '$15 · 30 days'}) · Your TG ID:{' '}
              {user.telegram_id}
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-60 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? 'Submitting...' : t.submitVerification}</span>
            </button>
          </div>
        </form>

        {feedback && (
          <div className="text-xs text-emerald-300 bg-[#05080F] border border-emerald-500/30 rounded-xl p-3">
            {feedback}
          </div>
        )}
        {errorMsg && (
          <div className="text-xs text-rose-300 bg-[#05080F] border border-rose-500/30 rounded-xl p-3">
            {errorMsg}
          </div>
        )}
      </section>

      {/* User's Payment Ledger */}
      <section className="rounded-2xl border border-slate-800/80 bg-[#0B1221] p-5 sm:p-6 space-y-3">
        <h2 className="text-base font-semibold text-slate-100">{t.paymentLedger}</h2>
        {payments.length === 0 ? (
          <div className="text-xs text-slate-400">No payment or activation records logged yet.</div>
        ) : (
          <div className="divide-y divide-slate-800/70 font-mono text-xs tabular-nums">
            {payments.map((p) => (
              <div key={p.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="text-slate-200 font-semibold">
                    {p.plan} · ${p.amount_usd} · {p.duration_days}d
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {p.reference_code ? `Ref: ${p.reference_code} · ` : ''}
                    {formatBdDateTime(p.created_at)}
                  </div>
                </div>
                <span
                  className={
                    p.status === 'ACTIVATED' || p.status === 'EXTENDED'
                      ? 'text-emerald-400 font-semibold'
                      : p.status === 'REJECTED'
                        ? 'text-rose-400 font-semibold'
                        : 'text-amber-400 font-semibold'
                  }
                >
                  {p.status.replace(/_/g, ' ')}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
