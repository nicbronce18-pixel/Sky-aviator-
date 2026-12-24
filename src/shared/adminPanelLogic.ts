export type AdminDepositFilter = 'all' | 'pending' | 'approved' | 'rejected';
export type AdminWithdrawalFilter = 'all' | 'pending' | 'completed' | 'cancelled';

export interface AdminConfigDraft {
  minBet: number;
  maxBet: number;
  bettingDurationMs: number;
  crashedCooldownMs: number;
  maintenanceMode: boolean;
}

export interface AdminDepositItem {
  id: string;
  accountKey: string;
  displayName: string;
  referenceCode: string;
  utr: string;
  amount: number;
  status: 'pending' | 'approved' | 'rejected';
  smsMatchStatus: 'matched' | 'amount_mismatch' | 'unmatched_sms_present' | 'no_sms';
  smsFoundAmount: number | null;
  createdAt: number;
  rejectionReason?: string | null;
}

export interface AdminWithdrawalItem {
  id: string;
  accountKey: string;
  displayName: string;
  referenceCode: string;
  rail: string;
  destinationMasked: string;
  amount: number;
  fee: number;
  netAmount: number;
  status: 'pending_review' | 'processing' | 'completed' | 'cancelled';
  createdAt: number;
}

export interface AdminUserItem {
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

export function isAdminRouteRequested(pathname: string, search: string): boolean {
  const cleanPath = (pathname || '').replace(/\/+$/, '').toLowerCase();
  if (cleanPath === '/admin') return true;
  try {
    const params = new URLSearchParams(search || '');
    return params.get('admin') === '1' || params.get('panel') === 'admin';
  } catch {
    return false;
  }
}

export function formatAdminInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatAdminTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const date = new Date(ms);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(date.getDate()).padStart(2, '0');
  const mon = months[date.getMonth()];
  const year = date.getFullYear();
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${day} ${mon} ${year}, ${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
}

export function validateBalanceAdjustment(
  mode: 'credit' | 'debit',
  rawAmount: string | number,
  reason: string
): { valid: true; mode: 'credit' | 'debit'; amount: number; reason: string } | { valid: false; error: string } {
  const amount = Math.round(Number(rawAmount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
    return { valid: false, error: 'Enter an amount between ₹0.01 and ₹10,00,000.00.' };
  }
  const cleanReason = (reason || '').trim();
  if (cleanReason.length < 3) {
    return { valid: false, error: 'Enter an audit reason (at least 3 characters).' };
  }
  return { valid: true, mode, amount, reason: cleanReason.slice(0, 200) };
}

export function validateGameConfigDraft(
  draft: AdminConfigDraft
): { valid: true; config: AdminConfigDraft } | { valid: false; error: string } {
  const minBet = Math.round(Number(draft.minBet) * 100) / 100;
  const maxBet = Math.round(Number(draft.maxBet) * 100) / 100;
  const bettingDurationMs = Math.round(Number(draft.bettingDurationMs));
  const crashedCooldownMs = Math.round(Number(draft.crashedCooldownMs));

  if (!Number.isFinite(minBet) || minBet < 1 || minBet > 100000) {
    return { valid: false, error: 'Minimum bet must be between ₹1 and ₹1,00,000.' };
  }
  if (!Number.isFinite(maxBet) || maxBet < minBet || maxBet > 500000) {
    return { valid: false, error: 'Maximum bet must be at least the minimum bet and at most ₹5,00,000.' };
  }
  if (!Number.isFinite(bettingDurationMs) || bettingDurationMs < 2000 || bettingDurationMs > 30000) {
    return { valid: false, error: 'Betting window must be between 2,000 ms and 30,000 ms.' };
  }
  if (!Number.isFinite(crashedCooldownMs) || crashedCooldownMs < 1500 || crashedCooldownMs > 15000) {
    return { valid: false, error: 'Crash cooldown must be between 1,500 ms and 15,000 ms.' };
  }

  return {
    valid: true,
    config: {
      minBet,
      maxBet,
      bettingDurationMs,
      crashedCooldownMs,
      maintenanceMode: Boolean(draft.maintenanceMode),
    },
  };
}

export function filterDepositsByStatus(
  items: AdminDepositItem[],
  filter: AdminDepositFilter
): AdminDepositItem[] {
  if (filter === 'all') return items;
  return items.filter((d) => d.status === filter);
}

export function filterWithdrawalsByStatus(
  items: AdminWithdrawalItem[],
  filter: AdminWithdrawalFilter
): AdminWithdrawalItem[] {
  if (filter === 'all') return items;
  if (filter === 'pending') {
    return items.filter((w) => w.status === 'pending_review' || w.status === 'processing');
  }
  return items.filter((w) => w.status === filter);
}

export function filterUsersByQuery(users: AdminUserItem[], query: string): AdminUserItem[] {
  const q = (query || '').trim().toLowerCase();
  if (!q) return users;
  return users.filter(
    (u) =>
      u.displayName.toLowerCase().includes(q) ||
      u.accountKey.toLowerCase().includes(q) ||
      (u.referralCode || '').toLowerCase().includes(q)
  );
}
