import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Copy,
  ExternalLink,
  History,
  QrCode,
  ShieldCheck,
  Smartphone,
  Wallet,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  calculateFivePercentFee,
  validateAccountHolderName,
  validateBankWithdrawalDetails,
  validateDepositAmount,
  validateIfscCode,
  validateUpiId,
  validateUtrReference,
  WITHDRAWAL_RAILS,
} from '../shared/cashierRules';
import {
  buildDynamicUpiLinks,
  generateDepositOrderRef,
  OFFICIAL_RECEIVER_UPI_ID,
} from '../shared/upiLinks';
import type {
  QrDepositRequestRecord,
  WalletSummary,
  WithdrawalRecord,
} from '../shared/types';
import {
  formatFintechTimestamp,
  formatInrTabular,
  mapDepositUnifiedStatus,
  mapWithdrawalUnifiedStatus,
} from '../shared/walletFormatting';
import { AnimatedInrBalance, formatInrValue } from './withdrawal/AnimatedInrBalance';
import {
  CopyRefPill,
  MethodBadge,
  StatusPill,
  TransferProcessingView,
  TransferResultView,
  UpiWordmark,
} from './withdrawal/PaymentBadges';
import { RazorpayCheckoutButton } from './RazorpayCheckoutButton';

export type WithdrawalHubPage = 'hub' | 'upi' | 'bank' | 'scanner' | 'bank-deposit' | 'history';

const SCANNER_QR_PATH = '/assets/aistudio/IMG_20261219_145510_8090c2c8.jpg';
const OFFICIAL_UPI_ID = OFFICIAL_RECEIVER_UPI_ID;
const AMOUNT_PRESETS = [100, 500, 1000, 2000, 5000];
const UPI_APPS = ['PhonePe', 'GPay', 'Paytm', 'BHIM', 'CRED', 'Amazon Pay'] as const;
const POPULAR_BANKS = [
  { short: 'HDFC', full: 'HDFC Bank' },
  { short: 'SBI', full: 'SBI' },
  { short: 'ICICI', full: 'ICICI Bank' },
  { short: 'Axis', full: 'Axis Bank' },
  { short: 'Kotak', full: 'Kotak Bank' },
] as const;

const DEPOSIT_AMOUNT_PRESETS = [100, 200, 500, 1000, 2000, 5000];

export interface DirectWithdrawalPayload {
  kind: 'upi' | 'bank';
  amount: number;
  pin?: string;
  idempotencyKey: string;
  holderName: string;
  upiId?: string;
  upiApp?: string;
  bankName?: string;
  accountNumber?: string;
  confirmAccountNumber?: string;
  ifscCode?: string;
}

interface WithdrawalHubProps {
  open: boolean;
  initialPage: WithdrawalHubPage;
  wallet: WalletSummary;
  withdrawals: WithdrawalRecord[];
  depositRequests: QrDepositRequestRecord[];
  isSignedIn: boolean;
  onClose: () => void;
  onSignIn: () => Promise<void>;
  onSubmitDirectWithdrawal: (payload: DirectWithdrawalPayload) => Promise<WithdrawalRecord>;
  onCancelWithdrawal: (withdrawalId: string) => Promise<void>;
  onSubmitQrDepositRequest: (payload: {
    amount: number;
    utr: string;
  }) => Promise<QrDepositRequestRecord>;
  onSubmitBankDepositRequest?: (payload: {
    amount: number;
    utr: string;
    bankName: string;
    holderName: string;
    ifscCode?: string;
  }) => Promise<QrDepositRequestRecord>;
  onValidateDepositRequest?: (depositId: string) => Promise<QrDepositRequestRecord>;
  sessionKey?: string;
  userName?: string;
  userEmail?: string;
  onWalletUpdated?: (wallet: WalletSummary) => void;
}

function getWithdrawalMethodKind(wd: WithdrawalRecord): 'upi' | 'bank' | 'card' | 'crypto' {
  if (wd.methodKind) return wd.methodKind;
  if (wd.rail === 'paypal') return 'upi';
  if (wd.rail === 'bank_ach') return 'bank';
  if (wd.rail === 'card_direct') return 'card';
  return 'crypto';
}

function getWithdrawalMethodLabel(wd: WithdrawalRecord): string {
  const kind = getWithdrawalMethodKind(wd);
  if (kind === 'upi') return wd.upiApp ? `UPI (${wd.upiApp})` : 'UPI Withdrawal';
  if (kind === 'bank') return wd.bankName ? `${wd.bankName} (IMPS)` : 'Bank Withdrawal';
  if (kind === 'card') return 'Card Direct';
  return 'USDC (INR Eq.)';
}

function makeIdempotencyKey(kind: 'upi' | 'bank'): string {
  return `wd_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function WithdrawalHub({
  open,
  initialPage,
  wallet,
  withdrawals,
  depositRequests,
  isSignedIn,
  onClose,
  onSignIn,
  onSubmitDirectWithdrawal,
  onCancelWithdrawal,
  onSubmitQrDepositRequest,
  onSubmitBankDepositRequest,
  onValidateDepositRequest,
  sessionKey,
  userName,
  userEmail,
  onWalletUpdated,
}: WithdrawalHubProps) {
  const [page, setPage] = useState<WithdrawalHubPage>(initialPage);
  const [historyTab, setHistoryTab] = useState<'withdrawals' | 'deposits'>('withdrawals');

  // UPI Withdrawal Form State
  const [upiId, setUpiId] = useState('');
  const [upiHolder, setUpiHolder] = useState('');
  const [upiApp, setUpiApp] = useState<(typeof UPI_APPS)[number]>('PhonePe');
  const [upiAmount, setUpiAmount] = useState('1000');
  const [upiVerified, setUpiVerified] = useState(false);
  const [upiError, setUpiError] = useState<string | null>(null);
  const [upiStage, setUpiStage] = useState<'form' | 'processing' | 'pending' | 'failed'>('form');
  const [upiResult, setUpiResult] = useState<WithdrawalRecord | null>(null);
  const [upiFailMsg, setUpiFailMsg] = useState<string | null>(null);

  // Bank Withdrawal Form State
  const [bankHolder, setBankHolder] = useState('');
  const [bankName, setBankName] = useState('HDFC Bank');
  const [accountNumber, setAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [bankAmount, setBankAmount] = useState('1000');
  const [bankVerified, setBankVerified] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankStage, setBankStage] = useState<'form' | 'processing' | 'pending' | 'failed'>('form');
  const [bankResult, setBankResult] = useState<WithdrawalRecord | null>(null);
  const [bankFailMsg, setBankFailMsg] = useState<string | null>(null);

  // Deposit Amount Selector + QR Scanner Verification State
  const [depositStep, setDepositStep] = useState<'amount' | 'pay'>('amount');
  const [depositStepError, setDepositStepError] = useState<string | null>(null);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [qrAmount, setQrAmount] = useState('500');
  const [qrUtr, setQrUtr] = useState('');
  const [qrBusy, setQrBusy] = useState(false);
  const [qrFeedback, setQrFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Bank Deposit (IMPS/NEFT) State
  const [bdBankName, setBdBankName] = useState('HDFC Bank');
  const [bdHolder, setBdHolder] = useState('');
  const [bdIfsc, setBdIfsc] = useState('');
  const [bdAmount, setBdAmount] = useState('1000');
  const [bdRef, setBdRef] = useState('');
  const [bdError, setBdError] = useState<string | null>(null);
  const [bdStage, setBdStage] = useState<'form' | 'processing' | 'pending' | 'failed'>('form');
  const [bdResult, setBdResult] = useState<QrDepositRequestRecord | null>(null);
  const [bdFailMsg, setBdFailMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPage(initialPage);
      setDepositStep('amount');
      setDepositStepError(null);
      setUpiStage('form');
      setBankStage('form');
      setBdStage('form');
      setUpiError(null);
      setBankError(null);
      setBdError(null);
      setQrFeedback(null);
    }
  }, [open, initialPage]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const upiFeeBreakdown = useMemo(() => {
    const parsed = Number.parseFloat(upiAmount);
    return calculateFivePercentFee(Number.isFinite(parsed) ? parsed : 0);
  }, [upiAmount]);

  const bankFeeBreakdown = useMemo(() => {
    const parsed = Number.parseFloat(bankAmount);
    return calculateFivePercentFee(Number.isFinite(parsed) ? parsed : 0);
  }, [bankAmount]);

  const accountNumbersMatch =
    accountNumber.length >= 9 &&
    confirmAccountNumber.length >= 9 &&
    accountNumber.replace(/\s+/g, '') === confirmAccountNumber.replace(/\s+/g, '');

  const [depositOrderRef, setDepositOrderRef] = useState<string>(() => generateDepositOrderRef());
  const [dynamicQrDataUrl, setDynamicQrDataUrl] = useState<string>('');
  const [qrTimerSeconds, setQrTimerSeconds] = useState<number>(15 * 60);

  useEffect(() => {
    if (!open || depositStep !== 'pay') return;
    setQrTimerSeconds(15 * 60);
    const id = window.setInterval(() => {
      setQrTimerSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [open, depositStep, depositOrderRef]);

  const dynamicUpiLinks = useMemo(() => {
    const amt = Number.parseFloat(qrAmount);
    if (!Number.isFinite(amt) || amt < 100 || amt > 25000) return null;
    try {
      return buildDynamicUpiLinks({
        amount: amt,
        orderRef: depositOrderRef,
        upiId: OFFICIAL_UPI_ID,
      });
    } catch {
      return null;
    }
  }, [qrAmount, depositOrderRef]);

  useEffect(() => {
    if (!dynamicUpiLinks || depositStep !== 'pay' || page !== 'scanner') return;
    let cancelled = false;
    void QRCode.toDataURL(dynamicUpiLinks.upiUri, {
      width: 420,
      margin: 1,
      color: {
        dark: '#0E0F12',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setDynamicQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setDynamicQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [dynamicUpiLinks, depositStep, page]);

  const upiDeepLink = dynamicUpiLinks?.upiUri ?? `upi://pay?pa=${encodeURIComponent(OFFICIAL_UPI_ID)}&pn=${encodeURIComponent('AeroVault Aviator')}&cu=INR`;

  if (!open) return null;

  const pageTitle =
    page === 'hub'
      ? 'Aviator Wallet'
      : page === 'upi'
        ? 'UPI Withdrawal'
        : page === 'bank'
          ? 'Bank Withdrawal'
          : page === 'bank-deposit'
            ? 'Bank Deposit'
            : page === 'scanner'
              ? depositStep === 'amount'
                ? 'UPI Deposit'
                : 'Scan & Pay INR'
              : 'Transaction History';

  const handleCopyUpiId = async () => {
    try {
      await navigator.clipboard.writeText(OFFICIAL_UPI_ID);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 1800);
    } catch {
      setCopiedUpi(false);
    }
  };

  const handleVerifyUpi = () => {
    setUpiError(null);
    const holderCheck = validateAccountHolderName(upiHolder);
    if (!holderCheck.valid) {
      setUpiVerified(false);
      setUpiError(holderCheck.error ?? 'Enter a valid account holder name.');
      return;
    }
    const check = validateUpiId(upiId);
    if (!check.valid) {
      setUpiVerified(false);
      setUpiError(check.error ?? 'Invalid UPI ID.');
      return;
    }
    setUpiVerified(true);
  };

  const handleVerifyBank = () => {
    setBankError(null);
    const check = validateBankWithdrawalDetails({
      holderName: bankHolder,
      bankName,
      accountNumber,
      confirmAccountNumber,
      ifscCode,
    });
    if (!check.valid) {
      setBankVerified(false);
      setBankError(check.error ?? 'Verify all bank details.');
      return;
    }
    setBankVerified(true);
  };

  const handleSubmitUpi = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpiError(null);
    const holderCheck = validateAccountHolderName(upiHolder);
    if (!holderCheck.valid) {
      setUpiError(holderCheck.error ?? 'Invalid holder name.');
      return;
    }
    const upiCheck = validateUpiId(upiId);
    if (!upiCheck.valid) {
      setUpiError(upiCheck.error ?? 'Invalid UPI ID.');
      return;
    }
    const cfg = WITHDRAWAL_RAILS.paypal;
    const amt = Number.parseFloat(upiAmount);
    if (!Number.isFinite(amt) || amt < cfg.minAmount) {
      setUpiError(`Minimum UPI withdrawal is ₹${cfg.minAmount.toFixed(2)}.`);
      return;
    }
    if (amt > cfg.maxAmount) {
      setUpiError(`Maximum UPI withdrawal is ₹${cfg.maxAmount.toLocaleString('en-IN')}.`);
      return;
    }
    if (amt > wallet.balance) {
      setUpiError(`Insufficient available balance (${formatInrValue(wallet.balance)}).`);
      return;
    }

    setUpiVerified(true);
    setUpiStage('processing');
    const idempotencyKey = makeIdempotencyKey('upi');
    const startedAt = Date.now();

    try {
      const record = await onSubmitDirectWithdrawal({
        kind: 'upi',
        amount: amt,
        idempotencyKey,
        holderName: holderCheck.clean,
        upiId: upiCheck.clean,
        upiApp,
      });
      const wait = Math.max(0, 950 - (Date.now() - startedAt));
      window.setTimeout(() => {
        setUpiResult(record);
        setUpiStage('pending');
      }, wait);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'UPI withdrawal request failed.';
      const wait = Math.max(0, 650 - (Date.now() - startedAt));
      window.setTimeout(() => {
        setUpiFailMsg(msg);
        setUpiStage('failed');
      }, wait);
    }
  };

  const handleSubmitBank = async (e: React.FormEvent) => {
    e.preventDefault();
    setBankError(null);
    const check = validateBankWithdrawalDetails({
      holderName: bankHolder,
      bankName,
      accountNumber,
      confirmAccountNumber,
      ifscCode,
    });
    if (!check.valid) {
      setBankError(check.error ?? 'Verify all bank details.');
      return;
    }
    const cfg = WITHDRAWAL_RAILS.bank_ach;
    const amt = Number.parseFloat(bankAmount);
    if (!Number.isFinite(amt) || amt < cfg.minAmount) {
      setBankError(`Minimum Bank withdrawal is ₹${cfg.minAmount.toFixed(2)}.`);
      return;
    }
    if (amt > cfg.maxAmount) {
      setBankError(`Maximum Bank withdrawal is ₹${cfg.maxAmount.toLocaleString('en-IN')}.`);
      return;
    }
    if (amt > wallet.balance) {
      setBankError(`Insufficient available balance (${formatInrValue(wallet.balance)}).`);
      return;
    }

    setBankVerified(true);
    setBankStage('processing');
    const idempotencyKey = makeIdempotencyKey('bank');
    const startedAt = Date.now();

    try {
      const record = await onSubmitDirectWithdrawal({
        kind: 'bank',
        amount: amt,
        idempotencyKey,
        holderName: check.cleanHolder,
        bankName: check.cleanBank,
        accountNumber: check.cleanAccount,
        confirmAccountNumber: check.cleanAccount,
        ifscCode: check.cleanIfsc,
      });
      const wait = Math.max(0, 950 - (Date.now() - startedAt));
      window.setTimeout(() => {
        setBankResult(record);
        setBankStage('pending');
      }, wait);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bank withdrawal request failed.';
      const wait = Math.max(0, 650 - (Date.now() - startedAt));
      window.setTimeout(() => {
        setBankFailMsg(msg);
        setBankStage('failed');
      }, wait);
    }
  };

  const handleSubmitQrDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setQrFeedback(null);
    const amtCheck = validateDepositAmount(Number.parseFloat(qrAmount));
    if (!amtCheck.valid) {
      setQrFeedback({ kind: 'err', text: amtCheck.error ?? 'Invalid deposit amount.' });
      return;
    }
    const utrCheck = validateUtrReference(qrUtr);
    if (!utrCheck.valid) {
      setQrFeedback({ kind: 'err', text: utrCheck.error ?? 'Invalid 12-digit UTR number.' });
      return;
    }

    setQrBusy(true);
    try {
      const rec = await onSubmitQrDepositRequest({
        amount: amtCheck.amount,
        utr: utrCheck.clean,
      });
      setQrUtr('');
      if (rec.status === 'approved' && rec.verifiedViaSms) {
        setQrFeedback({
          kind: 'ok',
          text: `UTR verified via bank SMS! ${formatInrValue(rec.amount)} has been credited to your wallet.`,
        });
      } else if (rec.status === 'rejected') {
        setQrFeedback({
          kind: 'err',
          text: `Rejected: ${rec.rejectionReason || 'Submitted UTR or amount did not match parsed bank SMS data.'}`,
        });
      } else {
        setQrFeedback({
          kind: 'ok',
          text: `Request ${rec.referenceCode} logged as PENDING. Your wallet will be credited automatically once the matching bank SMS is received and verified.`,
        });
      }
    } catch (err) {
      setQrFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to submit deposit request.',
      });
    } finally {
      setQrBusy(false);
    }
  };

  const handleSubmitBankDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBdError(null);
    if (!onSubmitBankDepositRequest) {
      setBdError('Bank deposit service is currently unavailable.');
      return;
    }
    const amtCheck = validateDepositAmount(Number.parseFloat(bdAmount));
    if (!amtCheck.valid) {
      setBdError(amtCheck.error ?? 'Enter a valid deposit amount (₹100 to ₹25,000).');
      return;
    }
    const cleanRef = bdRef.trim().replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (cleanRef.length < 8 || cleanRef.length > 22) {
      setBdError('Enter a valid IMPS/NEFT reference number (8 to 22 letters/digits).');
      return;
    }
    if (bdIfsc.trim() && !validateIfscCode(bdIfsc).valid) {
      setBdError('Enter a valid 11-character IFSC code (e.g. HDFC0001234).');
      return;
    }
    setBdStage('processing');
    const startedAt = Date.now();
    try {
      const rec = await onSubmitBankDepositRequest({
        amount: amtCheck.amount,
        utr: cleanRef,
        bankName: bdBankName.trim() || 'Bank Transfer',
        holderName: bdHolder.trim() || userName || 'Aviator Pilot',
        ifscCode: bdIfsc.trim().toUpperCase() || undefined,
      });
      setBdRef('');
      const wait = Math.max(0, 850 - (Date.now() - startedAt));
      window.setTimeout(() => {
        setBdResult(rec);
        setBdStage('pending');
      }, wait);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bank deposit request failed.';
      const wait = Math.max(0, 600 - (Date.now() - startedAt));
      window.setTimeout(() => {
        setBdFailMsg(msg);
        setBdStage('failed');
      }, wait);
    }
  };

  const totalPendingCount =
    withdrawals.filter((w) => w.status === 'pending_review' || w.status === 'processing').length +
    depositRequests.filter((d) => d.status === 'pending').length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={pageTitle}
      data-testid="withdrawal-hub-modal"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
    >
      <div className="av-frosted-modal w-full sm:max-w-[460px] h-[94vh] sm:h-auto sm:max-h-[90vh] sm:rounded-3xl rounded-t-3xl flex flex-col overflow-hidden text-zinc-100">
        {/* Top Sticky Header with Back + Live Animated Wallet Pill */}
        <div className="px-4 py-3.5 bg-white/[0.02] border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {page !== 'hub' ? (
              <button
                type="button"
                aria-label={page === 'scanner' && depositStep === 'pay' ? 'Back to Amount Selection' : 'Back to Wallet Hub'}
                data-testid="hub-back-btn"
                onClick={() => {
                  if (page === 'scanner' && depositStep === 'pay') {
                    setDepositStep('amount');
                    return;
                  }
                  setPage('hub');
                  setUpiStage('form');
                  setBankStage('form');
                  setBdStage('form');
                }}
                className="w-9 h-9 rounded-xl bg-white/6 hover:bg-white/12 border border-white/10 flex items-center justify-center text-white transition-colors shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : (
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#E51937] to-[#9E0D23] flex items-center justify-center shadow-lg shadow-[#E51937]/30 shrink-0">
                <Wallet className="w-4 h-4 text-white" />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="font-display text-base font-extrabold text-white truncate leading-tight">
                {pageTitle}
              </h2>
              <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#F5C542] whitespace-nowrap">
                INR Secured
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="px-2.5 py-1 rounded-full bg-black/55 border border-[#28A745]/45 flex items-center gap-1">
              <AnimatedInrBalance
                value={wallet.balance}
                flashOnChange
                className="font-mono-tabular text-xs font-extrabold text-[#28A745]"
              />
            </div>
            <button
              type="button"
              aria-label="Close wallet"
              data-testid="hub-close-btn"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-white/8 hover:bg-white/15 text-zinc-300 hover:text-white flex items-center justify-center transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Page Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {/* ===================== HUB PAGE ===================== */}
          {page === 'hub' && (
            <div key="hub" className="av-page-enter space-y-4">
              {/* 3D Shimmering Balance Vault Card */}
              <div className="av-gold-vault av-card-shine rounded-2xl p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[#F5C542]">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Available Balance</span>
                    </div>
                    <div
                      data-testid="hub-available-balance"
                      className="mt-1 font-mono-tabular text-3xl font-black text-[#28A745] tracking-tight"
                    >
                      <AnimatedInrBalance value={wallet.balance} flashOnChange />
                    </div>
                  </div>
                  {!isSignedIn && (
                    <button
                      type="button"
                      onClick={() => void onSignIn()}
                      className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 border border-[#F5C542]/40 text-[10px] font-bold text-[#FFE08A] whitespace-nowrap shrink-0 transition-colors"
                    >
                      Sync Google
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 pt-3 border-t border-white/10">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Locked Escrow
                    </div>
                    <div className="font-mono-tabular text-sm font-extrabold text-[#F5C542] mt-0.5">
                      <AnimatedInrBalance value={wallet.lockedBalance} />
                    </div>
                  </div>
                  <div className="pl-3 border-l border-white/10">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Total Withdrawn
                    </div>
                    <div className="font-mono-tabular text-sm font-extrabold text-[#FF4D67] mt-0.5">
                      <AnimatedInrBalance value={wallet.totalWithdrawn} />
                    </div>
                  </div>
                </div>

                {/* Quick Primary Action Row */}
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    data-testid="hub-quick-upi-btn"
                    onClick={() => setPage('upi')}
                    className="py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-lg shadow-[#E51937]/30 transition-all"
                  >
                    <ArrowUpRight className="w-4 h-4" />
                    <span>Withdraw UPI</span>
                  </button>
                  <button
                    type="button"
                    data-testid="hub-quick-history-btn"
                    onClick={() => setPage('history')}
                    className="py-2.5 px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all"
                  >
                    <History className="w-4 h-4 text-[#F5C542]" />
                    <span>History{totalPendingCount > 0 ? ` (${totalPendingCount})` : ''}</span>
                  </button>
                </div>
              </div>

              {/* Separate Pages Navigation List */}
              <div className="space-y-2.5">
                <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-400 px-1">
                  Withdrawal &amp; Payment Methods
                </div>

                <button
                  type="button"
                  data-testid="nav-upi-withdrawal"
                  onClick={() => {
                    setUpiStage('form');
                    setPage('upi');
                  }}
                  className="w-full av-frosted-row av-btn-press rounded-2xl p-4 flex items-center justify-between gap-3 text-left group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <MethodBadge kind="upi" />
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white">UPI Withdrawal</div>
                      <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                        PhonePe · GPay · Paytm · 5% Fee
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  data-testid="nav-bank-withdrawal"
                  onClick={() => {
                    setBankStage('form');
                    setPage('bank');
                  }}
                  className="w-full av-frosted-row av-btn-press rounded-2xl p-4 flex items-center justify-between gap-3 text-left group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <MethodBadge kind="bank" />
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white">Bank Withdrawal</div>
                      <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                        IMPS / NEFT · IFSC Verified · 5% Fee
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  data-testid="nav-qr-scanner"
                  onClick={() => {
                    setDepositStep('amount');
                    setDepositStepError(null);
                    setPage('scanner');
                  }}
                  className="w-full av-frosted-row av-btn-press rounded-2xl p-4 flex items-center justify-between gap-3 text-left group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#E51937]/25 to-[#F5C542]/20 border border-[#E51937]/45 text-[#FF6B81] flex items-center justify-center shrink-0">
                      <QrCode className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white">Deposit via UPI QR</div>
                      <div className="text-[11px] font-mono-tabular text-[#F5C542] mt-0.5 truncate">
                        Choose amount · {OFFICIAL_UPI_ID}
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-[#F5C542] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  data-testid="nav-bank-deposit"
                  onClick={() => {
                    setBdStage('form');
                    setBdError(null);
                    setPage('bank-deposit');
                  }}
                  className="w-full av-frosted-row av-btn-press rounded-2xl p-4 flex items-center justify-between gap-3 text-left group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <MethodBadge kind="bank" />
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white">Bank Deposit (IMPS/NEFT)</div>
                      <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                        Zero Fee · Min ₹100 · Max ₹25,000
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  data-testid="nav-withdrawal-history"
                  onClick={() => setPage('history')}
                  className="w-full av-frosted-row av-btn-press rounded-2xl p-4 flex items-center justify-between gap-3 text-left group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-white/[0.06] border border-white/15 text-zinc-200 flex items-center justify-center shrink-0">
                      <History className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white">Transaction History</div>
                      <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                        {withdrawals.length} withdrawals · {depositRequests.length} deposits
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>
              </div>

              {/* 5% Fee Rule + Honest Compliance Notice */}
              <div className="bg-[#120E10] border border-[#F5C542]/25 rounded-2xl p-3.5 flex items-start gap-3">
                <AlertTriangle className="w-4 h-4 text-[#F5C542] shrink-0 mt-0.5" />
                <div className="text-[11px] text-zinc-300 leading-relaxed">
                  A transparent <strong className="text-[#F5C542]">5% processing fee</strong> applies to every withdrawal
                  (e.g. ₹1,000 → ₹50 fee → ₹950 final). Payouts remain <strong className="text-white">PENDING</strong> until
                  verified via an approved payment provider and never show fake instant success.
                </div>
              </div>
            </div>
          )}

          {/* ===================== SEPARATE UPI WITHDRAWAL PAGE ===================== */}
          {page === 'upi' && (
            <div key="upi" className="av-page-enter space-y-4">
              {upiStage === 'processing' && (
                <TransferProcessingView
                  kind="upi"
                  amountFormatted={formatInrValue(upiFeeBreakdown.amount)}
                  destination={upiId}
                />
              )}

              {upiStage === 'pending' && upiResult && (
                <TransferResultView
                  status="pending"
                  kind="upi"
                  title="UPI Request Submitted"
                  subtitle="Your funds are safely held in escrow and awaiting verification. Wallet withdrawal totals update only once approved."
                  referenceCode={upiResult.referenceCode}
                  requestedAmount={upiResult.amount}
                  fee={upiResult.fee}
                  netAmount={upiResult.netAmount}
                  primaryLabel="View History"
                  onPrimary={() => {
                    setHistoryTab('withdrawals');
                    setPage('history');
                  }}
                  secondaryLabel="Wallet Hub"
                  onSecondary={() => setPage('hub')}
                />
              )}

              {upiStage === 'failed' && (
                <TransferResultView
                  status="failed"
                  kind="upi"
                  title="Withdrawal Rejected"
                  subtitle="No funds were deducted from your wallet."
                  errorMessage={upiFailMsg ?? 'Verification failed. Please check your details.'}
                  primaryLabel="Try Again"
                  onPrimary={() => setUpiStage('form')}
                  secondaryLabel="Wallet Hub"
                  onSecondary={() => setPage('hub')}
                />
              )}

              {upiStage === 'form' && (
                <form onSubmit={handleSubmitUpi} className="space-y-4">
                  {/* UPI Header Card */}
                  <div className="av-frosted-row rounded-2xl p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <MethodBadge kind="upi" />
                      <div>
                        <div className="text-sm font-extrabold text-white">UPI Payout</div>
                        <div className="text-[11px] text-amber-300">5% Fee · Min ₹10 · Max ₹25,000</div>
                      </div>
                    </div>
                    <Smartphone className="w-5 h-5 text-[#E51937]" />
                  </div>

                  {/* UPI Payment App Selector */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-zinc-300">UPI Payment Method</label>
                    <div className="grid grid-cols-3 gap-2">
                      {UPI_APPS.map((app) => {
                        const active = upiApp === app;
                        return (
                          <button
                            key={app}
                            type="button"
                            onClick={() => setUpiApp(app)}
                            className={`py-2 px-1 rounded-xl text-[11px] font-bold border transition-all ${
                              active
                                ? 'bg-[#E51937]/20 border-[#E51937] text-white shadow-[0_0_12px_rgba(229,25,55,0.28)]'
                                : 'bg-white/4 border-white/10 text-zinc-400 hover:text-white'
                            }`}
                          >
                            {app}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Account Holder Name */}
                  <div className="space-y-1.5">
                    <label htmlFor="upi-holder-input" className="text-xs font-bold text-zinc-300">
                      Account Holder Name
                    </label>
                    <input
                      id="upi-holder-input"
                      data-testid="upi-holder-input"
                      type="text"
                      value={upiHolder}
                      onChange={(e) => {
                        setUpiHolder(e.target.value);
                        setUpiVerified(false);
                      }}
                      placeholder="Full name as per bank/UPI"
                      className="w-full bg-black/55 border border-white/15 focus:border-[#E51937] rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none transition-colors"
                    />
                  </div>

                  {/* UPI ID Input + Verify Button */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="upi-id-input" className="text-xs font-bold text-zinc-300">
                        UPI ID
                      </label>
                      {upiVerified && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#FF4D67]">
                          <CheckCircle2 className="w-3 h-3" /> Format Verified
                        </span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <input
                        id="upi-id-input"
                        data-testid="upi-id-input"
                        type="text"
                        value={upiId}
                        onChange={(e) => {
                          setUpiId(e.target.value);
                          setUpiVerified(false);
                        }}
                        placeholder="e.g. yourname@okaxis"
                        className="flex-1 min-w-0 bg-black/55 border border-white/15 focus:border-[#E51937] rounded-xl px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder:text-zinc-500 focus:outline-none transition-colors"
                      />
                      <button
                        type="button"
                        data-testid="upi-verify-btn"
                        onClick={handleVerifyUpi}
                        className="px-3.5 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 border border-[#F5C542]/40 text-xs font-bold text-[#FFE08A] shrink-0 transition-colors"
                      >
                        Verify
                      </button>
                    </div>
                  </div>

                  {/* Withdrawal Amount + Presets */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label htmlFor="upi-amount-input" className="text-xs font-bold text-zinc-300">
                        Withdrawal Amount (₹)
                      </label>
                      <button
                        type="button"
                        onClick={() => setUpiAmount(String(Math.floor(wallet.balance)))}
                        className="text-[11px] font-bold text-[#F5C542] hover:underline"
                      >
                        Max: {formatInrValue(wallet.balance)}
                      </button>
                    </div>
                    <div className="flex items-center bg-black/60 border border-white/15 focus-within:border-[#F5C542] rounded-xl px-4 py-2.5 gap-2">
                      <span className="text-2xl font-extrabold text-[#F5C542]">₹</span>
                      <input
                        id="upi-amount-input"
                        data-testid="upi-amount-input"
                        type="number"
                        step="1"
                        min="10"
                        max="25000"
                        value={upiAmount}
                        onChange={(e) => setUpiAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-2xl font-extrabold font-mono-tabular text-white focus:outline-none"
                      />
                      <span className="text-xs font-bold text-zinc-400">INR</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {AMOUNT_PRESETS.map((val) => {
                        const active = Number.parseFloat(upiAmount) === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => setUpiAmount(String(val))}
                            className={`py-1.5 rounded-lg text-[11px] font-mono-tabular font-bold border transition-colors ${
                              active
                                ? 'bg-[#F5C542]/20 border-[#F5C542]/65 text-[#FFE08A]'
                                : 'bg-white/4 border-white/10 text-zinc-300 hover:bg-white/10'
                            }`}
                          >
                            ₹{val.toLocaleString('en-IN')}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 5% Fee Breakdown Card */}
                  <div
                    data-testid="upi-fee-breakdown"
                    className="av-frosted-row rounded-2xl p-4 space-y-2 text-xs"
                  >
                    <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#F5C542] mb-1">
                      5% Fee Breakdown
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Withdrawal Amount</span>
                      <span className="font-mono-tabular font-bold text-white">
                        {formatInrValue(upiFeeBreakdown.amount)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Processing Fee (5%)</span>
                      <span className="font-mono-tabular font-bold text-[#FF6B81]">
                        -{formatInrValue(upiFeeBreakdown.fee)}
                      </span>
                    </div>
                    <div className="pt-2 border-t border-white/10 flex justify-between items-center">
                      <span className="font-bold text-white">Final Amount</span>
                      <span
                        data-testid="upi-final-amount"
                        className="font-mono-tabular text-lg font-black text-[#F5C542]"
                      >
                        {formatInrValue(upiFeeBreakdown.netAmount)}
                      </span>
                    </div>
                  </div>

                  {upiError && (
                    <div
                      role="alert"
                      data-testid="upi-error-banner"
                      className="bg-[#E51937]/15 border border-[#E51937]/50 text-[#FF99A8] rounded-xl px-3.5 py-2.5 text-xs font-semibold"
                    >
                      {upiError}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="upi-submit-btn"
                    className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 active:scale-[0.99] text-white font-display font-extrabold text-sm shadow-lg shadow-[#E51937]/30 transition-all"
                  >
                    Request UPI Withdrawal ({formatInrValue(upiFeeBreakdown.netAmount)})
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ===================== SEPARATE BANK WITHDRAWAL PAGE ===================== */}
          {page === 'bank' && (
            <div key="bank" className="av-page-enter space-y-4">
              {bankStage === 'processing' && (
                <TransferProcessingView
                  kind="bank"
                  amountFormatted={formatInrValue(bankFeeBreakdown.amount)}
                  destination={`${bankName} (${ifscCode.toUpperCase()})`}
                />
              )}

              {bankStage === 'pending' && bankResult && (
                <TransferResultView
                  status="pending"
                  kind="bank"
                  title="Bank Request Submitted"
                  subtitle="Your IMPS/NEFT transfer request is held in escrow pending verification. Wallet withdrawal totals update only once approved."
                  referenceCode={bankResult.referenceCode}
                  requestedAmount={bankResult.amount}
                  fee={bankResult.fee}
                  netAmount={bankResult.netAmount}
                  primaryLabel="View History"
                  onPrimary={() => {
                    setHistoryTab('withdrawals');
                    setPage('history');
                  }}
                  secondaryLabel="Wallet Hub"
                  onSecondary={() => setPage('hub')}
                />
              )}

              {bankStage === 'failed' && (
                <TransferResultView
                  status="failed"
                  kind="bank"
                  title="Bank Transfer Rejected"
                  subtitle="No funds were deducted from your wallet."
                  errorMessage={bankFailMsg ?? 'Verification failed. Check your bank details.'}
                  primaryLabel="Try Again"
                  onPrimary={() => setBankStage('form')}
                  secondaryLabel="Wallet Hub"
                  onSecondary={() => setPage('hub')}
                />
              )}

              {bankStage === 'form' && (
                <form onSubmit={handleSubmitBank} className="space-y-3.5">
                  <div className="av-frosted-row rounded-2xl p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <MethodBadge kind="bank" />
                      <div>
                        <div className="text-sm font-extrabold text-white">Bank IMPS / NEFT</div>
                        <div className="text-[11px] text-amber-300">5% Fee · Min ₹25 · Max ₹25,000</div>
                      </div>
                    </div>
                    <Building2 className="w-5 h-5 text-[#F5C542]" />
                  </div>

                  {/* Account Holder Name */}
                  <div className="space-y-1">
                    <label htmlFor="bank-holder-input" className="text-xs font-bold text-zinc-300">
                      Account Holder Name
                    </label>
                    <input
                      id="bank-holder-input"
                      data-testid="bank-holder-input"
                      type="text"
                      value={bankHolder}
                      onChange={(e) => {
                        setBankHolder(e.target.value);
                        setBankVerified(false);
                      }}
                      placeholder="Name matching bank passbook"
                      className="w-full bg-black/55 border border-white/15 focus:border-[#F5C542] rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none"
                    />
                  </div>

                  {/* Bank Name + Quick Chips */}
                  <div className="space-y-1.5">
                    <label htmlFor="bank-name-input" className="text-xs font-bold text-zinc-300">
                      Bank Name
                    </label>
                    <input
                      id="bank-name-input"
                      data-testid="bank-name-input"
                      type="text"
                      value={bankName}
                      onChange={(e) => {
                        setBankName(e.target.value);
                        setBankVerified(false);
                      }}
                      placeholder="e.g. HDFC Bank"
                      className="w-full bg-black/55 border border-white/15 focus:border-[#F5C542] rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none"
                    />
                    <div className="grid grid-cols-5 gap-1.5">
                      {POPULAR_BANKS.map((b) => (
                        <button
                          key={b.short}
                          type="button"
                          onClick={() => {
                            setBankName(b.full);
                            setBankVerified(false);
                          }}
                          className={`py-1.5 px-1 rounded-lg text-[10px] font-bold border transition-colors whitespace-nowrap ${
                            bankName === b.full
                              ? 'bg-[#F5C542]/20 border-[#F5C542]/60 text-[#FFE08A]'
                              : 'bg-white/4 border-white/10 text-zinc-400 hover:text-white'
                          }`}
                        >
                          {b.short}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Account Number & Confirm */}
                  <div className="grid grid-cols-1 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="bank-account-input" className="text-xs font-bold text-zinc-300">
                        Account Number
                      </label>
                      <input
                        id="bank-account-input"
                        data-testid="bank-account-input"
                        type="text"
                        inputMode="numeric"
                        maxLength={18}
                        value={accountNumber}
                        onChange={(e) => {
                          setAccountNumber(e.target.value.replace(/\D/g, ''));
                          setBankVerified(false);
                        }}
                        placeholder="9 to 18 digit account number"
                        className="w-full bg-black/55 border border-white/15 focus:border-[#F5C542] rounded-xl px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder:text-zinc-500 focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <label htmlFor="bank-confirm-input" className="text-xs font-bold text-zinc-300">
                          Confirm Account Number
                        </label>
                        {confirmAccountNumber.length > 0 && (
                          <span
                            className={`text-[10px] font-bold ${
                              accountNumbersMatch ? 'text-[#FF4D67]' : 'text-zinc-400'
                            }`}
                          >
                            {accountNumbersMatch ? '✓ Matched' : 'Does not match'}
                          </span>
                        )}
                      </div>
                      <input
                        id="bank-confirm-input"
                        data-testid="bank-confirm-input"
                        type="text"
                        inputMode="numeric"
                        maxLength={18}
                        value={confirmAccountNumber}
                        onChange={(e) => {
                          setConfirmAccountNumber(e.target.value.replace(/\D/g, ''));
                          setBankVerified(false);
                        }}
                        placeholder="Re-enter account number"
                        className="w-full bg-black/55 border border-white/15 focus:border-[#F5C542] rounded-xl px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder:text-zinc-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* IFSC Code + Verify */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label htmlFor="bank-ifsc-input" className="text-xs font-bold text-zinc-300">
                        IFSC Code
                      </label>
                      {bankVerified && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#FF4D67]">
                          <CheckCircle2 className="w-3 h-3" /> Details Verified
                        </span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <input
                        id="bank-ifsc-input"
                        data-testid="bank-ifsc-input"
                        type="text"
                        maxLength={11}
                        value={ifscCode}
                        onChange={(e) => {
                          setIfscCode(e.target.value.toUpperCase());
                          setBankVerified(false);
                        }}
                        placeholder="e.g. HDFC0001234"
                        className={`flex-1 min-w-0 bg-black/55 border rounded-xl px-3.5 py-2.5 text-sm font-mono-tabular uppercase placeholder:normal-case text-white placeholder:text-zinc-500 focus:outline-none ${
                          validateIfscCode(ifscCode).valid
                            ? 'border-[#E51937]/70'
                            : 'border-white/15 focus:border-[#F5C542]'
                        }`}
                      />
                      <button
                        type="button"
                        data-testid="bank-verify-btn"
                        onClick={handleVerifyBank}
                        className="px-3.5 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 border border-[#F5C542]/40 text-xs font-bold text-[#FFE08A] shrink-0"
                      >
                        Verify
                      </button>
                    </div>
                  </div>

                  {/* Amount */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label htmlFor="bank-amount-input" className="text-xs font-bold text-zinc-300">
                        Withdrawal Amount (₹)
                      </label>
                      <button
                        type="button"
                        onClick={() => setBankAmount(String(Math.floor(wallet.balance)))}
                        className="text-[11px] font-bold text-[#F5C542] hover:underline"
                      >
                        Max: {formatInrValue(wallet.balance)}
                      </button>
                    </div>
                    <div className="flex items-center bg-black/60 border border-white/15 focus-within:border-[#F5C542] rounded-xl px-4 py-2.5 gap-2">
                      <span className="text-2xl font-extrabold text-[#F5C542]">₹</span>
                      <input
                        id="bank-amount-input"
                        data-testid="bank-amount-input"
                        type="number"
                        step="1"
                        min="25"
                        max="25000"
                        value={bankAmount}
                        onChange={(e) => setBankAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-2xl font-extrabold font-mono-tabular text-white focus:outline-none"
                      />
                      <span className="text-xs font-bold text-zinc-400">INR</span>
                    </div>
                  </div>

                  {/* 5% Fee Breakdown Card */}
                  <div
                    data-testid="bank-fee-breakdown"
                    className="av-frosted-row rounded-2xl p-4 space-y-2 text-xs"
                  >
                    <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#F5C542] mb-1">
                      5% Fee Breakdown
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Withdrawal Amount</span>
                      <span className="font-mono-tabular font-bold text-white">
                        {formatInrValue(bankFeeBreakdown.amount)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Processing Fee (5%)</span>
                      <span className="font-mono-tabular font-bold text-[#FF6B81]">
                        -{formatInrValue(bankFeeBreakdown.fee)}
                      </span>
                    </div>
                    <div className="pt-2 border-t border-white/10 flex justify-between items-center">
                      <span className="font-bold text-white">Final Amount</span>
                      <span
                        data-testid="bank-final-amount"
                        className="font-mono-tabular text-lg font-black text-[#F5C542]"
                      >
                        {formatInrValue(bankFeeBreakdown.netAmount)}
                      </span>
                    </div>
                  </div>

                  {bankError && (
                    <div
                      role="alert"
                      data-testid="bank-error-banner"
                      className="bg-[#E51937]/15 border border-[#E51937]/50 text-[#FF99A8] rounded-xl px-3.5 py-2.5 text-xs font-semibold"
                    >
                      {bankError}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="bank-submit-btn"
                    className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 active:scale-[0.99] text-white font-display font-extrabold text-sm shadow-lg shadow-[#E51937]/30 transition-all"
                  >
                    Request Bank Withdrawal ({formatInrValue(bankFeeBreakdown.netAmount)})
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ===================== DEPOSIT FLOW: STEP 1 CHOOSE AMOUNT -> STEP 2 QR PAY & UTR ===================== */}
          {page === 'scanner' && (
            depositStep === 'amount' ? (
              <div key="deposit-amount" className="av-page-enter space-y-4">
                <div className="av-frosted-row rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="px-2.5 py-1 rounded-lg bg-[#F5F6FA] flex items-center justify-center">
                        <UpiWordmark size="md" />
                      </div>
                      <span className="text-xs font-extrabold uppercase tracking-[0.12em] text-[#F5C542]">
                        Choose Amount
                      </span>
                    </div>
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-md bg-white/10 text-zinc-200 border border-white/10">
                      Zero Fee
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="deposit-choose-amount-input"
                      className="text-xs font-bold text-zinc-300 flex items-center justify-between"
                    >
                      <span>Enter Deposit Amount</span>
                      <span className="text-[11px] font-normal text-zinc-400">Min ₹100 · Max ₹25,000</span>
                    </label>
                    <div className="flex items-center bg-black/60 border border-white/15 focus-within:border-[#E51937] rounded-2xl px-4 py-3.5 gap-2 transition-colors">
                      <span className="text-3xl font-extrabold text-[#F5C542] select-none">₹</span>
                      <input
                        id="deposit-choose-amount-input"
                        data-testid="deposit-choose-amount-input"
                        type="number"
                        inputMode="decimal"
                        step="1"
                        min="100"
                        max="25000"
                        value={qrAmount}
                        onChange={(e) => {
                          setQrAmount(e.target.value);
                          setDepositStepError(null);
                        }}
                        className="w-full min-w-0 bg-transparent text-3xl font-black font-mono-tabular text-white focus:outline-none"
                      />
                      <span className="text-xs font-extrabold text-zinc-400 shrink-0">INR</span>
                    </div>
                  </div>

                  {/* Quick INR Preset Chips */}
                  <div className="grid grid-cols-3 gap-2">
                    {DEPOSIT_AMOUNT_PRESETS.map((preset) => {
                      const active = Number.parseFloat(qrAmount) === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          data-testid={`deposit-preset-${preset}`}
                          onClick={() => {
                            setQrAmount(String(preset));
                            setDepositStepError(null);
                          }}
                          className={`py-2.5 px-2 rounded-xl font-mono-tabular text-sm font-extrabold border transition-all ${
                            active
                              ? 'bg-[#E51937] border-[#FF4D67] text-white shadow-lg shadow-[#E51937]/25'
                              : 'bg-black/45 hover:bg-white/10 border-white/12 text-zinc-200'
                          }`}
                        >
                          ₹{preset.toLocaleString('en-IN')}
                        </button>
                      );
                    })}
                  </div>

                  {depositStepError && (
                    <div
                      role="alert"
                      data-testid="deposit-amount-error"
                      className="bg-[#E51937]/15 border border-[#E51937]/50 text-[#FF99A8] rounded-xl px-3.5 py-2.5 text-xs font-semibold"
                    >
                      {depositStepError}
                    </div>
                  )}

                  <div className="bg-black/45 border border-white/10 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Official UPI ID (All Apps)
                      </div>
                      <div
                        data-testid="deposit-step1-upi-id"
                        className="font-mono-tabular font-bold text-white truncate"
                      >
                        {OFFICIAL_UPI_ID}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="deposit-step1-copy-upi"
                      onClick={() => void handleCopyUpiId()}
                      className="av-btn-press px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 border border-white/15 text-[11px] font-bold text-white inline-flex items-center gap-1 shrink-0 transition-colors"
                    >
                      {copiedUpi ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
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

                  <button
                    type="button"
                    data-testid="deposit-open-all-upi-btn"
                    onClick={() => {
                      const amtCheck = validateDepositAmount(Number.parseFloat(qrAmount));
                      if (!amtCheck.valid) {
                        setDepositStepError(amtCheck.error ?? 'Enter a valid amount (₹100 to ₹25,000).');
                        return;
                      }
                      setDepositStepError(null);
                      setDepositOrderRef(generateDepositOrderRef());
                      setDepositStep('pay');
                    }}
                    className="av-btn-press w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#28A909] to-[#1F8B06] hover:brightness-110 text-white font-display font-extrabold text-sm shadow-lg shadow-[#28A909]/25 transition-all flex items-center justify-center gap-2"
                  >
                    <QrCode className="w-4 h-4" />
                    <span>Pay via All UPI Apps &amp; QR (₹{(Number.parseFloat(qrAmount) || 0).toLocaleString('en-IN')})</span>
                  </button>

                  <div className="flex items-center gap-3 py-0.5">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                      or pay via razorpay
                    </span>
                    <div className="h-px flex-1 bg-white/10" />
                  </div>

                  <RazorpayCheckoutButton
                    amountInr={Number.parseFloat(qrAmount)}
                    minAmountInr={100}
                    sessionKey={sessionKey}
                    userName={userName}
                    userEmail={userEmail}
                    onPaymentVerified={(payload) => {
                      if (payload.wallet && onWalletUpdated) {
                        onWalletUpdated(payload.wallet);
                      }
                    }}
                  />
                </div>

                <div className="av-frosted-row rounded-2xl p-3.5 flex items-center gap-3 text-[11px] text-zinc-400">
                  <ShieldCheck className="w-4 h-4 text-[#F5C542] shrink-0" />
                  <span>
                    Payments are processed securely via Razorpay and verified server-side before crediting your wallet.
                  </span>
                </div>
              </div>
            ) : (
              <div key="scanner" className="av-page-enter space-y-4">
                <div className="av-frosted-row rounded-2xl p-5 text-center space-y-4">
                  <div className="flex items-center justify-between gap-2 bg-black/50 border border-[#F5C542]/30 rounded-xl px-3.5 py-2">
                    <div className="text-left">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Deposit Amount
                      </div>
                      <div className="font-mono-tabular text-lg font-black text-[#F5C542]">
                        {formatInrValue(Number.parseFloat(qrAmount) || 0)}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="deposit-change-amount-btn"
                      onClick={() => setDepositStep('amount')}
                      className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/16 border border-white/15 text-[11px] font-bold text-white transition-colors"
                    >
                      Change Amount
                    </button>
                  </div>

                  {/* High-contrast White QR Frame with Animated Red Scanner Corners */}
                  <div className="relative w-[228px] h-[228px] mx-auto p-3 rounded-2xl bg-white shadow-[0_12px_36px_rgba(229,25,55,0.28)] overflow-hidden">
                    {/* Corner Brackets */}
                    <span className="absolute top-1.5 left-1.5 w-6 h-6 border-t-[3px] border-l-[3px] border-[#E51937] rounded-tl-lg pointer-events-none" />
                    <span className="absolute top-1.5 right-1.5 w-6 h-6 border-t-[3px] border-r-[3px] border-[#E51937] rounded-tr-lg pointer-events-none" />
                    <span className="absolute bottom-1.5 left-1.5 w-6 h-6 border-b-[3px] border-l-[3px] border-[#E51937] rounded-bl-lg pointer-events-none" />
                    <span className="absolute bottom-1.5 right-1.5 w-6 h-6 border-b-[3px] border-r-[3px] border-[#E51937] rounded-br-lg pointer-events-none" />
                    {/* Animated Laser Sweep */}
                    <div className="av-scan-laser absolute left-2.5 right-2.5 top-2.5 h-[2px] bg-gradient-to-r from-transparent via-[#E51937] to-transparent shadow-[0_0_8px_#E51937] pointer-events-none" />

                    <img
                      src={dynamicQrDataUrl || SCANNER_QR_PATH}
                      alt={`Dynamic UPI QR Code for ${OFFICIAL_UPI_ID} (${formatInrValue(Number.parseFloat(qrAmount) || 0)})`}
                      data-testid="upi-scanner-qr-img"
                      className="w-full h-full object-contain rounded-md"
                    />
                  </div>

                  {/* Unique Deposit Order Reference + Live Payment Timer */}
                  <div className="bg-black/45 border border-white/10 rounded-xl px-3.5 py-2 flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-zinc-400">Order ID</span>
                      <span
                        data-testid="deposit-order-ref"
                        className="font-mono-tabular font-bold text-[#F5C542] truncate"
                      >
                        {depositOrderRef}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono-tabular font-bold text-emerald-300 shrink-0">
                      <Clock3 className="w-3 h-3" />
                      <span>
                        {String(Math.floor(qrTimerSeconds / 60)).padStart(2, '0')}:
                        {String(qrTimerSeconds % 60).padStart(2, '0')}
                      </span>
                    </span>
                  </div>

                  {/* Official UPI ID with Copy Action */}
                  <div className="bg-black/55 border border-[#F5C542]/35 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="text-left min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Official UPI ID
                      </div>
                      <div
                        data-testid="official-upi-id"
                        className="font-mono-tabular text-sm font-extrabold text-white truncate"
                      >
                        {OFFICIAL_UPI_ID}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="copy-upi-id-btn"
                      onClick={() => void handleCopyUpiId()}
                      className="px-3 py-1.5 rounded-lg bg-[#E51937] hover:bg-[#C91430] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 transition-colors"
                    >
                      {copiedUpi ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Direct App Deep-Link Buttons: All 6 Major UPI Apps -> ranjan.kalapa@ptyes */}
                  <div className="grid grid-cols-3 gap-2" data-testid="all-upi-apps-grid">
                    <a
                      href={dynamicUpiLinks?.gpayUri || upiDeepLink}
                      data-testid="deeplink-gpay-btn"
                      className="av-btn-press py-2.5 px-2 rounded-xl bg-white hover:bg-zinc-100 text-slate-900 text-[11px] font-extrabold inline-flex items-center justify-center gap-1 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <span className="font-black">
                        <span className="text-[#4285F4]">G</span>
                        <span className="text-[#EA4335]">P</span>
                        <span className="text-[#FBBC05]">a</span>
                        <span className="text-[#34A853]">y</span>
                      </span>
                    </a>
                    <a
                      href={dynamicUpiLinks?.phonePeUri || upiDeepLink}
                      data-testid="deeplink-phonepe-btn"
                      className="av-btn-press py-2.5 px-2 rounded-xl bg-[#5F259F] hover:bg-[#6E2EB8] text-white text-[11px] font-extrabold inline-flex items-center justify-center gap-1 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <span>PhonePe</span>
                    </a>
                    <a
                      href={dynamicUpiLinks?.paytmUri || upiDeepLink}
                      data-testid="deeplink-paytm-btn"
                      className="av-btn-press py-2.5 px-2 rounded-xl bg-[#00BAF2] hover:bg-[#00A6DA] text-[#08131A] text-[11px] font-extrabold inline-flex items-center justify-center gap-1 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <span>Paytm</span>
                    </a>
                    <a
                      href={dynamicUpiLinks?.bhimUri || upiDeepLink}
                      data-testid="deeplink-bhim-btn"
                      className="av-btn-press py-2.5 px-2 rounded-xl bg-[#0A8A3E] hover:bg-[#0C9E47] text-white text-[11px] font-extrabold inline-flex items-center justify-center gap-1 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <span>BHIM</span>
                    </a>
                    <a
                      href={dynamicUpiLinks?.credUri || upiDeepLink}
                      data-testid="deeplink-cred-btn"
                      className="av-btn-press py-2.5 px-2 rounded-xl bg-[#1C1D22] hover:bg-[#272930] border border-white/15 text-white text-[11px] font-extrabold inline-flex items-center justify-center gap-1 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <span>CRED</span>
                    </a>
                    <a
                      href={dynamicUpiLinks?.amazonPayUri || upiDeepLink}
                      data-testid="deeplink-amazon-btn"
                      className="av-btn-press py-2.5 px-2 rounded-xl bg-[#FF9900] hover:bg-[#F29200] text-[#111827] text-[11px] font-extrabold inline-flex items-center justify-center gap-1 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <span>Amazon Pay</span>
                    </a>
                  </div>

                  <a
                    href={upiDeepLink}
                    data-testid="deeplink-any-upi-btn"
                    className="w-full py-2.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/15 text-xs font-bold text-white inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[#F5C542]" />
                    <span>Pay {formatInrValue(Number.parseFloat(qrAmount) || 0)} via Any UPI App</span>
                  </a>

                  <div className="flex items-center gap-3 py-0.5">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                      or pay via razorpay
                    </span>
                    <div className="h-px flex-1 bg-white/10" />
                  </div>

                  <RazorpayCheckoutButton
                    amountInr={Number.parseFloat(qrAmount)}
                    minAmountInr={100}
                    sessionKey={sessionKey}
                    userName={userName}
                    userEmail={userEmail}
                    receipt={depositOrderRef}
                    label={`Pay ${formatInrValue(Number.parseFloat(qrAmount) || 0)} with Razorpay`}
                    onPaymentVerified={(payload) => {
                      if (payload.wallet && onWalletUpdated) {
                        onWalletUpdated(payload.wallet);
                      }
                    }}
                  />
                </div>

                {/* Submit UTR for Real Verification */}
                <form onSubmit={handleSubmitQrDeposit} className="av-frosted-row rounded-2xl p-4 space-y-3.5">
                  <div className="text-xs font-extrabold uppercase tracking-[0.12em] text-[#F5C542]">
                    Submit Payment Reference (UTR)
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    After paying via the QR scanner above, confirm the exact INR amount and 12-digit UTR number. Balance
                    updates <strong className="text-white">only after verified confirmation</strong>.
                  </p>

                  <div className="space-y-1">
                    <label htmlFor="qr-amount-input" className="text-xs font-bold text-zinc-300">
                      Paid Amount (₹)
                    </label>
                    <div className="flex items-center bg-black/55 border border-white/15 focus-within:border-[#F5C542] rounded-xl px-3.5 py-2 gap-2">
                      <span className="text-lg font-extrabold text-[#F5C542]">₹</span>
                      <input
                        id="qr-amount-input"
                        data-testid="qr-amount-input"
                        type="number"
                        min="100"
                        max="25000"
                        value={qrAmount}
                        onChange={(e) => setQrAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-lg font-extrabold font-mono-tabular text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="qr-utr-input" className="text-xs font-bold text-zinc-300">
                      12-Digit UTR / Reference Number
                    </label>
                    <input
                      id="qr-utr-input"
                      data-testid="qr-utr-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={12}
                      value={qrUtr}
                      onChange={(e) => setQrUtr(e.target.value.replace(/\D/g, ''))}
                      placeholder="e.g. 412345678901"
                      className="w-full bg-black/55 border border-white/15 focus:border-[#E51937] rounded-xl px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder:text-zinc-500 focus:outline-none"
                    />
                  </div>

                  {qrFeedback && (
                    <div
                      role="status"
                      data-testid="qr-feedback-banner"
                      className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold border ${
                        qrFeedback.kind === 'ok'
                          ? 'bg-[#F5C542]/12 border-[#F5C542]/45 text-[#FFE08A]'
                          : 'bg-[#E51937]/15 border-[#E51937]/50 text-[#FF99A8]'
                      }`}
                    >
                      {qrFeedback.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="qr-submit-btn"
                    disabled={qrBusy}
                    className="av-btn-press w-full py-3 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 text-white text-xs font-extrabold shadow-lg shadow-[#E51937]/25 disabled:opacity-50 transition-all"
                  >
                    {qrBusy ? 'Submitting...' : 'Submit UTR for Verification'}
                  </button>
                </form>
              </div>
            )
          )}

          {/* ===================== BANK DEPOSIT (IMPS/NEFT) FLOW ===================== */}
          {page === 'bank-deposit' && (
            <div key="bank-deposit" className="av-page-enter space-y-4">
              {bdStage === 'processing' && (
                <TransferProcessingView
                  kind="bank"
                  flow="deposit"
                  amountFormatted={formatInrTabular(Number.parseFloat(bdAmount) || 0)}
                  destination={`${bdBankName} (${bdRef.toUpperCase()})`}
                />
              )}

              {bdStage === 'pending' && bdResult && (
                <TransferResultView
                  status="pending"
                  kind="bank"
                  title="Bank Deposit Logged"
                  subtitle="Your IMPS/NEFT reference has been securely submitted. Your wallet balance updates immediately once verified."
                  referenceCode={bdResult.referenceCode}
                  requestedAmount={bdResult.amount}
                  netAmount={bdResult.amount}
                  primaryLabel="View History"
                  onPrimary={() => {
                    setHistoryTab('deposits');
                    setPage('history');
                  }}
                  secondaryLabel="Wallet Hub"
                  onSecondary={() => setPage('hub')}
                />
              )}

              {bdStage === 'failed' && (
                <TransferResultView
                  status="failed"
                  kind="bank"
                  title="Bank Deposit Failed"
                  subtitle="Please verify your transfer details and try again."
                  errorMessage={bdFailMsg ?? 'Unable to submit your deposit request.'}
                  primaryLabel="Try Again"
                  onPrimary={() => setBdStage('form')}
                  secondaryLabel="Wallet Hub"
                  onSecondary={() => setPage('hub')}
                />
              )}

              {bdStage === 'form' && (
                <form onSubmit={handleSubmitBankDeposit} className="space-y-3.5">
                  <div className="av-frosted-row rounded-2xl p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <MethodBadge kind="bank" />
                      <div>
                        <div className="text-sm font-extrabold text-white">Bank IMPS / NEFT Deposit</div>
                        <div className="text-[11px] text-emerald-300">Zero Fee · Min ₹100 · Max ₹25,000</div>
                      </div>
                    </div>
                    <Building2 className="w-5 h-5 text-amber-300" />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="bd-bank-input" className="text-xs font-bold text-zinc-300">
                      Sender Bank Name
                    </label>
                    <input
                      id="bd-bank-input"
                      data-testid="bd-bank-input"
                      type="text"
                      value={bdBankName}
                      onChange={(e) => setBdBankName(e.target.value)}
                      placeholder="e.g. HDFC Bank"
                      className="w-full bg-black/45 border border-white/12 focus:border-white/35 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none transition-colors"
                    />
                    <div className="grid grid-cols-5 gap-1.5">
                      {POPULAR_BANKS.map((b) => (
                        <button
                          key={b.short}
                          type="button"
                          onClick={() => setBdBankName(b.full)}
                          className={`av-btn-press py-1.5 px-1 rounded-lg text-[10px] font-bold border transition-colors whitespace-nowrap ${
                            bdBankName === b.full
                              ? 'bg-white/15 border-white/35 text-white'
                              : 'bg-white/[0.04] border-white/10 text-zinc-400 hover:text-white'
                          }`}
                        >
                          {b.short}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="bd-holder-input" className="text-xs font-bold text-zinc-300">
                        Account Holder Name
                      </label>
                      <input
                        id="bd-holder-input"
                        data-testid="bd-holder-input"
                        type="text"
                        value={bdHolder}
                        onChange={(e) => setBdHolder(e.target.value)}
                        placeholder="Sender name"
                        className="w-full bg-black/45 border border-white/12 focus:border-white/35 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none transition-colors"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="bd-ifsc-input" className="text-xs font-bold text-zinc-300">
                        IFSC Code (Optional)
                      </label>
                      <input
                        id="bd-ifsc-input"
                        data-testid="bd-ifsc-input"
                        type="text"
                        maxLength={11}
                        value={bdIfsc}
                        onChange={(e) => setBdIfsc(e.target.value.toUpperCase())}
                        placeholder="HDFC0001234"
                        className="w-full bg-black/45 border border-white/12 focus:border-white/35 rounded-xl px-3.5 py-2.5 text-sm font-mono uppercase placeholder:normal-case text-white placeholder:text-zinc-500 focus:outline-none transition-colors"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="bd-amount-input" className="text-xs font-bold text-zinc-300">
                      Deposit Amount (₹)
                    </label>
                    <div className="flex items-center bg-black/50 border border-white/12 focus-within:border-white/35 rounded-xl px-4 py-2.5 gap-2">
                      <span className="text-2xl font-extrabold text-white">₹</span>
                      <input
                        id="bd-amount-input"
                        data-testid="bd-amount-input"
                        type="number"
                        min="100"
                        max="25000"
                        step="1"
                        value={bdAmount}
                        onChange={(e) => setBdAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-2xl font-extrabold font-mono-tabular tabular-nums text-white focus:outline-none"
                      />
                      <span className="text-xs font-bold text-zinc-400">INR</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {DEPOSIT_AMOUNT_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setBdAmount(String(preset))}
                          className={`av-btn-press py-1.5 rounded-lg text-[11px] font-mono-tabular tabular-nums font-bold border transition-colors ${
                            Number.parseFloat(bdAmount) === preset
                              ? 'bg-white/18 border-white/35 text-white'
                              : 'bg-white/[0.04] border-white/10 text-zinc-300 hover:bg-white/10'
                          }`}
                        >
                          ₹{preset.toLocaleString('en-IN')}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="bd-ref-input" className="text-xs font-bold text-zinc-300">
                      IMPS / NEFT Reference (UTR)
                    </label>
                    <input
                      id="bd-ref-input"
                      data-testid="bd-ref-input"
                      type="text"
                      maxLength={22}
                      value={bdRef}
                      onChange={(e) => setBdRef(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase())}
                      placeholder="e.g. IMPS412345678901"
                      className="w-full bg-black/45 border border-white/12 focus:border-white/35 rounded-xl px-3.5 py-2.5 text-sm font-mono uppercase placeholder:normal-case text-white placeholder:text-zinc-500 focus:outline-none transition-colors"
                    />
                  </div>

                  {bdError && (
                    <div
                      role="alert"
                      data-testid="bd-error-banner"
                      className="bg-rose-500/15 border border-rose-400/45 text-rose-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
                    >
                      {bdError}
                    </div>
                  )}

                  <button
                    type="submit"
                    data-testid="bd-submit-btn"
                    className="av-btn-press w-full py-3.5 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 text-white font-display font-extrabold text-sm shadow-lg shadow-[#E51937]/25 transition-all"
                  >
                    Submit Bank Deposit ({formatInrTabular(Number.parseFloat(bdAmount) || 0)})
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ===================== UNIFIED TABULAR HISTORY (NO EARNING HISTORY) ===================== */}
          {page === 'history' && (
            <div key="history" className="av-page-enter space-y-3.5">
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-white/[0.04] border border-white/10 rounded-full">
                <button
                  type="button"
                  data-testid="hub-history-withdrawals-tab"
                  onClick={() => setHistoryTab('withdrawals')}
                  className={`av-btn-press py-2 rounded-full text-xs font-bold transition-all ${
                    historyTab === 'withdrawals'
                      ? 'bg-white text-[#0B0C10] shadow-sm'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Withdrawal History ({withdrawals.length})
                </button>
                <button
                  type="button"
                  data-testid="hub-history-deposits-tab"
                  onClick={() => setHistoryTab('deposits')}
                  className={`av-btn-press py-2 rounded-full text-xs font-bold transition-all ${
                    historyTab === 'deposits'
                      ? 'bg-white text-[#0B0C10] shadow-sm'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Deposit History ({depositRequests.length})
                </button>
              </div>

              {historyTab === 'withdrawals' && (
                withdrawals.length === 0 ? (
                  <div className="av-frosted-row rounded-2xl py-12 px-5 text-center space-y-2">
                    <Clock3 className="w-8 h-8 text-zinc-500 mx-auto" />
                    <div className="text-sm font-bold text-white">No withdrawals yet</div>
                    <p className="text-xs text-zinc-400">
                      Submit a UPI or Bank withdrawal to track its status, fee breakdown, and reference ID here.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5" data-testid="hub-withdrawal-history-list">
                    {withdrawals.map((wd) => {
                      const unifiedStatus = mapWithdrawalUnifiedStatus(wd.status);
                      const canCancel = wd.status === 'pending_review' || wd.status === 'processing';
                      return (
                        <div key={wd.id} className="av-frosted-row rounded-2xl p-3.5 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <MethodBadge kind={getWithdrawalMethodKind(wd)} size="sm" />
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-white truncate">
                                  {getWithdrawalMethodLabel(wd)}
                                </div>
                                <div className="text-[11px] font-mono-tabular tabular-nums text-zinc-400 mt-0.5 truncate">
                                  {formatFintechTimestamp(wd.createdAt)}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1.5 shrink-0">
                              <span className="font-mono-tabular tabular-nums text-base font-extrabold text-white leading-none">
                                {formatInrTabular(wd.netAmount)}
                              </span>
                              <StatusPill status={unifiedStatus} />
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.07] flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                              <CopyRefPill referenceCode={wd.referenceCode} />
                              <span className="text-[11px] font-mono-tabular tabular-nums text-zinc-400 truncate">
                                5% fee: {formatInrTabular(wd.fee)}
                              </span>
                            </div>
                            {canCancel && (
                              <button
                                type="button"
                                onClick={() => void onCancelWithdrawal(wd.id)}
                                className="av-btn-press px-2.5 py-0.5 rounded-full bg-white/[0.07] hover:bg-rose-500/25 border border-white/12 text-[10px] font-bold text-zinc-200 hover:text-rose-200 transition-colors"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}

              {historyTab === 'deposits' && (
                depositRequests.length === 0 ? (
                  <div className="av-frosted-row rounded-2xl py-12 px-5 text-center space-y-2">
                    <QrCode className="w-8 h-8 text-zinc-500 mx-auto" />
                    <div className="text-sm font-bold text-white">No deposits yet</div>
                    <p className="text-xs text-zinc-400">
                      UPI QR and Bank IMPS/NEFT deposits will appear here with real-time verification status.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5" data-testid="hub-deposit-history-list">
                    {depositRequests.map((dep) => {
                      const unifiedStatus = mapDepositUnifiedStatus(dep.status);
                      const isBank = dep.methodKind === 'bank' || dep.referenceCode.startsWith('BD-');
                      return (
                        <div key={dep.id} className="av-frosted-row rounded-2xl p-3.5 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <MethodBadge kind={isBank ? 'bank' : 'upi'} size="sm" />
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-white truncate">
                                  {isBank ? (dep.bankName ? `${dep.bankName} Deposit` : 'Bank Deposit') : 'UPI Deposit'}
                                </div>
                                <div className="text-[11px] font-mono-tabular tabular-nums text-zinc-400 mt-0.5 truncate">
                                  {formatFintechTimestamp(dep.createdAt)}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1.5 shrink-0">
                              <span className="font-mono-tabular tabular-nums text-base font-extrabold text-white leading-none">
                                {formatInrTabular(dep.amount)}
                              </span>
                              <StatusPill status={unifiedStatus} />
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.07] flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                              <CopyRefPill referenceCode={dep.referenceCode} />
                              <span className="text-[11px] font-mono-tabular tabular-nums text-zinc-400 truncate">
                                Zero fee · UTR {dep.utr.slice(-6)}
                              </span>
                            </div>
                            {dep.status === 'pending' && !isBank && onValidateDepositRequest && (
                              <button
                                type="button"
                                data-testid={`validate-deposit-${dep.id}`}
                                onClick={() => void onValidateDepositRequest(dep.id)}
                                className="av-btn-press px-2.5 py-0.5 rounded-full bg-white/[0.07] hover:bg-emerald-500/20 border border-white/12 text-[10px] font-bold text-zinc-200 hover:text-emerald-200 transition-colors"
                              >
                                Verify SMS
                              </button>
                            )}
                          </div>

                          {dep.status === 'rejected' && dep.rejectionReason && (
                            <div
                              data-testid="deposit-rejection-reason"
                              className="rounded-xl bg-rose-500/12 border border-rose-400/35 px-3 py-2 text-[11px] text-rose-200 leading-snug"
                            >
                              {dep.rejectionReason}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
