import type { User } from 'firebase/auth';
import {
  Award,
  Bell,
  Check,
  CircleUserRound,
  Copy,
  Gift,
  Link2,
  LogIn,
  LogOut,
  MessageCircle,
  Send,
  Share2,
  ShieldCheck,
  Smartphone,
  Ticket,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { STACK_AVATARS } from '../lib/avatars';
import {
  buildDeepLinkUrls,
  buildDirectShareUrls,
  buildShareMessage,
  buildSkyAviatorReferralLink,
  DEFAULT_REFERRAL_LINK_CONFIG,
  generateReferralCode,
  isValidCustomDomainInput,
  normalizeReferralLinkConfig,
  resolveEffectiveReferralDomain,
  type ReferralLinkConfig,
} from '../shared/referralLogic';
import type {
  InboxMessage,
  InboxMessageCategory,
  SettledBetRecord,
  WalletSummary,
} from '../shared/types';
import type { AccountSection } from './AccountMenuDrawer';
import { MessagesInbox } from './MessagesInbox';

interface ReferralEntry {
  id: string;
  maskedHandle: string;
  joinedAt: number;
}

interface AccountInfoModalProps {
  section: AccountSection | null;
  firebaseUser: User | null;
  accountKey: string;
  wallet: WalletSummary;
  myBets: SettledBetRecord[];
  referredBy?: string | null;
  referredCount?: number;
  recentReferrals?: ReferralEntry[];
  referralConfig?: ReferralLinkConfig;
  referralClickCount?: number;
  onSaveReferralConfig?: (config: ReferralLinkConfig) => Promise<void>;
  messages: InboxMessage[];
  onSendMessage: (payload: {
    category: InboxMessageCategory;
    body: string;
    referenceId?: string;
  }) => Promise<void>;
  onMarkMessagesRead: () => void;
  onClose: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
}

const VIP_TIERS = [
  { name: 'Bronze', minDeposit: 0, perk: 'Standard INR cashier & live game access' },
  { name: 'Silver', minDeposit: 10000, perk: 'Priority withdrawal queue processing' },
  { name: 'Gold', minDeposit: 50000, perk: 'Higher single-bet & instant payout ceiling' },
  { name: 'Platinum', minDeposit: 200000, perk: 'Dedicated account desk & fee rebates' },
  { name: 'Diamond', minDeposit: 1000000, perk: 'Maximum high-roller limits & VIP concierge' },
];

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function AccountInfoModal({
  section,
  firebaseUser,
  accountKey,
  wallet,
  myBets,
  referredBy = null,
  referredCount = 0,
  recentReferrals = [],
  referralConfig,
  referralClickCount = 0,
  onSaveReferralConfig,
  messages,
  onSendMessage,
  onMarkMessagesRead,
  onClose,
  onSignIn,
  onSignOut,
  onOpenDeposit,
  onOpenWithdraw,
}: AccountInfoModalProps) {
  const [copiedField, setCopiedField] = useState<'code' | 'link' | 'deeplink' | null>(null);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const [draftConfig, setDraftConfig] = useState<ReferralLinkConfig>(
    () => normalizeReferralLinkConfig(referralConfig ?? DEFAULT_REFERRAL_LINK_CONFIG)
  );

  useEffect(() => {
    if (referralConfig) {
      setDraftConfig(normalizeReferralLinkConfig(referralConfig));
    }
  }, [referralConfig]);

  useEffect(() => {
    if (!section || section === 'transactions') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [section, onClose]);

  if (!section || section === 'transactions') return null;

  const displayName =
    firebaseUser?.displayName ||
    firebaseUser?.email?.split('@')[0] ||
    'Pilot Guest';
  const avatarUrl = firebaseUser?.photoURL || STACK_AVATARS[0];
  const referralCode = generateReferralCode(accountKey);
  const runtimeOrigin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const rawConfig = normalizeReferralLinkConfig(referralConfig ?? draftConfig);
  const activeConfig: ReferralLinkConfig = {
    ...rawConfig,
    customDomain: resolveEffectiveReferralDomain(rawConfig.customDomain, runtimeOrigin),
  };
  const referralLink = buildSkyAviatorReferralLink(referralCode, activeConfig);
  const deepLinks = buildDeepLinkUrls(referralCode, activeConfig);
  const shareUrls = buildDirectShareUrls(referralLink, referralCode, activeConfig);
  const shareMessage = buildShareMessage(referralCode, referralLink);

  const currentTierIdx = Math.max(
    0,
    VIP_TIERS.reduce(
      (acc, tier, idx) => (wallet.totalDeposited >= tier.minDeposit ? idx : acc),
      0
    )
  );
  const currentTier = VIP_TIERS[currentTierIdx];
  const nextTier = VIP_TIERS[currentTierIdx + 1] ?? null;
  const vipProgress = nextTier
    ? Math.min(
        100,
        Math.max(
          0,
          ((wallet.totalDeposited - currentTier.minDeposit) /
            (nextTier.minDeposit - currentTier.minDeposit)) *
            100
        )
      )
    : 100;

  const wonBets = myBets.filter((b) => b.status === 'won');
  const totalWonAmount = wonBets.reduce((acc, b) => acc + b.payout, 0);
  const bestMultiplier = wonBets.reduce((acc, b) => Math.max(acc, b.cashoutMultiplier), 0);

  const copyTextToClipboard = async (value: string, field: 'code' | 'link' | 'deeplink') => {
    let success = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        success = true;
      }
    } catch {
      success = false;
    }

    if (!success && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        success = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        success = false;
      }
    }

    if (success) {
      setCopiedField(field);
      setShareFeedback(null);
      setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1800);
    } else {
      setShareFeedback('Copy unavailable on this device. Select text manually.');
    }
  };

  const handleNativeShare = async () => {
    setShareFeedback(null);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Join AeroVault Aviator',
          text: shareMessage,
          url: referralLink,
        });
        setShareFeedback('Invite shared successfully.');
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
      }
    }
    await copyTextToClipboard(referralLink, 'link');
    setShareFeedback('Invite link copied for quick sharing.');
  };

  const titleMap: Record<Exclude<AccountSection, 'transactions'>, { label: string; icon: typeof CircleUserRound }> = {
    profile: { label: 'Profile', icon: CircleUserRound },
    balances: { label: 'Account Balances', icon: Wallet },
    vip: { label: 'VIP level', icon: Award },
    bonuses: { label: 'Bonuses & Offers', icon: Gift },
    rewards: { label: 'Rewards', icon: Ticket },
    messages: { label: 'Notifications', icon: Bell },
    referrals: { label: 'Referrals', icon: UserPlus },
  };

  const meta = titleMap[section];
  const HeaderIcon = meta.icon;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <button
        type="button"
        aria-label="Close modal"
        onClick={onClose}
        className="absolute inset-0 bg-black/70 backdrop-blur-[2px] cursor-default"
      />

      <div className="relative z-10 w-full max-w-md av-frosted-modal rounded-3xl overflow-hidden text-zinc-100">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <HeaderIcon className="w-5 h-5 text-[#E51937]" />
            <h2 className="text-base font-bold text-white">{meta.label}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="w-8 h-8 rounded-lg text-[#8FA1B3] hover:text-white hover:bg-[#182531] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {section === 'profile' && (
            <>
              <div className="flex items-center gap-3.5 bg-[#15202B] border border-[#21303E] rounded-xl p-4">
                <img
                  src={avatarUrl}
                  alt={displayName}
                  className="w-14 h-14 rounded-full object-cover object-center scale-105 border border-[#E51937]/45 bg-zinc-800 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-white truncate">{displayName}</div>
                  <div className="text-xs text-[#91A4B7] truncate">
                    {firebaseUser?.email || `Guest ID: ${accountKey.slice(0, 14)}`}
                  </div>
                  <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#FF4D67]">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span className="capitalize">{wallet.kycTier} tier</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  if (firebaseUser) onSignOut();
                  else onSignIn();
                }}
                className={`w-full py-2.5 rounded-lg text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                  firebaseUser
                    ? 'bg-[#1D2B38] hover:bg-[#253646] text-rose-300 border border-rose-500/25'
                    : 'bg-[#E51937] hover:bg-[#F52443] text-white'
                }`}
              >
                {firebaseUser ? <LogOut className="w-4 h-4" /> : <LogIn className="w-4 h-4" />}
                <span>{firebaseUser ? 'Sign Out Google Account' : 'Sign In with Google'}</span>
              </button>
            </>
          )}

          {section === 'balances' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                  <div className="text-[11px] text-[#8FA1B3] font-medium">Available Balance</div>
                  <div className="font-mono-tabular text-base font-extrabold text-[#FF4D67] mt-1">
                    {formatInr(wallet.balance)}
                  </div>
                </div>
                <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                  <div className="text-[11px] text-[#8FA1B3] font-medium">Locked in Rounds</div>
                  <div className="font-mono-tabular text-base font-extrabold text-amber-300 mt-1">
                    {formatInr(wallet.lockedBalance)}
                  </div>
                </div>
                <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                  <div className="text-[11px] text-[#8FA1B3] font-medium">Total Deposited</div>
                  <div className="font-mono-tabular text-sm font-bold text-white mt-1">
                    {formatInr(wallet.totalDeposited)}
                  </div>
                </div>
                <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                  <div className="text-[11px] text-[#8FA1B3] font-medium">Total Withdrawn</div>
                  <div className="font-mono-tabular text-sm font-bold text-white mt-1">
                    {formatInr(wallet.totalWithdrawn)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenWithdraw();
                  }}
                  className="py-2.5 rounded-lg bg-[#1A2733] hover:bg-[#233342] text-zinc-100 text-sm font-bold border border-[#283847]"
                >
                  Withdraw
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenDeposit();
                  }}
                  className="py-2.5 rounded-lg bg-[#E51937] hover:bg-[#F52443] text-white text-sm font-bold"
                >
                  Deposit
                </button>
              </div>
            </>
          )}

          {section === 'vip' && (
            <>
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-white">Current Tier: {currentTier.name}</span>
                  <span className="font-mono-tabular text-xs font-bold text-[#FF4D67]">
                    {Math.round(vipProgress)}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[#243342] overflow-hidden">
                  <div
                    className="h-full bg-[#E51937] rounded-full transition-all"
                    style={{ width: `${vipProgress}%` }}
                  />
                </div>
                <p className="text-xs text-[#91A4B7]">
                  {nextTier
                    ? `${formatInr(Math.max(0, nextTier.minDeposit - wallet.totalDeposited))} more deposited to unlock ${nextTier.name}`
                    : 'Highest VIP tier unlocked'}
                </p>
              </div>

              <div className="space-y-1.5">
                {VIP_TIERS.map((tier, idx) => (
                  <div
                    key={tier.name}
                    className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs ${
                      idx === currentTierIdx
                        ? 'bg-[#E51937]/12 border-[#E51937]/45 text-white'
                        : 'bg-[#141E28] border-[#1F2C38] text-[#91A4B7]'
                    }`}
                  >
                    <div>
                      <span className="font-bold">{tier.name}</span>
                      <span className="ml-2 text-[11px] opacity-80">{tier.perk}</span>
                    </div>
                    <span className="font-mono-tabular shrink-0 ml-2">
                      {formatInr(tier.minDeposit)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {section === 'bonuses' && (
            <div className="space-y-2.5">
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-4">
                <div className="text-sm font-bold text-white">Instant INR Cashier</div>
                <p className="text-xs text-[#91A4B7] mt-1">
                  Top up your flight wallet anytime with instant credit reflection and zero hidden platform fees.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenDeposit();
                  }}
                  className="mt-3 px-4 py-1.5 rounded-md bg-[#E51937] hover:bg-[#F52443] text-white text-xs font-bold"
                >
                  Open Deposit
                </button>
              </div>
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-4">
                <div className="text-sm font-bold text-white">Provably Fair Flights</div>
                <p className="text-xs text-[#91A4B7] mt-1">
                  Every round crash point is cryptographically committed before takeoff and verifiable anytime.
                </p>
              </div>
            </div>
          )}

          {section === 'rewards' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                <div className="text-[11px] text-[#8FA1B3]">Rounds Settled</div>
                <div className="font-mono-tabular text-lg font-extrabold text-white mt-1">
                  {myBets.length}
                </div>
              </div>
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                <div className="text-[11px] text-[#8FA1B3]">Winning Cashouts</div>
                <div className="font-mono-tabular text-lg font-extrabold text-[#FF4D67] mt-1">
                  {wonBets.length}
                </div>
              </div>
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                <div className="text-[11px] text-[#8FA1B3]">Best Multiplier</div>
                <div className="font-mono-tabular text-lg font-extrabold text-amber-300 mt-1">
                  {bestMultiplier > 0 ? `${bestMultiplier.toFixed(2)}x` : '—'}
                </div>
              </div>
              <div className="bg-[#15202B] border border-[#21303E] rounded-xl p-3.5">
                <div className="text-[11px] text-[#8FA1B3]">Total Payouts</div>
                <div className="font-mono-tabular text-base font-extrabold text-[#FF4D67] mt-1">
                  {formatInr(totalWonAmount)}
                </div>
              </div>
            </div>
          )}

          {section === 'messages' && (
            <MessagesInbox
              messages={messages}
              onSendMessage={onSendMessage}
              onMarkAllRead={onMarkMessagesRead}
              onOpenDeposit={() => {
                onClose();
                onOpenDeposit();
              }}
              onOpenWithdraw={() => {
                onClose();
                onOpenWithdraw();
              }}
            />
          )}

          {section === 'referrals' && (
            <div className="space-y-3.5 max-h-[70vh] overflow-y-auto pr-0.5">
              <div className="flex items-center justify-between gap-2 bg-[#15202B] border border-[#21303E] rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#E51937]/15 border border-[#E51937]/35 flex items-center justify-center shrink-0">
                    <Users className="w-4 h-4 text-[#FF4D67]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#8FA1B3] font-medium">Invited Friends</div>
                    <div
                      data-testid="referral-count-value"
                      className="font-mono-tabular text-base font-extrabold text-white leading-tight"
                    >
                      {referredCount}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[10px] uppercase tracking-wider text-[#8FA1B3]">
                    {referredBy ? 'Joined via' : 'Link Clicks'}
                  </div>
                  <div
                    data-testid="referral-clicks-value"
                    className="font-mono-tabular text-xs font-bold text-amber-300"
                  >
                    {referredBy ?? referralClickCount}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#8FA1B3] flex items-center gap-1.5">
                  <Ticket className="w-3.5 h-3.5 text-[#E51937]" />
                  <span>Your Referral Code</span>
                </label>
                <div className="flex items-center gap-2 bg-[#15202B] border border-[#21303E] rounded-xl px-3.5 py-2">
                  <span
                    data-testid="referral-code-value"
                    className="font-mono-tabular text-sm font-extrabold tracking-wide text-white flex-1 select-all"
                  >
                    {referralCode}
                  </span>
                  <button
                    type="button"
                    data-testid="copy-referral-code-btn"
                    onClick={() => void copyTextToClipboard(referralCode, 'code')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E51937] hover:bg-[#F52443] text-white text-xs font-bold transition-colors shrink-0"
                  >
                    {copiedField === 'code' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedField === 'code' ? 'Copied' : 'Copy Code'}</span>
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-[#8FA1B3] flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-[#E51937]" />
                  <span>Shareable Invite Link</span>
                </label>
                <div className="flex items-center gap-2 bg-[#15202B] border border-[#21303E] rounded-xl px-3.5 py-2">
                  <span
                    data-testid="referral-link-value"
                    className="font-mono-tabular text-[11px] text-zinc-200 flex-1 truncate select-all"
                    title={referralLink}
                  >
                    {referralLink}
                  </span>
                  <button
                    type="button"
                    data-testid="copy-referral-link-btn"
                    onClick={() => void copyTextToClipboard(referralLink, 'link')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1F2F3E] hover:bg-[#293D50] border border-[#2F4356] text-white text-xs font-bold transition-colors shrink-0"
                  >
                    {copiedField === 'link' ? (
                      <Check className="w-3.5 h-3.5 text-amber-300" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedField === 'link' ? 'Copied' : 'Copy Link'}</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl bg-[#111922] border border-[#21303E] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-200">
                    SkyAviator Link &amp; Deep Link
                  </span>
                  <button
                    type="button"
                    data-testid="toggle-referral-config-btn"
                    onClick={() => {
                      setConfigNotice(null);
                      setConfigOpen((prev) => !prev);
                    }}
                    className="text-[11px] font-bold text-[#E5A321] hover:text-amber-300 transition-colors cursor-pointer"
                  >
                    {configOpen ? 'Hide' : 'Configure'}
                  </button>
                </div>

                <div className="flex items-center gap-2 bg-[#15202B] border border-[#21303E] rounded-lg px-2.5 py-1.5">
                  <span
                    data-testid="referral-deeplink-value"
                    className="font-mono-tabular text-[10px] text-zinc-300 flex-1 truncate select-all"
                    title={deepLinks.customSchemeUrl}
                  >
                    {deepLinks.customSchemeUrl}
                  </span>
                  <button
                    type="button"
                    data-testid="copy-referral-deeplink-btn"
                    onClick={() => void copyTextToClipboard(deepLinks.customSchemeUrl, 'deeplink')}
                    className="text-[10px] font-bold text-emerald-300 hover:text-emerald-200 shrink-0 cursor-pointer"
                  >
                    {copiedField === 'deeplink' ? 'Copied' : 'Copy URI'}
                  </button>
                </div>

                {configOpen && (
                  <div className="space-y-2 pt-1">
                    <p className="text-[11px] leading-snug text-emerald-300/90 bg-emerald-500/10 border border-emerald-400/20 rounded-lg px-2.5 py-1.5">
                      No Apple ID, Android ID, or custom domain needed — links work right now on your live app URL and install as a mobile web app (PWA).
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8FA1B3]">
                          Custom Domain (Optional)
                        </span>
                        <input
                          type="text"
                          data-testid="ref-config-domain-input"
                          value={draftConfig.customDomain}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, customDomain: e.target.value }))
                          }
                          placeholder={runtimeOrigin || 'Auto live app URL'}
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0D141C] border border-[#263646] focus:border-[#E5A321] outline-none text-xs text-white font-mono-tabular"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8FA1B3]">
                          Custom Slug
                        </span>
                        <input
                          type="text"
                          data-testid="ref-config-slug-input"
                          value={draftConfig.slug}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, slug: e.target.value }))
                          }
                          placeholder="invite"
                          className="w-full h-9 px-2.5 rounded-lg bg-[#0D141C] border border-[#263646] focus:border-[#E5A321] outline-none text-xs text-white font-mono-tabular"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8FA1B3]">
                          UTM Source
                        </span>
                        <input
                          type="text"
                          data-testid="ref-config-utm-source-input"
                          value={draftConfig.utmSource}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, utmSource: e.target.value }))
                          }
                          placeholder="referral"
                          className="w-full h-8 px-2 rounded-lg bg-[#0D141C] border border-[#263646] focus:border-[#E5A321] outline-none text-[11px] text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8FA1B3]">
                          UTM Medium
                        </span>
                        <input
                          type="text"
                          data-testid="ref-config-utm-medium-input"
                          value={draftConfig.utmMedium}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, utmMedium: e.target.value }))
                          }
                          placeholder="share"
                          className="w-full h-8 px-2 rounded-lg bg-[#0D141C] border border-[#263646] focus:border-[#E5A321] outline-none text-[11px] text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8FA1B3]">
                          Campaign
                        </span>
                        <input
                          type="text"
                          data-testid="ref-config-utm-campaign-input"
                          value={draftConfig.utmCampaign}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({ ...prev, utmCampaign: e.target.value }))
                          }
                          placeholder="skyaviator_invite"
                          className="w-full h-8 px-2 rounded-lg bg-[#0D141C] border border-[#263646] focus:border-[#E5A321] outline-none text-[11px] text-white"
                        />
                      </label>
                    </div>

                    <label className="flex items-center justify-between gap-2 rounded-lg bg-[#0D141C] border border-[#21303E] px-2.5 py-2 cursor-pointer">
                      <span className="text-[11px] font-medium text-zinc-200">
                        Enforce mobile app deep linking
                      </span>
                      <input
                        type="checkbox"
                        data-testid="ref-config-deeplink-toggle"
                        checked={draftConfig.forceDeepLink}
                        onChange={(e) =>
                          setDraftConfig((prev) => ({ ...prev, forceDeepLink: e.target.checked }))
                        }
                        className="accent-[#28A909] w-4 h-4"
                      />
                    </label>

                    <button
                      type="button"
                      data-testid="save-referral-config-btn"
                      disabled={savingConfig || !onSaveReferralConfig}
                      onClick={async () => {
                        if (!onSaveReferralConfig) return;
                        const domainDraft = draftConfig.customDomain.trim();
                        if (domainDraft && !isValidCustomDomainInput(domainDraft)) {
                          setConfigNotice('Enter a valid https:// domain, or leave it blank to use your live app URL.');
                          return;
                        }
                        setSavingConfig(true);
                        setConfigNotice(null);
                        try {
                          const normalized = normalizeReferralLinkConfig({
                            ...draftConfig,
                            customDomain: resolveEffectiveReferralDomain(domainDraft, runtimeOrigin),
                          });
                          await onSaveReferralConfig(normalized);
                          setDraftConfig(normalized);
                          setConfigNotice('SkyAviator link settings saved.');
                        } catch (err) {
                          setConfigNotice(
                            err instanceof Error ? err.message : 'Unable to save link settings.'
                          );
                        } finally {
                          setSavingConfig(false);
                        }
                      }}
                      className="w-full h-9 rounded-lg bg-[#28A909] hover:bg-[#2EC20B] disabled:opacity-60 text-white text-xs font-extrabold transition-colors cursor-pointer"
                    >
                      {savingConfig ? 'Saving…' : 'Save SkyAviator Link Settings'}
                    </button>

                    {configNotice && (
                      <p className="text-[11px] text-amber-300 text-center font-medium">
                        {configNotice}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  data-testid="share-referral-native-btn"
                  onClick={() => void handleNativeShare()}
                  className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#E51937] to-[#C0102A] hover:from-[#F52443] hover:to-[#D41733] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors shadow-lg shadow-[#E51937]/20"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Direct Share Invite</span>
                </button>

                <div className="grid grid-cols-3 gap-2">
                  <a
                    data-testid="share-whatsapp-link"
                    href={shareUrls.whatsapp}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl bg-[#15202B] hover:bg-[#1C2A38] border border-[#21303E] hover:border-[#E51937]/45 text-zinc-100 text-[11px] font-semibold transition-colors"
                  >
                    <MessageCircle className="w-4 h-4 text-[#FF4D67]" />
                    <span>WhatsApp</span>
                  </a>
                  <a
                    data-testid="share-telegram-link"
                    href={shareUrls.telegram}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl bg-[#15202B] hover:bg-[#1C2A38] border border-[#21303E] hover:border-[#E51937]/45 text-zinc-100 text-[11px] font-semibold transition-colors"
                  >
                    <Send className="w-4 h-4 text-amber-300" />
                    <span>Telegram</span>
                  </a>
                  <a
                    data-testid="share-sms-link"
                    href={shareUrls.sms}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl bg-[#15202B] hover:bg-[#1C2A38] border border-[#21303E] hover:border-[#E51937]/45 text-zinc-100 text-[11px] font-semibold transition-colors"
                  >
                    <Smartphone className="w-4 h-4 text-zinc-200" />
                    <span>SMS</span>
                  </a>
                </div>

                {shareFeedback && (
                  <p className="text-[11px] text-amber-300 text-center font-medium">
                    {shareFeedback}
                  </p>
                )}
              </div>

              <div className="space-y-1.5 pt-1 border-t border-[#1A2631]">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8FA1B3]">
                  Recent Referrals
                </div>
                {recentReferrals.length === 0 ? (
                  <div className="bg-[#15202B]/70 border border-[#1E2B37] rounded-xl px-3.5 py-3 text-xs text-[#8FA1B3] text-center">
                    No invited friends yet. Share your link to get started.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-32 overflow-y-auto">
                    {recentReferrals.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-center justify-between bg-[#15202B] border border-[#21303E] rounded-lg px-3 py-2 text-xs"
                      >
                        <span className="font-semibold text-white">{entry.maskedHandle}</span>
                        <span className="text-[11px] text-[#8FA1B3] font-mono-tabular">
                          {new Date(entry.joinedAt).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
