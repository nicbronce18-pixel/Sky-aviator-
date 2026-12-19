import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Coins,
  CreditCard,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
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

interface CashierModalProps {
  open: boolean;
  initialTab: 'withdraw' | 'deposit' | 'history';
  wallet: WalletSummary;
  paymentMethods: SavedPaymentMethod[];
  withdrawals: WithdrawalRecord[];
  isSignedIn: boolean;
  onClose: () => void;
  onDeposit: (amount: number) => Promise<void>;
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

const RAIL_LIST: PayoutRail[] = ['bank_ach', 'crypto_usdc', 'card_direct', 'paypal'];

function getRailIcon(rail: PayoutRail) {
  switch (rail) {
    case 'bank_ach':
      return Building2;
    case 'crypto_usdc':
      return Coins;
    case 'card_direct':
      return CreditCard;
    case 'paypal':
      return Wallet;
  }
}

export const CashierModal: React.FC<CashierModalProps> = ({
  open,
  initialTab,
  wallet,
  paymentMethods,
  withdrawals,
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
  const [selectedRail, setSelectedRail] = useState<PayoutRail>('bank_ach');
  const [selectedMethodId, setSelectedMethodId] = useState<string>('');
  const [showAddMethod, setShowAddMethod] = useState<boolean>(false);

  // Add payout method fields
  const [newLabel, setNewLabel] = useState('');
  const [newDestination, setNewDestination] = useState('');
  const [newNetwork, setNewNetwork] = useState('');

  // Withdraw form fields
  const [withdrawAmount, setWithdrawAmount] = useState('100');
  const [withdrawPin, setWithdrawPin] = useState('');

  // Deposit form fields
  const [depositAmount, setDepositAmount] = useState('100');
  const [depositSource, setDepositSource] = useState<'card' | 'usdc' | 'wire'>('card');

  // Security PIN management
  const [newPinInput, setNewPinInput] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  React.useEffect(() => {
    if (open) {
      setTab(initialTab);
      setFeedback(null);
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
  const quote = calculateWithdrawalQuote(selectedRail, parsedWithdrawAmount, wallet.balance);

  const handleSaveMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const labelClean = newLabel.trim();
    if (labelClean.length < 2) {
      setFeedback({ kind: 'error', text: 'Enter a nickname (at least 2 characters) for this payout method.' });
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
      setFeedback({ kind: 'success', text: `Saved verified destination: ${created.destinationMasked}` });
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
        text: `Withdrawal ${wd.referenceCode} submitted for ${formatCurrency(wd.netAmount)} net payout via ${railCfg.shortName}.`,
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
    const amount = Number.parseFloat(depositAmount) || 0;
    const check = validateDepositAmount(amount);
    if (!check.valid) {
      setFeedback({ kind: 'error', text: check.error || 'Invalid deposit amount.' });
      return;
    }

    setBusy(true);
    try {
      await onDeposit(check.amount);
      setFeedback({
        kind: 'success',
        text: `Credited ${formatCurrency(check.amount)} to your playable wallet.`,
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cashier-modal-title"
      data-testid="cashier-modal"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-5"
    >
      <div className="bg-[#131B29] border border-slate-700/80 rounded-xl max-w-2xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <h2 id="cashier-modal-title" className="font-display text-lg font-bold text-white">
              Secure Cashier &amp; Withdrawals
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close cashier"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Balance & Sync Strip */}
        <div className="px-5 py-3.5 bg-[#0E1420] border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <div>
              <div className="text-[11px] font-medium text-slate-400">Available Balance</div>
              <div
                data-testid="cashier-available-balance"
                className="font-mono-tabular text-lg font-bold text-white"
              >
                {formatCurrency(wallet.balance)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-400">In Withdrawal Escrow</div>
              <div className="font-mono-tabular text-sm font-semibold text-amber-400">
                {formatCurrency(wallet.lockedBalance)}
              </div>
            </div>
            <div className="hidden sm:block">
              <div className="text-[11px] font-medium text-slate-400">Total Withdrawn</div>
              <div className="font-mono-tabular text-sm font-semibold text-emerald-400">
                {formatCurrency(wallet.totalWithdrawn)}
              </div>
            </div>
          </div>

          {!isSignedIn && (
            <button
              type="button"
              onClick={() => void onSignIn()}
              className="px-3 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-lg transition-colors whitespace-nowrap"
            >
              Sign In to Sync Cloud Wallet
            </button>
          )}
        </div>

        {/* Tabs */}
        <div className="px-3 sm:px-5 pt-3 border-b border-slate-800 grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => {
              setTab('withdraw');
              setFeedback(null);
            }}
            className={`px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold border-b-2 transition-colors whitespace-nowrap text-center ${
              tab === 'withdraw'
                ? 'border-emerald-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Withdraw Funds
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('deposit');
              setFeedback(null);
            }}
            className={`px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold border-b-2 transition-colors whitespace-nowrap text-center ${
              tab === 'deposit'
                ? 'border-emerald-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Instant Deposit
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('history');
              setFeedback(null);
            }}
            className={`px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold border-b-2 transition-colors whitespace-nowrap text-center ${
              tab === 'history'
                ? 'border-emerald-400 text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Ledger ({withdrawals.length})
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {feedback && (
            <div
              role="status"
              data-testid="cashier-feedback"
              className={`px-3.5 py-2.5 rounded-lg border text-xs font-medium ${
                feedback.kind === 'error'
                  ? 'bg-rose-500/10 border-rose-500/40 text-rose-300'
                  : 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {tab === 'withdraw' && (
            <div className="space-y-4">
              {/* Rail Selector */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-300">1. Select Payout Rail</div>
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
                        className={`p-3 rounded-lg border text-left transition-colors ${
                          active
                            ? 'bg-[#1D283A] border-emerald-500/70 text-white'
                            : 'bg-[#0E1420] border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <Icon className={`w-4 h-4 mb-1.5 ${active ? 'text-emerald-400' : 'text-slate-400'}`} />
                        <div className="text-xs font-semibold leading-tight">{cfg.shortName}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">{cfg.eta}</div>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-slate-400">
                  {railCfg.feeLabel} · Min ₹{railCfg.minAmount} · {railCfg.securityNote}
                </p>
              </div>

              {/* Saved Destinations */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">
                    2. Verified Destination ({railCfg.shortName})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAddMethod((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400 hover:text-emerald-300"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {showAddMethod ? 'Cancel New Method' : 'Add Destination'}
                  </button>
                </div>

                {showAddMethod ? (
                  <form
                    onSubmit={handleSaveMethod}
                    className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Method Nickname
                        </label>
                        <input
                          type="text"
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          placeholder="e.g. Main Vault Account"
                          className="w-full bg-[#131B29] border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          {railCfg.networkLabel}
                        </label>
                        <input
                          type="text"
                          value={newNetwork}
                          onChange={(e) => setNewNetwork(e.target.value)}
                          placeholder={railCfg.networkPlaceholder}
                          className="w-full bg-[#131B29] border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-400 mb-1">
                        {railCfg.destinationLabel}
                      </label>
                      <input
                        type="text"
                        value={newDestination}
                        onChange={(e) => setNewDestination(e.target.value)}
                        placeholder={railCfg.destinationPlaceholder}
                        className="w-full bg-[#131B29] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold rounded-md transition-colors disabled:opacity-50"
                    >
                      Save Verified Destination
                    </button>
                  </form>
                ) : railMethods.length === 0 ? (
                  <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-400">
                      No saved {railCfg.shortName} destination yet.
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddMethod(true)}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-md"
                    >
                      Add {railCfg.shortName}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {railMethods.map((m) => (
                      <div
                        key={m.id}
                        className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border transition-colors ${
                          selectedMethodId === m.id
                            ? 'bg-[#1A2436] border-emerald-500/60'
                            : 'bg-[#0B0F17] border-slate-800'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedMethodId(m.id)}
                          className="flex-1 text-left"
                        >
                          <div className="text-xs font-semibold text-white">{m.label}</div>
                          <div className="text-[11px] font-mono-tabular text-slate-400">
                            {m.destinationMasked} · {m.networkOrRouting}
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${m.label}`}
                          onClick={() => void onDeletePaymentMethod(m.id)}
                          className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Amount & Security PIN */}
              <form onSubmit={handleWithdrawSubmit} className="space-y-3 pt-1 border-t border-slate-800/80">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor="withdraw-amount-input" className="text-xs font-semibold text-slate-300">
                        3. Withdrawal Amount (₹)
                      </label>
                      <button
                        type="button"
                        onClick={() => setWithdrawAmount(Math.floor(wallet.balance).toString())}
                        className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300"
                      >
                        Max
                      </button>
                    </div>
                    <input
                      id="withdraw-amount-input"
                      type="number"
                      step="0.01"
                      min={railCfg.minAmount}
                      max={railCfg.maxAmount}
                      value={withdrawAmount}
                      onChange={(e) => setWithdrawAmount(e.target.value)}
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="withdraw-pin-input" className="flex items-center gap-1.5 text-xs font-semibold text-slate-300 mb-1">
                      <Lock className="w-3.5 h-3.5 text-amber-400" />
                      <span>{wallet.hasPin ? '4. Confirm Security PIN' : '4. Set 4–6 Digit Security PIN'}</span>
                    </label>
                    <input
                      id="withdraw-pin-input"
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      value={withdrawPin}
                      onChange={(e) => setWithdrawPin(e.target.value.replace(/\D/g, ''))}
                      placeholder={wallet.hasPin ? 'Enter 4–6 digit PIN' : 'Create 4–6 digit PIN'}
                      className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                {/* Live Fee & Net Payout Summary */}
                <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-0.5">
                    <div className="text-slate-400">
                      Gross: <span className="font-mono-tabular text-slate-200">{formatCurrency(quote.amount)}</span>
                      <span className="mx-2">·</span>
                      Rail Fee: <span className="font-mono-tabular text-slate-200">{formatCurrency(quote.fee)}</span>
                    </div>
                    {!quote.valid && quote.error && (
                      <div className="text-rose-400 font-medium">{quote.error}</div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-400">Net Disbursement</div>
                    <div className="font-mono-tabular text-base font-bold text-emerald-400">
                      {formatCurrency(quote.netAmount)}
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  data-testid="submit-withdrawal-btn"
                  disabled={busy || !selectedMethodId || !quote.valid}
                  className="w-full py-3 px-4 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-display font-bold text-sm rounded-xl transition-colors disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
                >
                  <ArrowUpRight className="w-4 h-4" />
                  <span>Confirm Secure Withdrawal</span>
                </button>
              </form>
            </div>
          )}

          {tab === 'deposit' && (
            <form onSubmit={handleDepositSubmit} className="space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-300">Funding Source</div>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'card' as const, label: 'UPI / RuPay / Card', note: 'Instant' },
                    { id: 'usdc' as const, label: 'Crypto INR Eq.', note: 'Zero Fee' },
                    { id: 'wire' as const, label: 'Bank IMPS / NEFT', note: 'Cleared' },
                  ].map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      onClick={() => setDepositSource(src.id)}
                      className={`p-3 rounded-lg border text-left transition-colors ${
                        depositSource === src.id
                          ? 'bg-[#1D283A] border-emerald-500/70 text-white'
                          : 'bg-[#0E1420] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{src.label}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{src.note}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label htmlFor="deposit-amount-input" className="block text-xs font-semibold text-slate-300">
                  Deposit Amount (₹10 – ₹25,000)
                </label>
                <input
                  id="deposit-amount-input"
                  type="number"
                  step="1"
                  min="10"
                  max="25000"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2.5 text-base font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                />
                <div className="grid grid-cols-5 gap-2">
                  {[25, 50, 100, 500, 1000].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setDepositAmount(String(val))}
                      className="py-1.5 text-xs font-mono-tabular font-semibold bg-[#0E1420] hover:bg-[#1A2436] border border-slate-800 text-slate-200 rounded-md"
                    >
                      +₹{val}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                data-testid="submit-deposit-btn"
                disabled={busy}
                className="w-full py-3 px-4 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-display font-bold text-sm rounded-xl transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                <ArrowDownLeft className="w-4 h-4" />
                <span>Deposit Funds Now</span>
              </button>
            </form>
          )}

          {tab === 'history' && (
            <div className="space-y-5">
              {/* Withdrawal Security PIN Setting */}
              <form
                onSubmit={handlePinSave}
                className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 flex flex-wrap items-end justify-between gap-3"
              >
                <div className="flex-1 min-w-[200px]">
                  <label htmlFor="update-pin-input" className="block text-xs font-semibold text-slate-300 mb-1">
                    {wallet.hasPin ? 'Update Withdrawal Security PIN' : 'Set Withdrawal Security PIN (4–6 Digits)'}
                  </label>
                  <input
                    id="update-pin-input"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={newPinInput}
                    onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="Enter 4–6 digits"
                    className="w-full bg-[#131B29] border border-slate-700 rounded-md px-3 py-1.5 text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-md transition-colors"
                >
                  Save PIN
                </button>
              </form>

              {/* Withdrawals Ledger */}
              {withdrawals.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  No withdrawals submitted yet. Requests appear here with escrow tracking and reference codes.
                </div>
              ) : (
                <div className="space-y-2" data-testid="withdrawal-ledger-list">
                  {withdrawals.map((wd) => (
                    <div
                      key={wd.id}
                      className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular font-bold text-white">{wd.referenceCode}</span>
                          <span className="text-slate-500">·</span>
                          <span className="text-slate-300">{WITHDRAWAL_RAILS[wd.rail]?.shortName || wd.rail}</span>
                          <span className="text-slate-500">·</span>
                          <span className="font-mono-tabular text-slate-400">{wd.destinationMasked}</span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Gross {formatCurrency(wd.amount)} · Fee {formatCurrency(wd.fee)} · Net{' '}
                          <span className="text-emerald-400 font-semibold font-mono-tabular">
                            {formatCurrency(wd.netAmount)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span
                          className={`font-semibold capitalize ${
                            wd.status === 'completed'
                              ? 'text-emerald-400'
                              : wd.status === 'cancelled'
                                ? 'text-slate-500'
                                : 'text-amber-400'
                          }`}
                        >
                          {wd.status === 'processing' ? 'Escrow Clearing' : wd.status}
                        </span>
                        {(wd.status === 'processing' || wd.status === 'pending_review') && (
                          <button
                            type="button"
                            onClick={() => void onCancelWithdrawal(wd.id)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-rose-600/80 text-slate-200 hover:text-white rounded text-[11px] font-semibold transition-colors"
                          >
                            Cancel &amp; Refund
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
