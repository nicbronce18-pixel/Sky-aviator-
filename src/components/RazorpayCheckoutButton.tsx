import { AlertCircle, CheckCircle2, CreditCard, Loader2, ShieldCheck } from 'lucide-react';
import React, { useState } from 'react';
import type { WalletSummary } from '../shared/types';
import { authFetch } from '../lib/authApi';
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

export interface RazorpayVerifiedPayload {
  orderId: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  wallet?: WalletSummary;
}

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
  const [busy, setBusy] = useState(false);
  const [launchingGateway, setLaunchingGateway] = useState(false);
  const [activeOrder, setActiveOrder] = useState<RazorpaySheetOrder | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: 'error' | 'info' | 'success';
    text: string;
  } | null>(null);

  const amountPaise = Math.round((Number.isFinite(amountInr) ? amountInr : 0) * 100);
  const isAmountValid =
    Number.isFinite(amountInr) &&
    amountInr >= minAmountInr &&
    amountInr <= 25000 &&
    amountPaise >= 100;

  const handleCheckout = async () => {
    setStatusMessage(null);

    if (!isAmountValid) {
      setStatusMessage({
        tone: 'error',
        text: `Enter a valid amount between ₹${minAmountInr.toLocaleString('en-IN')} and ₹25,000.`,
      });
      return;
    }

    setBusy(true);
    try {
      const createRes = await authFetch('/api/create-order', {
        method: 'POST',
        sessionKey,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt,
        }),
      });

      const orderData = await createRes.json().catch(() => ({}));
      if (!createRes.ok || !orderData?.order_id) {
        setStatusMessage({
          tone: 'error',
          text:
            typeof orderData?.error === 'string'
              ? orderData.error
              : 'Could not create payment order. Please try again.',
        });
        setBusy(false);
        return;
      }

      const envKeyId =
        typeof import.meta.env.VITE_RAZORPAY_KEY_ID === 'string'
          ? import.meta.env.VITE_RAZORPAY_KEY_ID.trim()
          : '';
      const checkoutKey =
        (typeof orderData.key_id === 'string' && orderData.key_id.trim()) || envKeyId;

      if (!checkoutKey) {
        setStatusMessage({
          tone: 'error',
          text: 'Razorpay Key ID is not configured on the server yet.',
        });
        setBusy(false);
        return;
      }

      setActiveOrder({
        orderId: String(orderData.order_id),
        amountPaise: Number(orderData.amount),
        currency: String(orderData.currency || 'INR'),
        keyId: checkoutKey,
        receipt,
        mode:
          orderData.mode === 'live' || checkoutKey.startsWith('rzp_live_') ? 'live' : 'test',
      });
      setSheetOpen(true);
      setBusy(false);
    } catch {
      setStatusMessage({
        tone: 'error',
        text: 'Unable to start Razorpay Checkout. Please try again.',
      });
      setBusy(false);
    }
  };

  const handleLaunchRazorpay = async (preferredTab: 'upi' | 'other') => {
    if (!activeOrder) return;
    setLaunchingGateway(true);
    try {
      const sdkLoaded = await ensureRazorpayScript();
      if (!sdkLoaded || !window.Razorpay) {
        setStatusMessage({
          tone: 'error',
          text: 'Unable to load Razorpay Checkout. Check your internet connection and try again.',
        });
        setLaunchingGateway(false);
        setSheetOpen(false);
        return;
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionKey) headers['x-session-id'] = sessionKey;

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
            setStatusMessage({
              tone: 'info',
              text: 'Payment cancelled. No amount was charged.',
            });
          },
        },
        handler: async (response: RazorpaySuccessResponse) => {
          setSheetOpen(false);
          try {
            const verifyRes = await authFetch('/api/verify-payment', {
              method: 'POST',
              sessionKey,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = await verifyRes.json().catch(() => ({}));
            if (!verifyRes.ok || !verifyData?.verified) {
              setStatusMessage({
                tone: 'error',
                text:
                  typeof verifyData?.error === 'string'
                    ? verifyData.error
                    : 'Payment signature verification failed. Do not retry until checked.',
              });
              setBusy(false);
              return;
            }

            setStatusMessage({
              tone: 'success',
              text: `Payment verified (${response.razorpay_payment_id}). Wallet credited.`,
            });
            onPaymentVerified?.({
              orderId: response.razorpay_order_id,
              paymentId: response.razorpay_payment_id,
              amountPaise: orderSnapshot.amountPaise,
              currency: orderSnapshot.currency || 'INR',
              wallet: verifyData.wallet,
            });
          } catch {
            setStatusMessage({
              tone: 'error',
              text: 'Network error while verifying payment. Please contact support with your payment ID.',
            });
          } finally {
            setLaunchingGateway(false);
          }
        },
      });

      rzp.on('payment.failed', (failure) => {
        const desc = failure?.error?.description || 'Payment failed. Please try another method.';
        setStatusMessage({ tone: 'error', text: desc });
        setLaunchingGateway(false);
        setSheetOpen(false);
      });

      rzp.open();
      setLaunchingGateway(false);
    } catch {
      setStatusMessage({
        tone: 'error',
        text: 'Unable to open Razorpay Checkout. Please try again.',
      });
      setLaunchingGateway(false);
      setSheetOpen(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <button
        type="button"
        data-testid="razorpay-pay-btn"
        disabled={disabled || busy || !isAmountValid}
        onClick={handleCheckout}
        className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] text-white font-display font-extrabold text-sm shadow-lg shadow-[#E51937]/30 transition-all flex items-center justify-center gap-2"
      >
        {busy ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Opening Razorpay…</span>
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
        <span>UPI, Cards, Netbanking &amp; Wallets · HMAC-SHA256 Verified</span>
      </div>

      {statusMessage && (
        <div
          role={statusMessage.tone === 'error' ? 'alert' : 'status'}
          data-testid="razorpay-status-msg"
          className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold flex items-start gap-2 border ${
            statusMessage.tone === 'error'
              ? 'bg-[#E51937]/15 border-[#E51937]/45 text-[#FF99A8]'
              : statusMessage.tone === 'success'
                ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                : 'bg-white/5 border-white/15 text-zinc-200'
          }`}
        >
          {statusMessage.tone === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <AlertCircle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                statusMessage.tone === 'error' ? 'text-[#FF4D67]' : 'text-zinc-300'
              }`}
            />
          )}
          <span className="break-words">{statusMessage.text}</span>
        </div>
      )}
      <RazorpayUpiCheckoutSheet
        open={sheetOpen}
        order={activeOrder}
        serverStatus="working"
        userName={userName}
        userEmail={userEmail}
        launchingGateway={launchingGateway}
        onClose={() => {
          setSheetOpen(false);
          setLaunchingGateway(false);
        }}
        onLaunchRazorpay={handleLaunchRazorpay}
      />
    </div>
  );
};
