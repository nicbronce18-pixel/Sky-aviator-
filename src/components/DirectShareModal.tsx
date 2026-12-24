import {
  Check,
  Copy,
  Globe,
  Link2,
  Mail,
  MessageCircle,
  Send,
  Share2,
  Smartphone,
  UserPlus,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ReferralLinkConfig } from '../shared/referralLogic';
import {
  buildQuickSharePayload,
  copyToClipboardSafe,
  type ShareMode,
} from '../shared/shareLinkLogic';

interface DirectShareModalProps {
  open: boolean;
  initialMode?: ShareMode;
  accountKey: string;
  referralConfig?: Partial<ReferralLinkConfig> | null;
  referralClickCount?: number;
  referredCount?: number;
  onClose: () => void;
  onNotify?: (notice: { tone: 'success' | 'failed' | 'pending'; title: string; message: string }) => void;
}

export function DirectShareModal({
  open,
  initialMode = 'app',
  accountKey,
  referralConfig,
  referralClickCount = 0,
  referredCount = 0,
  onClose,
  onNotify,
}: DirectShareModalProps) {
  const [mode, setMode] = useState<ShareMode>(initialMode);
  const [copiedKey, setCopiedKey] = useState<'url' | 'message' | 'code' | null>(null);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setCopiedKey(null);
    }
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const runtimeOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://play.skyaviator.app';

  const payload = useMemo(
    () =>
      buildQuickSharePayload({
        mode,
        runtimeOrigin,
        accountKey,
        referralConfig,
      }),
    [mode, runtimeOrigin, accountKey, referralConfig]
  );

  if (!open) return null;

  const markCopied = (key: 'url' | 'message' | 'code') => {
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const handleCopy = async (value: string, key: 'url' | 'message' | 'code', label: string) => {
    const ok = await copyToClipboardSafe(value);
    if (ok) {
      markCopied(key);
      onNotify?.({
        tone: 'success',
        title: `${label} Copied`,
        message:
          key === 'url'
            ? 'Direct link is ready to paste and share.'
            : key === 'code'
              ? `Invite code ${value} copied to clipboard.`
              : 'Share message and link copied to clipboard.',
      });
    } else {
      onNotify?.({
        tone: 'failed',
        title: 'Copy Unavailable',
        message: 'Select the link manually to copy it on this device.',
      });
    }
  };

  const handleNativeShare = async () => {
    setSharing(true);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: payload.title,
            text: payload.text,
            url: payload.url,
          });
          onNotify?.({
            tone: 'success',
            title: 'Link Shared',
            message: mode === 'invite' ? 'Your invite link has been shared.' : 'App link has been shared.',
          });
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
        }
      }
      const ok = await copyToClipboardSafe(payload.url);
      if (ok) {
        markCopied('url');
        onNotify?.({
          tone: 'success',
          title: 'Link Copied',
          message: 'Direct link copied — paste it anywhere to share.',
        });
      } else {
        onNotify?.({
          tone: 'failed',
          title: 'Share Unavailable',
          message: 'Use any direct share button below or copy the link manually.',
        });
      }
    } finally {
      setSharing(false);
    }
  };

  const channels = [
    {
      key: 'whatsapp',
      label: 'WhatsApp',
      href: payload.channels.whatsapp,
      icon: MessageCircle,
      iconClass: 'text-emerald-400',
    },
    {
      key: 'telegram',
      label: 'Telegram',
      href: payload.channels.telegram,
      icon: Send,
      iconClass: 'text-sky-400',
    },
    {
      key: 'sms',
      label: 'SMS',
      href: payload.channels.sms,
      icon: Smartphone,
      iconClass: 'text-amber-300',
    },
    {
      key: 'twitter',
      label: 'X / Twitter',
      href: payload.channels.twitter,
      icon: Share2,
      iconClass: 'text-zinc-100',
    },
    {
      key: 'facebook',
      label: 'Facebook',
      href: payload.channels.facebook,
      icon: Globe,
      iconClass: 'text-blue-400',
    },
    {
      key: 'email',
      label: 'Email',
      href: payload.channels.email,
      icon: Mail,
      iconClass: 'text-rose-300',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Share direct link"
      data-testid="direct-share-modal"
    >
      <button
        type="button"
        aria-label="Close share dialog"
        onClick={onClose}
        className="absolute inset-0 bg-black/75 backdrop-blur-sm cursor-default"
      />

      <div className="relative z-10 w-full max-w-md rounded-2xl bg-[#0E1319]/95 backdrop-blur-2xl border border-white/10 shadow-[0_24px_80px_rgba(0,0,0,0.65)] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#E51937]/15 border border-[#E51937]/30 flex items-center justify-center text-[#FF4D67]">
              <Link2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white leading-tight">Share Direct Link</h2>
              <p className="text-[11px] text-zinc-400">Instant link sharing with tracking & deep link</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close share modal"
            data-testid="close-share-modal-btn"
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Pill Tabs */}
          <div
            role="tablist"
            aria-label="Share link mode"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/[0.04] border border-white/10"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'app'}
              data-testid="share-tab-app"
              onClick={() => setMode('app')}
              className={`h-9 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                mode === 'app'
                  ? 'bg-white/12 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>App Link</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'invite'}
              data-testid="share-tab-invite"
              onClick={() => setMode('invite')}
              className={`h-9 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                mode === 'invite'
                  ? 'bg-[#E51937]/25 text-white border border-[#E51937]/40 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Invite Link</span>
            </button>
          </div>

          {/* Invite stats strip in invite mode */}
          {mode === 'invite' && (
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-white/[0.03] border border-white/10">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Invite Code
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span
                    data-testid="share-invite-code"
                    className="font-mono text-sm font-bold text-white tracking-wider"
                  >
                    {payload.referralCode}
                  </span>
                  <button
                    type="button"
                    aria-label="Copy invite code"
                    onClick={() => void handleCopy(payload.referralCode, 'code', 'Invite Code')}
                    className="p-1 rounded-md bg-white/5 hover:bg-white/15 text-zinc-300 transition-colors"
                  >
                    {copiedKey === 'code' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-3 text-right shrink-0">
                <div>
                  <div className="text-[10px] text-zinc-400">Clicks</div>
                  <div className="font-mono-tabular text-xs font-bold text-white">{referralClickCount}</div>
                </div>
                <div>
                  <div className="text-[10px] text-zinc-400">Joined</div>
                  <div className="font-mono-tabular text-xs font-bold text-emerald-400">{referredCount}</div>
                </div>
              </div>
            </div>
          )}

          {/* Direct URL input + Copy */}
          <div className="space-y-1.5">
            <label htmlFor="direct-share-url-input" className="block text-[11px] font-semibold text-zinc-300">
              {mode === 'invite' ? 'Personal Referral URL' : 'Direct App URL'}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="direct-share-url-input"
                data-testid="direct-share-url-input"
                type="text"
                readOnly
                value={payload.url}
                onFocus={(e) => e.currentTarget.select()}
                className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-black/40 border border-white/12 text-xs font-mono text-zinc-100 focus:outline-none focus:border-[#E51937]/60"
              />
              <button
                type="button"
                data-testid="copy-direct-link-btn"
                onClick={() => void handleCopy(payload.url, 'url', 'Link')}
                className={`h-10 px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 transition-all active:scale-95 ${
                  copiedKey === 'url'
                    ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-300'
                    : 'bg-white/10 hover:bg-white/18 border border-white/15 text-white'
                }`}
              >
                {copiedKey === 'url' ? (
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
          </div>

          {/* Primary native share button */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="native-direct-share-btn"
              disabled={sharing}
              onClick={() => void handleNativeShare()}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#E51937] to-[#C0102A] hover:brightness-110 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-[#E51937]/25 transition-all"
            >
              <Share2 className="w-4 h-4" />
              <span>{sharing ? 'Opening Share Sheet…' : 'Share Link Now'}</span>
            </button>
            <button
              type="button"
              data-testid="copy-share-message-btn"
              onClick={() =>
                void handleCopy(`${payload.text} ${payload.url}`, 'message', 'Message')
              }
              title="Copy message with link"
              aria-label="Copy share message"
              className="h-11 px-3.5 rounded-xl bg-white/[0.06] hover:bg-white/12 border border-white/12 text-zinc-200 text-xs font-semibold flex items-center gap-1.5 shrink-0 transition-colors"
            >
              {copiedKey === 'message' ? (
                <Check className="w-4 h-4 text-emerald-400" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">Message</span>
            </button>
          </div>

          {/* Direct social/app channel grid */}
          <div className="space-y-2 pt-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              Direct Share Channels
            </div>
            <div className="grid grid-cols-3 gap-2">
              {channels.map((ch) => {
                const Icon = ch.icon;
                return (
                  <a
                    key={ch.key}
                    data-testid={`direct-share-${ch.key}`}
                    href={ch.href}
                    target={ch.key === 'sms' || ch.key === 'email' ? undefined : '_blank'}
                    rel={ch.key === 'sms' || ch.key === 'email' ? undefined : 'noopener noreferrer'}
                    className="flex flex-col items-center justify-center gap-1.5 py-3 rounded-xl bg-white/[0.04] hover:bg-white/10 border border-white/10 hover:border-white/25 text-zinc-100 text-[11px] font-semibold transition-all active:scale-95"
                  >
                    <Icon className={`w-4 h-4 ${ch.iconClass}`} />
                    <span>{ch.label}</span>
                  </a>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
