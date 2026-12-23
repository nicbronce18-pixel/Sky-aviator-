import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  History,
  Lock,
  LogOut,
  MessageSquare,
  Plane,
  RefreshCw,
  ScrollText,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wallet,
  Webhook,
  XCircle,
} from 'lucide-react';
import { API_BASE, adminFetch } from './lib/api';
import { auth, firebaseConfigured, signInAdminWithGoogle, signOutAdmin } from './lib/firebase';

type AdminTab =
  | 'live'
  | 'deposits'
  | 'withdrawals'
  | 'users'
  | 'config'
  | 'transactions'
  | 'messages'
  | 'webhooks'
  | 'audit';

interface AdminOverview {
  totalUsers: number;
  totalDepositsAmount: number;
  pendingDepositsCount: number;
  approvedDepositsCount: number;
  rejectedDepositsCount: number;
  pendingWithdrawalsCount: number;
  approvedWithdrawalsCount: number;
  rejectedWithdrawalsCount: number;
  totalWithdrawnAmount: number;
  smsCreditsCount: number;
  openTicketsCount: number;
  transactionsCount: number;
}

interface AdminLivePayload {
  ok: boolean;
  serverTime: number;
  connectedClients: number;
  round: {
    roundId: string;
    phase: 'betting' | 'flying' | 'crashed';
    multiplier: number;
    crashMultiplier?: number | null;
    serverSeedHash: string;
  };
  summary: {
    totalStaked: number;
    totalRoundPayout: number;
    activeCount: number;
    cashedOutCount: number;
    lostCount: number;
  };
  liveBets: Array<{
    betId: string;
    playerName: string;
    roundId: string;
    amount: number;
    status: 'active' | 'cashed_out' | 'lost';
    cashoutMultiplier: number | null;
    payout: number | null;
    isBot?: boolean;
    createdAt: number;
  }>;
  history: Array<{
    roundId: string;
    crashMultiplier: number;
  }>;
}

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

interface AdminDepositRow {
  id: string;
  accountKey: string;
  displayName: string;
  amount: number;
  utr: string;
  referenceCode: string;
  status: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string | null;
  createdAt: number;
  smsMatchStatus: 'matched' | 'amount_mismatch' | 'unmatched_sms_present' | 'no_sms';
  smsFoundAmount: number | null;
}

interface AdminWithdrawalRow {
  id: string;
  accountKey: string;
  displayName: string;
  amount: number;
  fee: number;
  netAmount: number;
  destinationMasked: string;
  referenceCode: string;
  status: 'pending_review' | 'processing' | 'completed' | 'cancelled';
  createdAt: number;
}

interface WalletTransactionRow {
  id: string;
  displayName: string;
  kind: string;
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  note: string;
  createdAt: number;
}

interface AdminMessageRow {
  id: string;
  accountKey: string;
  displayName: string;
  category: 'withdrawal' | 'deposit' | 'issue' | 'system';
  title: string;
  body: string;
  referenceId?: string | null;
  statusTag?: string | null;
  createdAt: number;
}

interface GameConfig {
  minBet: number;
  maxBet: number;
  bettingDurationMs: number;
  crashedCooldownMs: number;
  maintenanceMode: boolean;
  updatedAt: number;
  updatedBy: string;
}

interface WebhookLogRow {
  id: string;
  eventType: string;
  orderId: string | null;
  paymentId: string | null;
  amountPaise: number | null;
  outcome: string;
  note: string;
  createdAt: number;
}

interface AuditLogRow {
  id: string;
  source: 'admin' | 'deposit_check' | 'webhook';
  action: string;
  actor: string;
  target: string | null;
  detail: string;
  createdAt: number;
}

const formatInr = (val: number) =>
  `₹${(Number.isFinite(val) ? val : 0).toLocaleString('en-IN', {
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

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authStatus, setAuthStatus] = useState<'idle' | 'checking' | 'authorized' | 'denied'>('idle');
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('live');
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [live, setLive] = useState<AdminLivePayload | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [deposits, setDeposits] = useState<AdminDepositRow[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalRow[]>([]);
  const [transactions, setTransactions] = useState<WalletTransactionRow[]>([]);
  const [messages, setMessages] = useState<AdminMessageRow[]>([]);
  const [config, setConfig] = useState<GameConfig | null>(null);
  const [configDraft, setConfigDraft] = useState<GameConfig | null>(null);
  const [webhookLogs, setWebhookLogs] = useState<WebhookLogRow[]>([]);
  const [webhookMeta, setWebhookMeta] = useState({
    retryQueueCount: 0,
    deadLetterCount: 0,
    processedEventsCount: 0,
    creditedPaymentsCount: 0,
  });
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  const [userSearch, setUserSearch] = useState('');
  const [depositFilter, setDepositFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [withdrawalFilter, setWithdrawalFilter] = useState<'all' | 'pending' | 'completed' | 'cancelled'>('all');
  const [rejectDraft, setRejectDraft] = useState<{
    id: string;
    accountKey: string;
    kind: 'deposit' | 'withdrawal';
    reason: string;
  } | null>(null);
  const [balanceDraft, setBalanceDraft] = useState<{
    accountKey: string;
    displayName: string;
    currentBalance: number;
    mode: 'credit' | 'debit';
    amount: string;
    reason: string;
  } | null>(null);
  const [replyDraft, setReplyDraft] = useState<{
    accountKey: string;
    referenceId: string | null;
    category: AdminMessageRow['category'];
    body: string;
  } | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (next) => {
      setUser(next);
      setAuthReady(true);
      if (!next) {
        setAuthStatus('idle');
        setAuthError(null);
      }
    });
    return unsub;
  }, []);

  const loadAllData = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoading(true);
    try {
      const [ov, lv, us, dp, wd, tx, ms, cf, wh, al] = await Promise.all([
        adminFetch<{ ok: boolean; overview: AdminOverview }>('/api/admin/overview'),
        adminFetch<AdminLivePayload>('/api/admin/live'),
        adminFetch<{ ok: boolean; users: AdminUserRow[] }>('/api/admin/users'),
        adminFetch<{ ok: boolean; deposits: AdminDepositRow[] }>('/api/admin/deposits'),
        adminFetch<{ ok: boolean; withdrawals: AdminWithdrawalRow[] }>('/api/admin/withdrawals'),
        adminFetch<{ ok: boolean; transactions: WalletTransactionRow[] }>('/api/admin/transactions'),
        adminFetch<{ ok: boolean; messages: AdminMessageRow[] }>('/api/admin/messages'),
        adminFetch<{ ok: boolean; config: GameConfig }>('/api/admin/config'),
        adminFetch<{
          ok: boolean;
          auditLogs: WebhookLogRow[];
          retryQueueCount: number;
          deadLetterCount: number;
          processedEventsCount: number;
          creditedPaymentsCount: number;
        }>('/api/admin/webhooks'),
        adminFetch<{ ok: boolean; logs: AuditLogRow[] }>('/api/admin/audit-logs'),
      ]);
      setOverview(ov.overview);
      setLive(lv);
      setUsers(us.users);
      setDeposits(dp.deposits);
      setWithdrawals(wd.withdrawals);
      setTransactions(tx.transactions);
      setMessages(ms.messages);
      setConfig(cf.config);
      setConfigDraft((prev) => prev ?? cf.config);
      setWebhookLogs(wh.auditLogs);
      setWebhookMeta({
        retryQueueCount: wh.retryQueueCount,
        deadLetterCount: wh.deadLetterCount,
        processedEventsCount: wh.processedEventsCount,
        creditedPaymentsCount: wh.creditedPaymentsCount,
      });
      setAuditLogs(al.logs);
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to sync admin dashboard.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;
    setAuthStatus('checking');
    setAuthError(null);
    void adminFetch<{ ok: boolean }>('/api/admin/me')
      .then(() => {
        if (cancelled) return;
        setAuthStatus('authorized');
        void loadAllData();
      })
      .catch((err) => {
        if (cancelled) return;
        setAuthStatus('denied');
        setAuthError(
          err instanceof Error
            ? err.message
            : 'This account does not have administrator privileges.'
        );
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, loadAllData]);

  // Smooth periodic polling on the Live Flight tab
  useEffect(() => {
    if (authStatus !== 'authorized' || activeTab !== 'live') return;
    const timer = window.setInterval(() => {
      void adminFetch<AdminLivePayload>('/api/admin/live')
        .then((lv) => setLive(lv))
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [authStatus, activeTab]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInAdminWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutAdmin();
    setOverview(null);
    setLive(null);
    setUsers([]);
    setDeposits([]);
    setWithdrawals([]);
    setTransactions([]);
    setMessages([]);
    setAuditLogs([]);
  };

  const handleVerifyDeposit = async (dep: AdminDepositRow) => {
    setBusyKey(`dep:${dep.id}`);
    setBanner(null);
    try {
      await adminFetch(
        `/api/admin/deposits/${encodeURIComponent(dep.accountKey)}/${encodeURIComponent(dep.id)}/verify`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setBanner({ kind: 'ok', text: `Deposit ${dep.referenceCode} verified and credited ${formatInr(dep.amount)}.` });
      await loadAllData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Verification failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveWithdrawal = async (wd: AdminWithdrawalRow) => {
    setBusyKey(`wd:${wd.id}`);
    setBanner(null);
    try {
      await adminFetch(
        `/api/admin/withdrawals/${encodeURIComponent(wd.accountKey)}/${encodeURIComponent(wd.id)}/process`,
        { method: 'POST', body: JSON.stringify({ action: 'approve' }) }
      );
      setBanner({ kind: 'ok', text: `Withdrawal ${wd.referenceCode} approved (${formatInr(wd.netAmount)} net).` });
      await loadAllData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Approval failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectDraft) return;
    setBusyKey(`rej:${rejectDraft.id}`);
    setBanner(null);
    try {
      if (rejectDraft.kind === 'deposit') {
        await adminFetch(
          `/api/admin/deposits/${encodeURIComponent(rejectDraft.accountKey)}/${encodeURIComponent(rejectDraft.id)}/reject`,
          { method: 'POST', body: JSON.stringify({ reason: rejectDraft.reason }) }
        );
        setBanner({ kind: 'ok', text: 'Deposit rejected and user notified.' });
      } else {
        await adminFetch(
          `/api/admin/withdrawals/${encodeURIComponent(rejectDraft.accountKey)}/${encodeURIComponent(rejectDraft.id)}/process`,
          { method: 'POST', body: JSON.stringify({ action: 'reject', note: rejectDraft.reason }) }
        );
        setBanner({ kind: 'ok', text: 'Withdrawal rejected and refunded.' });
      }
      setRejectDraft(null);
      await loadAllData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Rejection failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitBalanceAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!balanceDraft) return;
    setBusyKey(`bal:${balanceDraft.accountKey}`);
    setBanner(null);
    try {
      await adminFetch(
        `/api/admin/users/${encodeURIComponent(balanceDraft.accountKey)}/balance`,
        {
          method: 'POST',
          body: JSON.stringify({
            mode: balanceDraft.mode,
            amount: Number(balanceDraft.amount),
            reason: balanceDraft.reason.trim(),
          }),
        }
      );
      setBanner({
        kind: 'ok',
        text: `Balance ${balanceDraft.mode} of ${formatInr(Number(balanceDraft.amount))} recorded for ${balanceDraft.displayName}.`,
      });
      setBalanceDraft(null);
      await loadAllData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Balance adjustment failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configDraft) return;
    setBusyKey('config');
    setBanner(null);
    try {
      const res = await adminFetch<{ ok: boolean; config: GameConfig }>('/api/admin/config', {
        method: 'POST',
        body: JSON.stringify(configDraft),
      });
      setConfig(res.config);
      setConfigDraft(res.config);
      setBanner({ kind: 'ok', text: 'Game parameters saved and logged to audit trail.' });
      await loadAllData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to save config.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyDraft || replyDraft.body.trim().length < 2) return;
    setBusyKey(`reply:${replyDraft.accountKey}`);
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
      setBanner({ kind: 'ok', text: 'Support reply sent.' });
      setReplyDraft(null);
      await loadAllData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to send reply.' });
    } finally {
      setBusyKey(null);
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
      <div className="min-h-screen bg-[#080B10] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-zinc-400 text-sm">
          <RefreshCw className="w-6 h-6 text-[#28A745] animate-spin" />
          <span>Verifying administrator session...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#080B10] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#11161F] border border-white/10 rounded-3xl p-7 space-y-6 adm-panel-enter">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#E31E24]/15 border border-[#E31E24]/40 flex items-center justify-center">
              <Lock className="w-5 h-5 text-[#E31E24]" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-white">AeroVault Admin</h1>
              <p className="text-xs text-zinc-400">Standalone Operations Dashboard</p>
            </div>
          </div>

          <div className="bg-black/40 border border-white/10 rounded-2xl p-4 text-xs text-zinc-300 space-y-1.5">
            <div className="flex items-center gap-2 text-[#28A745] font-bold">
              <ShieldCheck className="w-4 h-4" />
              Isolated Backend RBAC
            </div>
            <p className="text-zinc-400">
              API target: <span className="font-mono text-zinc-200">{API_BASE}</span>
            </p>
            {!firebaseConfigured && (
              <p className="text-amber-300 font-semibold">
                Set VITE_FIREBASE_* values in admin-app/.env to enable sign-in.
              </p>
            )}
          </div>

          {authError && (
            <div role="alert" className="bg-[#B71C1C]/20 border border-[#DC2626]/50 text-rose-200 rounded-xl px-3.5 py-2.5 text-xs font-semibold">
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={handleSignIn}
            className="w-full py-3.5 rounded-xl bg-[#28A745] hover:bg-[#218838] active:scale-[0.985] disabled:opacity-60 text-white font-bold text-sm transition-[transform,opacity,background-color] flex items-center justify-center gap-2"
          >
            <ShieldCheck className="w-4 h-4" />
            {signingIn ? 'Signing in...' : 'Sign in with Authorized Google Account'}
          </button>
        </div>
      </div>
    );
  }

  if (authStatus === 'denied') {
    return (
      <div className="min-h-screen bg-[#080B10] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#11161F] border border-[#E31E24]/35 rounded-3xl p-7 space-y-5 text-center adm-panel-enter">
          <div className="w-12 h-12 rounded-2xl bg-[#B71C1C]/20 border border-[#E31E24]/45 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6 text-[#E31E24]" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-extrabold text-white">Access Denied</h1>
            <p className="text-xs text-zinc-400 font-mono">{user.email}</p>
          </div>
          <p className="text-xs text-rose-200 bg-[#B71C1C]/15 border border-[#E31E24]/30 rounded-xl px-3.5 py-2.5">
            {authError}
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white font-bold text-sm transition-colors flex items-center justify-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'live', label: 'Live Flight', icon: <Plane className="w-3.5 h-3.5" /> },
    { id: 'deposits', label: 'Deposits', icon: <CreditCard className="w-3.5 h-3.5" />, badge: overview?.pendingDepositsCount },
    { id: 'withdrawals', label: 'Withdrawals', icon: <ArrowUpRight className="w-3.5 h-3.5" />, badge: overview?.pendingWithdrawalsCount },
    { id: 'users', label: 'Users & Balance', icon: <Users className="w-3.5 h-3.5" />, badge: overview?.totalUsers },
    { id: 'config', label: 'Game Config', icon: <Settings2 className="w-3.5 h-3.5" /> },
    { id: 'transactions', label: 'Ledger', icon: <History className="w-3.5 h-3.5" /> },
    { id: 'messages', label: 'Inbox', icon: <MessageSquare className="w-3.5 h-3.5" />, badge: overview?.openTicketsCount },
    { id: 'webhooks', label: 'Webhooks', icon: <Webhook className="w-3.5 h-3.5" /> },
    { id: 'audit', label: 'Audit Logs', icon: <ScrollText className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="min-h-screen bg-[#080B10] text-white">
      <header className="sticky top-0 z-20 bg-[#0C1018]/95 backdrop-blur border-b border-white/10 px-4 sm:px-6 py-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#E31E24]/20 border border-[#E31E24]/45 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5 text-[#E31E24]" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight">AeroVault Control Center</h1>
              <p className="text-[11px] text-zinc-400 font-mono">{user.email}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadAllData}
              disabled={loading}
              className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Sync
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-3 py-2 rounded-xl bg-[#B71C1C]/20 hover:bg-[#B71C1C]/35 border border-[#DC2626]/40 text-xs font-semibold text-rose-200 flex items-center gap-1.5 transition-colors"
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
            className={`rounded-2xl px-4 py-3 text-xs font-semibold border flex items-center justify-between gap-3 adm-panel-enter ${
              banner.kind === 'ok'
                ? 'bg-[#28A745]/15 border-[#28A745]/40 text-[#9FE6AF]'
                : 'bg-[#B71C1C]/20 border-[#DC2626]/45 text-rose-200'
            }`}
          >
            <span>{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} className="opacity-75 hover:opacity-100">
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Overview */}
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <KpiCard label="Total Users" value={String(overview?.totalUsers ?? 0)} icon={<Users className="w-4 h-4 text-sky-400" />} />
          <KpiCard
            label="Verified Deposits"
            value={formatInr(overview?.totalDepositsAmount ?? 0)}
            sub={`${overview?.approvedDepositsCount ?? 0} approved`}
            accent="emerald"
            icon={<ArrowDownLeft className="w-4 h-4 text-[#28A745]" />}
          />
          <KpiCard
            label="Pending Deposits"
            value={String(overview?.pendingDepositsCount ?? 0)}
            sub={`${overview?.smsCreditsCount ?? 0} SMS matched`}
            icon={<CreditCard className="w-4 h-4 text-[#FFB300]" />}
          />
          <KpiCard
            label="Pending Payouts"
            value={String(overview?.pendingWithdrawalsCount ?? 0)}
            sub={`${formatInr(overview?.totalWithdrawnAmount ?? 0)} paid`}
            icon={<ArrowUpRight className="w-4 h-4 text-[#E31E24]" />}
          />
          <KpiCard
            label="Live Connections"
            value={String(live?.connectedClients ?? 0)}
            sub={live?.round.roundId ?? '—'}
            icon={<Activity className="w-4 h-4 text-violet-400" />}
          />
        </section>

        {/* Navigation Tabs */}
        <nav className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 rounded-xl text-xs font-bold border transition-[transform,opacity,background-color,border-color] active:scale-[0.98] flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#E31E24] border-[#E31E24] text-white'
                    : 'bg-white/5 hover:bg-white/10 border-white/10 text-zinc-300'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {typeof tab.badge === 'number' && tab.badge > 0 && (
                  <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${active ? 'bg-black/25' : 'bg-white/10'}`}>
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Live Flight & Bets Feed */}
        {activeTab === 'live' && live && (
          <section className="space-y-4 adm-panel-enter">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="bg-[#11161F] border border-white/10 rounded-2xl p-4">
                <div className="text-[11px] font-semibold text-zinc-400 uppercase">Current Round</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xl font-extrabold tabular-nums">{live.round.roundId}</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                    live.round.phase === 'flying'
                      ? 'bg-[#28A745]/20 text-[#28A745]'
                      : live.round.phase === 'crashed'
                        ? 'bg-[#B71C1C]/25 text-rose-300'
                        : 'bg-[#FFB300]/20 text-[#FFB300]'
                  }`}>
                    {live.round.phase}
                  </span>
                </div>
                <div className="mt-1 text-2xl font-extrabold tabular-nums text-white">
                  {(live.round.phase === 'crashed' && live.round.crashMultiplier
                    ? live.round.crashMultiplier
                    : live.round.multiplier
                  ).toFixed(2)}x
                </div>
              </div>

              <KpiCard label="Total Staked" value={formatInr(live.summary.totalStaked)} icon={<Wallet className="w-4 h-4 text-sky-400" />} />
              <KpiCard label="Round Payout" value={formatInr(live.summary.totalRoundPayout)} accent="emerald" icon={<CheckCircle2 className="w-4 h-4 text-[#28A745]" />} />
              <KpiCard
                label="Bets Status"
                value={`${live.summary.activeCount} / ${live.summary.cashedOutCount}`}
                sub={`Active / Won · ${live.summary.lostCount} Lost`}
                icon={<Activity className="w-4 h-4 text-[#FFB300]" />}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {live.history.slice(0, 16).map((h) => (
                <span
                  key={h.roundId}
                  className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold tabular-nums ${
                    h.crashMultiplier >= 10
                      ? 'bg-pink-500/20 border-pink-500/40 text-pink-300'
                      : h.crashMultiplier >= 2
                        ? 'bg-purple-500/20 border-purple-500/40 text-purple-300'
                        : 'bg-sky-500/20 border-sky-500/40 text-sky-300'
                  }`}
                >
                  {h.crashMultiplier.toFixed(2)}x
                </span>
              ))}
            </div>

            <div className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-3">Player</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3 text-right">Stake</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-center">Multiplier</th>
                    <th className="px-4 py-3 text-right">Payout</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {live.liveBets.map((bet) => (
                    <tr key={bet.betId}>
                      <td className="px-4 py-2.5 font-semibold text-white">{bet.playerName}</td>
                      <td className="px-4 py-2.5 text-zinc-400">{bet.isBot ? 'Lobby' : 'Player'}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{formatInr(bet.amount)}</td>
                      <td className="px-4 py-2.5 text-center">
                        <StatusBadge status={bet.status} />
                      </td>
                      <td className="px-4 py-2.5 text-center tabular-nums">
                        {bet.cashoutMultiplier ? `${bet.cashoutMultiplier.toFixed(2)}x` : '—'}
                      </td>
                      <td className={`px-4 py-2.5 text-right tabular-nums font-bold ${
                        bet.status === 'cashed_out' ? 'text-[#28A745]' : bet.status === 'lost' ? 'text-rose-400' : 'text-zinc-500'
                      }`}>
                        {bet.status === 'cashed_out' ? formatInr(bet.payout ?? 0) : bet.status === 'lost' ? formatInr(0) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Deposits Tab */}
        {activeTab === 'deposits' && (
          <section className="space-y-3 adm-panel-enter">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold">Deposits Verification Queue</h2>
              <div className="flex gap-1.5">
                {(['all', 'pending', 'approved', 'rejected'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDepositFilter(f)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize border ${
                      depositFilter === f
                        ? 'bg-[#FFB300]/20 border-[#FFB300]/50 text-[#FFB300]'
                        : 'bg-white/5 border-white/10 text-zinc-400'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
            {filteredDeposits.length === 0 ? (
              <EmptyState text="No deposits match this filter." />
            ) : (
              <div className="space-y-2.5">
                {filteredDeposits.map((dep) => (
                  <div key={dep.id} className="bg-[#11161F] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tabular-nums text-sm font-extrabold">{formatInr(dep.amount)}</span>
                        <StatusBadge status={dep.status} />
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white/5 text-zinc-300">
                          SMS: {dep.smsMatchStatus.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="text-xs text-zinc-400 flex flex-wrap gap-3">
                        <span className="text-zinc-200">{dep.displayName}</span>
                        <span className="font-mono">UTR: {dep.utr}</span>
                        <span>{formatTime(dep.createdAt)}</span>
                      </div>
                    </div>
                    {dep.status === 'pending' && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyKey === `dep:${dep.id}`}
                          onClick={() => handleVerifyDeposit(dep)}
                          className="px-3 py-2 rounded-xl bg-[#28A745] hover:bg-[#218838] text-white text-xs font-bold flex items-center gap-1.5"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verify & Credit
                        </button>
                        <button
                          type="button"
                          onClick={() => setRejectDraft({ id: dep.id, accountKey: dep.accountKey, kind: 'deposit', reason: '' })}
                          className="px-3 py-2 rounded-xl bg-[#B71C1C]/25 border border-[#DC2626]/40 text-rose-200 text-xs font-bold flex items-center gap-1.5"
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
          <section className="space-y-3 adm-panel-enter">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold">Withdrawal Oversight</h2>
              <div className="flex gap-1.5">
                {(['all', 'pending', 'completed', 'cancelled'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setWithdrawalFilter(f)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize border ${
                      withdrawalFilter === f
                        ? 'bg-[#FFB300]/20 border-[#FFB300]/50 text-[#FFB300]'
                        : 'bg-white/5 border-white/10 text-zinc-400'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
            {filteredWithdrawals.length === 0 ? (
              <EmptyState text="No withdrawals found." />
            ) : (
              <div className="space-y-2.5">
                {filteredWithdrawals.map((wd) => {
                  const isPending = wd.status === 'pending_review' || wd.status === 'processing';
                  return (
                    <div key={wd.id} className="bg-[#11161F] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="tabular-nums text-sm font-extrabold">{formatInr(wd.netAmount)} net</span>
                          <span className="text-[11px] text-zinc-400 tabular-nums">(Gross {formatInr(wd.amount)})</span>
                          <StatusBadge status={wd.status} />
                        </div>
                        <div className="text-xs text-zinc-400 flex flex-wrap gap-3">
                          <span className="text-zinc-200">{wd.displayName}</span>
                          <span>{wd.destinationMasked}</span>
                          <span>{formatTime(wd.createdAt)}</span>
                        </div>
                      </div>
                      {isPending && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyKey === `wd:${wd.id}`}
                            onClick={() => handleApproveWithdrawal(wd)}
                            className="px-3 py-2 rounded-xl bg-[#28A745] hover:bg-[#218838] text-white text-xs font-bold flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => setRejectDraft({ id: wd.id, accountKey: wd.accountKey, kind: 'withdrawal', reason: '' })}
                            className="px-3 py-2 rounded-xl bg-[#B71C1C]/25 border border-[#DC2626]/40 text-rose-200 text-xs font-bold flex items-center gap-1.5"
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

        {/* Users & Balance Controls Tab */}
        {activeTab === 'users' && (
          <section className="space-y-3 adm-panel-enter">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-bold">Player Accounts & Balance Controls</h2>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search player or ID..."
                  className="w-full bg-[#11161F] border border-white/10 rounded-xl pl-8 pr-3 py-2 text-xs text-white focus:outline-none focus:border-[#E31E24]"
                />
              </div>
            </div>
            <div className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-3">User</th>
                    <th className="px-4 py-3 text-right">Balance</th>
                    <th className="px-4 py-3 text-right">Escrow</th>
                    <th className="px-4 py-3 text-right">Deposited</th>
                    <th className="px-4 py-3 text-right">Withdrawn</th>
                    <th className="px-4 py-3 text-right">Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredUsers.map((u) => (
                    <tr key={u.accountKey}>
                      <td className="px-4 py-3">
                        <div className="font-bold text-white">{u.displayName}</div>
                        <div className="font-mono text-[10px] text-zinc-500">{u.accountKey}</div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-[#28A745]">{formatInr(u.balance)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-[#FFB300]">{formatInr(u.lockedBalance)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-zinc-300">{formatInr(u.totalDeposited)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-zinc-300">{formatInr(u.totalWithdrawn)}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            setBalanceDraft({
                              accountKey: u.accountKey,
                              displayName: u.displayName,
                              currentBalance: u.balance,
                              mode: 'credit',
                              amount: '',
                              reason: '',
                            })
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-bold text-white"
                        >
                          Adjust Balance
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Configurable Game Parameters Tab */}
        {activeTab === 'config' && configDraft && (
          <section className="max-w-xl adm-panel-enter">
            <form onSubmit={handleSaveConfig} className="bg-[#11161F] border border-white/10 rounded-2xl p-6 space-y-4">
              <div>
                <h2 className="text-sm font-extrabold">Game Parameters</h2>
                <p className="text-xs text-zinc-400">
                  Last updated by {config?.updatedBy ?? 'system'} ({config ? formatTime(config.updatedAt) : '—'})
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400 font-semibold">Minimum Bet (₹)</span>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    value={configDraft.minBet}
                    onChange={(e) => setConfigDraft({ ...configDraft, minBet: Number(e.target.value) })}
                    className="w-full bg-black/40 border border-white/15 rounded-xl px-3 py-2 tabular-nums text-white"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400 font-semibold">Maximum Bet (₹)</span>
                  <input
                    type="number"
                    min={1}
                    max={500000}
                    value={configDraft.maxBet}
                    onChange={(e) => setConfigDraft({ ...configDraft, maxBet: Number(e.target.value) })}
                    className="w-full bg-black/40 border border-white/15 rounded-xl px-3 py-2 tabular-nums text-white"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400 font-semibold">Betting Window (ms)</span>
                  <input
                    type="number"
                    min={2000}
                    max={30000}
                    step={500}
                    value={configDraft.bettingDurationMs}
                    onChange={(e) => setConfigDraft({ ...configDraft, bettingDurationMs: Number(e.target.value) })}
                    className="w-full bg-black/40 border border-white/15 rounded-xl px-3 py-2 tabular-nums text-white"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400 font-semibold">Crash Cooldown (ms)</span>
                  <input
                    type="number"
                    min={1500}
                    max={15000}
                    step={500}
                    value={configDraft.crashedCooldownMs}
                    onChange={(e) => setConfigDraft({ ...configDraft, crashedCooldownMs: Number(e.target.value) })}
                    className="w-full bg-black/40 border border-white/15 rounded-xl px-3 py-2 tabular-nums text-white"
                  />
                </label>
              </div>
              <label className="flex items-center gap-3 p-3 rounded-xl bg-black/30 border border-white/10 cursor-pointer">
                <input
                  type="checkbox"
                  checked={configDraft.maintenanceMode}
                  onChange={(e) => setConfigDraft({ ...configDraft, maintenanceMode: e.target.checked })}
                  className="w-4 h-4 accent-[#E31E24]"
                />
                <div className="text-xs">
                  <div className="font-bold text-white">Maintenance Mode</div>
                  <div className="text-zinc-400">Pause new bet placements while keeping rounds visible.</div>
                </div>
              </label>
              <button
                type="submit"
                disabled={busyKey === 'config'}
                className="px-4 py-2.5 rounded-xl bg-[#28A745] hover:bg-[#218838] text-white text-xs font-bold transition-colors"
              >
                {busyKey === 'config' ? 'Saving...' : 'Save Parameters'}
              </button>
            </form>
          </section>
        )}

        {/* Transactions Ledger Tab */}
        {activeTab === 'transactions' && (
          <section className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl adm-panel-enter">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">Balance</th>
                  <th className="px-4 py-3">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="px-4 py-2.5 text-zinc-400 whitespace-nowrap">{formatTime(tx.createdAt)}</td>
                    <td className="px-4 py-2.5 font-semibold">{tx.displayName}</td>
                    <td className="px-4 py-2.5 font-mono text-[10px] text-zinc-300">{tx.kind}</td>
                    <td className={`px-4 py-2.5 text-right tabular-nums font-bold ${tx.amount >= 0 ? 'text-[#28A745]' : 'text-rose-400'}`}>
                      {tx.amount >= 0 ? `+${formatInr(tx.amount)}` : `-${formatInr(Math.abs(tx.amount))}`}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-zinc-300">
                      {formatInr(tx.balanceBefore)} → {formatInr(tx.balanceAfter)}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-400 max-w-xs truncate">{tx.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* Messages / Support Tab */}
        {activeTab === 'messages' && (
          <section className="space-y-2.5 adm-panel-enter">
            {messages.length === 0 ? (
              <EmptyState text="No support messages yet." />
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className="bg-[#11161F] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold">{msg.title}</span>
                      <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] uppercase">{msg.category}</span>
                    </div>
                    <p className="text-xs text-zinc-300">{msg.body}</p>
                    <div className="text-[10px] text-zinc-500">{msg.displayName} · {formatTime(msg.createdAt)}</div>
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
                    className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold flex items-center gap-1.5 shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Reply
                  </button>
                </div>
              ))
            )}
          </section>
        )}

        {/* Webhooks Tab */}
        {activeTab === 'webhooks' && (
          <section className="space-y-3 adm-panel-enter">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <KpiCard label="Processed Events" value={String(webhookMeta.processedEventsCount)} icon={<Webhook className="w-4 h-4 text-sky-400" />} />
              <KpiCard label="Credited Payments" value={String(webhookMeta.creditedPaymentsCount)} accent="emerald" icon={<CheckCircle2 className="w-4 h-4 text-[#28A745]" />} />
              <KpiCard label="Retry Queue" value={String(webhookMeta.retryQueueCount)} icon={<RefreshCw className="w-4 h-4 text-[#FFB300]" />} />
              <KpiCard label="Dead Letter" value={String(webhookMeta.deadLetterCount)} icon={<AlertTriangle className="w-4 h-4 text-[#E31E24]" />} />
            </div>
            <div className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Event</th>
                    <th className="px-4 py-3">Payment / Order</th>
                    <th className="px-4 py-3">Outcome</th>
                    <th className="px-4 py-3">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {webhookLogs.map((w) => (
                    <tr key={w.id}>
                      <td className="px-4 py-2.5 text-zinc-400 whitespace-nowrap">{formatTime(w.createdAt)}</td>
                      <td className="px-4 py-2.5 font-mono">{w.eventType}</td>
                      <td className="px-4 py-2.5 font-mono text-zinc-300">{w.paymentId || w.orderId || '—'}</td>
                      <td className="px-4 py-2.5"><StatusBadge status={w.outcome} /></td>
                      <td className="px-4 py-2.5 text-zinc-400">{w.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Unified Audit Logs Tab */}
        {activeTab === 'audit' && (
          <section className="overflow-x-auto bg-[#11161F] border border-white/10 rounded-2xl adm-panel-enter">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-zinc-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2.5 text-zinc-400 whitespace-nowrap">{formatTime(log.createdAt)}</td>
                    <td className="px-4 py-2.5 uppercase font-mono text-[10px] text-zinc-300">{log.source}</td>
                    <td className="px-4 py-2.5 font-bold text-white">{log.action}</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-400">{log.actor}</td>
                    <td className="px-4 py-2.5 text-zinc-300">{log.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </main>

      {/* Reject Modal */}
      {rejectDraft && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#11161F] border border-white/15 rounded-2xl p-5 space-y-4 adm-panel-enter">
            <h3 className="text-sm font-extrabold text-white">
              Reject {rejectDraft.kind === 'deposit' ? 'Deposit' : 'Withdrawal & Refund'}
            </h3>
            <textarea
              rows={3}
              value={rejectDraft.reason}
              onChange={(e) => setRejectDraft({ ...rejectDraft, reason: e.target.value })}
              placeholder="Reason shown to player..."
              className="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejectDraft(null)} className="px-3.5 py-2 rounded-xl bg-white/5 text-xs font-bold text-zinc-300">
                Cancel
              </button>
              <button type="button" onClick={handleConfirmReject} className="px-3.5 py-2 rounded-xl bg-[#B71C1C] hover:bg-[#DC2626] text-xs font-bold text-white">
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Balance Adjustment Modal */}
      {balanceDraft && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSubmitBalanceAdjust} className="w-full max-w-md bg-[#11161F] border border-white/15 rounded-2xl p-5 space-y-4 adm-panel-enter">
            <div>
              <h3 className="text-sm font-extrabold text-white">Adjust Balance · {balanceDraft.displayName}</h3>
              <p className="text-xs text-zinc-400 tabular-nums">Current: {formatInr(balanceDraft.currentBalance)}</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setBalanceDraft({ ...balanceDraft, mode: 'credit' })}
                className={`py-2 rounded-xl text-xs font-bold border ${balanceDraft.mode === 'credit' ? 'bg-[#28A745] border-[#28A745] text-white' : 'bg-white/5 border-white/10 text-zinc-300'}`}
              >
                Credit (+)
              </button>
              <button
                type="button"
                onClick={() => setBalanceDraft({ ...balanceDraft, mode: 'debit' })}
                className={`py-2 rounded-xl text-xs font-bold border ${balanceDraft.mode === 'debit' ? 'bg-[#B71C1C] border-[#DC2626] text-white' : 'bg-white/5 border-white/10 text-zinc-300'}`}
              >
                Debit (−)
              </button>
            </div>
            <input
              type="number"
              required
              min="1"
              step="0.01"
              value={balanceDraft.amount}
              onChange={(e) => setBalanceDraft({ ...balanceDraft, amount: e.target.value })}
              placeholder="Amount in ₹"
              className="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
            />
            <input
              type="text"
              required
              minLength={3}
              value={balanceDraft.reason}
              onChange={(e) => setBalanceDraft({ ...balanceDraft, reason: e.target.value })}
              placeholder="Audit reason (required)"
              className="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setBalanceDraft(null)} className="px-3.5 py-2 rounded-xl bg-white/5 text-xs font-bold text-zinc-300">
                Cancel
              </button>
              <button type="submit" className="px-3.5 py-2 rounded-xl bg-[#28A745] hover:bg-[#218838] text-xs font-bold text-white">
                Apply & Audit
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reply Modal */}
      {replyDraft && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSendReply} className="w-full max-w-md bg-[#11161F] border border-white/15 rounded-2xl p-5 space-y-4 adm-panel-enter">
            <h3 className="text-sm font-extrabold text-white">Reply to Player Inbox</h3>
            <textarea
              rows={3}
              required
              minLength={2}
              value={replyDraft.body}
              onChange={(e) => setReplyDraft({ ...replyDraft, body: e.target.value })}
              placeholder="Type your response..."
              className="w-full bg-black/50 border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReplyDraft(null)} className="px-3.5 py-2 rounded-xl bg-white/5 text-xs font-bold text-zinc-300">
                Cancel
              </button>
              <button type="submit" className="px-3.5 py-2 rounded-xl bg-[#28A745] hover:bg-[#218838] text-xs font-bold text-white">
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
  accent,
  icon,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: 'emerald';
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl p-4 border bg-[#11161F] border-white/10">
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-zinc-400">
        <span>{label}</span>
        {icon}
      </div>
      <div className={`mt-2 text-xl font-extrabold tabular-nums tracking-tight ${accent === 'emerald' ? 'text-[#28A745]' : 'text-white'}`}>
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[11px] text-zinc-500">{sub}</div>}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    approved: 'bg-[#28A745]/20 text-[#28A745] border-[#28A745]/40',
    completed: 'bg-[#28A745]/20 text-[#28A745] border-[#28A745]/40',
    cashed_out: 'bg-[#28A745]/20 text-[#28A745] border-[#28A745]/40',
    credited: 'bg-[#28A745]/20 text-[#28A745] border-[#28A745]/40',
    pending: 'bg-[#FFB300]/20 text-[#FFB300] border-[#FFB300]/40',
    pending_review: 'bg-[#FFB300]/20 text-[#FFB300] border-[#FFB300]/40',
    active: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    processing: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    rejected: 'bg-[#B71C1C]/25 text-rose-300 border-[#DC2626]/40',
    cancelled: 'bg-[#B71C1C]/25 text-rose-300 border-[#DC2626]/40',
    lost: 'bg-[#B71C1C]/25 text-rose-300 border-[#DC2626]/40',
  };
  return (
    <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${map[status] ?? 'bg-white/10 text-zinc-300 border-white/15'}`}>
      {status.replace('_', ' ')}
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
