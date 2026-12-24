import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { usePaymentFlow, type VerifiedPaymentResult } from '../hooks/usePaymentFlow';
import {
  RazorpayUpiCheckoutSheet,
  type RazorpaySheetOrder,
} from './RazorpayUpiCheckoutSheet';

interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayFailureResponse {
  error?: {
    code?: string;
    description?: string;
    reason?: string;
  };
}

interface RazorpayInstance {
  open: () => void;
  on: (event: 'payment.failed', callback: (resp: RazorpayFailureResponse) => void) => void;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
  };
  theme?: {
    color?: string;
  };
  method?: {
    upi?: boolean;
    card?: boolean;
    netbanking?: boolean;
    wallet?: boolean;
  };
  config?: {
    display?: {
      blocks?: Record<
        string,
        {
          name: string;
          instruments: Array<{
            method: string;
            flows?: Array<'qr' | 'intent' | 'collect'>;
          }>;
        }
      >;
      sequence?: string[];
      preferences?: {
        show_default_blocks?: boolean;
      };
    };
  };
  modal?: {
    ondismiss?: () => void;
  };
  handler: (response: RazorpaySuccessResponse) => void | Promise<void>;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

export type RazorpayVerifiedPayload = VerifiedPaymentResult;

interface RazorpayCheckoutButtonProps {
  amountInr: number;
  minAmountInr?: number;
  sessionKey?: string;
  userName?: string;
  userEmail?: string;
  receipt?: string;
  label?: string;
  disabled?: boolean;
  onPaymentVerified?: (payload: RazorpayVerifiedPayload) => void;
}

function ensureRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      if (window.Razorpay) {
        resolve(true);
        return;
      }
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  amountInr,
  minAmountInr = 100,
  sessionKey,
  userName,
  userEmail,
  receipt,
  label,
  disabled = false,
  onPaymentVerified,
}) => {
  const [launchingGateway, setLaunchingGateway] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const flow = usePaymentFlow({
    sessionKey,
    onPaymentVerified: (payload) => {
      setSheetOpen(false);
      setLaunchingGateway(false);
      onPaymentVerified?.(payload);
    },
  });

  const amountPaise = Math.round((Number.isFinite(amountInr) ? amountInr : 0) * 100);
  const isAmountValid =
    Number.isFinite(amountInr) &&
    amountInr >= minAmountInr &&
    amountInr <= 25000 &&
    amountPaise >= 100;

  const activeOrder = useMemo<RazorpaySheetOrder | null>(() => {
    if (!flow.draft?.orderId || !flow.draft.keyId) return null;
    return {
      orderId: flow.draft.orderId,
      amountPaise: flow.draft.amountPaise,
      currency: flow.draft.currency,
      keyId: flow.draft.keyId,
      receipt: flow.draft.receipt,
      mode: flow.draft.mode,
    };
  }, [flow.draft]);

  const handleCheckout = async () => {
    setValidationError(null);
    if (!isAmountValid) {
      setValidationError(
        `Enter a valid amount between ₹${minAmountInr.toLocaleString('en-IN')} and ₹25,000.`
      );
      return;
    }

    const order = await flow.createOrder({
      amountPaise,
      currency: 'INR',
      receipt,
    });
    if (order) {
      setSheetOpen(true);
    }
  };

  const handleLaunchRazorpay = async (preferredTab: 'upi' | 'other') => {
    if (!activeOrder) return;
    setLaunchingGateway(true);
    flow.markAwaitingPayment();
    try {
      const sdkLoaded = await ensureRazorpayScript();
      if (!sdkLoaded || !window.Razorpay) {
        flow.markFailed(
          'Unable to load Razorpay Checkout. Check your internet connection and try again.'
        );
        setLaunchingGateway(false);
        setSheetOpen(false);
        return;
      }

      const orderSnapshot = activeOrder;
      const rzp = new window.Razorpay({
        key: orderSnapshot.keyId,
        amount: orderSnapshot.amountPaise,
        currency: orderSnapshot.currency || 'INR',
        name: 'AeroVault Aviator',
        description: `Wallet Deposit (₹${(orderSnapshot.amountPaise / 100).toLocaleString('en-IN')})`,
        order_id: orderSnapshot.orderId,
        prefill: {
          ...(userName ? { name: userName } : {}),
          ...(userEmail ? { email: userEmail } : {}),
        },
        theme: { color: '#135AD8' },
        method: {
          upi: true,
          card: true,
          netbanking: true,
          wallet: true,
        },
        ...(preferredTab === 'upi'
          ? {
              config: {
                display: {
                  blocks: {
                    upi_qr: {
                      name: 'Scan UPI QR or Pay via App',
                      instruments: [{ method: 'upi', flows: ['qr', 'intent', 'collect'] }],
                    },
                  },
                  sequence: ['block.upi_qr'],
                  preferences: {
                    show_default_blocks: true,
                  },
                },
              },
            }
          : {}),
        modal: {
          ondismiss: () => {
            setLaunchingGateway(false);
            flow.markCancelled('Checkout closed. Checking status with server…');
          },
        },
        handler: async (response: RazorpaySuccessResponse) => {
          setSheetOpen(false);
          setLaunchingGateway(false);
          await flow.verifySignedPayment({
            orderId: response.razorpay_order_id,
            paymentId: response.razorpay_payment_id,
            signature: response.razorpay_signature,
          });
        },
      });

      rzp.on('payment.failed', (failure) => {
        const desc = failure?.error?.description || 'Payment failed. Please try another method.';
        flow.markFailed(desc);
        setLaunchingGateway(false);
        setSheetOpen(false);
      });

      rzp.open();
      setLaunchingGateway(false);
    } catch {
      flow.markFailed('Unable to open Razorpay Checkout. Please try again.');
      setLaunchingGateway(false);
      setSheetOpen(false);
    }
  };

  const displayMessage =
    validationError ||
    flow.statusText ||
    (flow.state === 'verifying'
      ? 'Verifying payment with server…'
      : flow.state === 'pending'
        ? 'Waiting for gateway confirmation…'
        : null);

  const tone: 'error' | 'success' | 'info' =
    validationError || flow.state === 'failed'
      ? 'error'
      : flow.state === 'succeeded'
        ? 'success'
        : 'info';

  const canManualCheck =
    Boolean(flow.draft?.orderId) &&
    (flow.state === 'awaiting_payment' || flow.state === 'pending' || flow.state === 'verifying');

  return (
    <div className="space-y-2.5" data-payment-state={flow.state}>
      <button
        type="button"
        data-testid="razorpay-pay-btn"
        disabled={disabled || flow.isBusy || !isAmountValid}
        onClick={() => void handleCheckout()}
        className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] text-white font-display font-extrabold text-sm shadow-lg shadow-[#E51937]/30 transition-all flex items-center justify-center gap-2 cursor-pointer"
      >
        {flow.state === 'creating_order' ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Creating Order…</span>
          </>
        ) : flow.state === 'verifying' ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Verifying Payment…</span>
          </>
        ) : (
          <>
            <CreditCard className="w-4 h-4" />
            <span>
              {label ||
                (isAmountValid
                  ? `Pay ₹${amountInr.toLocaleString('en-IN')} with Razorpay`
                  : `Pay with Razorpay (Min ₹${minAmountInr})`)}
            </span>
          </>
        )}
      </button>

      <div className="flex items-center justify-center gap-1.5 text-[10px] text-zinc-400">
        <ShieldCheck className="w-3.5 h-3.5 text-[#F5C542] shrink-0" />
        <span>Idempotent · Server-Verified · Zero Page Reload</span>
      </div>

      {displayMessage && (
        <div
          role={tone === 'error' ? 'alert' : 'status'}
          data-testid="razorpay-status-msg"
          className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold flex flex-col gap-2 border ${
            tone === 'error'
              ? 'bg-[#E51937]/15 border-[#E51937]/45 text-[#FF99A8]'
              : tone === 'success'
                ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                : 'bg-white/5 border-white/15 text-zinc-200'
          }`}
        >
          <div className="flex items-start gap-2">
            {tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
            ) : flow.state === 'verifying' || flow.isChecking ? (
              <Loader2 className="w-4 h-4 shrink-0 mt-0.5 text-[#F5C542] animate-spin" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  tone === 'error' ? 'text-[#FF4D67]' : 'text-zinc-300'
                }`}
              />
            )}
            <span className="break-words">{displayMessage}</span>
          </div>

          {canManualCheck && (
            <button
              type="button"
              data-testid="razorpay-check-status-btn"
              disabled={flow.isChecking}
              onClick={() => void flow.checkStatusNow()}
              className="self-start inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${flow.isChecking ? 'animate-spin' : ''}`} />
              <span>{flow.isChecking ? 'Checking…' : 'Check Status'}</span>
            </button>
          )}
        </div>
      )}

      <RazorpayUpiCheckoutSheet
        open={sheetOpen}
        order={activeOrder}
        serverStatus={flow.state === 'verifying' ? 'checking' : flow.state === 'failed' ? 'error' : 'working'}
        serverStatusText={flow.statusText || undefined}
        userName={userName}
        userEmail={userEmail}
        launchingGateway={launchingGateway}
        onClose={() => {
          setSheetOpen(false);
          setLaunchingGateway(false);
          flow.markCancelled('Checkout closed. Checking payment status…');
        }}
        onLaunchRazorpay={handleLaunchRazorpay}
      />
    </div>
  );
};
