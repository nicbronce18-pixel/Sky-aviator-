import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  Copy,
  LifeBuoy,
  Loader2,
  Send,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { InboxMessage, InboxMessageCategory } from '../shared/types';

interface MessagesInboxProps {
  messages: InboxMessage[];
  onSendMessage: (payload: {
    category: InboxMessageCategory;
    body: string;
    referenceId?: string;
  }) => Promise<void>;
  onMarkAllRead: () => void;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
}

type FilterKey = 'all' | 'withdrawal' | 'deposit' | 'issue';

const COMPOSER_CATEGORIES: Array<{ key: InboxMessageCategory; label: string }> = [
  { key: 'withdrawal', label: 'Withdrawal' },
  { key: 'deposit', label: 'Deposit' },
  { key: 'issue', label: 'Game / Issue' },
  { key: 'system', label: 'General' },
];

function formatMsgTime(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStatusBadgeClass(statusTag?: string | null, severity?: InboxMessage['severity']): string {
  const tag = (statusTag || '').toUpperCase();
  if (tag === 'REJECTED' || severity === 'error') {
    return 'bg-[#E51937]/20 text-[#FF5C74] border border-[#E51937]/40';
  }
  if (tag === 'CREDITED' || tag === 'VERIFIED' || tag === 'OPEN' || severity === 'success') {
    return 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/35';
  }
  if (tag === 'PENDING' || severity === 'warning') {
    return 'bg-amber-500/15 text-amber-300 border border-amber-400/35';
  }
  if (tag === 'SENT') {
    return 'bg-white/10 text-zinc-200 border border-white/15';
  }
  return 'bg-[#E51937] text-white border border-[#E51937]';
}

function renderCategoryIcon(category: InboxMessageCategory, severity: InboxMessage['severity']) {
  if (category === 'withdrawal') {
    return <ArrowUpRight className="w-3.5 h-3.5 text-amber-300 shrink-0" />;
  }
  if (category === 'deposit') {
    return (
      <ArrowDownLeft
        className={`w-3.5 h-3.5 shrink-0 ${
          severity === 'error' ? 'text-[#FF5C74]' : 'text-emerald-400'
        }`}
      />
    );
  }
  if (category === 'issue') {
    return <LifeBuoy className="w-3.5 h-3.5 text-[#FF4D67] shrink-0" />;
  }
  return <Bell className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
}

export function MessagesInbox({
  messages,
  onSendMessage,
  onMarkAllRead,
  onOpenDeposit,
  onOpenWithdraw,
}: MessagesInboxProps) {
  const [filter, setFilter] = useState<FilterKey>('all');
  const [category, setCategory] = useState<InboxMessageCategory>('withdrawal');
  const [referenceId, setReferenceId] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const unreadCount = messages.filter((m) => !m.read).length;

  const filteredMessages = messages.filter((m) => {
    if (filter === 'all') return true;
    if (filter === 'issue') return m.category === 'issue' || m.category === 'system';
    return m.category === filter;
  });

  const counts = {
    all: messages.length,
    withdrawal: messages.filter((m) => m.category === 'withdrawal').length,
    deposit: messages.filter((m) => m.category === 'deposit').length,
    issue: messages.filter((m) => m.category === 'issue' || m.category === 'system').length,
  };

  const handleCopyRef = async (ref: string, msgId: string) => {
    try {
      await navigator.clipboard.writeText(ref);
      setCopiedId(msgId);
      window.setTimeout(() => setCopiedId((prev) => (prev === msgId ? null : prev)), 1500);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmed = body.trim();
    if (trimmed.length < 3) {
      setError('Please write at least 3 characters describing your message or issue.');
      return;
    }

    setSending(true);
    try {
      await onSendMessage({
        category,
        body: trimmed,
        referenceId: referenceId.trim() || undefined,
      });
      setBody('');
      setReferenceId('');
      setSuccess('Message sent. Your ticket confirmation is now in your inbox.');
      window.setTimeout(() => setSuccess(null), 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send message. Please try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="messages-inbox">
      {/* Filter tabs & Mark all read */}
      <div className="space-y-1.5">
        {unreadCount > 0 && (
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold text-[#8FA1B3]">
              {unreadCount} unread message{unreadCount === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              data-testid="msg-mark-all-read"
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200 whitespace-nowrap shrink-0"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Mark all read</span>
            </button>
          </div>
        )}

        <div className="grid grid-cols-4 gap-1">
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'withdrawal', label: 'Withdraw' },
              { key: 'deposit', label: 'Deposit' },
              { key: 'issue', label: 'Issues' },
            ] as Array<{ key: FilterKey; label: string }>
          ).map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                data-testid={`msg-filter-${tab.key}`}
                onClick={() => setFilter(tab.key)}
                className={`px-1 py-1.5 rounded-lg text-[10px] sm:text-[11px] font-bold whitespace-nowrap text-center transition-colors ${
                  active
                    ? 'bg-[#E51937] text-white'
                    : 'bg-[#15202B] text-[#8FA1B3] hover:text-white border border-[#21303E]'
                }`}
              >
                {tab.label} ({counts[tab.key]})
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Messages Feed */}
      <div className="space-y-2 max-h-[260px] overflow-y-auto pr-0.5" data-testid="messages-list">
        {filteredMessages.length === 0 ? (
          <div className="bg-[#15202B]/70 border border-[#21303E] rounded-xl px-4 py-6 text-center text-xs text-[#8FA1B3]">
            No messages in this category yet.
          </div>
        ) : (
          filteredMessages.map((msg) => {
            const isOutgoing = msg.direction === 'outgoing';
            return (
              <div
                key={msg.id}
                data-testid={`msg-item-${msg.category}`}
                className={`rounded-xl p-3 border transition-colors ${
                  isOutgoing
                    ? 'bg-[#261217] border-[#E51937]/35 ml-5'
                    : msg.severity === 'error'
                      ? 'bg-[#1B1216] border-[#E51937]/45'
                      : !msg.read
                        ? 'bg-[#15202B] border-[#E51937]/45'
                        : 'bg-[#15202B] border-[#21303E]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {!isOutgoing && renderCategoryIcon(msg.category, msg.severity)}
                    <span className="text-xs font-bold text-white truncate">{msg.title}</span>
                  </div>
                  {msg.statusTag && (
                    <span
                      className={`text-[9px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded-md shrink-0 ${getStatusBadgeClass(
                        msg.statusTag,
                        msg.severity
                      )}`}
                    >
                      {msg.statusTag}
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-[#B3C2D1] mt-1.5 leading-relaxed whitespace-pre-wrap break-words">
                  {msg.body}
                </p>

                <div className="flex items-center justify-between gap-2 mt-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-mono-tabular text-[#6E8296]">
                      {formatMsgTime(msg.createdAt)}
                    </span>
                    {msg.referenceId && (
                      <button
                        type="button"
                        onClick={() => void handleCopyRef(msg.referenceId!, msg.id)}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0F171F] border border-[#243444] text-[10px] font-mono-tabular text-amber-300 hover:border-amber-400/50 transition-colors"
                        title="Copy reference ID"
                      >
                        <span className="truncate max-w-[120px]">{msg.referenceId}</span>
                        {copiedId === msg.id ? (
                          <Check className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                        ) : (
                          <Copy className="w-2.5 h-2.5 shrink-0" />
                        )}
                      </button>
                    )}
                  </div>

                  {!isOutgoing && msg.category === 'deposit' && (
                    <button
                      type="button"
                      onClick={onOpenDeposit}
                      className="text-[10px] font-bold text-[#FF5C74] hover:text-white underline underline-offset-2"
                    >
                      Open Deposit
                    </button>
                  )}
                  {!isOutgoing && msg.category === 'withdrawal' && (
                    <button
                      type="button"
                      onClick={onOpenWithdraw}
                      className="text-[10px] font-bold text-amber-300 hover:text-white underline underline-offset-2"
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

      {/* Inline Support / Issue Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        data-testid="messages-composer"
        className="bg-[#121C26] border border-[#21303E] rounded-xl p-3 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-200">
            Send Message / Report Issue
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1">
          {COMPOSER_CATEGORIES.map((item) => {
            const selected = category === item.key;
            return (
              <button
                key={item.key}
                type="button"
                data-testid={`msg-cat-${item.key}`}
                onClick={() => setCategory(item.key)}
                className={`py-1 px-1 rounded-lg text-[10px] font-bold text-center transition-colors border ${
                  selected
                    ? 'bg-[#E51937]/20 border-[#E51937]/60 text-white'
                    : 'bg-[#0F171F] border-[#21303E] text-[#8FA1B3] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <input
          type="text"
          value={referenceId}
          onChange={(e) => setReferenceId(e.target.value)}
          maxLength={48}
          placeholder="Optional UTR / Withdrawal Ref ID"
          data-testid="msg-reference-input"
          className="w-full px-3 py-1.5 rounded-lg bg-[#0F171F] border border-[#21303E] text-xs font-mono-tabular text-white placeholder-[#5C7084] focus:outline-none focus:border-[#E51937]"
        />

        <textarea
          rows={2}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={1000}
          placeholder="Describe your withdrawal, deposit, or any game issue..."
          data-testid="msg-body-input"
          className="w-full px-3 py-2 rounded-lg bg-[#0F171F] border border-[#21303E] text-xs text-white placeholder-[#5C7084] focus:outline-none focus:border-[#E51937] resize-none"
        />

        {error && (
          <div className="flex items-center gap-1.5 text-[11px] text-[#FF5C74] font-medium">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 font-medium">
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={sending}
          data-testid="msg-send-btn"
          className="w-full py-2 rounded-lg bg-gradient-to-r from-[#E51937] to-[#C2132D] hover:brightness-110 disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all"
        >
          {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          <span>{sending ? 'Sending...' : 'Send Message'}</span>
        </button>
      </form>
    </div>
  );
}
