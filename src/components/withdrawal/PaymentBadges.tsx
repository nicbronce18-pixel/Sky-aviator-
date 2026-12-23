import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Clock3,
  Coins,
  Copy,
  CreditCard,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import React, { useState } from 'react';
import type { UnifiedTxStatus } from '../../shared/walletFormatting';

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
        className={`${box} bg-gradient-to-br from-amber-400/20 to-amber-600/10 border border-amber-400/35 text-amber-300 flex items-center justify-center shrink-0`}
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

export const StatusPill: React.FC<{ status: UnifiedTxStatus }> = ({ status }) => {
  if (status === 'SUCCESS') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/18 text-emerald-300 border border-emerald-400/40 whitespace-nowrap shrink-0">
        <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
        <span>SUCCESS</span>
      </span>
    );
  }
  if (status === 'FAILED') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-rose-500/18 text-rose-300 border border-rose-400/40 whitespace-nowrap shrink-0">
        <XCircle className="w-3 h-3 text-rose-400 shrink-0" />
        <span>FAILED</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-amber-500/16 text-amber-300 border border-amber-400/40 whitespace-nowrap shrink-0">
      <span className="av-pending-ring shrink-0" aria-hidden="true" />
      <span>PENDING</span>
    </span>
  );
};

export const CopyRefPill: React.FC<{ referenceCode: string; labelPrefix?: string }> = ({
  referenceCode,
  labelPrefix,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(referenceCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      try {
        const el = document.createElement('textarea');
        el.value = referenceCode;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.left = '-9999px';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch {
        setCopied(false);
      }
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={`Copy reference ${referenceCode}`}
      title="Copy reference ID"
      className={`av-btn-press inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-mono text-[10px] font-semibold tracking-wide transition-colors ${
        copied
          ? 'bg-emerald-500/18 border-emerald-400/45 text-emerald-300'
          : 'bg-white/[0.06] hover:bg-white/[0.11] border-white/12 text-zinc-200'
      }`}
    >
      {labelPrefix && <span className="text-zinc-400 font-sans font-semibold">{labelPrefix}</span>}
      <span className="tabular-nums truncate max-w-[130px]">{copied ? 'Copied' : referenceCode}</span>
      {copied ? (
        <Check className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
      ) : (
        <Copy className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
      )}
    </button>
  );
};

export const WalletShimmerList: React.FC<{ count?: number }> = ({ count = 3 }) => (
  <div className="space-y-2.5" aria-busy="true" aria-label="Loading transactions">
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="av-frosted-row rounded-2xl p-3.5 flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl av-shimmer shrink-0" />
        <div className="flex-1 space-y-2">
          <div className="h-3.5 w-32 rounded av-shimmer" />
          <div className="h-2.5 w-44 rounded av-shimmer" />
        </div>
        <div className="space-y-2 flex flex-col items-end">
          <div className="h-4 w-20 rounded av-shimmer" />
          <div className="h-4 w-16 rounded-full av-shimmer" />
        </div>
      </div>
    ))}
  </div>
);

export interface WalletToastItem {
  id: string;
  tone: 'success' | 'pending' | 'failed';
  title: string;
  message: string;
}

export const WalletToastStack: React.FC<{
  toasts: WalletToastItem[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      data-testid="wallet-toast-stack"
      className="fixed top-16 right-3 sm:right-5 z-[80] flex flex-col gap-2 w-[calc(100vw-24px)] max-w-[340px] pointer-events-none"
    >
      {toasts.map((toast) => {
        const toneClasses =
          toast.tone === 'success'
            ? 'border-emerald-400/40 bg-[#0D1914]/92'
            : toast.tone === 'failed'
              ? 'border-rose-400/45 bg-[#1B0F13]/92'
              : 'border-amber-400/40 bg-[#1A160C]/92';
        return (
          <div
            key={toast.id}
            role="status"
            className={`av-toast-enter pointer-events-auto rounded-2xl border backdrop-blur-xl px-3.5 py-3 shadow-2xl flex items-start gap-2.5 ${toneClasses}`}
          >
            {toast.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : toast.tone === 'failed' ? (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <span className="av-pending-ring shrink-0 mt-1.5" aria-hidden="true" />
            )}
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-white leading-tight">{toast.title}</div>
              <div className="text-[11px] text-zinc-300 mt-0.5 leading-snug break-words">
                {toast.message}
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => onDismiss(toast.id)}
              className="text-zinc-400 hover:text-white transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

export const TransferProcessingView: React.FC<{
  kind: 'upi' | 'bank';
  flow?: 'withdrawal' | 'deposit';
  amountFormatted: string;
  destination: string;
}> = ({ kind, flow = 'withdrawal', amountFormatted, destination }) => {
  const heading =
    flow === 'deposit'
      ? kind === 'upi'
        ? 'Verifying UPI Deposit'
        : 'Verifying Bank Deposit'
      : kind === 'upi'
        ? 'Verifying UPI Payout Request'
        : 'Verifying Bank Transfer Request';

  return (
    <div
      data-testid={`${kind}-${flow}-processing-screen`}
      className="av-page-enter av-frosted-row rounded-2xl p-6 text-center space-y-5"
    >
      <div className="relative w-28 h-28 mx-auto flex items-center justify-center">
        <div className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-[#E51937] border-r-[#E51937]/60 av-spin-slow" />
        <div className="absolute inset-2.5 rounded-full border-[2px] border-transparent border-b-amber-400 border-l-amber-400/50 av-spin-reverse" />
        <div className="relative w-16 h-16 rounded-2xl bg-[#111319] border border-white/15 flex items-center justify-center shadow-[0_0_24px_rgba(229,25,55,0.22)]">
          {kind === 'upi' ? (
            <div className="w-12 h-10 rounded-lg bg-[#F5F6FA] flex items-center justify-center">
              <UpiWordmark size="md" />
            </div>
          ) : (
            <Building2 className="w-8 h-8 text-amber-300" />
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-amber-300">
          {heading}
        </div>
        <div className="font-mono-tabular tabular-nums text-2xl font-extrabold text-white">
          {amountFormatted}
        </div>
        <p className="text-xs text-zinc-400">
          Validating reference &amp; destination{' '}
          <span className="font-mono text-zinc-200">{destination}</span>
        </p>
      </div>

      <div className="flex items-center justify-center gap-2 text-[11px] text-zinc-300 bg-white/[0.04] border border-white/10 rounded-xl px-3.5 py-2.5">
        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
        <span>Securing transaction &amp; verifying duplicate guards...</span>
      </div>
    </div>
  );
};

export const TransferResultView: React.FC<{
  status: 'pending' | 'failed' | 'success';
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
  const isSuccess = status === 'success';
  const isPending = status === 'pending';
  const mappedStatus: UnifiedTxStatus = isSuccess ? 'SUCCESS' : isPending ? 'PENDING' : 'FAILED';

  return (
    <div
      data-testid={
        isSuccess
          ? 'wallet-success-screen'
          : isPending
            ? 'withdrawal-pending-screen'
            : 'withdrawal-failed-screen'
      }
      className={`av-page-enter av-frosted-row rounded-2xl p-6 text-center space-y-5 ${
        isSuccess
          ? 'border-emerald-400/35'
          : isPending
            ? 'border-amber-400/35'
            : 'border-rose-400/45 av-shake'
      }`}
    >
      <div
        className={`av-pop-in w-20 h-20 rounded-full mx-auto flex items-center justify-center border ${
          isSuccess
            ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-300 shadow-[0_0_32px_rgba(16,185,129,0.22)]'
            : isPending
              ? 'bg-amber-500/12 border-amber-400/45 text-amber-300 shadow-[0_0_32px_rgba(245,197,66,0.2)]'
              : 'bg-rose-500/15 border-rose-400/50 text-rose-300 shadow-[0_0_32px_rgba(229,25,55,0.25)]'
        }`}
      >
        {isSuccess ? (
          <CheckCircle2 className="w-10 h-10" />
        ) : isPending ? (
          <Clock3 className="w-10 h-10" />
        ) : (
          <XCircle className="w-10 h-10" />
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex justify-center">
          <StatusPill status={mappedStatus} />
        </div>
        <h3 className="font-display text-xl font-extrabold text-white pt-1">{title}</h3>
        <p className="text-xs text-zinc-400 max-w-sm mx-auto leading-relaxed">{subtitle}</p>
      </div>

      {(isPending || isSuccess) && referenceCode && requestedAmount !== undefined && (
        <div className="bg-black/45 border border-white/10 rounded-xl p-4 space-y-2.5 text-xs text-left">
          <div className="flex justify-between items-center gap-2">
            <span className="text-zinc-400">Reference ID</span>
            <CopyRefPill referenceCode={referenceCode} />
          </div>
          <div className="flex justify-between items-center">
            <span className="text-zinc-400">Amount</span>
            <span className="font-mono-tabular tabular-nums font-semibold text-white">
              ₹{requestedAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          {fee !== undefined && fee > 0 && (
            <div className="flex justify-between items-center">
              <span className="text-zinc-400">Processing Fee (5%)</span>
              <span className="font-mono-tabular tabular-nums font-semibold text-rose-300">
                -₹{fee.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
          )}
          <div className="pt-2.5 border-t border-white/10 flex justify-between items-center">
            <span className="font-bold text-white">Net Amount</span>
            <span className="font-mono-tabular tabular-nums text-base font-extrabold text-emerald-300">
              ₹{(netAmount ?? requestedAmount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        </div>
      )}

      {!isPending && !isSuccess && errorMessage && (
        <div className="bg-rose-500/12 border border-rose-400/40 rounded-xl px-4 py-3 text-xs font-semibold text-rose-200">
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 pt-1">
        <button
          type="button"
          onClick={onSecondary}
          className="av-btn-press py-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs font-bold text-zinc-200 transition-colors"
        >
          {secondaryLabel}
        </button>
        <button
          type="button"
          onClick={onPrimary}
          className="av-btn-press py-3 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 text-xs font-extrabold text-white shadow-lg shadow-[#E51937]/25 transition-all"
        >
          {primaryLabel}
        </button>
      </div>
    </div>
  );
};
