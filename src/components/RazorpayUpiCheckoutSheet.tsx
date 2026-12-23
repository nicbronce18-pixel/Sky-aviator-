import {
  ArrowLeft,
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Copy,
  CreditCard,
  Landmark,
  Loader2,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  User,
  Wallet,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  buildDynamicUpiLinks,
  getUpiAppUri,
  OFFICIAL_RECEIVER_UPI_ID,
} from '../shared/upiLinks';

const OFFICIAL_UPI_ID = OFFICIAL_RECEIVER_UPI_ID;

export interface RazorpaySheetOrder {
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string;
  receipt?: string;
  mode?: 'live' | 'test';
}

interface RazorpayUpiCheckoutSheetProps {
  open: boolean;
  order: RazorpaySheetOrder | null;
  serverStatus: 'working' | 'checking' | 'error';
  serverStatusText?: string;
  userName?: string;
  userEmail?: string;
  launchingGateway?: boolean;
  onClose: () => void;
  onLaunchRazorpay: (preferredTab: 'upi' | 'other') => void;
}

const UpiBadgeIcons: Array<{
  id: 'gpay' | 'phonepe' | 'paytm' | 'cred' | 'bhim' | 'amazon';
  label: string;
  bg: string;
  content: React.ReactNode;
}> = [
  {
    id: 'gpay',
    label: 'Google Pay',
    bg: 'bg-white border border-slate-200',
    content: (
      <span className="font-sans text-[11px] font-extrabold tracking-tight leading-none">
        <span className="text-[#4285F4]">G</span>
        <span className="text-[#34A853]">P</span>
        <span className="text-[#FBBC05]">a</span>
        <span className="text-[#EA4335]">y</span>
      </span>
    ),
  },
  {
    id: 'phonepe',
    label: 'PhonePe',
    bg: 'bg-[#5F259F]',
    content: <span className="text-white font-bold text-[15px] leading-none">पे</span>,
  },
  {
    id: 'paytm',
    label: 'Paytm',
    bg: 'bg-white border border-[#00BAF2]/45',
    content: (
      <span className="text-[8.5px] font-black tracking-tight leading-none">
        <span className="text-[#002E6E]">Pay</span>
        <span className="text-[#00BAF2]">tm</span>
      </span>
    ),
  },
  {
    id: 'cred',
    label: 'CRED',
    bg: 'bg-[#0C0C0E]',
    content: (
      <span className="text-[7px] font-black tracking-[0.06em] text-white leading-none">
        CRED
      </span>
    ),
  },
  {
    id: 'bhim',
    label: 'BHIM',
    bg: 'bg-white border border-slate-200',
    content: (
      <span className="inline-flex items-center -space-x-1">
        <span className="w-2.5 h-3.5 bg-[#F47920] [clip-path:polygon(0_0,100%_50%,0_100%)]" />
        <span className="w-2.5 h-3.5 bg-[#0A8A3E] [clip-path:polygon(0_0,100%_50%,0_100%)]" />
      </span>
    ),
  },
  {
    id: 'amazon',
    label: 'Amazon Pay',
    bg: 'bg-[#F3D5A5]/90 border border-[#D4A76A]/50',
    content: (
      <span className="flex flex-col items-center leading-none">
        <span className="text-[8px] font-black text-[#111827] tracking-tight">pay</span>
        <span className="w-4 h-1 border-b-[2px] border-[#111827] rounded-b-full -mt-0.5" />
      </span>
    ),
  },
];

export const RazorpayUpiCheckoutSheet: React.FC<RazorpayUpiCheckoutSheetProps> = ({
  open,
  order,
  serverStatus,
  serverStatusText,
  userName,
  userEmail,
  launchingGateway = false,
  onClose,
  onLaunchRazorpay,
}) => {
  const [activeTab, setActiveTab] = useState<'upi' | 'other'>('upi');
  const [secondsLeft, setSecondsLeft] = useState(300);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [showDetails, setShowDetails] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);

  const amountInr = order ? order.amountPaise / 100 : 0;
  const formattedAmount = amountInr.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  useEffect(() => {
    if (!open || !order) return;
    setActiveTab('upi');
    setSecondsLeft(300);
    setShowDetails(false);
  }, [open, order?.orderId]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose]);

  const upiLinks = useMemo(() => {
    if (!order || amountInr < 100 || amountInr > 25000) return null;
    try {
      return buildDynamicUpiLinks({
        amount: amountInr,
        orderRef: order.receipt || order.orderId,
        upiId: OFFICIAL_UPI_ID,
      });
    } catch {
      return null;
    }
  }, [order, amountInr]);

  useEffect(() => {
    if (!open || !upiLinks) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(upiLinks.upiUri, {
      width: 380,
      margin: 1,
      color: {
        dark: '#0B1220',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, upiLinks]);

  if (!open || !order || typeof document === 'undefined') return null;

  const timerLabel = `${String(Math.floor(secondsLeft / 60)).padStart(2, '0')}:${String(
    secondsLeft % 60
  ).padStart(2, '0')}`;

  const getAppHref = (id: (typeof UpiBadgeIcons)[number]['id']) => {
    if (!upiLinks) return undefined;
    return getUpiAppUri(upiLinks, id);
  };

  const handleCopyUpi = async () => {
    try {
      await navigator.clipboard.writeText(OFFICIAL_UPI_ID);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 1600);
    } catch {
      setCopiedUpi(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center bg-slate-950/65 backdrop-blur-[3px] animate-[fadeIn_160ms_ease-out]"
      role="dialog"
      aria-modal="true"
      aria-label="Razorpay UPI QR Checkout"
      data-testid="razorpay-upi-sheet"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[420px] max-h-[94vh] bg-white text-slate-900 rounded-t-[20px] sm:rounded-[20px] shadow-[0_24px_64px_rgba(0,0,0,0.45)] overflow-hidden flex flex-col">
        {/* Royal Blue Top Header */}
        <div className="bg-gradient-to-r from-[#0F52CC] via-[#135AD8] to-[#0B47B8] text-white px-4 pt-2 pb-3.5 shrink-0">
          <div className="w-10 h-1 rounded-full bg-white/40 mx-auto mb-2.5 sm:hidden" />
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back to deposit"
                className="w-8 h-8 rounded-full hover:bg-white/15 flex items-center justify-center transition-colors shrink-0"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>

              {/* Square Brand Logo Tile */}
              <div className="w-10 h-10 rounded-xl bg-white shadow-sm flex items-center justify-center shrink-0">
                <span className="font-display text-[15px] font-black tracking-tighter text-[#E51937] leading-none">
                  AV
                </span>
              </div>

              <div className="min-w-0">
                <div className="text-[16px] font-extrabold tracking-tight leading-tight truncate">
                  AeroVault Aviator
                </div>
                <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-blue-50">
                  <BadgeCheck className="w-3.5 h-3.5 text-[#34D399] fill-[#34D399]/20 shrink-0" />
                  <span className="truncate">Razorpay Verified</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowDetails((v) => !v)}
                aria-label="Toggle order details"
                title={userEmail || userName || 'Order details'}
                className="w-9 h-9 rounded-full bg-white/18 hover:bg-white/28 flex items-center justify-center transition-colors"
              >
                <User className="w-4 h-4" />
              </button>
              <button
                type="button"
                data-testid="razorpay-sheet-close"
                onClick={onClose}
                aria-label="Close checkout"
                className="w-9 h-9 rounded-full bg-white/18 hover:bg-white/28 flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Deep Navy Zero-Fee Banner */}
        <div className="bg-[#0B3C9A] text-white px-4 py-2 text-[12px] font-semibold flex items-center gap-2 shrink-0">
          <ShoppingCart className="w-3.5 h-3.5 text-blue-200 shrink-0" />
          <span>0% Charges Guaranteed !</span>
        </div>

        {/* Scrollable Sheet Body */}
        <div className="flex-1 overflow-y-auto px-4 pt-3.5 pb-4 space-y-3.5 bg-white">
          {/* Segmented Method Tabs */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl border border-slate-200 bg-slate-50/70">
            <button
              type="button"
              data-testid="rzp-tab-upi"
              onClick={() => setActiveTab('upi')}
              className={`h-10 rounded-lg px-2.5 flex items-center justify-center gap-1.5 text-[13px] font-bold transition-all ${
                activeTab === 'upi'
                  ? 'bg-[#EFF6FF] border border-[#93C5FD] text-[#1D4ED8] shadow-xs'
                  : 'border border-transparent text-slate-600 hover:bg-white/70'
              }`}
            >
              <span className="inline-flex items-center font-black italic text-[13px] tracking-tighter text-slate-700 leading-none">
                UPI
                <span className="ml-0.5 w-1.5 h-2.5 bg-[#0A8A3E] [clip-path:polygon(0_0,100%_50%,0_100%)]" />
              </span>
              <span>UPI QR</span>
            </button>

            <button
              type="button"
              data-testid="rzp-tab-other"
              onClick={() => setActiveTab('other')}
              className={`h-10 rounded-lg px-2.5 flex items-center justify-center gap-1.5 text-[13px] font-bold transition-all ${
                activeTab === 'other'
                  ? 'bg-[#ECFDF5] border border-[#6EE7B7] text-[#047857] shadow-xs'
                  : 'border border-transparent text-slate-600 hover:bg-white/70'
              }`}
            >
              <CreditCard className="w-4 h-4 text-[#10B981] shrink-0" />
              <span>Cards / Bank</span>
            </button>
          </div>

          {activeTab === 'upi' ? (
            <>
              {/* Title + Live Countdown Timer */}
              <div className="flex items-start justify-between gap-2 pt-0.5">
                <div>
                  <h2 className="text-[19px] font-extrabold text-slate-900 leading-tight">
                    UPI QR Payment
                  </h2>
                  <p className="text-[13px] font-medium text-slate-500 mt-0.5">
                    Scan &amp; Pay via UPI
                  </p>
                </div>

                <div
                  data-testid="razorpay-sheet-timer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-[12px] font-bold tabular-nums shrink-0"
                >
                  <Clock3 className="w-3.5 h-3.5 text-slate-500" />
                  <span>{timerLabel}</span>
                </div>
              </div>

              {/* Live Server Status Badge + Gateway Mode Indicator */}
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-testid="razorpay-server-badge"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-bold ${
                    serverStatus === 'working'
                      ? 'bg-[#DCFCE7] text-[#15803D]'
                      : serverStatus === 'checking'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      serverStatus === 'working'
                        ? 'bg-[#22C55E]'
                        : serverStatus === 'checking'
                          ? 'bg-amber-500 animate-pulse'
                          : 'bg-rose-500'
                    }`}
                  />
                  <span>
                    {serverStatusText ||
                      (serverStatus === 'working'
                        ? 'Server Is Working'
                        : serverStatus === 'checking'
                          ? 'Connecting to Razorpay…'
                          : 'Server Unavailable')}
                  </span>
                </span>

                <span
                  data-testid="razorpay-mode-badge"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-bold border ${
                    order.mode === 'live'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  {order.mode === 'live'
                    ? 'Live · Real Payment Only'
                    : 'Test Mode · Switch to rzp_live_ for real money'}
                </span>
              </div>

              {/* Main QR Scanner Card matching attached layout */}
              <div className="rounded-2xl bg-[#F4F7FC] border border-slate-200/80 p-3.5 grid grid-cols-[148px_1fr] gap-3.5 items-center">
                {/* Left: Crisp QR with Sky-Blue Corner Brackets */}
                <div className="relative w-[148px] h-[148px] bg-white rounded-xl p-2 shadow-sm flex items-center justify-center">
                  <span className="absolute -top-0.5 -left-0.5 w-5 h-5 border-t-[3px] border-l-[3px] border-[#38BDF8] rounded-tl-md pointer-events-none" />
                  <span className="absolute -top-0.5 -right-0.5 w-5 h-5 border-t-[3px] border-r-[3px] border-[#38BDF8] rounded-tr-md pointer-events-none" />
                  <span className="absolute -bottom-0.5 -left-0.5 w-5 h-5 border-b-[3px] border-l-[3px] border-[#38BDF8] rounded-bl-md pointer-events-none" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 border-b-[3px] border-r-[3px] border-[#38BDF8] rounded-br-md pointer-events-none" />

                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`UPI QR Code for ₹${formattedAmount}`}
                      data-testid="razorpay-sheet-qr"
                      className="w-full h-full object-contain rounded-[4px]"
                    />
                  ) : (
                    <Loader2 className="w-6 h-6 text-[#135AD8] animate-spin" />
                  )}
                </div>

                {/* Right: Heading + UPI App Icons + Subtext */}
                <div className="min-w-0 space-y-2.5">
                  <div className="text-[14px] font-bold text-slate-900 leading-snug">
                    Scan the QR using any UPI App
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {UpiBadgeIcons.map((app) => (
                      <a
                        key={app.id}
                        href={getAppHref(app.id)}
                        title={`Pay via ${app.label}`}
                        aria-label={`Pay via ${app.label}`}
                        className={`w-8 h-8 rounded-lg shadow-xs flex items-center justify-center hover:scale-105 transition-transform ${app.bg}`}
                      >
                        {app.content}
                      </a>
                    ))}
                  </div>

                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Tap any app icon above or scan the QR to pay directly.
                  </p>
                </div>

                {/* Official Copyable Receiver UPI ID */}
                <div className="col-span-2 rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                      Official UPI ID
                    </div>
                    <div
                      data-testid="razorpay-sheet-upi-id"
                      className="font-mono text-[12px] font-extrabold text-slate-900 truncate"
                    >
                      {OFFICIAL_UPI_ID}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="razorpay-sheet-copy-upi"
                    onClick={() => void handleCopyUpi()}
                    className="px-2.5 py-1 rounded-lg bg-[#135AD8] hover:bg-[#0E4AB8] text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 transition-colors"
                  >
                    {copiedUpi ? (
                      <>
                        <Check className="w-3 h-3" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Numbered Instructions Box */}
              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-3 space-y-2.5">
                <div className="flex items-start gap-2.5 text-[12.5px] text-slate-700 leading-snug">
                  <span className="w-5 h-5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] text-[11px] font-extrabold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Open any UPI App on your phone (Google Pay, PhonePe, Paytm, CRED).
                  </span>
                </div>
                <div className="flex items-start gap-2.5 text-[12.5px] text-slate-700 leading-snug">
                  <span className="w-5 h-5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] text-[11px] font-extrabold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>
                    Scan the QR code above and complete the payment of{' '}
                    <strong className="text-slate-900 font-extrabold">₹{formattedAmount}</strong>.
                  </span>
                </div>
                <div className="pt-2 border-t border-slate-100 text-[11px] font-semibold text-slate-500">
                  Wallet credits only after server-verified Razorpay capture. Fake or unconfirmed
                  payments are automatically rejected.
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3 py-1">
              <div>
                <h2 className="text-[19px] font-extrabold text-slate-900 leading-tight">
                  Cards, Netbanking &amp; Wallets
                </h2>
                <p className="text-[13px] font-medium text-slate-500 mt-0.5">
                  Powered by Razorpay Standard Checkout
                </p>
              </div>

              <div className="space-y-2">
                {[
                  {
                    icon: Smartphone,
                    title: 'UPI Apps & Intent',
                    desc: 'Pay with GPay, PhonePe, Paytm or UPI ID',
                    accent: 'text-blue-600 bg-blue-50',
                  },
                  {
                    icon: CreditCard,
                    title: 'Credit / Debit Cards',
                    desc: 'Visa, Mastercard, RuPay & Maestro',
                    accent: 'text-emerald-600 bg-emerald-50',
                  },
                  {
                    icon: Landmark,
                    title: 'Netbanking',
                    desc: 'All major Indian banks supported',
                    accent: 'text-indigo-600 bg-indigo-50',
                  },
                  {
                    icon: Wallet,
                    title: 'Mobile Wallets',
                    desc: 'Instant checkout with supported wallets',
                    accent: 'text-amber-600 bg-amber-50',
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => onLaunchRazorpay('other')}
                      className="w-full rounded-xl border border-slate-200 hover:border-[#93C5FD] hover:bg-[#F8FAFF] px-3.5 py-2.5 flex items-center gap-3 text-left transition-colors"
                    >
                      <span
                        className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${item.accent}`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-bold text-slate-900">
                          {item.title}
                        </span>
                        <span className="block text-[11px] text-slate-500 truncate">
                          {item.desc}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Expandable View Details Panel */}
          {showDetails && (
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-[11.5px] space-y-1.5 text-slate-600">
              <div className="flex justify-between gap-2">
                <span>Order ID</span>
                <span className="font-mono font-bold text-slate-900 truncate">{order.orderId}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Account</span>
                <span className="font-semibold text-slate-800 truncate">
                  {userEmail || userName || 'Active Session'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Platform Fee</span>
                <span className="font-bold text-emerald-700">₹0.00</span>
              </div>
              <div className="flex justify-between gap-2 pt-1 border-t border-slate-200">
                <span className="font-bold text-slate-900">Total Payable</span>
                <span className="font-extrabold text-slate-900">₹{formattedAmount}</span>
              </div>
            </div>
          )}
        </div>

        {/* Security Trust Footer */}
        <div className="bg-slate-50 border-t border-slate-200/80 px-4 py-1.5 text-center text-[10.5px] text-slate-500 flex items-center justify-center gap-1.5 shrink-0">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>Secured by Razorpay &amp; 256-Bit Bank Encryption · Privacy Notice</span>
        </div>

        {/* Sticky Bottom Amount + Launch Real Razorpay Gateway Bar */}
        <div className="bg-white border-t border-slate-200 px-4 py-3 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setShowDetails((v) => !v)}
            className="text-left group"
          >
            <div className="text-[20px] font-black text-slate-900 leading-none tabular-nums">
              ₹{formattedAmount}
            </div>
            <div className="mt-1 inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-slate-500 group-hover:text-slate-800">
              <span>View Details</span>
              {showDetails ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5" />
              )}
            </div>
          </button>

          <button
            type="button"
            data-testid="razorpay-sheet-continue-btn"
            disabled={launchingGateway || secondsLeft === 0}
            onClick={() => onLaunchRazorpay(activeTab)}
            className="px-4 py-2.5 rounded-xl bg-[#135AD8] hover:bg-[#0E4AB8] disabled:opacity-55 text-white text-[13px] font-extrabold shadow-md shadow-blue-600/20 inline-flex items-center gap-2 transition-colors shrink-0"
          >
            {launchingGateway ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Opening…</span>
              </>
            ) : (
              <span>Continue to Pay</span>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
