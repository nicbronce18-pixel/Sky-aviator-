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
import { buildDynamicUpiLinks, generateDepositOrderRef } from '../shared/upiLinks';
import type {
  QrDepositRequestRecord,
  WalletSummary,
  WithdrawalRecord,
} from '../shared/types';
import { AnimatedInrBalance, formatInrValue } from './withdrawal/AnimatedInrBalance';
import {
  MethodBadge,
  TransferProcessingView,
  TransferResultView,
  UpiWordmark,
} from './withdrawal/PaymentBadges';
import { RazorpayCheckoutButton } from './RazorpayCheckoutButton';

export type WithdrawalHubPage = 'hub' | 'upi' | 'bank' | 'scanner' | 'history';

const SCANNER_QR_PATH = '/assets/aistudio/IMG_20261219_145510_8090c2c8.jpg';
const OFFICIAL_UPI_ID = 'ranjan.kalapa@ptyes';
const AMOUNT_PRESETS = [100, 500, 1000, 2000, 5000];
const UPI_APPS = ['PhonePe', 'GPay', 'Paytm', 'BHIM'] as const;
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
  onValidateDepositRequest?: (depositId: string) => Promise<QrDepositRequestRecord>;
  sessionKey?: string;
  userName?: string;
  userEmail?: string;
  onWalletUpdated?: (wallet: WalletSummary) => void;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

function mapWithdrawalStatusBadge(status: WithdrawalRecord['status']): {
  label: 'PENDING' | 'APPROVED' | 'REJECTED';
  classes: string;
} {
  if (status === 'completed') {
    return {
      label: 'APPROVED',
      classes: 'bg-[#E51937] text-white border border-[#FF4D67]/50',
    };
  }
  if (status === 'cancelled') {
    return {
      label: 'REJECTED',
      classes: 'bg-[#2A1419] text-[#FF8598] border border-[#E51937]/35',
    };
  }
  return {
    label: 'PENDING',
    classes: 'bg-[#F5C542]/18 text-[#FFE08A] border border-[#F5C542]/40',
  };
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

  useEffect(() => {
    if (open) {
      setPage(initialPage);
      setDepositStep('amount');
      setDepositStepError(null);
      setUpiStage('form');
      setBankStage('form');
      setUpiError(null);
      setBankError(null);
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
          : page === 'scanner'
            ? depositStep === 'amount'
              ? 'Deposit INR'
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

  const totalPendingCount =
    withdrawals.filter((w) => w.status === 'pending_review' || w.status === 'processing').length +
    depositRequests.filter((d) => d.status === 'pending').length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={pageTitle}
      data-testid="withdrawal-hub-modal"
      className="fixed inset-0 z-50 bg-black/88 flex items-end sm:items-center justify-center sm:p-4"
    >
      <div className="w-full sm:max-w-[460px] h-[94vh] sm:h-auto sm:max-h-[90vh] bg-[#080709] border border-[#E51937]/25 sm:rounded-3xl rounded-t-3xl flex flex-col overflow-hidden shadow-[0_24px_80px_rgba(229,25,55,0.22)] text-zinc-100">
        {/* Top Sticky Header with Back + Live Animated Wallet Pill */}
        <div className="px-4 py-3.5 bg-gradient-to-r from-[#13090C] via-[#0F0B0D] to-[#13090C] border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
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
            <div className="px-2.5 py-1 rounded-full bg-black/55 border border-[#F5C542]/35 flex items-center gap-1">
              <AnimatedInrBalance
                value={wallet.balance}
                flashOnChange
                className="font-mono-tabular text-xs font-extrabold text-[#F5C542]"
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
                      className="mt-1 font-mono-tabular text-3xl font-black text-white tracking-tight"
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
                  className="w-full av-glass-card hover:border-[#E51937]/50 rounded-2xl p-4 flex items-center justify-between gap-3 text-left transition-all group"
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
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-[#F5C542] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  data-testid="nav-bank-withdrawal"
                  onClick={() => {
                    setBankStage('form');
                    setPage('bank');
                  }}
                  className="w-full av-glass-card hover:border-[#F5C542]/50 rounded-2xl p-4 flex items-center justify-between gap-3 text-left transition-all group"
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
                  <ChevronRight className="w-5 h-5 text-zinc-500 group-hover:text-[#F5C542] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  data-testid="nav-qr-scanner"
                  onClick={() => {
                    setDepositStep('amount');
                    setDepositStepError(null);
                    setPage('scanner');
                  }}
                  className="w-full av-glass-card hover:border-[#E51937]/50 rounded-2xl p-4 flex items-center justify-between gap-3 text-left transition-all group"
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
                  data-testid="nav-withdrawal-history"
                  onClick={() => setPage('history')}
                  className="w-full av-glass-card hover:border-white/25 rounded-2xl p-4 flex items-center justify-between gap-3 text-left transition-all group"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-white/6 border border-white/15 text-zinc-200 flex items-center justify-center shrink-0">
                      <History className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white">Withdrawal History</div>
                      <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                        {withdrawals.length} payouts · {depositRequests.length} QR requests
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
                  <div className="av-gold-vault rounded-2xl p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <MethodBadge kind="upi" />
                      <div>
                        <div className="text-sm font-extrabold text-white">UPI Payout</div>
                        <div className="text-[11px] text-[#F5C542]">5% Fee · Min ₹10 · Max ₹25,000</div>
                      </div>
                    </div>
                    <Smartphone className="w-5 h-5 text-[#E51937]" />
                  </div>

                  {/* UPI Payment App Selector */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-zinc-300">UPI Payment Method</label>
                    <div className="grid grid-cols-4 gap-2">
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
                    className="av-glass-card rounded-2xl p-4 space-y-2 text-xs"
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
                  <div className="av-gold-vault rounded-2xl p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <MethodBadge kind="bank" />
                      <div>
                        <div className="text-sm font-extrabold text-white">Bank IMPS / NEFT</div>
                        <div className="text-[11px] text-[#F5C542]">5% Fee · Min ₹25 · Max ₹25,000</div>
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
                    className="av-glass-card rounded-2xl p-4 space-y-2 text-xs"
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
                <div className="av-gold-vault rounded-2xl p-5 space-y-4">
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
                    <span className="text-zinc-400 whitespace-nowrap shrink-0">Method</span>
                    <span className="font-bold text-white whitespace-nowrap truncate">UPI · PhonePe / GPay / Paytm</span>
                  </div>

                  <button
                    type="button"
                    data-testid="deposit-proceed-btn"
                    onClick={() => {
                      const amtCheck = validateDepositAmount(Number.parseFloat(qrAmount));
                      if (!amtCheck.valid) {
                        setDepositStepError(amtCheck.error ?? 'Enter a valid deposit amount between ₹100 and ₹25,000.');
                        return;
                      }
                      setQrAmount(String(amtCheck.amount));
                      setDepositStepError(null);
                      setQrFeedback(null);
                      setDepositOrderRef(generateDepositOrderRef());
                      setDepositStep('pay');
                      void fetch('/api/cashier/deposit/order', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ amount: amtCheck.amount }),
                      })
                        .then((r) => r.json())
                        .then((d) => {
                          if (d?.ok && typeof d.orderRef === 'string') {
                            setDepositOrderRef(d.orderRef);
                          }
                        })
                        .catch(() => {
                          // Local AV- orderRef fallback already active
                        });
                    }}
                    className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 active:scale-[0.99] text-white font-display font-extrabold text-sm shadow-lg shadow-[#E51937]/30 transition-all"
                  >
                    {validateDepositAmount(Number.parseFloat(qrAmount)).valid
                      ? `Proceed to Pay ${formatInrValue(Number.parseFloat(qrAmount))}`
                      : 'Choose Valid Amount'}
                  </button>

                  <div className="flex items-center gap-3 py-0.5">
                    <div className="h-px flex-1 bg-white/10" />
                    <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                      or pay instantly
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

                <div className="av-glass-card rounded-2xl p-3.5 flex items-center gap-3 text-[11px] text-zinc-400">
                  <ShieldCheck className="w-4 h-4 text-[#F5C542] shrink-0" />
                  <span>
                    Official UPI receiver: <strong className="font-mono-tabular text-white">{OFFICIAL_UPI_ID}</strong>.
                    After paying, submit the 12-digit UTR for verification.
                  </span>
                </div>
              </div>
            ) : (
              <div key="scanner" className="av-page-enter space-y-4">
                <div className="av-gold-vault rounded-2xl p-5 text-center space-y-4">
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

                  {/* Unique Deposit Order Reference */}
                  <div className="bg-black/45 border border-white/10 rounded-xl px-3.5 py-2 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-zinc-400">Order ID</span>
                    <span
                      data-testid="deposit-order-ref"
                      className="font-mono-tabular font-bold text-[#F5C542]"
                    >
                      {depositOrderRef}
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

                  {/* Direct App Deep-Link Buttons: PhonePe, Paytm, and Any UPI App */}
                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={dynamicUpiLinks?.phonePeUri || upiDeepLink}
                      data-testid="deeplink-phonepe-btn"
                      className="py-2.5 px-3 rounded-xl bg-[#5F259F] hover:bg-[#6E2EB8] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-md transition-colors"
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      <span>PhonePe</span>
                    </a>
                    <a
                      href={dynamicUpiLinks?.paytmUri || upiDeepLink}
                      data-testid="deeplink-paytm-btn"
                      className="py-2.5 px-3 rounded-xl bg-[#00BAF2] hover:bg-[#00A6DA] text-[#08131A] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-md transition-colors"
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      <span>Paytm</span>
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
                </div>

                {/* Submit UTR for Real Verification */}
                <form onSubmit={handleSubmitQrDeposit} className="av-glass-card rounded-2xl p-4 space-y-3.5">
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
                    className="w-full py-3 rounded-xl bg-gradient-to-r from-[#E51937] to-[#B8102A] hover:brightness-110 text-white text-xs font-extrabold shadow-lg shadow-[#E51937]/25 disabled:opacity-50 transition-all"
                  >
                    {qrBusy ? 'Submitting...' : 'Submit UTR for Verification'}
                  </button>
                </form>
              </div>
            )
          )}

          {/* ===================== WITHDRAWAL & DEPOSIT HISTORY PAGE ===================== */}
          {page === 'history' && (
            <div key="history" className="av-page-enter space-y-3.5">
              {/* Sub-tabs */}
              <div className="grid grid-cols-2 gap-1 p-1 bg-black/60 border border-white/10 rounded-xl">
                <button
                  type="button"
                  data-testid="hub-history-withdrawals-tab"
                  onClick={() => setHistoryTab('withdrawals')}
                  className={`py-2 rounded-lg text-xs font-extrabold transition-all ${
                    historyTab === 'withdrawals'
                      ? 'bg-gradient-to-r from-[#E51937] to-[#B8102A] text-white shadow'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Withdrawals ({withdrawals.length})
                </button>
                <button
                  type="button"
                  data-testid="hub-history-deposits-tab"
                  onClick={() => setHistoryTab('deposits')}
                  className={`py-2 rounded-lg text-xs font-extrabold transition-all ${
                    historyTab === 'deposits'
                      ? 'bg-gradient-to-r from-[#E51937] to-[#B8102A] text-white shadow'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  QR Deposits ({depositRequests.length})
                </button>
              </div>

              {historyTab === 'withdrawals' && (
                withdrawals.length === 0 ? (
                  <div className="av-glass-card rounded-2xl py-12 px-5 text-center space-y-2">
                    <Clock3 className="w-8 h-8 text-zinc-500 mx-auto" />
                    <div className="text-sm font-bold text-white">No withdrawals yet</div>
                    <p className="text-xs text-zinc-400">
                      Submit a UPI or Bank withdrawal to track its 5% fee breakdown and verification status here.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5" data-testid="hub-withdrawal-history-list">
                    {withdrawals.map((wd) => {
                      const badge = mapWithdrawalStatusBadge(wd.status);
                      const canCancel = wd.status === 'pending_review' || wd.status === 'processing';
                      return (
                        <div key={wd.id} className="av-glass-card rounded-2xl p-3.5 space-y-3">
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="flex items-center gap-3 min-w-0">
                              <MethodBadge kind={getWithdrawalMethodKind(wd)} size="sm" />
                              <div className="min-w-0">
                                <div className="text-xs font-extrabold text-white truncate">
                                  {getWithdrawalMethodLabel(wd)}
                                </div>
                                <div className="text-[11px] font-mono-tabular text-zinc-400 truncate">
                                  {wd.destinationMasked}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`px-2.5 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider shrink-0 ${badge.classes}`}
                            >
                              {badge.label}
                            </span>
                          </div>

                          {/* Complete Audit Grid: TX ID, Amount, 5% Fee, Final, Date/Time */}
                          <div className="bg-black/45 border border-white/8 rounded-xl p-2.5 grid grid-cols-2 gap-y-2 gap-x-3 text-[11px]">
                            <div>
                              <span className="text-zinc-500 block">Transaction ID</span>
                              <span className="font-mono-tabular font-bold text-[#F5C542]">
                                {wd.referenceCode}
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="text-zinc-500 block">Date &amp; Time</span>
                              <span className="font-mono-tabular text-zinc-200">
                                {formatDateTime(wd.createdAt)}
                              </span>
                            </div>
                            <div>
                              <span className="text-zinc-500 block">Withdrawal Amount</span>
                              <span className="font-mono-tabular font-bold text-white">
                                {formatInrValue(wd.amount)}
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="text-zinc-500 block">5% Fee</span>
                              <span className="font-mono-tabular font-bold text-[#FF6B81]">
                                -{formatInrValue(wd.fee)}
                              </span>
                            </div>
                            <div className="col-span-2 pt-2 border-t border-white/8 flex items-center justify-between">
                              <span className="font-bold text-zinc-300">Final Amount</span>
                              <div className="flex items-center gap-2">
                                <span className="font-mono-tabular text-sm font-black text-[#F5C542]">
                                  {formatInrValue(wd.netAmount)}
                                </span>
                                {canCancel && (
                                  <button
                                    type="button"
                                    onClick={() => void onCancelWithdrawal(wd.id)}
                                    className="px-2 py-0.5 rounded bg-white/8 hover:bg-[#E51937]/80 border border-white/15 text-[10px] font-bold text-zinc-200 hover:text-white transition-colors"
                                  >
                                    Cancel
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}

              {historyTab === 'deposits' && (
                depositRequests.length === 0 ? (
                  <div className="av-glass-card rounded-2xl py-12 px-5 text-center space-y-2">
                    <QrCode className="w-8 h-8 text-zinc-500 mx-auto" />
                    <div className="text-sm font-bold text-white">No QR deposit requests yet</div>
                    <p className="text-xs text-zinc-400">
                      Payments submitted through the UPI QR scanner will appear here with pending verification status.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5" data-testid="hub-deposit-history-list">
                    {depositRequests.map((dep) => {
                      const badge =
                        dep.status === 'approved'
                          ? 'bg-[#E51937] text-white border border-[#FF4D67]/50'
                          : dep.status === 'rejected'
                            ? 'bg-[#2A1419] text-[#FF8598] border border-[#E51937]/35'
                            : 'bg-[#F5C542]/18 text-[#FFE08A] border border-[#F5C542]/40';
                      return (
                        <div key={dep.id} className="av-glass-card rounded-2xl p-3.5 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-3 min-w-0">
                              <MethodBadge kind="upi" size="sm" />
                              <div className="min-w-0">
                                <div className="text-xs font-extrabold text-white truncate">
                                  UPI QR Deposit
                                </div>
                                <div className="text-[11px] font-mono-tabular text-zinc-400 truncate">
                                  {dep.upiId}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`px-2.5 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider shrink-0 ${badge}`}
                            >
                              {dep.status.toUpperCase()}
                            </span>
                          </div>
                          <div className="bg-black/45 border border-white/8 rounded-xl p-2.5 flex items-center justify-between text-[11px] gap-2">
                            <div className="min-w-0">
                              <span className="text-zinc-500 block truncate">
                                UTR: {dep.utr}
                                {dep.verifiedViaSms ? ' · SMS Verified' : ''}
                              </span>
                              <span className="font-mono-tabular text-zinc-300">
                                {formatDateTime(dep.createdAt)}
                              </span>
                            </div>
                            <div className="flex flex-col items-end gap-1 shrink-0">
                              <span className="font-mono-tabular text-sm font-black text-[#F5C542]">
                                {formatInrValue(dep.amount)}
                              </span>
                              {dep.status === 'pending' && onValidateDepositRequest && (
                                <button
                                  type="button"
                                  data-testid={`validate-deposit-${dep.id}`}
                                  onClick={() => void onValidateDepositRequest(dep.id)}
                                  className="px-2 py-0.5 rounded bg-white/8 hover:bg-[#E51937]/80 border border-white/15 text-[10px] font-bold text-zinc-200 hover:text-white transition-colors"
                                >
                                  Verify SMS
                                </button>
                              )}
                            </div>
                          </div>
                          {dep.status === 'rejected' && dep.rejectionReason && (
                            <div
                              data-testid="deposit-rejection-reason"
                              className="rounded-xl bg-[#E51937]/12 border border-[#E51937]/35 px-3 py-2 text-[11px] text-[#FF99A8] leading-snug"
                            >
                              <span className="font-extrabold uppercase tracking-wider text-[10px] text-[#FF6B81] block mb-0.5">
                                {dep.mismatchCode ? `Rejected · ${dep.mismatchCode}` : 'Rejected'}
                              </span>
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
