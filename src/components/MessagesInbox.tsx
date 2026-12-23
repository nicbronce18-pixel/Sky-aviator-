import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  CheckCheck,
} from 'lucide-react';
import { useState } from 'react';
import type { InboxMessage, InboxMessageCategory } from '../shared/types';
import {
  formatFintechTimestamp,
  matchesNotificationFilter,
  type NotificationFilterTab,
  type UnifiedTxStatus,
} from '../shared/walletFormatting';
import { CopyRefPill, StatusPill } from './withdrawal/PaymentBadges';

interface MessagesInboxProps {
  messages: InboxMessage[];
  onSendMessage?: (payload: {
    category: InboxMessageCategory;
    body: string;
    referenceId?: string;
  }) => Promise<void>;
  onMarkAllRead: () => void;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
}

const FILTER_TABS: Array<{ key: NotificationFilterTab; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'withdrawals', label: 'Withdrawals' },
  { key: 'deposits', label: 'Deposits' },
  { key: 'alerts', label: 'Alerts' },
];

function mapTagToStatus(
  statusTag?: string | null,
  severity?: InboxMessage['severity']
): UnifiedTxStatus | null {
  const tag = (statusTag || '').toUpperCase();
  if (tag === 'CREDITED' || tag === 'VERIFIED' || tag === 'APPROVED' || tag === 'SUCCESS' || severity === 'success') {
    return 'SUCCESS';
  }
  if (tag === 'REJECTED' || tag === 'FAILED' || tag === 'CANCELLED' || severity === 'error') {
    return 'FAILED';
  }
  if (tag === 'PENDING' || severity === 'warning') {
    return 'PENDING';
  }
  return null;
}

function renderIcon(category: InboxMessageCategory, severity: InboxMessage['severity']) {
  if (category === 'withdrawal') {
    return (
      <div className="w-9 h-9 rounded-xl bg-amber-500/12 border border-amber-400/25 flex items-center justify-center shrink-0">
        <ArrowUpRight className="w-4 h-4 text-amber-300" />
      </div>
    );
  }
  if (category === 'deposit') {
    const isErr = severity === 'error';
    return (
      <div
        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
          isErr
            ? 'bg-rose-500/14 border-rose-400/30 text-rose-300'
            : 'bg-emerald-500/14 border-emerald-400/30 text-emerald-300'
        }`}
      >
        <ArrowDownLeft className="w-4 h-4" />
      </div>
    );
  }
  if (category === 'issue') {
    return (
      <div className="w-9 h-9 rounded-xl bg-rose-500/14 border border-rose-400/30 flex items-center justify-center shrink-0">
        <AlertTriangle className="w-4 h-4 text-rose-300" />
      </div>
    );
  }
  return (
    <div className="w-9 h-9 rounded-xl bg-white/[0.06] border border-white/15 flex items-center justify-center shrink-0">
      <Bell className="w-4 h-4 text-zinc-200" />
    </div>
  );
}

/**
 * Instant frosted-glass Notifications modal body with pill filter tabs
 * (All, Withdrawals, Deposits, Alerts). Replaces the legacy message composer form.
 */
export function MessagesInbox({
  messages,
  onMarkAllRead,
  onOpenDeposit,
  onOpenWithdraw,
}: MessagesInboxProps) {
  const [filter, setFilter] = useState<NotificationFilterTab>('all');

  const unreadCount = messages.filter((m) => !m.read).length;

  const counts: Record<NotificationFilterTab, number> = {
    all: messages.length,
    withdrawals: messages.filter((m) => matchesNotificationFilter(m.category, 'withdrawals')).length,
    deposits: messages.filter((m) => matchesNotificationFilter(m.category, 'deposits')).length,
    alerts: messages.filter((m) => matchesNotificationFilter(m.category, 'alerts')).length,
  };

  const filtered = messages.filter((m) => matchesNotificationFilter(m.category, filter));

  return (
    <div className="flex flex-col gap-3.5" data-testid="notifications-panel">
      {/* Pill Filter Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              data-testid={`notif-filter-${tab.key}`}
              onClick={() => setFilter(tab.key)}
              className={`av-btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 border transition-colors ${
                active
                  ? 'bg-white text-[#0B0C10] border-white shadow-sm'
                  : 'bg-white/[0.05] text-zinc-300 border-white/10 hover:bg-white/[0.09] hover:text-white'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[10px] font-mono-tabular tabular-nums px-1.5 py-0.2 rounded-full ${
                  active ? 'bg-black/15 text-[#0B0C10]' : 'bg-white/10 text-zinc-300'
                }`}
              >
                {counts[tab.key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Unread Header */}
      {unreadCount > 0 && (
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold text-zinc-400">
            {unreadCount} unread notification{unreadCount === 1 ? '' : 's'}
          </span>
          <button
            type="button"
            data-testid="notif-mark-all-read"
            onClick={onMarkAllRead}
            className="av-btn-press inline-flex items-center gap-1 text-[11px] font-bold text-amber-300 hover:text-amber-200 whitespace-nowrap"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>Mark all read</span>
          </button>
        </div>
      )}

      {/* Live Frosted Notification Feed */}
      <div
        className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-0.5"
        data-testid="notifications-list"
      >
        {filtered.length === 0 ? (
          <div className="av-frosted-row rounded-2xl px-4 py-10 text-center space-y-2">
            <Bell className="w-7 h-7 text-zinc-500 mx-auto" />
            <div className="text-sm font-bold text-white">All caught up</div>
            <p className="text-xs text-zinc-400">
              Instant updates for your withdrawals, deposits, and alerts will appear here.
            </p>
          </div>
        ) : (
          filtered.map((item) => {
            const unifiedStatus = mapTagToStatus(item.statusTag, item.severity);
            return (
              <div
                key={item.id}
                data-testid={`notif-item-${item.category}`}
                className={`av-frosted-row rounded-2xl p-3.5 space-y-2.5 ${
                  !item.read ? 'border-white/25' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-3 min-w-0">
                    {renderIcon(item.category, item.severity)}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-extrabold text-white truncate">
                          {item.title}
                        </span>
                        {!item.read && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </div>
                      <div className="text-[11px] font-mono-tabular tabular-nums text-zinc-400 mt-0.5">
                        {formatFintechTimestamp(item.createdAt)}
                      </div>
                    </div>
                  </div>
                  {unifiedStatus && <StatusPill status={unifiedStatus} />}
                </div>

                <p className="text-[11px] text-zinc-300 leading-relaxed break-words">
                  {item.body}
                </p>

                <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                  {item.referenceId ? (
                    <CopyRefPill referenceCode={item.referenceId} />
                  ) : (
                    <span />
                  )}

                  {item.category === 'deposit' && (
                    <button
                      type="button"
                      onClick={onOpenDeposit}
                      className="av-btn-press text-[11px] font-bold text-emerald-300 hover:text-emerald-200 underline underline-offset-2"
                    >
                      Open Deposits
                    </button>
                  )}
                  {item.category === 'withdrawal' && (
                    <button
                      type="button"
                      onClick={onOpenWithdraw}
                      className="av-btn-press text-[11px] font-bold text-amber-300 hover:text-amber-200 underline underline-offset-2"
                    >
                      Open Wallet
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
