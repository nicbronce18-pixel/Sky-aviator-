import { Building2, Clock3, CreditCard, Coins, ShieldCheck, XCircle } from 'lucide-react';
import React from 'react';

export const UpiWordmark: React.FC<{ size?: 'sm' | 'md' | 'lg' }> = ({ size = 'md' }) => {
  const textSize =
    size === 'lg' ? 'text-[17px]' : size === 'sm' ? 'text-[11px]' : 'text-[13px]';
  const svgSize =
    size === 'lg' ? 'w-3 h-3.5' : size === 'sm' ? 'w-2 h-2.5' : 'w-2.5 h-3';

  return (
    <span
      className={`inline-flex items-center font-display font-black italic ${textSize} tracking-tighter text-[#2C313D] leading-none select-none`}
    >
      UPI
      <svg viewBox="0 0 10 12" className={`${svgSize} ml-[1px]`} aria-hidden="true">
        <path
          d="M1 1L6 6L1 11"
          fill="none"
          stroke="#F58220"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M4.2 1L9.2 6L4.2 11"
          fill="none"
          stroke="#E51937"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
};

export const MethodBadge: React.FC<{ kind: 'upi' | 'bank' | 'card' | 'crypto'; size?: 'sm' | 'md' }> = ({
  kind,
  size = 'md',
}) => {
  const box = size === 'sm' ? 'w-10 h-10 rounded-xl' : 'w-11 h-11 rounded-xl';
  if (kind === 'upi') {
    return (
      <div className={`${box} bg-[#F5F6FA] border border-white/25 flex items-center justify-center shrink-0 shadow-sm`}>
        <UpiWordmark size="md" />
      </div>
    );
  }
  if (kind === 'bank') {
    return (
      <div
        className={`${box} bg-gradient-to-br from-[#F5C542]/20 to-[#E51937]/15 border border-[#F5C542]/35 text-[#F5C542] flex items-center justify-center shrink-0`}
      >
        <Building2 className="w-5 h-5" />
      </div>
    );
  }
  if (kind === 'card') {
    return (
      <div
        className={`${box} bg-gradient-to-br from-sky-500/20 to-indigo-500/15 border border-sky-400/35 text-sky-300 flex items-center justify-center shrink-0`}
      >
        <CreditCard className="w-5 h-5" />
      </div>
    );
  }
  return (
    <div
      className={`${box} bg-gradient-to-br from-[#E51937]/20 to-[#B8102A]/15 border border-[#E51937]/35 text-[#FF6B81] flex items-center justify-center shrink-0`}
    >
      <Coins className="w-5 h-5" />
    </div>
  );
};

export const TransferProcessingView: React.FC<{
  kind: 'upi' | 'bank';
  amountFormatted: string;
  destination: string;
}> = ({ kind, amountFormatted, destination }) => {
  return (
    <div
      data-testid={`${kind}-processing-screen`}
      className="av-page-enter av-glass-card rounded-2xl p-6 text-center space-y-5"
    >
      <div className="relative w-28 h-28 mx-auto flex items-center justify-center">
        {/* Outer rotating crimson ring */}
        <div className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-[#E51937] border-r-[#E51937]/60 av-spin-slow" />
        {/* Inner counter-rotating gold ring */}
        <div className="absolute inset-2.5 rounded-full border-[2px] border-transparent border-b-[#F5C542] border-l-[#F5C542]/50 av-spin-reverse" />
        {/* Center emblem */}
        <div className="relative w-16 h-16 rounded-2xl bg-[#161013] border border-[#F5C542]/35 flex items-center justify-center shadow-[0_0_24px_rgba(229,25,55,0.3)]">
          {kind === 'upi' ? (
            <div className="w-12 h-10 rounded-lg bg-[#F5F6FA] flex items-center justify-center">
              <UpiWordmark size="md" />
            </div>
          ) : (
            <Building2 className="w-8 h-8 text-[#F5C542]" />
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#F5C542]">
          {kind === 'upi' ? 'Verifying UPI Payout Request' : 'Verifying Bank Transfer Request'}
        </div>
        <div className="font-mono-tabular text-2xl font-extrabold text-white">{amountFormatted}</div>
        <p className="text-xs text-zinc-400">
          Securing escrow &amp; validating destination{' '}
          <span className="font-mono-tabular text-zinc-200">{destination}</span>
        </p>
      </div>

      <div className="flex items-center justify-center gap-2 text-[11px] text-zinc-400 bg-black/35 border border-white/10 rounded-xl px-3.5 py-2.5">
        <ShieldCheck className="w-4 h-4 text-[#E51937] shrink-0" />
        <span>Checking fee math &amp; duplicate request guards...</span>
      </div>
    </div>
  );
};

export const TransferResultView: React.FC<{
  status: 'pending' | 'failed';
  kind: 'upi' | 'bank';
  title: string;
  subtitle: string;
  referenceCode?: string;
  requestedAmount?: number;
  fee?: number;
  netAmount?: number;
  errorMessage?: string;
  onPrimary: () => void;
  primaryLabel: string;
  onSecondary: () => void;
  secondaryLabel: string;
}> = ({
  status,
  title,
  subtitle,
  referenceCode,
  requestedAmount,
  fee,
  netAmount,
  errorMessage,
  onPrimary,
  primaryLabel,
  onSecondary,
  secondaryLabel,
}) => {
  const isPending = status === 'pending';
  return (
    <div
      data-testid={isPending ? 'withdrawal-pending-screen' : 'withdrawal-failed-screen'}
      className={`av-page-enter av-glass-card rounded-2xl p-6 text-center space-y-5 ${
        isPending ? 'border-[#F5C542]/40' : 'border-[#E51937]/50 av-shake'
      }`}
    >
      <div
        className={`av-pop-in w-20 h-20 rounded-full mx-auto flex items-center justify-center border ${
          isPending
            ? 'bg-[#F5C542]/12 border-[#F5C542]/45 text-[#F5C542] shadow-[0_0_32px_rgba(245,197,66,0.22)]'
            : 'bg-[#E51937]/15 border-[#E51937]/55 text-[#FF4D67] shadow-[0_0_32px_rgba(229,25,55,0.28)]'
        }`}
      >
        {isPending ? <Clock3 className="w-10 h-10" /> : <XCircle className="w-10 h-10" />}
      </div>

      <div className="space-y-1.5">
        <span
          className={`inline-flex items-center px-3 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-[0.18em] ${
            isPending
              ? 'bg-[#F5C542]/20 text-[#FFE08A] border border-[#F5C542]/40'
              : 'bg-[#E51937]/25 text-[#FF8598] border border-[#E51937]/45'
          }`}
        >
          {isPending ? 'PENDING VERIFICATION' : 'TRANSACTION FAILED'}
        </span>
        <h3 className="font-display text-xl font-extrabold text-white pt-1">{title}</h3>
        <p className="text-xs text-zinc-400 max-w-sm mx-auto leading-relaxed">{subtitle}</p>
      </div>

      {isPending && referenceCode && requestedAmount !== undefined && (
        <div className="bg-black/45 border border-white/10 rounded-xl p-4 space-y-2.5 text-xs text-left">
          <div className="flex justify-between items-center">
            <span className="text-zinc-400">Transaction ID</span>
            <span className="font-mono-tabular font-bold text-[#F5C542]">{referenceCode}</span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-zinc-400">Withdrawal Amount</span>
            <span className="font-mono-tabular font-semibold text-white">
              ₹{requestedAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-zinc-400">Processing Fee (5%)</span>
            <span className="font-mono-tabular font-semibold text-[#FF6B81]">
              -₹{(fee ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="pt-2.5 border-t border-white/10 flex justify-between items-center">
            <span className="font-bold text-white">Final Payout Amount</span>
            <span className="font-mono-tabular text-base font-extrabold text-[#F5C542]">
              ₹{(netAmount ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        </div>
      )}

      {!isPending && errorMessage && (
        <div className="bg-[#E51937]/12 border border-[#E51937]/40 rounded-xl px-4 py-3 text-xs font-semibold text-[#FF99A8]">
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 pt-1">
        <button
          type="button"
          onClick={onSecondary}
          className="py-3 rounded-xl bg-white/6 hover:bg-white/12 border border-white/12 text-xs font-bold text-zinc-200 transition-colors"
        >
          {secondaryLabel}
        </button>
        <button
          type="button"
          onClick={onPrimary}
          className="py-3 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 text-xs font-extrabold text-white shadow-lg shadow-[#E51937]/25 transition-all"
        >
          {primaryLabel}
        </button>
      </div>
    </div>
  );
};
