import type { User } from 'firebase/auth';
import {
  Award,
  Check,
  CircleUserRound,
  Copy,
  Gift,
  Link2,
  LogIn,
  LogOut,
  Mail,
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
import { useState } from 'react';
import { STACK_AVATARS } from '../lib/avatars';
import {
  buildDirectShareUrls,
  buildReferralLink,
  buildShareMessage,
  generateReferralCode,
} from '../shared/referralLogic';
import type { SettledBetRecord, WalletSummary } from '../shared/types';
import type { AccountSection } from './AccountMenuDrawer';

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
  onClose,
  onSignIn,
  onSignOut,
  onOpenDeposit,
  onOpenWithdraw,
}: AccountInfoModalProps) {
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);

  if (!section || section === 'transactions') return null;

  const displayName =
    firebaseUser?.displayName || firebaseUser?.email?.split('@')[0] || 'Pilot Guest';
  const avatarUrl = firebaseUser?.photoURL || STACK_AVATARS[0];
  const referralCode = generateReferralCode(accountKey);
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://aerovault.app';
  const referralLink = buildReferralLink(origin, referralCode);
  const shareUrls = buildDirectShareUrls(referralLink, referralCode);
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

  const copyTextToClipboard = async (value: string, field: 'code' | 'link') => {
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
    messages: { label: 'Messages', icon: Mail },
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

      <div className="relative z-10 w-full max-w-md bg-[#0F171F] border border-[#1E2B37] rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#1A2631]">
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
            <div className="space-y-2.5">
              <div className="bg-[#15202B] border border-[#E51937]/35 rounded-xl p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white">Welcome aboard Aviator</span>
                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-[#E51937] text-white">
                    New
                  </span>
                </div>
                <p className="text-xs text-[#9FB0C2] mt-1.5 leading-relaxed">
                  Your live INR flight deck, dual betting controls, custom sound effects, and provably fair verification are active. Sign in with Google anytime to sync your wallet and history across devices.
                </p>
              </div>
            </div>
          )}

          {section === 'referrals' && (
            <div className="space-y-3.5 max-h-[70vh] overflow-y-auto pr-0.5">
              <div className="flex items-center justify-between gap-2 bg-[#15202B] border border-[#21303E] rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-2 min-w-0">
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
                {referredBy ? (
                  <div className="text-right shrink-0">
                    <div className="text-[10px] uppercase tracking-wider text-[#8FA1B3]">
                      Joined via
                    </div>
                    <div className="font-mono-tabular text-xs font-bold text-amber-300">
                      {referredBy}
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] font-semibold text-amber-300/90 shrink-0">
                    Unique Code
                  </div>
                )}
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
