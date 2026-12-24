import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  LayoutDashboard,
  Lock,
  RefreshCw,
  ScrollText,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { authFetch } from '../lib/authApi';
import {
  filterDepositsByStatus,
  filterUsersByQuery,
  filterWithdrawalsByStatus,
  formatAdminInr,
  formatAdminTimestamp,
  validateBalanceAdjustment,
  validateGameConfigDraft,
  type AdminConfigDraft,
  type AdminDepositFilter,
  type AdminDepositItem,
  type AdminUserItem,
  type AdminWithdrawalFilter,
  type AdminWithdrawalItem,
} from '../shared/adminPanelLogic';
import type { AdminOverview, WalletTransaction } from '../shared/types';

type AdminTab = 'overview' | 'deposits' | 'withdrawals' | 'users' | 'config' | 'logs';

interface AdminLiveSnapshot {
  connectedClients: number;
  round: {
    roundId: string;
    phase: string;
    multiplier: number;
  };
  summary: {
    totalStaked: number;
    totalRoundPayout: number;
    activeCount: number;
    cashedOutCount: number;
    lostCount: number;
  };
}

interface AdminAuditLogItem {
  id: string;
  source: string;
  action: string;
  actor: string;
  target: string;
  detail: string;
  createdAt: number;
}

interface AdminPanelModalProps {
  open: boolean;
  isSignedIn: boolean;
  userEmail: string | null;
  onClose: () => void;
  onSignIn: () => Promise<void>;
  onNotify?: (notice: { tone: 'success' | 'failed' | 'pending'; title: string; message: string }) => void;
}

const DEFAULT_OVERVIEW: AdminOverview = {
  totalUsers: 0,
  totalDepositsAmount: 0,
  pendingDepositsCount: 0,
  approvedDepositsCount: 0,
  rejectedDepositsCount: 0,
  pendingWithdrawalsCount: 0,
  approvedWithdrawalsCount: 0,
  rejectedWithdrawalsCount: 0,
  totalWithdrawnAmount: 0,
  smsCreditsCount: 0,
  openTicketsCount: 0,
  transactionsCount: 0,
};

export function AdminPanelModal({
  open,
  isSignedIn,
  userEmail,
  onClose,
  onSignIn,
  onNotify,
}: AdminPanelModalProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [authStatus, setAuthStatus] = useState<'checking' | 'authorized' | 'unauthorized' | 'unauthenticated'>('checking');
  const [adminIdentity, setAdminIdentity] = useState<{ email: string | null; name: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [overview, setOverview] = useState<AdminOverview>(DEFAULT_OVERVIEW);
  const [live, setLive] = useState<AdminLiveSnapshot | null>(null);
  const [deposits, setDeposits] = useState<AdminDepositItem[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [configDraft, setConfigDraft] = useState<AdminConfigDraft>({
    minBet: 10,
    maxBet: 10000,
    bettingDurationMs: 6000,
    crashedCooldownMs: 3500,
    maintenanceMode: false,
  });

  const [depositFilter, setDepositFilter] = useState<AdminDepositFilter>('all');
  const [withdrawalFilter, setWithdrawalFilter] = useState<AdminWithdrawalFilter>('all');
  const [userSearch, setUserSearch] = useState('');
  const [logMode, setLogMode] = useState<'transactions' | 'audit'>('audit');

  // Inline action prompts (no window.prompt / window.alert)
  const [rejectTarget, setRejectTarget] = useState<{ kind: 'deposit' | 'withdrawal'; accountKey: string; id: string; ref: string } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [adjustTarget, setAdjustTarget] = useState<AdminUserItem | null>(null);
  const [adjustMode, setAdjustMode] = useState<'credit' | 'debit'>('credit');
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const meRes = await authFetch('/api/admin/me', { cache: 'no-store' });
      if (meRes.status === 401) {
        setAuthStatus('unauthenticated');
        return;
      }
      if (meRes.status === 403) {
        setAuthStatus('unauthorized');
        return;
      }
      if (!meRes.ok) {
        throw new Error('Unable to verify administrator session.');
      }
      const meJson = (await meRes.json()) as { admin?: { email?: string | null; name?: string | null } };
      setAdminIdentity({
        email: meJson.admin?.email ?? userEmail,
        name: meJson.admin?.name ?? null,
      });
      setAuthStatus('authorized');

      const [ovRes, liveRes, depRes, wdRes, usrRes, cfgRes, txRes, logRes] = await Promise.all([
        authFetch('/api/admin/overview', { cache: 'no-store' }),
        authFetch('/api/admin/live', { cache: 'no-store' }),
        authFetch('/api/admin/deposits', { cache: 'no-store' }),
        authFetch('/api/admin/withdrawals', { cache: 'no-store' }),
        authFetch('/api/admin/users', { cache: 'no-store' }),
        authFetch('/api/admin/config', { cache: 'no-store' }),
        authFetch('/api/admin/transactions', { cache: 'no-store' }),
        authFetch('/api/admin/audit-logs', { cache: 'no-store' }),
      ]);

      if (ovRes.ok) {
        const j = await ovRes.json();
        if (j.overview) setOverview(j.overview);
      }
      if (liveRes.ok) {
        const j = await liveRes.json();
        if (j.round && j.summary) {
          setLive({
            connectedClients: j.connectedClients ?? 0,
            round: j.round,
            summary: j.summary,
          });
        }
      }
      if (depRes.ok) {
        const j = await depRes.json();
        if (Array.isArray(j.deposits)) setDeposits(j.deposits);
      }
      if (wdRes.ok) {
        const j = await wdRes.json();
        if (Array.isArray(j.withdrawals)) setWithdrawals(j.withdrawals);
      }
      if (usrRes.ok) {
        const j = await usrRes.json();
        if (Array.isArray(j.users)) setUsers(j.users);
      }
      if (cfgRes.ok) {
        const j = await cfgRes.json();
        if (j.config) {
          setConfigDraft({
            minBet: Number(j.config.minBet) || 10,
            maxBet: Number(j.config.maxBet) || 10000,
            bettingDurationMs: Number(j.config.bettingDurationMs) || 6000,
            crashedCooldownMs: Number(j.config.crashedCooldownMs) || 3500,
            maintenanceMode: Boolean(j.config.maintenanceMode),
          });
        }
      }
      if (txRes.ok) {
        const j = await txRes.json();
        if (Array.isArray(j.transactions)) setTransactions(j.transactions);
      }
      if (logRes.ok) {
        const j = await logRes.json();
        if (Array.isArray(j.logs)) setAuditLogs(j.logs);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load admin data.');
    } finally {
      setLoading(false);
    }
  }, [userEmail]);

  useEffect(() => {
    if (!open) return;
    if (!isSignedIn) {
      setAuthStatus('unauthenticated');
      return;
    }
    setAuthStatus('checking');
    void loadAll();
  }, [open, isSignedIn, loadAll]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (rejectTarget) {
          setRejectTarget(null);
        } else if (adjustTarget) {
          setAdjustTarget(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, rejectTarget, adjustTarget]);

  const filteredDeposits = useMemo(
    () => filterDepositsByStatus(deposits, depositFilter),
    [deposits, depositFilter]
  );
  const filteredWithdrawals = useMemo(
    () => filterWithdrawalsByStatus(withdrawals, withdrawalFilter),
    [withdrawals, withdrawalFilter]
  );
  const filteredUsers = useMemo(
    () => filterUsersByQuery(users, userSearch),
    [users, userSearch]
  );

  if (!open) return null;

  const notify = (tone: 'success' | 'failed' | 'pending', title: string, message: string) => {
    onNotify?.({ tone, title, message });
  };

  const handleApproveDeposit = async (dep: AdminDepositItem) => {
    setBusyKey(`dep:${dep.id}`);
    setErrorMsg(null);
    try {
      const res = await authFetch(
        `/api/admin/deposits/${encodeURIComponent(dep.accountKey)}/${encodeURIComponent(dep.id)}/verify`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not approve deposit.');
      notify('success', 'Deposit Approved', `${dep.referenceCode} (${formatAdminInr(dep.amount)}) credited.`);
      await loadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not approve deposit.';
      setErrorMsg(msg);
      notify('failed', 'Approval Failed', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    setBusyKey(`${rejectTarget.kind}:${rejectTarget.id}`);
    setErrorMsg(null);
    try {
      const url =
        rejectTarget.kind === 'deposit'
          ? `/api/admin/deposits/${encodeURIComponent(rejectTarget.accountKey)}/${encodeURIComponent(rejectTarget.id)}/reject`
          : `/api/admin/withdrawals/${encodeURIComponent(rejectTarget.accountKey)}/${encodeURIComponent(rejectTarget.id)}/process`;
      const body =
        rejectTarget.kind === 'deposit'
          ? { reason }
          : { action: 'reject', note: reason };
      const res = await authFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Rejection failed.');
      notify(
        'success',
        rejectTarget.kind === 'deposit' ? 'Deposit Rejected' : 'Withdrawal Rejected',
        `${rejectTarget.ref} updated successfully.`
      );
      setRejectTarget(null);
      setRejectReason('');
      await loadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Rejection failed.';
      setErrorMsg(msg);
      notify('failed', 'Action Failed', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveWithdrawal = async (wd: AdminWithdrawalItem) => {
    setBusyKey(`wd:${wd.id}`);
    setErrorMsg(null);
    try {
      const res = await authFetch(
        `/api/admin/withdrawals/${encodeURIComponent(wd.accountKey)}/${encodeURIComponent(wd.id)}/process`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'approve', note: 'Settled via Admin Panel' }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not approve withdrawal.');
      notify('success', 'Withdrawal Approved', `${wd.referenceCode} (${formatAdminInr(wd.netAmount)} net) marked completed.`);
      await loadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not approve withdrawal.';
      setErrorMsg(msg);
      notify('failed', 'Approval Failed', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveBalanceAdjustment = async () => {
    if (!adjustTarget) return;
    const check = validateBalanceAdjustment(adjustMode, adjustAmount, adjustReason);
    if (!check.valid) {
      setErrorMsg(check.error);
      return;
    }
    setBusyKey(`bal:${adjustTarget.accountKey}`);
    setErrorMsg(null);
    try {
      const res = await authFetch(`/api/admin/users/${encodeURIComponent(adjustTarget.accountKey)}/balance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: check.mode, amount: check.amount, reason: check.reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Balance adjustment failed.');
      notify(
        'success',
        'Balance Updated',
        `${check.mode === 'credit' ? 'Credited' : 'Debited'} ${formatAdminInr(check.amount)} for ${adjustTarget.displayName}.`
      );
      setAdjustTarget(null);
      setAdjustAmount('');
      setAdjustReason('');
      await loadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Balance adjustment failed.';
      setErrorMsg(msg);
      notify('failed', 'Adjustment Failed', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveConfig = async () => {
    const check = validateGameConfigDraft(configDraft);
    if (!check.valid) {
      setErrorMsg(check.error);
      return;
    }
    setBusyKey('config');
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/admin/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(check.config),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save game configuration.');
      notify('success', 'Settings Saved', 'Live game limits and settings updated.');
      await loadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save game configuration.';
      setErrorMsg(msg);
      notify('failed', 'Save Failed', msg);
    } finally {
      setBusyKey(null);
    }
  };

  const tabs: Array<{ key: AdminTab; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { key: 'overview', label: 'Overview', icon: LayoutDashboard },
    { key: 'deposits', label: 'Deposits', icon: ArrowDownLeft, badge: overview.pendingDepositsCount || undefined },
    { key: 'withdrawals', label: 'Withdrawals', icon: ArrowUpRight, badge: overview.pendingWithdrawalsCount || undefined },
    { key: 'users', label: 'Users', icon: Users },
    { key: 'config', label: 'Game Config', icon: Settings2 },
    { key: 'logs', label: 'Audit', icon: ScrollText },
  ];

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Admin Panel"
      data-testid="admin-panel-modal"
    >
      <button
        type="button"
        aria-label="Close admin panel"
        onClick={onClose}
        className="absolute inset-0 bg-black/80 backdrop-blur-sm cursor-default"
      />

      <div className="relative z-10 w-full max-w-5xl max-h-[92vh] rounded-2xl bg-[#0B0F15]/96 backdrop-blur-2xl border border-white/10 shadow-[0_28px_90px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden">
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white leading-tight truncate">
                Admin Control Panel
              </h2>
              <p className="text-[11px] text-zinc-400 truncate">
                {authStatus === 'authorized' && adminIdentity?.email
                  ? `Verified · ${adminIdentity.email}`
                  : 'Server-verified administrator console'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {authStatus === 'authorized' && (
              <button
                type="button"
                aria-label="Refresh admin data"
                data-testid="admin-refresh-btn"
                onClick={() => void loadAll()}
                disabled={loading}
                className="h-8 px-2.5 rounded-lg bg-white/5 hover:bg-white/12 border border-white/10 text-zinc-200 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            )}
            <button
              type="button"
              aria-label="Close admin panel"
              data-testid="close-admin-panel-btn"
              onClick={onClose}
              className="w-8 h-8 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Auth Gates */}
        {authStatus === 'unauthenticated' && (
          <div className="p-8 sm:p-12 flex flex-col items-center justify-center text-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-400/25 flex items-center justify-center text-amber-300">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-sm">
              <h3 className="text-base font-bold text-white">Administrator Sign-In Required</h3>
              <p className="text-xs text-zinc-400">
                Sign in with an authorized administrator Google account to manage deposits, withdrawals, users, and game limits.
              </p>
            </div>
            <button
              type="button"
              data-testid="admin-signin-btn"
              onClick={() => void onSignIn()}
              className="h-10 px-5 rounded-xl bg-gradient-to-r from-[#E51937] to-[#C0102A] hover:brightness-110 text-white text-sm font-bold transition-all"
            >
              Sign in with Google
            </button>
          </div>
        )}

        {authStatus === 'checking' && (
          <div className="p-12 flex flex-col items-center justify-center gap-3 text-zinc-400 text-xs">
            <RefreshCw className="w-5 h-5 animate-spin text-amber-300" />
            <span>Verifying administrator privileges…</span>
          </div>
        )}

        {authStatus === 'unauthorized' && (
          <div className="p-8 sm:p-12 flex flex-col items-center justify-center text-center gap-4" data-testid="admin-access-denied">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-400/25 flex items-center justify-center text-rose-300">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-sm">
              <h3 className="text-base font-bold text-white">Access Restricted</h3>
              <p className="text-xs text-zinc-400">
                {userEmail ? `${userEmail} is not authorized` : 'This account is not authorized'} for administrator controls.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-white text-xs font-bold"
            >
              Return to Game
            </button>
          </div>
        )}

        {/* Authorized Console */}
        {authStatus === 'authorized' && (
          <>
            {/* Navigation Pill Tabs */}
            <div className="px-4 sm:px-6 pt-3 pb-2 border-b border-white/10 flex items-center gap-1.5 overflow-x-auto shrink-0">
              {tabs.map((t) => {
                const Icon = t.icon;
                const active = tab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    data-testid={`admin-tab-${t.key}`}
                    onClick={() => setTab(t.key)}
                    className={`h-9 px-3 rounded-full text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all ${
                      active
                        ? 'bg-white/15 text-white border border-white/25'
                        : 'bg-white/[0.03] text-zinc-400 border border-transparent hover:text-zinc-200 hover:bg-white/[0.07]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                    {t.badge !== undefined && (
                      <span className="px-1.5 py-0.5 rounded-full bg-amber-500/25 text-amber-200 text-[10px] leading-none font-extrabold">
                        {t.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {errorMsg && (
              <div className="mx-4 sm:mx-6 mt-3 px-3.5 py-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs font-medium flex items-center justify-between gap-2">
                <span>{errorMsg}</span>
                <button type="button" onClick={() => setErrorMsg(null)} aria-label="Dismiss error">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Main Scrollable Content */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              {tab === 'overview' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
                    {[
                      { label: 'Total Accounts', value: String(overview.totalUsers), tone: 'text-white' },
                      { label: 'Approved Deposits', value: formatAdminInr(overview.totalDepositsAmount), tone: 'text-emerald-300' },
                      { label: 'Pending Deposits', value: String(overview.pendingDepositsCount), tone: 'text-amber-300' },
                      { label: 'Pending Withdrawals', value: String(overview.pendingWithdrawalsCount), tone: 'text-amber-300' },
                      { label: 'Total Withdrawn', value: formatAdminInr(overview.totalWithdrawnAmount), tone: 'text-sky-300' },
                      { label: 'Ledger Entries', value: String(overview.transactionsCount), tone: 'text-zinc-200' },
                    ].map((card) => (
                      <div
                        key={card.label}
                        className="rounded-xl bg-white/[0.04] border border-white/10 p-3.5 space-y-1"
                      >
                        <div className="text-[11px] font-medium text-zinc-400">{card.label}</div>
                        <div className={`font-mono-tabular text-lg font-extrabold ${card.tone}`}>
                          {card.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  {live && (
                    <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-white">
                          <Activity className="w-4 h-4 text-emerald-400" />
                          <span>Live Flight Deck</span>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/25 text-emerald-300 text-[10px] font-bold uppercase">
                          {live.round.phase}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <div className="text-zinc-400">Round</div>
                          <div className="font-mono font-bold text-white mt-0.5">{live.round.roundId}</div>
                        </div>
                        <div>
                          <div className="text-zinc-400">Connected</div>
                          <div className="font-mono-tabular font-bold text-white mt-0.5">{live.connectedClients}</div>
                        </div>
                        <div>
                          <div className="text-zinc-400">Round Stake</div>
                          <div className="font-mono-tabular font-bold text-amber-300 mt-0.5">{formatAdminInr(live.summary.totalStaked)}</div>
                        </div>
                        <div>
                          <div className="text-zinc-400">Round Payout</div>
                          <div className="font-mono-tabular font-bold text-emerald-300 mt-0.5">{formatAdminInr(live.summary.totalRoundPayout)}</div>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setDepositFilter('pending');
                        setTab('deposits');
                      }}
                      className="rounded-xl bg-amber-500/10 hover:bg-amber-500/15 border border-amber-400/25 p-3.5 text-left flex items-center justify-between transition-colors"
                    >
                      <div>
                        <div className="text-xs font-bold text-amber-200">Review Pending Deposits</div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">{overview.pendingDepositsCount} awaiting verification</div>
                      </div>
                      <ArrowDownLeft className="w-4 h-4 text-amber-300" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setWithdrawalFilter('pending');
                        setTab('withdrawals');
                      }}
                      className="rounded-xl bg-sky-500/10 hover:bg-sky-500/15 border border-sky-400/25 p-3.5 text-left flex items-center justify-between transition-colors"
                    >
                      <div>
                        <div className="text-xs font-bold text-sky-200">Review Pending Withdrawals</div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">{overview.pendingWithdrawalsCount} awaiting payout decision</div>
                      </div>
                      <ArrowUpRight className="w-4 h-4 text-sky-300" />
                    </button>
                  </div>
                </div>
              )}

              {tab === 'deposits' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['all', 'pending', 'approved', 'rejected'] as AdminDepositFilter[]).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setDepositFilter(f)}
                        className={`px-3 py-1 rounded-full text-[11px] font-bold capitalize border transition-colors ${
                          depositFilter === f
                            ? 'bg-white/15 border-white/25 text-white'
                            : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>

                  {filteredDeposits.length === 0 ? (
                    <div className="rounded-xl bg-white/[0.03] border border-white/10 py-10 text-center text-xs text-zinc-400">
                      No deposits match this filter.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredDeposits.map((dep) => {
                        const busy = busyKey === `dep:${dep.id}`;
                        return (
                          <div
                            key={dep.id}
                            className="rounded-xl bg-white/[0.04] border border-white/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-tabular text-sm font-extrabold text-white">
                                  {formatAdminInr(dep.amount)}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    dep.status === 'approved'
                                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                                      : dep.status === 'rejected'
                                        ? 'bg-rose-500/20 text-rose-300 border border-rose-400/30'
                                        : 'bg-amber-500/20 text-amber-300 border border-amber-400/30'
                                  }`}
                                >
                                  {dep.status}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 font-mono text-[10px] text-zinc-300">
                                  {dep.referenceCode}
                                </span>
                              </div>
                              <div className="text-[11px] text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                                <span>{dep.displayName}</span>
                                <span className="font-mono">UTR: {dep.utr}</span>
                                <span>{formatAdminTimestamp(dep.createdAt)}</span>
                                {dep.smsMatchStatus === 'matched' && (
                                  <span className="text-emerald-300 font-semibold">SMS Matched</span>
                                )}
                                {dep.smsMatchStatus === 'amount_mismatch' && (
                                  <span className="text-rose-300 font-semibold">
                                    SMS Mismatch ({formatAdminInr(dep.smsFoundAmount ?? 0)})
                                  </span>
                                )}
                              </div>
                            </div>

                            {dep.status === 'pending' && (
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleApproveDeposit(dep)}
                                  className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setRejectTarget({ kind: 'deposit', accountKey: dep.accountKey, id: dep.id, ref: dep.referenceCode });
                                    setRejectReason('');
                                  }}
                                  className="h-8 px-3 rounded-lg bg-rose-600/80 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  Reject
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === 'withdrawals' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['all', 'pending', 'completed', 'cancelled'] as AdminWithdrawalFilter[]).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setWithdrawalFilter(f)}
                        className={`px-3 py-1 rounded-full text-[11px] font-bold capitalize border transition-colors ${
                          withdrawalFilter === f
                            ? 'bg-white/15 border-white/25 text-white'
                            : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>

                  {filteredWithdrawals.length === 0 ? (
                    <div className="rounded-xl bg-white/[0.03] border border-white/10 py-10 text-center text-xs text-zinc-400">
                      No withdrawals match this filter.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredWithdrawals.map((wd) => {
                        const isPending = wd.status === 'pending_review' || wd.status === 'processing';
                        const busy = busyKey === `wd:${wd.id}`;
                        return (
                          <div
                            key={wd.id}
                            className="rounded-xl bg-white/[0.04] border border-white/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-tabular text-sm font-extrabold text-white">
                                  {formatAdminInr(wd.netAmount)}
                                </span>
                                <span className="text-[11px] text-zinc-400 font-mono-tabular">
                                  (gross {formatAdminInr(wd.amount)} · fee {formatAdminInr(wd.fee)})
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    wd.status === 'completed'
                                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                                      : wd.status === 'cancelled'
                                        ? 'bg-rose-500/20 text-rose-300 border border-rose-400/30'
                                        : 'bg-amber-500/20 text-amber-300 border border-amber-400/30'
                                  }`}
                                >
                                  {wd.status === 'completed' ? 'SUCCESS' : wd.status === 'cancelled' ? 'FAILED' : 'PENDING'}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 font-mono text-[10px] text-zinc-300">
                                  {wd.referenceCode}
                                </span>
                              </div>
                              <div className="text-[11px] text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                                <span>{wd.displayName}</span>
                                <span className="inline-flex items-center gap-1">
                                  <CreditCard className="w-3 h-3" />
                                  {wd.destinationMasked}
                                </span>
                                <span>{formatAdminTimestamp(wd.createdAt)}</span>
                              </div>
                            </div>

                            {isPending && (
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleApproveWithdrawal(wd)}
                                  className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setRejectTarget({ kind: 'withdrawal', accountKey: wd.accountKey, id: wd.id, ref: wd.referenceCode });
                                    setRejectReason('');
                                  }}
                                  className="h-8 px-3 rounded-lg bg-rose-600/80 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1"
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
                </div>
              )}

              {tab === 'users' && (
                <div className="space-y-3">
                  <div className="relative">
                    <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder="Search by name, account ID, or referral code…"
                      className="w-full h-10 pl-9 pr-3 rounded-xl bg-black/40 border border-white/12 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                    />
                  </div>

                  {filteredUsers.length === 0 ? (
                    <div className="rounded-xl bg-white/[0.03] border border-white/10 py-10 text-center text-xs text-zinc-400">
                      No matching accounts found.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredUsers.map((u) => (
                        <div
                          key={u.accountKey}
                          className="rounded-xl bg-white/[0.04] border border-white/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-white">{u.displayName}</span>
                              <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 font-mono text-[10px] text-zinc-300 truncate max-w-[180px]">
                                {u.accountKey}
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5 font-mono-tabular">
                              <span className="text-emerald-300 font-semibold">Bal: {formatAdminInr(u.balance)}</span>
                              <span>Locked: {formatAdminInr(u.lockedBalance)}</span>
                              <span>Dep: {formatAdminInr(u.totalDeposited)} ({u.depositsCount})</span>
                              <span>WD: {formatAdminInr(u.totalWithdrawn)} ({u.withdrawalsCount})</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setAdjustTarget(u);
                              setAdjustMode('credit');
                              setAdjustAmount('');
                              setAdjustReason('');
                            }}
                            className="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/18 border border-white/15 text-white text-xs font-bold shrink-0"
                          >
                            Adjust Balance
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'config' && (
                <div className="max-w-lg rounded-xl bg-white/[0.04] border border-white/10 p-4 sm:p-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1 text-xs">
                      <span className="text-zinc-300 font-semibold">Min Bet (₹)</span>
                      <input
                        type="number"
                        value={configDraft.minBet}
                        onChange={(e) => setConfigDraft((d) => ({ ...d, minBet: Number(e.target.value) }))}
                        className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-white font-mono-tabular"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-zinc-300 font-semibold">Max Bet (₹)</span>
                      <input
                        type="number"
                        value={configDraft.maxBet}
                        onChange={(e) => setConfigDraft((d) => ({ ...d, maxBet: Number(e.target.value) }))}
                        className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-white font-mono-tabular"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-zinc-300 font-semibold">Betting Window (ms)</span>
                      <input
                        type="number"
                        value={configDraft.bettingDurationMs}
                        onChange={(e) => setConfigDraft((d) => ({ ...d, bettingDurationMs: Number(e.target.value) }))}
                        className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-white font-mono-tabular"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-zinc-300 font-semibold">Crash Cooldown (ms)</span>
                      <input
                        type="number"
                        value={configDraft.crashedCooldownMs}
                        onChange={(e) => setConfigDraft((d) => ({ ...d, crashedCooldownMs: Number(e.target.value) }))}
                        className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-white font-mono-tabular"
                      />
                    </label>
                  </div>

                  <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-black/30 border border-white/10 cursor-pointer">
                    <div>
                      <div className="text-xs font-bold text-white">Maintenance Mode</div>
                      <div className="text-[11px] text-zinc-400">Temporarily pause new bets across all players</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={configDraft.maintenanceMode}
                      onChange={(e) => setConfigDraft((d) => ({ ...d, maintenanceMode: e.target.checked }))}
                      className="w-4 h-4 accent-[#E51937]"
                    />
                  </label>

                  <button
                    type="button"
                    disabled={busyKey === 'config'}
                    onClick={() => void handleSaveConfig()}
                    className="w-full h-10 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold transition-colors"
                  >
                    {busyKey === 'config' ? 'Saving…' : 'Save Live Settings'}
                  </button>
                </div>
              )}

              {tab === 'logs' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLogMode('audit')}
                      className={`px-3 py-1 rounded-full text-[11px] font-bold border ${
                        logMode === 'audit'
                          ? 'bg-white/15 border-white/25 text-white'
                          : 'bg-white/[0.03] border-white/10 text-zinc-400'
                      }`}
                    >
                      Audit Logs ({auditLogs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogMode('transactions')}
                      className={`px-3 py-1 rounded-full text-[11px] font-bold border ${
                        logMode === 'transactions'
                          ? 'bg-white/15 border-white/25 text-white'
                          : 'bg-white/[0.03] border-white/10 text-zinc-400'
                      }`}
                    >
                      Transactions ({transactions.length})
                    </button>
                  </div>

                  {logMode === 'audit' ? (
                    <div className="space-y-2">
                      {auditLogs.length === 0 ? (
                        <div className="rounded-xl bg-white/[0.03] border border-white/10 py-10 text-center text-xs text-zinc-400">
                          No audit entries recorded yet.
                        </div>
                      ) : (
                        auditLogs.slice(0, 80).map((log) => (
                          <div key={log.id} className="rounded-xl bg-white/[0.04] border border-white/10 px-3.5 py-2.5 text-xs space-y-0.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-white">{log.action}</span>
                              <span className="text-[11px] text-zinc-400">{formatAdminTimestamp(log.createdAt)}</span>
                            </div>
                            <div className="text-[11px] text-zinc-300">{log.detail}</div>
                            <div className="text-[10px] text-zinc-500 font-mono">
                              actor: {log.actor} · target: {log.target}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {transactions.length === 0 ? (
                        <div className="rounded-xl bg-white/[0.03] border border-white/10 py-10 text-center text-xs text-zinc-400">
                          No ledger transactions recorded yet.
                        </div>
                      ) : (
                        transactions.slice(0, 80).map((tx) => (
                          <div key={tx.id} className="rounded-xl bg-white/[0.04] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0 space-y-0.5">
                              <div className="font-semibold text-white truncate">
                                {tx.displayName} · <span className="text-zinc-400 font-normal">{tx.kind.replace(/_/g, ' ')}</span>
                              </div>
                              <div className="text-[11px] text-zinc-400 truncate">
                                {formatAdminTimestamp(tx.createdAt)} {tx.referenceId ? `· ${tx.referenceId}` : ''}
                              </div>
                            </div>
                            <div className={`font-mono-tabular font-bold shrink-0 ${tx.amount >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                              {tx.amount >= 0 ? '+' : ''}{formatAdminInr(tx.amount)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* Inline Reject Confirmation Modal */}
        {rejectTarget && (
          <div className="absolute inset-0 z-20 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-sm rounded-2xl bg-[#11161D] border border-white/15 p-5 space-y-3 shadow-2xl">
              <h3 className="text-sm font-bold text-white">
                Reject {rejectTarget.kind === 'deposit' ? 'Deposit' : 'Withdrawal'} · {rejectTarget.ref}
              </h3>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Optional reason shown to the user…"
                className="w-full p-2.5 rounded-xl bg-black/40 border border-white/12 text-xs text-white focus:outline-none focus:border-rose-400/50"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="h-9 px-3 rounded-lg bg-white/10 text-zinc-200 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => void handleConfirmReject()}
                  className="h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-50"
                >
                  Confirm Reject
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Inline Adjust Balance Modal */}
        {adjustTarget && (
          <div className="absolute inset-0 z-20 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-sm rounded-2xl bg-[#11161D] border border-white/15 p-5 space-y-3 shadow-2xl">
              <h3 className="text-sm font-bold text-white">
                Adjust Balance · {adjustTarget.displayName}
              </h3>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setAdjustMode('credit')}
                  className={`h-9 rounded-lg text-xs font-bold border ${
                    adjustMode === 'credit'
                      ? 'bg-emerald-600/25 border-emerald-400/40 text-emerald-200'
                      : 'bg-white/5 border-white/10 text-zinc-400'
                  }`}
                >
                  + Credit
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustMode('debit')}
                  className={`h-9 rounded-lg text-xs font-bold border ${
                    adjustMode === 'debit'
                      ? 'bg-rose-600/25 border-rose-400/40 text-rose-200'
                      : 'bg-white/5 border-white/10 text-zinc-400'
                  }`}
                >
                  − Debit
                </button>
              </div>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                placeholder="Amount (₹)"
                className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-xs text-white font-mono-tabular"
              />
              <input
                type="text"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Required audit reason (min 3 chars)"
                className="w-full h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-xs text-white"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="h-9 px-3 rounded-lg bg-white/10 text-zinc-200 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => void handleSaveBalanceAdjustment()}
                  className="h-9 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#1A1405] text-xs font-extrabold disabled:opacity-50"
                >
                  Apply Adjustment
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
