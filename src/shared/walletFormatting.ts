import type { QrDepositRequestRecord, WithdrawalRecord } from './types';

export type UnifiedTxStatus = 'SUCCESS' | 'FAILED' | 'PENDING';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Standardized luxury fintech timestamp: "DD MMM YYYY, hh:mm A" (e.g., "23 Dec 2026, 02:22 PM")
 */
export function formatFintechTimestamp(ts: number): string {
  const d = new Date(ts);
  if (!Number.isFinite(ts) || Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mon = MONTHS[d.getMonth()];
  const yyyy = d.getFullYear();
  const rawHours = d.getHours();
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const hh12 = rawHours % 12 === 0 ? 12 : rawHours % 12;
  const hh = String(hh12).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd} ${mon} ${yyyy}, ${hh}:${min} ${period}`;
}

export function formatInrTabular(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function mapWithdrawalUnifiedStatus(status: WithdrawalRecord['status']): UnifiedTxStatus {
  if (status === 'completed') return 'SUCCESS';
  if (status === 'cancelled') return 'FAILED';
  return 'PENDING';
}

export function mapDepositUnifiedStatus(status: QrDepositRequestRecord['status']): UnifiedTxStatus {
  if (status === 'approved') return 'SUCCESS';
  if (status === 'rejected') return 'FAILED';
  return 'PENDING';
}

export type NotificationFilterTab = 'all' | 'withdrawals' | 'deposits' | 'alerts';

export function matchesNotificationFilter(
  category: 'withdrawal' | 'deposit' | 'issue' | 'system',
  tab: NotificationFilterTab
): boolean {
  if (tab === 'all') return true;
  if (tab === 'withdrawals') return category === 'withdrawal';
  if (tab === 'deposits') return category === 'deposit';
  return category === 'issue' || category === 'system';
}
