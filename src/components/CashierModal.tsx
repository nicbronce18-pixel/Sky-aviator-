import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Coins,
  CreditCard,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Plus,
  ReceiptText,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { formatCurrency } from '../shared/aviatorMath';
import {
  calculateWithdrawalQuote,
  isValidPinFormat,
  validateDepositAmount,
  validateWithdrawalDestination,
  WITHDRAWAL_RAILS,
} from '../shared/cashierRules';
import type {
  PayoutRail,
  SavedPaymentMethod,
  WalletSummary,
  WithdrawalRecord,
} from '../shared/types';

export interface DepositRecord {
  id: string;
  referenceCode: string;
  amount: number;
  methodId: 'upi' | 'imps' | 'card' | 'crypto';
  methodLabel: string;
  status: 'success' | 'failed';
  createdAt: number;
}

interface CashierModalProps {
  open: boolean;
  initialTab: 'withdraw' | 'deposit' | 'history';
  wallet: WalletSummary;
  paymentMethods: SavedPaymentMethod[];
  withdrawals: WithdrawalRecord[];
  depositHistory?: DepositRecord[];
  isSignedIn: boolean;
  onClose: () => void;
  onDeposit: (
    amount: number,
    method?: { id: 'upi' | 'imps' | 'card' | 'crypto'; label: string }
  ) => Promise<DepositRecord | void>;
  onAddPaymentMethod: (payload: {
    rail: PayoutRail;
    label: string;
    destination: string;
    networkOrRouting: string;
  }) => Promise<SavedPaymentMethod>;
  onDeletePaymentMethod: (methodId: string) => Promise<void>;
  onSubmitWithdrawal: (payload: {
    methodId: string;
    amount: number;
    pin: string;
  }) => Promise<WithdrawalRecord>;
  onCancelWithdrawal: (withdrawalId: string) => Promise<void>;
  onUpdatePin: (pin: string) => Promise<void>;
  onSignIn: () => Promise<void>;
}

const RAIL_LIST: PayoutRail[] = ['bank_ach', 'paypal', 'card_direct', 'crypto_usdc'];

const DEPOSIT_SOURCES = [
  { id: 'upi' as const, label: 'UPI Instant', sub: 'GPay · PhonePe · Paytm', eta: 'Instant', icon: Smartphone },
  { id: 'imps' as const, label: 'Bank IMPS', sub: 'HDFC · SBI · ICICI · Axis', eta: '0–5 Mins', icon: Building2 },
  { id: 'card' as const, label: 'Cards', sub: 'RuPay · Visa · MC', eta: 'Instant', icon: CreditCard },
  { id: 'crypto' as const, label: 'USDC', sub: 'INR Equivalent', eta: '~2 Mins', icon: Coins },
];

const DEPOSIT_PRESETS = [100, 500, 1000, 2000, 5000];

function getRailIcon(rail: PayoutRail) {
  switch (rail) {
    case 'bank_ach':
      return Building2;
    case 'crypto_usdc':
      return Coins;
    case 'card_direct':
      return CreditCard;
    case 'paypal':
      return Smartphone;
  }
}

function getWithdrawalTitle(rail: PayoutRail): string {
  switch (rail) {
    case 'paypal':
      return 'UPI Withdrawal';
    case 'bank_ach':
      return 'Bank Withdrawal';
    case 'card_direct':
      return 'Card Withdrawal';
    case 'crypto_usdc':
      return 'USDC Withdrawal';
  }
}

function getDepositTitle(methodId: DepositRecord['methodId']): string {
  switch (methodId) {
    case 'upi':
      return 'UPI Deposit';
    case 'imps':
      return 'Bank Deposit';
    case 'card':
      return 'Card Deposit';
    case 'crypto':
      return 'USDC Deposit';
  }
}

function formatInrPlain(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateTimeDDMMYYYY(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

/** Authentic Indian UPI emblem badge inspired by real payment apps */
const PaymentBrandBadge: React.FC<{ kind: 'upi' | 'bank' | 'card' | 'crypto' }> = ({ kind }) => {
  if (kind === 'upi') {
    return (
      <div className="w-11 h-11 rounded-xl bg-[#F3F4F8] border border-white/10 flex items-center justify-center shrink-0 select-none">
        <span className="inline-flex items-center font-display font-black italic text-[13px] tracking-tighter text-[#3D4350] leading-none">
          UPI
          <svg viewBox="0 0 10 12" className="w-2.5 h-3 ml-[1px]" aria-hidden="true">
            <path d="M1 1L6 6L1 11" fill="none" stroke="#F58220" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M4.2 1L9.2 6L4.2 11" fill="none" stroke="#097939" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </div>
    );
  }
  if (kind === 'bank') {
    return (
      <div className="w-11 h-11 rounded-xl bg-[#EFEBF9] border border-white/10 flex items-center justify-center shrink-0">
        <Building2 className="w-5 h-5 text-[#6941C6]" />
      </div>
    );
  }
  if (kind === 'card') {
    return (
      <div className="w-11 h-11 rounded-xl bg-[#EBF3FF] border border-white/10 flex items-center justify-center shrink-0">
        <CreditCard className="w-5 h-5 text-[#2563EB]" />
      </div>
    );
  }
  return (
    <div className="w-11 h-11 rounded-xl bg-[#E8F8F0] border border-white/10 flex items-center justify-center shrink-0">
      <Coins className="w-5 h-5 text-[#059669]" />
    </div>
  );
};

export const CashierModal: React.FC<CashierModalProps> = ({
  open,
  initialTab,
  wallet,
  paymentMethods,
  withdrawals,
  depositHistory = [],
  isSignedIn,
  onClose,
  onDeposit,
  onAddPaymentMethod,
  onDeletePaymentMethod,
  onSubmitWithdrawal,
  onCancelWithdrawal,
  onUpdatePin,
  onSignIn,
}) => {
  const [tab, setTab] = useState<'withdraw' | 'deposit' | 'history'>(initialTab);
  const [historySubTab, setHistorySubTab] = useState<'withdrawals' | 'deposits'>('withdrawals');
  const [selectedRail, setSelectedRail] = useState<PayoutRail>('bank_ach');
  const [selectedMethodId, setSelectedMethodId] = useState<string>('');
  const [showAddMethod, setShowAddMethod] = useState<boolean>(false);

  // Add payout method fields
  const [newLabel, setNewLabel] = useState('');
  const [newDestination, setNewDestination] = useState('');
  const [newNetwork, setNewNetwork] = useState('');

  // Withdraw form fields
  const [withdrawAmount, setWithdrawAmount] = useState('500');
  const [withdrawPin, setWithdrawPin] = useState('');
  const [showWithdrawPin, setShowWithdrawPin] = useState(false);

  // Deposit form fields
  const [depositAmount, setDepositAmount] = useState('500');
  const [depositSource, setDepositSource] = useState<'upi' | 'imps' | 'card' | 'crypto'>('upi');
  const [depositReceipt, setDepositReceipt] = useState<{
    amount: number;
    method: string;
    ref: string;
    time: string;
  } | null>(null);

  // Security PIN management
  const [newPinInput, setNewPinInput] = useState('');
  const [showNewPin, setShowNewPin] = useState(false);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  React.useEffect(() => {
    if (open) {
      setTab(initialTab);
      setFeedback(null);
      setDepositReceipt(null);
    }
  }, [open, initialTab]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const railMethods = useMemo(
    () => paymentMethods.filter((m) => m.rail === selectedRail),
    [paymentMethods, selectedRail]
  );

  React.useEffect(() => {
    if (railMethods.length > 0 && !railMethods.some((m) => m.id === selectedMethodId)) {
      setSelectedMethodId(railMethods[0].id);
    } else if (railMethods.length === 0) {
      setSelectedMethodId('');
    }
  }, [railMethods, selectedMethodId]);

  if (!open) return null;

  const railCfg = WITHDRAWAL_RAILS[selectedRail];
  const parsedWithdrawAmount = Number.parseFloat(withdrawAmount) || 0;
  const parsedDepositAmount = Number.parseFloat(depositAmount) || 0;
  const depositCheck = validateDepositAmount(parsedDepositAmount);
  const quote = calculateWithdrawalQuote(selectedRail, parsedWithdrawAmount, wallet.balance);
  const activeDepositSource =
    DEPOSIT_SOURCES.find((s) => s.id === depositSource) ?? DEPOSIT_SOURCES[0];

  const handleSaveMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const labelClean = newLabel.trim();
    if (labelClean.length < 2) {
      setFeedback({ kind: 'error', text: 'Enter a nickname (at least 2 characters) for this payout account.' });
      return;
    }
    const destCheck = validateWithdrawalDestination(selectedRail, newDestination, newNetwork);
    if (!destCheck.valid) {
      setFeedback({ kind: 'error', text: destCheck.error || 'Invalid payout destination.' });
      return;
    }

    setBusy(true);
    try {
      const created = await onAddPaymentMethod({
        rail: selectedRail,
        label: labelClean,
        destination: newDestination,
        networkOrRouting: newNetwork,
      });
      setSelectedMethodId(created.id);
      setShowAddMethod(false);
      setNewLabel('');
      setNewDestination('');
      setNewNetwork('');
      setFeedback({ kind: 'success', text: `Saved verified account: ${created.destinationMasked}` });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to save destination.' });
    } finally {
      setBusy(false);
    }
  };

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!selectedMethodId) {
      setFeedback({ kind: 'error', text: 'Select or add a verified payout destination first.' });
      return;
    }
    if (!quote.valid) {
      setFeedback({ kind: 'error', text: quote.error || 'Invalid withdrawal amount.' });
      return;
    }
    if (!isValidPinFormat(withdrawPin)) {
      setFeedback({ kind: 'error', text: 'Enter a valid 4–6 digit numeric withdrawal PIN.' });
      return;
    }

    setBusy(true);
    try {
      const wd = await onSubmitWithdrawal({
        methodId: selectedMethodId,
        amount: quote.amount,
        pin: withdrawPin,
      });
      setWithdrawPin('');
      setFeedback({
        kind: 'success',
        text: `Withdrawal ${wd.referenceCode} submitted · ${formatCurrency(wd.netAmount)} net payout via ${railCfg.shortName}.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : 'Withdrawal rejected.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDepositSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!depositCheck.valid) {
      setFeedback({ kind: 'error', text: depositCheck.error || 'Invalid deposit amount.' });
      return;
    }

    setBusy(true);
    try {
      const rec = await onDeposit(depositCheck.amount, {
        id: activeDepositSource.id,
        label: activeDepositSource.label,
      });
      const refCode =
        rec?.referenceCode ||
        `DP-${Date.now().toString(36).toUpperCase().slice(-6)}${Math.random()
          .toString(36)
          .toUpperCase()
          .slice(2, 4)}`;
      setDepositReceipt({
        amount: depositCheck.amount,
        method: activeDepositSource.label,
        ref: refCode,
        time: formatDateTimeDDMMYYYY(Date.now()),
      });
      setFeedback({
        kind: 'success',
        text: `Credited ${formatCurrency(depositCheck.amount)} to your playable wallet.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : 'Deposit failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePinSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!isValidPinFormat(newPinInput)) {
      setFeedback({ kind: 'error', text: 'Security PIN must be 4 to 6 digits.' });
      return;
    }
    setBusy(true);
    try {
      await onUpdatePin(newPinInput);
      setNewPinInput('');
      setFeedback({ kind: 'success', text: 'Withdrawal Security PIN updated.' });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to update PIN.' });
    } finally {
      setBusy(false);
    }
  };

  const totalHistoryCount = withdrawals.length + depositHistory.length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cashier-modal-title"
      data-testid="cashier-modal"
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-2.5 sm:p-5"
    >
      <div className="bg-[#0C131A] border border-[#1E2C3A] rounded-2xl max-w-xl w-full overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.75)] flex flex-col max-h-[92vh] text-zinc-100">
        {/* Premium Top Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 bg-[#0F1720] border-b border-[#1A2633]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#1EE082]/12 border border-[#1EE082]/25 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-[#1EE082]" />
            </div>
            <div>
              <h2 id="cashier-modal-title" className="font-display text-base sm:text-lg font-bold text-white leading-tight">
                AeroVault Cashier
              </h2>
              <p className="text-[11px] text-[#7F95AA] leading-tight mt-0.5">
                Encrypted INR deposits &amp; instant payouts
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close cashier"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-[#16222E] hover:bg-[#1F2F3F] text-[#94A9BD] hover:text-white flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto flex-1">
          {/* Elevated Wallet Summary Vault */}
          <div className="px-4 sm:px-6 pt-3.5">
            <div className="bg-gradient-to-br from-[#13222E] via-[#0F1B25] to-[#0C151D] border border-[#203343] rounded-2xl p-3.5 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#849BB1]">
                    <Wallet className="w-3.5 h-3.5 text-[#1EE082] shrink-0" />
                    <span>Available Balance</span>
                  </div>
                  <div
                    data-testid="cashier-available-balance"
                    className="font-mono-tabular text-2xl sm:text-3xl font-extrabold text-white mt-0.5 tracking-tight"
                  >
                    {formatInrPlain(wallet.balance)}
                  </div>
                </div>

                {!isSignedIn && (
                  <button
                    type="button"
                    onClick={() => void onSignIn()}
                    className="px-2.5 sm:px-3 py-1.5 text-[11px] font-bold bg-[#182736] hover:bg-[#213548] text-[#D7E4F0] border border-[#283E52] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Sync Google
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 mt-3 pt-3 border-t border-[#1D2E3C]">
                <div>
                  <div className="text-[11px] text-[#7D93A8]">In Escrow</div>
                  <div className="font-mono-tabular text-sm font-bold text-amber-300 mt-0.5">
                    {formatInrPlain(wallet.lockedBalance)}
                  </div>
                </div>
                <div className="pl-3 border-l border-[#1D2E3C]">
                  <div className="text-[11px] text-[#7D93A8]">Total Withdrawn</div>
                  <div className="font-mono-tabular text-sm font-bold text-[#1EE082] mt-0.5">
                    {formatInrPlain(wallet.totalWithdrawn)}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Modern Segmented Tabs */}
          <div className="px-4 sm:px-6 pt-3.5">
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#080E13] border border-[#1A2734] rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setTab('deposit');
                  setFeedback(null);
                  setDepositReceipt(null);
                }}
                className={`py-2 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
                  tab === 'deposit'
                    ? 'bg-[#1EE082] text-[#04170E] shadow-sm'
                    : 'text-[#899EB3] hover:text-white'
                }`}
              >
                <ArrowDownLeft className="w-3.5 h-3.5" />
                <span>Deposit</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('withdraw');
                  setFeedback(null);
                }}
                className={`py-2 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
                  tab === 'withdraw'
                    ? 'bg-[#1B2C3C] text-white shadow-sm'
                    : 'text-[#899EB3] hover:text-white'
                }`}
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                <span>Withdraw</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('history');
                  setFeedback(null);
                }}
                className={`py-2 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap ${
                  tab === 'history'
                    ? 'bg-[#1B2C3C] text-white shadow-sm'
                    : 'text-[#899EB3] hover:text-white'
                }`}
              >
                <ReceiptText className="w-3.5 h-3.5" />
                <span>History ({totalHistoryCount})</span>
              </button>
            </div>
          </div>

          {/* Active Tab Body */}
          <div className="px-4 sm:px-6 py-4 space-y-4">
            {feedback && (
              <div
                role="status"
                data-testid="cashier-feedback"
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-start gap-2 ${
                  feedback.kind === 'error'
                    ? 'bg-rose-500/10 border-rose-500/35 text-rose-300'
                    : 'bg-[#1EE082]/10 border-[#1EE082]/35 text-[#86F5BF]'
                }`}
              >
                {feedback.kind === 'error' ? (
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#1EE082]" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            {/* ===================== DEPOSIT TAB ===================== */}
            {tab === 'deposit' && (
              depositReceipt ? (
                <div className="bg-[#101B24] border border-[#1EE082]/30 rounded-2xl p-5 text-center space-y-4">
                  <div className="w-12 h-12 rounded-full bg-[#1EE082]/15 border border-[#1EE082]/35 mx-auto flex items-center justify-center">
                    <CheckCircle2 className="w-7 h-7 text-[#1EE082]" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-[#1EE082]">
                      Deposit Confirmed
                    </div>
                    <div className="font-mono-tabular text-3xl font-extrabold text-white mt-1">
                      +{formatInrPlain(depositReceipt.amount)}
                    </div>
                    <p className="text-xs text-[#879DB2] mt-1">
                      Added to your live playable balance
                    </p>
                  </div>

                  <div className="bg-[#0B1219] border border-[#1C2A37] rounded-xl p-3.5 text-xs space-y-2 text-left">
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Reference ID</span>
                      <span className="font-mono-tabular font-bold text-white">{depositReceipt.ref}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Method</span>
                      <span className="font-semibold text-zinc-200">{depositReceipt.method}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Fee</span>
                      <span className="font-semibold text-[#1EE082]">₹0.00 (Free)</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Processed At</span>
                      <span className="font-mono-tabular text-zinc-200">{depositReceipt.time}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setDepositReceipt(null);
                        setTab('history');
                        setHistorySubTab('deposits');
                      }}
                      className="py-2.5 rounded-xl bg-[#182633] hover:bg-[#223445] text-white text-xs font-bold border border-[#253849]"
                    >
                      View History
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="py-2.5 rounded-xl bg-[#1EE082] hover:bg-[#17CC74] text-[#051810] text-xs font-bold"
                    >
                      Play Aviator
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleDepositSubmit} className="space-y-4">
                  {/* Payment Method Grid */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#B4C4D4]">Choose Payment Method</div>
                    <div className="grid grid-cols-2 gap-2">
                      {DEPOSIT_SOURCES.map((src) => {
                        const active = depositSource === src.id;
                        return (
                          <button
                            key={src.id}
                            type="button"
                            onClick={() => setDepositSource(src.id)}
                            className={`relative p-3 rounded-xl border text-left transition-all ${
                              active
                                ? 'bg-[#13242F] border-[#1EE082]/70 shadow-[0_0_0_1px_rgba(30,224,130,0.2)]'
                                : 'bg-[#0F1720] border-[#1D2B38] hover:border-[#2C4052]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <PaymentBrandBadge
                                kind={
                                  src.id === 'upi'
                                    ? 'upi'
                                    : src.id === 'imps'
                                      ? 'bank'
                                      : src.id === 'card'
                                        ? 'card'
                                        : 'crypto'
                                }
                              />
                              {active && (
                                <span className="w-5 h-5 rounded-full bg-[#1EE082] text-[#04170E] flex items-center justify-center shrink-0">
                                  <Check className="w-3 h-3 stroke-[3]" />
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-bold text-white mt-2">{src.label}</div>
                            <div className="text-[11px] text-[#7E95AB] truncate">{src.sub}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Hero Amount Box */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label htmlFor="deposit-amount-input" className="text-xs font-semibold text-[#B4C4D4]">
                        Enter Deposit Amount
                      </label>
                      <span className="text-[11px] text-[#7E95AB]">Min ₹10 · Max ₹25,000</span>
                    </div>
                    <div className="flex items-center bg-[#090F15] border border-[#223242] focus-within:border-[#1EE082] rounded-xl px-4 py-3 gap-2 transition-colors">
                      <span className="text-2xl font-extrabold text-[#1EE082] select-none">₹</span>
                      <input
                        id="deposit-amount-input"
                        type="number"
                        step="1"
                        min="10"
                        max="25000"
                        value={depositAmount}
                        onChange={(e) => setDepositAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-2xl sm:text-3xl font-extrabold font-mono-tabular text-white focus:outline-none"
                      />
                      <span className="text-xs font-bold text-[#7D93A8] shrink-0">INR</span>
                    </div>

                    <div className="grid grid-cols-5 gap-1.5">
                      {DEPOSIT_PRESETS.map((val) => {
                        const selected = parsedDepositAmount === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => setDepositAmount(String(val))}
                            className={`py-2 rounded-lg text-xs font-mono-tabular font-bold border transition-colors ${
                              selected
                                ? 'bg-[#1EE082]/15 border-[#1EE082]/60 text-[#1EE082]'
                                : 'bg-[#0F1720] hover:bg-[#172430] border-[#1D2B38] text-[#B8C7D6]'
                            }`}
                          >
                            ₹{val.toLocaleString('en-IN')}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Clean Receipt Summary */}
                  <div className="bg-[#0F1720] border border-[#1C2A37] rounded-xl p-3.5 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Payment Method</span>
                      <span className="font-semibold text-zinc-200">{activeDepositSource.label}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Processing Time</span>
                      <span className="font-semibold text-zinc-200">{activeDepositSource.eta}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Platform Fee</span>
                      <span className="font-bold text-[#1EE082]">₹0.00 (Free)</span>
                    </div>
                    <div className="pt-2 border-t border-[#1D2C3A] flex justify-between items-center">
                      <span className="font-semibold text-white">Total Wallet Credit</span>
                      <span className="font-mono-tabular text-base font-extrabold text-[#1EE082]">
                        {depositCheck.valid ? formatInrPlain(depositCheck.amount) : '₹0.00'}
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    data-testid="submit-deposit-btn"
                    disabled={busy || !depositCheck.valid}
                    className="w-full py-3.5 px-4 bg-[#1EE082] hover:bg-[#17CC74] active:scale-[0.99] text-[#051810] font-display font-extrabold text-sm rounded-xl transition-all disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 shadow-lg shadow-[#1EE082]/15"
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ArrowDownLeft className="w-4 h-4 stroke-[2.5]" />
                    )}
                    <span>
                      {depositCheck.valid
                        ? `Deposit ${formatInrPlain(depositCheck.amount)} Now`
                        : 'Enter Valid Amount'}
                    </span>
                  </button>
                </form>
              )
            )}

            {/* ===================== WITHDRAW TAB ===================== */}
            {tab === 'withdraw' && (
              <div className="space-y-4">
                {/* Payout Rail Cards */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#B4C4D4]">Select Payout Method</span>
                    <span className="text-[11px] text-[#7E95AB]">{railCfg.eta}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {RAIL_LIST.map((railId) => {
                      const cfg = WITHDRAWAL_RAILS[railId];
                      const Icon = getRailIcon(railId);
                      const active = selectedRail === railId;
                      return (
                        <button
                          key={railId}
                          type="button"
                          data-testid={`rail-${railId}`}
                          onClick={() => {
                            setSelectedRail(railId);
                            setShowAddMethod(false);
                            setFeedback(null);
                          }}
                          className={`p-2.5 rounded-xl border text-left transition-all ${
                            active
                              ? 'bg-[#13242F] border-[#1EE082]/70 text-white'
                              : 'bg-[#0F1720] border-[#1D2B38] text-[#9FB2C5] hover:border-[#2C4052]'
                          }`}
                        >
                          <Icon className={`w-4 h-4 mb-1.5 ${active ? 'text-[#1EE082]' : 'text-[#849BB1]'}`} />
                          <div className="text-xs font-bold leading-tight">{cfg.shortName}</div>
                          <div className="text-[10px] text-[#7E95AB] mt-0.5 truncate">
                            Min ₹{cfg.minAmount}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Verified Destination Accounts */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#B4C4D4]">
                      Payout Account ({railCfg.shortName})
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddMethod((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#1EE082] hover:text-[#4DF0A0]"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{showAddMethod ? 'Cancel' : 'Add Account'}</span>
                    </button>
                  </div>

                  {showAddMethod ? (
                    <form
                      onSubmit={handleSaveMethod}
                      className="bg-[#090F15] border border-[#203040] rounded-xl p-3.5 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-[#8DA2B6] mb-1">
                            Account Nickname
                          </label>
                          <input
                            type="text"
                            value={newLabel}
                            onChange={(e) => setNewLabel(e.target.value)}
                            placeholder="e.g. HDFC Savings"
                            className="w-full bg-[#101922] border border-[#243647] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#1EE082]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#8DA2B6] mb-1">
                            {railCfg.networkLabel}
                          </label>
                          <input
                            type="text"
                            value={newNetwork}
                            onChange={(e) => setNewNetwork(e.target.value)}
                            placeholder={railCfg.networkPlaceholder}
                            className="w-full bg-[#101922] border border-[#243647] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#1EE082]"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[#8DA2B6] mb-1">
                          {railCfg.destinationLabel}
                        </label>
                        <input
                          type="text"
                          value={newDestination}
                          onChange={(e) => setNewDestination(e.target.value)}
                          placeholder={railCfg.destinationPlaceholder}
                          className="w-full bg-[#101922] border border-[#243647] rounded-lg px-3 py-2 text-xs font-mono-tabular text-white focus:outline-none focus:border-[#1EE082]"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full sm:w-auto px-4 py-2 bg-[#1EE082] hover:bg-[#17CC74] text-[#051810] text-xs font-extrabold rounded-lg transition-colors disabled:opacity-50"
                      >
                        Save Payout Account
                      </button>
                    </form>
                  ) : railMethods.length === 0 ? (
                    <div className="bg-[#0F1720] border border-dashed border-[#283B4E] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-zinc-200">
                          No {railCfg.shortName} account saved yet
                        </div>
                        <div className="text-[11px] text-[#7E95AB] mt-0.5">{railCfg.feeLabel}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowAddMethod(true)}
                        className="px-3.5 py-2 bg-[#182838] hover:bg-[#22374C] text-white text-xs font-bold rounded-lg border border-[#2A4054]"
                      >
                        + Add {railCfg.shortName}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {railMethods.map((m) => {
                        const selected = selectedMethodId === m.id;
                        return (
                          <div
                            key={m.id}
                            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border transition-all ${
                              selected
                                ? 'bg-[#13242F] border-[#1EE082]/65'
                                : 'bg-[#0F1720] border-[#1D2B38] hover:border-[#2C4052]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedMethodId(m.id)}
                              className="flex-1 flex items-center gap-3 text-left min-w-0"
                            >
                              <span
                                className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                                  selected
                                    ? 'bg-[#1EE082] border-[#1EE082] text-[#051810]'
                                    : 'border-[#3A4F63]'
                                }`}
                              >
                                {selected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                              </span>
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-white truncate">{m.label}</div>
                                <div className="text-[11px] font-mono-tabular text-[#849BB1] truncate">
                                  {m.destinationMasked} · {m.networkOrRouting}
                                </div>
                              </div>
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${m.label}`}
                              onClick={() => void onDeletePaymentMethod(m.id)}
                              className="p-1.5 text-[#6A8096] hover:text-rose-400 transition-colors shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Amount + PIN + Summary Form */}
                <form onSubmit={handleWithdrawSubmit} className="space-y-3.5 pt-2 border-t border-[#1B2834]">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="withdraw-amount-input" className="text-xs font-semibold text-[#B4C4D4]">
                        Withdrawal Amount
                      </label>
                      <div className="flex items-center gap-1.5">
                        {[
                          { label: '25%', mult: 0.25 },
                          { label: '50%', mult: 0.5 },
                          { label: 'Max', mult: 1 },
                        ].map((pct) => (
                          <button
                            key={pct.label}
                            type="button"
                            onClick={() =>
                              setWithdrawAmount(
                                String(Math.max(0, Math.floor(wallet.balance * pct.mult)))
                              )
                            }
                            className="px-2 py-0.5 rounded bg-[#15222E] hover:bg-[#1E3142] text-[10px] font-bold text-[#1EE082] border border-[#233748]"
                          >
                            {pct.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center bg-[#090F15] border border-[#223242] focus-within:border-[#1EE082] rounded-xl px-4 py-2.5 gap-2 transition-colors">
                      <span className="text-xl font-extrabold text-[#1EE082] select-none">₹</span>
                      <input
                        id="withdraw-amount-input"
                        type="number"
                        step="0.01"
                        min={railCfg.minAmount}
                        max={railCfg.maxAmount}
                        value={withdrawAmount}
                        onChange={(e) => setWithdrawAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-2xl font-extrabold font-mono-tabular text-white focus:outline-none"
                      />
                      <span className="text-xs font-bold text-[#7D93A8]">INR</span>
                    </div>
                  </div>

                  {/* Security PIN Input */}
                  <div>
                    <label
                      htmlFor="withdraw-pin-input"
                      className="flex items-center gap-1.5 text-xs font-semibold text-[#B4C4D4] mb-1.5"
                    >
                      <Lock className="w-3.5 h-3.5 text-amber-400" />
                      <span>{wallet.hasPin ? 'Security PIN (4–6 Digits)' : 'Create 4–6 Digit Security PIN'}</span>
                    </label>
                    <div className="flex items-center bg-[#090F15] border border-[#223242] focus-within:border-[#1EE082] rounded-xl px-3.5 py-2.5 gap-2">
                      <input
                        id="withdraw-pin-input"
                        type={showWithdrawPin ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={withdrawPin}
                        onChange={(e) => setWithdrawPin(e.target.value.replace(/\D/g, ''))}
                        placeholder={wallet.hasPin ? 'Enter PIN to authorize' : 'Set a 4–6 digit PIN'}
                        className="w-full min-w-0 bg-transparent text-sm font-mono-tabular tracking-[0.22em] text-white placeholder:tracking-normal focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showWithdrawPin ? 'Hide PIN' : 'Show PIN'}
                        onClick={() => setShowWithdrawPin((v) => !v)}
                        className="text-[#7D93A8] hover:text-white"
                      >
                        {showWithdrawPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* Live Fee & Net Breakdown */}
                  <div className="bg-[#0F1720] border border-[#1C2A37] rounded-xl p-3.5 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Requested Amount</span>
                      <span className="font-mono-tabular text-zinc-200">{formatInrPlain(quote.amount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Processing Fee</span>
                      <span className={`font-mono-tabular font-semibold ${quote.fee === 0 ? 'text-[#1EE082]' : 'text-zinc-200'}`}>
                        {quote.fee === 0 ? '₹0.00 (Free)' : formatInrPlain(quote.fee)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#7E95AB]">Estimated Arrival</span>
                      <span className="text-zinc-200">{railCfg.eta}</span>
                    </div>
                    <div className="pt-2 border-t border-[#1D2C3A] flex justify-between items-center">
                      <span className="font-semibold text-white">You Receive</span>
                      <span className="font-mono-tabular text-base font-extrabold text-[#1EE082]">
                        {formatInrPlain(quote.netAmount)}
                      </span>
                    </div>
                    {!quote.valid && quote.error && (
                      <div className="text-[11px] font-semibold text-rose-400 pt-1">{quote.error}</div>
                    )}
                  </div>

                  <button
                    type="submit"
                    data-testid="submit-withdrawal-btn"
                    disabled={busy || !selectedMethodId || !quote.valid}
                    className="w-full py-3.5 px-4 bg-[#1EE082] hover:bg-[#17CC74] active:scale-[0.99] text-[#051810] font-display font-extrabold text-sm rounded-xl transition-all disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 shadow-lg shadow-[#1EE082]/15"
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ArrowUpRight className="w-4 h-4 stroke-[2.5]" />
                    )}
                    <span>
                      {quote.valid
                        ? `Withdraw ${formatInrPlain(quote.netAmount)} Now`
                        : 'Confirm Secure Withdrawal'}
                    </span>
                  </button>
                </form>
              </div>
            )}

            {/* ===================== HISTORY / LEDGER TAB ===================== */}
            {tab === 'history' && (
              <div className="space-y-3.5">
                {/* Real Indian Payment App Sub-Tabs: Withdrawal History | Deposit History */}
                <div className="grid grid-cols-2 border-b border-[#1E2C3A]">
                  <button
                    type="button"
                    data-testid="history-subtab-withdrawals"
                    onClick={() => setHistorySubTab('withdrawals')}
                    className={`pb-2.5 pt-1 text-xs sm:text-sm font-bold flex items-center justify-center gap-2 border-b-2 transition-colors ${
                      historySubTab === 'withdrawals'
                        ? 'border-[#1EE082] text-white'
                        : 'border-transparent text-[#7D93A8] hover:text-zinc-200'
                    }`}
                  >
                    <span
                      className={`w-3.5 h-3 rounded-[3px] inline-block ${
                        historySubTab === 'withdrawals' ? 'bg-[#1EE082]' : 'bg-[#425568]'
                      }`}
                    />
                    <span>Withdrawal History</span>
                  </button>
                  <button
                    type="button"
                    data-testid="history-subtab-deposits"
                    onClick={() => setHistorySubTab('deposits')}
                    className={`pb-2.5 pt-1 text-xs sm:text-sm font-bold flex items-center justify-center gap-2 border-b-2 transition-colors ${
                      historySubTab === 'deposits'
                        ? 'border-[#1EE082] text-white'
                        : 'border-transparent text-[#7D93A8] hover:text-zinc-200'
                    }`}
                  >
                    <Wallet
                      className={`w-4 h-4 ${
                        historySubTab === 'deposits' ? 'text-[#1EE082]' : 'text-[#647B92]'
                      }`}
                    />
                    <span>Deposit History</span>
                  </button>
                </div>

                {/* Withdrawal History Cards matching Reference Screenshot */}
                {historySubTab === 'withdrawals' && (
                  withdrawals.length === 0 ? (
                    <div className="bg-[#0F1720] border border-dashed border-[#233546] rounded-2xl py-10 px-4 text-center space-y-2">
                      <ReceiptText className="w-7 h-7 text-[#4D657C] mx-auto" />
                      <div className="text-xs font-semibold text-[#A9B9C9]">No withdrawals yet</div>
                      <p className="text-[11px] text-[#748A9F] max-w-xs mx-auto">
                        Your UPI, Bank IMPS, Card, and USDC withdrawals will appear here with real status badges.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5" data-testid="withdrawal-ledger-list">
                      {withdrawals.map((wd) => {
                        const isSuccess = wd.status === 'completed';
                        const isFailed = wd.status === 'cancelled';
                        const badgeKind =
                          wd.rail === 'paypal'
                            ? 'upi'
                            : wd.rail === 'bank_ach'
                              ? 'bank'
                              : wd.rail === 'card_direct'
                                ? 'card'
                                : 'crypto';
                        const statusLabel = isSuccess
                          ? 'SUCCESS'
                          : isFailed
                            ? 'FAILED'
                            : 'PENDING';
                        const statusClasses = isSuccess
                          ? 'bg-[#12B76A] text-white'
                          : isFailed
                            ? 'bg-[#E53935] text-white'
                            : 'bg-[#D97706] text-white';

                        return (
                          <div
                            key={wd.id}
                            className="bg-[#111B24] border border-[#223140] rounded-2xl px-3.5 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <PaymentBrandBadge kind={badgeKind} />
                              <div className="min-w-0">
                                <div className="text-[13px] sm:text-sm font-bold text-white truncate">
                                  {getWithdrawalTitle(wd.rail)}
                                </div>
                                <div className="text-[11px] font-mono-tabular text-[#8A9FB5] mt-0.5 truncate">
                                  {formatDateTimeDDMMYYYY(wd.createdAt)}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1.5 shrink-0">
                              <div className="font-mono-tabular text-sm sm:text-[15px] font-extrabold text-[#F04438]">
                                -{formatInrPlain(wd.netAmount)}
                              </div>
                              <div className="flex items-center gap-1.5">
                                {(wd.status === 'processing' || wd.status === 'pending_review') && (
                                  <button
                                    type="button"
                                    onClick={() => void onCancelWithdrawal(wd.id)}
                                    className="px-2 py-0.5 rounded-md bg-[#1C2A38] hover:bg-rose-600/80 text-[10px] font-bold text-zinc-200 hover:text-white border border-[#2C3F52] transition-colors"
                                  >
                                    Cancel
                                  </button>
                                )}
                                <span
                                  className={`inline-flex items-center justify-center px-3 py-0.5 rounded-md text-[10px] font-extrabold tracking-wider uppercase ${statusClasses}`}
                                >
                                  {statusLabel}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                )}

                {/* Deposit History Cards matching Reference Screenshot */}
                {historySubTab === 'deposits' && (
                  depositHistory.length === 0 ? (
                    <div className="bg-[#0F1720] border border-dashed border-[#233546] rounded-2xl py-10 px-4 text-center space-y-2">
                      <Wallet className="w-7 h-7 text-[#4D657C] mx-auto" />
                      <div className="text-xs font-semibold text-[#A9B9C9]">No deposits yet</div>
                      <p className="text-[11px] text-[#748A9F] max-w-xs mx-auto">
                        Every completed UPI, Bank, Card, and USDC deposit will be logged here.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5" data-testid="deposit-ledger-list">
                      {depositHistory.map((dep) => {
                        const isSuccess = dep.status === 'success';
                        const badgeKind =
                          dep.methodId === 'upi'
                            ? 'upi'
                            : dep.methodId === 'imps'
                              ? 'bank'
                              : dep.methodId === 'card'
                                ? 'card'
                                : 'crypto';
                        return (
                          <div
                            key={dep.id}
                            className="bg-[#111B24] border border-[#223140] rounded-2xl px-3.5 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <PaymentBrandBadge kind={badgeKind} />
                              <div className="min-w-0">
                                <div className="text-[13px] sm:text-sm font-bold text-white truncate">
                                  {getDepositTitle(dep.methodId)}
                                </div>
                                <div className="text-[11px] font-mono-tabular text-[#8A9FB5] mt-0.5 truncate">
                                  {formatDateTimeDDMMYYYY(dep.createdAt)}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1.5 shrink-0">
                              <div
                                className={`font-mono-tabular text-sm sm:text-[15px] font-extrabold ${
                                  isSuccess ? 'text-[#1EE082]' : 'text-[#F04438]'
                                }`}
                              >
                                {isSuccess ? `+${formatInrPlain(dep.amount)}` : formatInrPlain(dep.amount)}
                              </div>
                              <span
                                className={`inline-flex items-center justify-center px-3 py-0.5 rounded-md text-[10px] font-extrabold tracking-wider uppercase ${
                                  isSuccess ? 'bg-[#12B76A] text-white' : 'bg-[#E53935] text-white'
                                }`}
                              >
                                {isSuccess ? 'SUCCESS' : 'FAILED'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                )}

                {/* Security PIN Card cleanly below history list */}
                <form
                  onSubmit={handlePinSave}
                  className="bg-[#0F1720] border border-[#1C2A37] rounded-xl p-3.5 flex flex-wrap items-end justify-between gap-3 mt-2"
                >
                  <div className="flex-1 min-w-[180px]">
                    <label
                      htmlFor="update-pin-input"
                      className="flex items-center gap-1.5 text-[11px] font-semibold text-[#B4C4D4] mb-1.5"
                    >
                      <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="whitespace-nowrap">
                        {wallet.hasPin ? 'Update Withdrawal PIN' : 'Set Withdrawal PIN'}
                      </span>
                    </label>
                    <div className="flex items-center bg-[#090F15] border border-[#223242] focus-within:border-[#1EE082] rounded-lg px-3 py-1.5 gap-2">
                      <input
                        id="update-pin-input"
                        type={showNewPin ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={newPinInput}
                        onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 4–6 digits"
                        className="w-full min-w-0 bg-transparent text-xs font-mono-tabular tracking-[0.2em] text-white placeholder:tracking-normal focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showNewPin ? 'Hide new PIN' : 'Show new PIN'}
                        onClick={() => setShowNewPin((v) => !v)}
                        className="text-[#7D93A8] hover:text-white"
                      >
                        {showNewPin ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 py-1.5 bg-[#1EE082] hover:bg-[#17CC74] text-[#051810] text-xs font-extrabold rounded-lg transition-colors"
                  >
                    Save PIN
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
