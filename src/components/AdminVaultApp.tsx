import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  History,
  Lock,
  LogOut,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { auth, signInWithGoogle, signOutAccount } from '../lib/firebase';
import { AdminUsersTable } from './AdminUsersTable';
import type {
  AdminOverview,
  InboxMessage,
  QrDepositRequestRecord,
  WalletTransaction,
  WithdrawalRecord,
} from '../shared/types';

type AdminTab = 'deposits' | 'withdrawals' | 'users' | 'transactions' | 'messages';

interface AdminUserRow {
  accountKey: string;
  displayName: string;
  balance: number;
  lockedBalance: number;
  totalDeposited: number;
  totalWithdrawn: number;
  kycTier: 'standard' | 'verified';
  hasPin: boolean;
  depositsCount: number;
  withdrawalsCount: number;
  referralCode: string;
}

interface AdminDepositRow extends QrDepositRequestRecord {
  accountKey: string;
  displayName: string;
  smsMatchStatus: 'matched' | 'amount_mismatch' | 'unmatched_sms_present' | 'no_sms';
  smsFoundAmount: number | null;
}

interface AdminWithdrawalRow extends WithdrawalRecord {
  accountKey: string;
  displayName: string;
}

interface AdminMessageRow extends InboxMessage {
  accountKey: string;
  displayName: string;
}

const formatInr = (value: number) =>
  `₹${(Number.isFinite(value) ? value : 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const formatTime = (ms: number) => {
  try {
    return new Date(ms).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
};

export default function AdminVaultApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authStatus, setAuthStatus] = useState<'idle' | 'checking' | 'authorized' | 'denied'>('idle');
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('deposits');
  const [loading, setLoading] = useState(false);
  const [actionBusyKey, setActionBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [deposits, setDeposits] = useState<AdminDepositRow[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalRow[]>([]);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [messages, setMessages] = useState<AdminMessageRow[]>([]);

  const [depositFilter, setDepositFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [withdrawalFilter, setWithdrawalFilter] = useState<'all' | 'pending' | 'completed' | 'cancelled'>('all');
  const [userSearch, setUserSearch] = useState('');
  const [rejectDraft, setRejectDraft] = useState<{ id: string; accountKey: string; kind: 'deposit' | 'withdrawal'; reason: string } | null>(null);
  const [replyDraft, setReplyDraft] = useState<{ accountKey: string; referenceId: string | null; category: InboxMessage['category']; body: string } | null>(null);

  useEffect(() => {
    document.title = 'AeroVault Control · Restricted Admin Portal';
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setAuthStatus('idle');
        setAuthError(null);
      }
    });
    return unsub;
  }, []);

  const adminFetch = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Not authenticated.');
      }
      const idToken = await currentUser.getIdToken();
      const res = await fetch(url, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
          ...(init?.headers ?? {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`);
        (err as Error & { status?: number }).status = res.status;
        throw err;
      }
      return data as T;
    },
    []
  );

  const loadAllAdminData = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoading(true);
    setBanner(null);
    try {
      const [ov, us, dp, wd, tx, ms] = await Promise.all([
        adminFetch<{ ok: boolean; overview: AdminOverview }>('/api/admin/overview'),
        adminFetch<{ ok: boolean; users: AdminUserRow[] }>('/api/admin/users'),
        adminFetch<{ ok: boolean; deposits: AdminDepositRow[] }>('/api/admin/deposits'),
        adminFetch<{ ok: boolean; withdrawals: AdminWithdrawalRow[] }>('/api/admin/withdrawals'),
        adminFetch<{ ok: boolean; transactions: WalletTransaction[] }>('/api/admin/transactions'),
        adminFetch<{ ok: boolean; messages: AdminMessageRow[] }>('/api/admin/messages'),
      ]);
      setOverview(ov.overview);
      setUsers(us.users);
      setDeposits(dp.deposits);
      setWithdrawals(wd.withdrawals);
      setTransactions(tx.transactions);
      setMessages(ms.messages);
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to refresh admin data.',
      });
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;
    setAuthStatus('checking');
    setAuthError(null);
    void adminFetch<{ ok: boolean }>('/api/admin/me')
      .then(() => {
        if (cancelled) return;
        setAuthStatus('authorized');
        void loadAllAdminData();
      })
      .catch((err) => {
        if (cancelled) return;
        setAuthStatus('denied');
        setAuthError(
          err instanceof Error
            ? err.message
            : 'This Google account is not authorized to access the private admin dashboard.'
        );
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, adminFetch, loadAllAdminData]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutAccount();
    setOverview(null);
    setUsers([]);
    setDeposits([]);
    setWithdrawals([]);
    setTransactions([]);
    setMessages([]);
  };

  const handleVerifyDeposit = async (row: AdminDepositRow) => {
    setActionBusyKey(`dep:${row.id}`);
    setBanner(null);
    try {
      const res = await adminFetch<{ ok: boolean; verifiedViaSms: boolean }>(
        `/api/admin/deposits/${encodeURIComponent(row.accountKey)}/${encodeURIComponent(row.id)}/verify`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setBanner({
        kind: 'ok',
        text: res.verifiedViaSms
          ? `Deposit ${row.referenceCode} matched SMS and credited ${formatInr(row.amount)}.`
          : `Deposit ${row.referenceCode} manually verified and credited ${formatInr(row.amount)}.`,
      });
      await loadAllAdminData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Verification failed.' });
    } finally {
      setActionBusyKey(null);
    }
  };

  const handleApproveWithdrawal = async (row: AdminWithdrawalRow) => {
    setActionBusyKey(`wd:${row.id}`);
    setBanner(null);
    try {
      await adminFetch(
        `/api/admin/withdrawals/${encodeURIComponent(row.accountKey)}/${encodeURIComponent(row.id)}/process`,
        { method: 'POST', body: JSON.stringify({ action: 'approve' }) }
      );
      setBanner({
        kind: 'ok',
        text: `Withdrawal ${row.referenceCode} approved (${formatInr(row.netAmount)} net payout).`,
      });
      await loadAllAdminData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Approval failed.' });
    } finally {
      setActionBusyKey(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectDraft) return;
    const busyKey = `${rejectDraft.kind === 'deposit' ? 'dep' : 'wd'}:${rejectDraft.id}`;
    setActionBusyKey(busyKey);
    setBanner(null);
    try {
      if (rejectDraft.kind === 'deposit') {
        await adminFetch(
          `/api/admin/deposits/${encodeURIComponent(rejectDraft.accountKey)}/${encodeURIComponent(rejectDraft.id)}/reject`,
          { method: 'POST', body: JSON.stringify({ reason: rejectDraft.reason }) }
        );
        setBanner({ kind: 'ok', text: 'Deposit request rejected and user notified.' });
      } else {
        await adminFetch(
          `/api/admin/withdrawals/${encodeURIComponent(rejectDraft.accountKey)}/${encodeURIComponent(rejectDraft.id)}/process`,
          { method: 'POST', body: JSON.stringify({ action: 'reject', note: rejectDraft.reason }) }
        );
        setBanner({ kind: 'ok', text: 'Withdrawal rejected, escrow refunded, and user notified.' });
      }
      setRejectDraft(null);
      await loadAllAdminData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Rejection failed.' });
    } finally {
      setActionBusyKey(null);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyDraft || replyDraft.body.trim().length < 2) return;
    setActionBusyKey(`reply:${replyDraft.accountKey}`);
    setBanner(null);
    try {
      await adminFetch('/api/admin/messages/reply', {
        method: 'POST',
        body: JSON.stringify({
          accountKey: replyDraft.accountKey,
          category: replyDraft.category,
          referenceId: replyDraft.referenceId,
          body: replyDraft.body.trim(),
        }),
      });
      setBanner({ kind: 'ok', text: 'Reply delivered to user inbox.' });
      setReplyDraft(null);
      await loadAllAdminData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to send reply.' });
    } finally {
      setActionBusyKey(null);
    }
  };

  const filteredDeposits = useMemo(
    () => (depositFilter === 'all' ? deposits : deposits.filter((d) => d.status === depositFilter)),
    [deposits, depositFilter]
  );

  const filteredWithdrawals = useMemo(() => {
    if (withdrawalFilter === 'all') return withdrawals;
    if (withdrawalFilter === 'pending') {
      return withdrawals.filter((w) => w.status === 'pending_review' || w.status === 'processing');
    }
    return withdrawals.filter((w) => w.status === withdrawalFilter);
  }, [withdrawals, withdrawalFilter]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.accountKey.toLowerCase().includes(q) ||
        u.referralCode.toLowerCase().includes(q)
    );
  }, [users, userSearch]);

  if (!authReady || authStatus === 'checking') {
    return (
      <div className="min-h-screen bg-[#080B10] text-white flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3">
          <RefreshCw className="w-6 h-6 text-[#F5C542] animate-spin" />
          <p className="text-sm text-zinc-400">Verifying administrator credentials...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#080B10] text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#11161F] border border-white/10 rounded-3xl p-7 shadow-2xl space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#E51937]/15 border border-[#E51937]/40 flex items-center justify-center">
              <Lock className="w-5 h-5 text-[#FF4D67]" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight">AeroVault Control</h1>
              <p className="text-xs text-zinc-400">Restricted Private Admin Portal</p>
            </div>
          </div>

          <div className="bg-black/40 border border-white/10 rounded-2xl p-4 text-xs text-zinc-300 leading-relaxed space-y-2">
            <div className="flex items-center gap-2 text-[#F5C542] font-bold">
              <ShieldCheck className="w-4 h-4" />
              Server-Verified Authentication
            </div>
            <p>
              Sign in with an authorized administrator Google account. Firebase ID tokens are
              cryptographically verified on the server before granting access to wallet controls.
            </p>
          </div>

          {authError && (
            <div
              role="alert"
              className="bg-[#E51937]/15 border border-[#E51937]/45 text-[#FF99A8] rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              {authError}
            </div>
          )}

          <button
            type="button"
            data-testid="admin-google-signin-btn"
            disabled={signingIn}
            onClick={handleSignIn}
            className="w-full py-3.5 rounded-xl bg-[#E51937] hover:bg-[#cf1631] disabled:opacity-60 text-white font-bold text-sm transition-colors flex items-center justify-center gap-2"
          >
            <ShieldCheck className="w-4 h-4" />
            {signingIn ? 'Opening Google Sign-In...' : 'Sign in with Authorized Google Account'}
          </button>
        </div>
      </div>
    );
  }

  if (authStatus === 'denied') {
    return (
      <div className="min-h-screen bg-[#080B10] text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#11161F] border border-[#E51937]/35 rounded-3xl p-7 shadow-2xl space-y-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#E51937]/15 border border-[#E51937]/40 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6 text-[#FF4D67]" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold">Access Restricted</h1>
            <p className="text-xs text-zinc-400">
              Signed in as <span className="font-mono text-white">{user.email}</span>
            </p>
          </div>
          <p className="text-xs text-[#FF99A8] bg-[#E51937]/10 border border-[#E51937]/30 rounded-xl px-3.5 py-2.5">
            {authError || 'This account does not have administrator privileges.'}
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white font-bold text-sm transition-colors flex items-center justify-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            Sign Out & Switch Account
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#080B10] text-white">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 bg-[#0C1018]/95 backdrop-blur border-b border-white/10 px-4 sm:px-6 py-3.5">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#E51937]/20 border border-[#E51937]/45 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5 text-[#FF4D67]" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight">AeroVault Control Center</h1>
              <p className="text-[11px] text-zinc-400 font-mono">{user.email}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadAllAdminData}
              disabled={loading}
              className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-3 py-2 rounded-xl bg-[#E51937]/15 hover:bg-[#E51937]/25 border border-[#E51937]/40 text-xs font-semibold text-[#FF99A8] flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {banner && (
          <div
            role="status"
            className={`rounded-2xl px-4 py-3 text-xs font-semibold border flex items-center justify-between gap-3 ${
              banner.kind === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : 'bg-[#E51937]/15 border-[#E51937]/45 text-[#FF99A8]'
            }`}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-current opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <KpiCard
            label="Total Users"
            value={String(overview?.totalUsers ?? 0)}
            icon={<Users className="w-4 h-4 text-sky-400" />}
          />
          <KpiCard
            label="Verified Deposits"
            value={formatInr(overview?.totalDepositsAmount ?? 0)}
            sub={`${overview?.approvedDepositsCount ?? 0} approved`}
            icon={<ArrowDownLeft className="w-4 h-4 text-emerald-400" />}
          />
          <KpiCard
            label="Pending Deposits"
            value={String(overview?.pendingDepositsCount ?? 0)}
            sub={`${overview?.smsCreditsCount ?? 0} SMS alerts`}
            highlight={(overview?.pendingDepositsCount ?? 0) > 0}
            icon={<CreditCard className="w-4 h-4 text-[#F5C542]" />}
          />
          <KpiCard
            label="Pending Withdrawals"
            value={String(overview?.pendingWithdrawalsCount ?? 0)}
            sub={`${formatInr(overview?.totalWithdrawnAmount ?? 0)} paid`}
            highlight={(overview?.pendingWithdrawalsCount ?? 0) > 0}
            icon={<ArrowUpRight className="w-4 h-4 text-[#FF4D67]" />}
          />
          <KpiCard
            label="Ledger Entries"
            value={String(overview?.transactionsCount ?? 0)}
            sub={`${overview?.openTicketsCount ?? 0} open tickets`}
            icon={<Wallet className="w-4 h-4 text-violet-400" />}
          />
        </section>

        {/* Tab Bar */}
        <div className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
          {(
            [
              { id: 'deposits', label: 'Payment Verification', count: overview?.pendingDepositsCount },
              { id: 'withdrawals', label: 'Withdrawals', count: overview?.pendingWithdrawalsCount },
              { id: 'users', label: 'Users', count: overview?.totalUsers },
              { id: 'transactions', label: 'Wallet Ledger', count: overview?.transactionsCount },
              { id: 'messages', label: 'Support Inbox', count: overview?.openTicketsCount },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors flex items-center gap-2 ${
                  active
                    ? 'bg-[#E51937] border-[#FF4D67] text-white'
                    : 'bg-white/5 hover:bg-white/10 border-white/10 text-zinc-300'
                }`}
              >
                {tab.label}
                {typeof tab.count === 'number' && tab.count > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono ${
                      active ? 'bg-black/25 text-white' : 'bg-white/10 text-zinc-200'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Deposits Tab */}
        {activeTab === 'deposits' && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white">UPI QR Deposits (Min ₹100)</h2>
              <div className="flex gap-1.5">
                {(['all', 'pending', 'approved', 'rejected'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDepositFilter(f)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize border ${
                      depositFilter === f
                        ? 'bg-[#F5C542]/20 border-[#F5C542]/50 text-[#F5C542]'
                        : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {filteredDeposits.length === 0 ? (
              <EmptyState text="No deposit requests match the selected filter." />
            ) : (
              <div className="space-y-2.5">
                {filteredDeposits.map((dep) => (
                  <div
                    key={dep.id}
                    className="bg-[#11161F] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-extrabold text-white">
                          {formatInr(dep.amount)}
                        </span>
                        <StatusChip status={dep.status} />
                        <SmsBadge status={dep.smsMatchStatus} smsAmount={dep.smsFoundAmount} />
                      </div>
                      <div className="text-xs text-zinc-300 flex flex-wrap gap-x-3 gap-y-1">
                        <span>{dep.displayName}</span>
                        <span className="font-mono text-zinc-400">Ref: {dep.referenceCode}</span>
                        <span className="font-mono text-[#F5C542]">UTR: {dep.utr}</span>
                        <span className="text-zinc-500">{formatTime(dep.createdAt)}</span>
                      </div>
                      {dep.rejectionReason && (
                        <p className="text-[11px] text-[#FF99A8]">{dep.rejectionReason}</p>
                      )}
                    </div>

                    {dep.status === 'pending' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={actionBusyKey === `dep:${dep.id}`}
                          onClick={() => handleVerifyDeposit(dep)}
                          className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verify & Credit
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyKey === `dep:${dep.id}`}
                          onClick={() =>
                            setRejectDraft({
                              id: dep.id,
                              accountKey: dep.accountKey,
                              kind: 'deposit',
                              reason: '',
                            })
                          }
                          className="px-3 py-2 rounded-xl bg-[#E51937]/20 hover:bg-[#E51937]/30 border border-[#E51937]/40 text-[#FF99A8] text-xs font-bold flex items-center gap-1.5"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Withdrawals Tab */}
        {activeTab === 'withdrawals' && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white">Withdrawal Requests</h2>
              <div className="flex gap-1.5">
                {(['all', 'pending', 'completed', 'cancelled'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setWithdrawalFilter(f)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize border ${
                      withdrawalFilter === f
                        ? 'bg-[#F5C542]/20 border-[#F5C542]/50 text-[#F5C542]'
                        : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {filteredWithdrawals.length === 0 ? (
              <EmptyState text="No withdrawal requests found." />
            ) : (
              <div className="space-y-2.5">
                {filteredWithdrawals.map((wd) => {
                  const isPending = wd.status === 'pending_review' || wd.status === 'processing';
                  return (
                    <div
                      key={wd.id}
                      className="bg-[#11161F] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-white">
                            {formatInr(wd.netAmount)} net
                          </span>
                          <span className="text-[11px] text-zinc-400 font-mono">
                            (Gross {formatInr(wd.amount)} · Fee {formatInr(wd.fee)})
                          </span>
                          <StatusChip status={wd.status} />
                        </div>
                        <div className="text-xs text-zinc-300 flex flex-wrap gap-x-3 gap-y-1">
                          <span>{wd.displayName}</span>
                          <span className="font-mono text-zinc-400">{wd.referenceCode}</span>
                          <span className="text-[#F5C542]">{wd.destinationMasked}</span>
                          <span className="text-zinc-500">{formatTime(wd.createdAt)}</span>
                        </div>
                      </div>

                      {isPending && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={actionBusyKey === `wd:${wd.id}`}
                            onClick={() => handleApproveWithdrawal(wd)}
                            className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={actionBusyKey === `wd:${wd.id}`}
                            onClick={() =>
                              setRejectDraft({
                                id: wd.id,
                                accountKey: wd.accountKey,
                                kind: 'withdrawal',
                                reason: '',
                              })
                            }
                            className="px-3 py-2 rounded-xl bg-[#E51937]/20 hover:bg-[#E51937]/30 border border-[#E51937]/40 text-[#FF99A8] text-xs font-bold flex items-center gap-1.5"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject & Refund
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Users Tab */}
        {activeTab === 'users' && (
          <section className="space-y-6">
            <AdminUsersTable />

            <div className="space-y-3 pt-2 border-t border-white/10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-white">Active Game Session Wallets</h2>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search user or ID..."
                  className="w-full bg-[#11161F] border border-white/10 rounded-xl pl-8 pr-3 py-2 text-xs text-white focus:outline-none focus:border-[#E51937]"
                />
              </div>
            </div>

            {filteredUsers.length === 0 ? (
              <EmptyState text="No users found." />
            ) : (
              <div className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-3">User</th>
                      <th className="px-4 py-3">Balance</th>
                      <th className="px-4 py-3">Escrow</th>
                      <th className="px-4 py-3">Deposited</th>
                      <th className="px-4 py-3">Withdrawn</th>
                      <th className="px-4 py-3">Requests</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredUsers.map((u) => (
                      <tr key={u.accountKey} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3">
                          <div className="font-bold text-white">{u.displayName}</div>
                          <div className="font-mono text-[10px] text-zinc-500">{u.accountKey}</div>
                        </td>
                        <td className="px-4 py-3 font-mono font-bold text-emerald-400">
                          {formatInr(u.balance)}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#F5C542]">
                          {formatInr(u.lockedBalance)}
                        </td>
                        <td className="px-4 py-3 font-mono text-zinc-300">
                          {formatInr(u.totalDeposited)}
                        </td>
                        <td className="px-4 py-3 font-mono text-zinc-300">
                          {formatInr(u.totalWithdrawn)}
                        </td>
                        <td className="px-4 py-3 text-zinc-400">
                          {u.depositsCount} dep · {u.withdrawalsCount} wd
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            </div>
          </section>
        )}

        {/* Transactions Ledger Tab */}
        {activeTab === 'transactions' && (
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-[#F5C542]" />
              Immutable Wallet Transaction Ledger
            </h2>
            {transactions.length === 0 ? (
              <EmptyState text="No wallet transactions recorded yet." />
            ) : (
              <div className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-3">Time</th>
                      <th className="px-4 py-3">User</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3">Amount</th>
                      <th className="px-4 py-3">Balance</th>
                      <th className="px-4 py-3">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-4 py-3 text-zinc-400 whitespace-nowrap">
                          {formatTime(tx.createdAt)}
                        </td>
                        <td className="px-4 py-3 text-white font-semibold">{tx.displayName}</td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded-md bg-white/10 text-[10px] font-mono text-zinc-200">
                            {tx.kind}
                          </span>
                        </td>
                        <td
                          className={`px-4 py-3 font-mono font-bold whitespace-nowrap ${
                            tx.amount >= 0 ? 'text-emerald-400' : 'text-[#FF99A8]'
                          }`}
                        >
                          {tx.amount >= 0 ? `+${formatInr(tx.amount)}` : `-${formatInr(Math.abs(tx.amount))}`}
                        </td>
                        <td className="px-4 py-3 font-mono text-zinc-300 whitespace-nowrap">
                          {formatInr(tx.balanceBefore)} → {formatInr(tx.balanceAfter)}
                        </td>
                        <td className="px-4 py-3 text-zinc-400 max-w-xs truncate">{tx.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Messages / Support Inbox Tab */}
        {activeTab === 'messages' && (
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-sky-400" />
              Customer Messages & Support Tickets
            </h2>
            {messages.length === 0 ? (
              <EmptyState text="No customer messages yet." />
            ) : (
              <div className="space-y-2.5">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className="bg-[#11161F] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-white">{msg.title}</span>
                        <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] uppercase font-bold text-zinc-300">
                          {msg.category}
                        </span>
                        {msg.statusTag && (
                          <span className="px-1.5 py-0.5 rounded bg-[#F5C542]/15 text-[10px] font-bold text-[#F5C542]">
                            {msg.statusTag}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-300">{msg.body}</p>
                      <div className="text-[10px] text-zinc-500 flex flex-wrap gap-3">
                        <span>{msg.displayName}</span>
                        {msg.referenceId && <span className="font-mono">Ref: {msg.referenceId}</span>}
                        <span>{formatTime(msg.createdAt)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setReplyDraft({
                          accountKey: msg.accountKey,
                          referenceId: msg.referenceId ?? null,
                          category: msg.category,
                          body: '',
                        })
                      }
                      className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white flex items-center gap-1.5 shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Reply
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {/* Inline Reject Modal */}
      {rejectDraft && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#11161F] border border-white/15 rounded-2xl p-5 space-y-4">
            <div className="flex items-center gap-2 text-[#FF4D67]">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-sm font-extrabold">
                Reject {rejectDraft.kind === 'deposit' ? 'Deposit' : 'Withdrawal & Refund'}
              </h3>
            </div>
            <textarea
              rows={3}
              value={rejectDraft.reason}
              onChange={(e) => setRejectDraft({ ...rejectDraft, reason: e.target.value })}
              placeholder="Reason shown in the user's Messages inbox..."
              className="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#E51937]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectDraft(null)}
                className="px-3.5 py-2 rounded-xl bg-white/5 text-xs font-bold text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmReject}
                className="px-3.5 py-2 rounded-xl bg-[#E51937] hover:bg-[#cf1631] text-xs font-bold text-white"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Reply Modal */}
      {replyDraft && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSendReply}
            className="w-full max-w-md bg-[#11161F] border border-white/15 rounded-2xl p-5 space-y-4"
          >
            <h3 className="text-sm font-extrabold text-white">Reply to Customer Inbox</h3>
            <textarea
              rows={3}
              required
              minLength={2}
              value={replyDraft.body}
              onChange={(e) => setReplyDraft({ ...replyDraft, body: e.target.value })}
              placeholder="Type your response..."
              className="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#E51937]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReplyDraft(null)}
                className="px-3.5 py-2 rounded-xl bg-white/5 text-xs font-bold text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                Send Reply
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  highlight,
  icon,
}: {
  label: string;
  value: string;
  sub?: string;
  highlight?: boolean;
  icon: React.ReactNode;
}) {
  return (
    <div
      className={`rounded-2xl p-4 border ${
        highlight
          ? 'bg-[#F5C542]/[0.06] border-[#F5C542]/35'
          : 'bg-[#11161F] border-white/10'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-zinc-400">
        <span>{label}</span>
        {icon}
      </div>
      <div className="mt-2 text-xl font-extrabold font-mono text-white tracking-tight">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-zinc-500">{sub}</div>}
    </div>
  );
}

function StatusChip({ status }: { status: string }) {
  const map: Record<string, string> = {
    approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
    completed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
    pending: 'bg-[#F5C542]/15 text-[#F5C542] border-[#F5C542]/35',
    pending_review: 'bg-[#F5C542]/15 text-[#F5C542] border-[#F5C542]/35',
    processing: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
    rejected: 'bg-[#E51937]/15 text-[#FF99A8] border-[#E51937]/35',
    cancelled: 'bg-[#E51937]/15 text-[#FF99A8] border-[#E51937]/35',
  };
  return (
    <span
      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${
        map[status] ?? 'bg-white/10 text-zinc-300 border-white/15'
      }`}
    >
      {status.replace('_', ' ')}
    </span>
  );
}

function SmsBadge({
  status,
  smsAmount,
}: {
  status: AdminDepositRow['smsMatchStatus'];
  smsAmount: number | null;
}) {
  if (status === 'matched') {
    return (
      <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
        SMS Matched
      </span>
    );
  }
  if (status === 'unmatched_sms_present') {
    return (
      <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 text-[10px] font-bold">
        SMS Ready ({smsAmount !== null ? `₹${smsAmount.toFixed(0)}` : ''})
      </span>
    );
  }
  if (status === 'amount_mismatch') {
    return (
      <span className="px-2 py-0.5 rounded-md bg-[#E51937]/20 text-[#FF99A8] text-[10px] font-bold">
        SMS Amount Mismatch ({smsAmount !== null ? `₹${smsAmount.toFixed(0)}` : ''})
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-md bg-white/5 text-zinc-400 text-[10px] font-bold">
      No SMS Yet
    </span>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="bg-[#11161F] border border-white/10 rounded-2xl p-8 text-center text-xs text-zinc-400">
      {text}
    </div>
  );
}
