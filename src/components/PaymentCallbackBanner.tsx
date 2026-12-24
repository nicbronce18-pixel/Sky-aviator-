import { AlertCircle, CheckCircle2, Loader2, RefreshCw, X } from 'lucide-react';
import React from 'react';
import { usePaymentFlow, type VerifiedPaymentResult } from '../hooks/usePaymentFlow';

interface PaymentCallbackBannerProps {
  sessionKey?: string;
  onPaymentVerified?: (payload: VerifiedPaymentResult) => void;
}

/**
 * Global non-blocking payment verification watcher.
 * Captures redirect callback parameters (e.g., after 3DS / UPI / reload),
 * cleans the URL via `history.replaceState()` without reloading, and
 * verifies payment status authoritatively against the backend server.
 */
export const PaymentCallbackBanner: React.FC<PaymentCallbackBannerProps> = ({
  sessionKey,
  onPaymentVerified,
}) => {
  const flow = usePaymentFlow({
    sessionKey,
    autoResumeOnMount: true,
    onPaymentVerified,
  });

  if (flow.state === 'idle' || flow.state === 'creating_order') return null;

  const isSuccess = flow.state === 'succeeded';
  const isError = flow.state === 'failed';
  const isPendingOrVerifying =
    flow.state === 'verifying' || flow.state === 'pending' || flow.state === 'awaiting_payment';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live="polite"
      data-testid="payment-callback-banner"
      data-payment-state={flow.state}
      className={`fixed top-16 right-4 z-[135] w-[min(360px,calc(100vw-2rem))] rounded-2xl border px-4 py-3 shadow-2xl backdrop-blur-xl transition-all ${
        isSuccess
          ? 'bg-emerald-950/90 border-emerald-400/40 text-emerald-100'
          : isError
            ? 'bg-rose-950/90 border-rose-400/40 text-rose-100'
            : 'bg-[#12161E]/92 border-white/15 text-zinc-100'
      }`}
    >
      <div className="flex items-start gap-2.5">
        {isPendingOrVerifying ? (
          <Loader2 className="w-4 h-4 shrink-0 mt-0.5 text-[#F5C542] animate-spin" />
        ) : isSuccess ? (
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
        ) : (
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
        )}

        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-xs font-extrabold tracking-wide uppercase">
            {flow.state === 'verifying'
              ? 'Verifying Payment'
              : flow.state === 'succeeded'
                ? 'Payment Confirmed'
                : flow.state === 'failed'
                  ? 'Payment Failed'
                  : flow.state === 'cancelled'
                    ? 'Payment Cancelled'
                    : 'Payment Pending'}
          </p>
          {flow.statusText && (
            <p className="text-[11px] leading-relaxed opacity-90 break-words">{flow.statusText}</p>
          )}
          {isPendingOrVerifying && flow.draft?.orderId && (
            <button
              type="button"
              data-testid="payment-banner-check-btn"
              disabled={flow.isChecking}
              onClick={() => void flow.checkStatusNow()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${flow.isChecking ? 'animate-spin' : ''}`} />
              <span>{flow.isChecking ? 'Checking…' : 'Check Status'}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          aria-label="Dismiss payment status"
          onClick={flow.resetFlow}
          className="w-6 h-6 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
