import {
  Award,
  CircleUserRound,
  CreditCard,
  Gift,
  List,
  LogOut,
  Mail,
  Music,
  ShieldCheck,
  Ticket,
  UserPlus,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect } from 'react';

export type AccountSection =
  | 'profile'
  | 'balances'
  | 'transactions'
  | 'vip'
  | 'bonuses'
  | 'rewards'
  | 'messages'
  | 'referrals';

interface AccountMenuDrawerProps {
  open: boolean;
  unreadMessages: number;
  isSignedIn: boolean;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  onClose: () => void;
  onSelectSection: (section: AccountSection) => void;
  onWithdraw: () => void;
  onDeposit: () => void;
  onLogout: () => void;
  onToggleMusic: () => void;
  onToggleSfx: () => void;
  onOpenFair: () => void;
}

export function AccountMenuDrawer({
  open,
  unreadMessages,
  isSignedIn,
  musicEnabled,
  sfxEnabled,
  onClose,
  onSelectSection,
  onWithdraw,
  onDeposit,
  onLogout,
  onToggleMusic,
  onToggleSfx,
  onOpenFair,
}: AccountMenuDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const menuItems: Array<{
    key: string;
    label: string;
    icon: typeof CircleUserRound;
    badge?: number;
    onClick: () => void;
  }> = [
    {
      key: 'profile',
      label: 'Profile',
      icon: CircleUserRound,
      onClick: () => onSelectSection('profile'),
    },
    {
      key: 'balances',
      label: 'Account Balances',
      icon: Wallet,
      onClick: () => onSelectSection('balances'),
    },
    {
      key: 'transactions',
      label: 'Transactions',
      icon: List,
      onClick: () => onSelectSection('transactions'),
    },
    {
      key: 'vip',
      label: 'VIP level',
      icon: Award,
      onClick: () => onSelectSection('vip'),
    },
    {
      key: 'bonuses',
      label: 'Bonuses & Offers',
      icon: Gift,
      onClick: () => onSelectSection('bonuses'),
    },
    {
      key: 'rewards',
      label: 'Rewards',
      icon: Ticket,
      onClick: () => onSelectSection('rewards'),
    },
    {
      key: 'messages',
      label: 'Messages',
      icon: Mail,
      badge: unreadMessages > 0 ? unreadMessages : undefined,
      onClick: () => onSelectSection('messages'),
    },
    {
      key: 'referrals',
      label: 'Referrals',
      icon: UserPlus,
      onClick: () => onSelectSection('referrals'),
    },
    {
      key: 'withdraw',
      label: 'Withdraw',
      icon: CreditCard,
      onClick: onWithdraw,
    },
    {
      key: 'logout',
      label: isSignedIn ? 'Logout' : 'Logout',
      icon: LogOut,
      onClick: onLogout,
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Account menu">
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close account menu"
        onClick={onClose}
        className="absolute inset-0 bg-black/65 backdrop-blur-[1px] cursor-default"
      />

      {/* Slide-over drawer matching dark slate-navy reference */}
      <aside className="relative z-10 w-[285px] sm:w-[310px] max-w-[88vw] h-full bg-[#0F171F] border-l border-[#1E2B37] shadow-2xl flex flex-col px-4 pt-3 pb-5">
        {/* Compact utility header (keeps audio & fair controls handy without cluttering the menu) */}
        <div className="flex items-center justify-between pb-3 mb-1 border-b border-[#1A2631]">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleMusic}
              title={musicEnabled ? 'Mute background music' : 'Enable background music'}
              aria-label="Toggle background music"
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                musicEnabled
                  ? 'bg-[#172430] text-amber-400 hover:bg-[#1E2E3D]'
                  : 'bg-[#141E28] text-zinc-500 hover:bg-[#1B2733]'
              }`}
            >
              <Music className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onToggleSfx}
              title={sfxEnabled ? 'Mute cash & crash sounds' : 'Enable cash & crash sounds'}
              aria-label="Toggle sound effects"
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                sfxEnabled
                  ? 'bg-[#172430] text-emerald-400 hover:bg-[#1E2E3D]'
                  : 'bg-[#141E28] text-zinc-500 hover:bg-[#1B2733]'
              }`}
            >
              {sfxEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenFair();
              }}
              title="Provably Fair & How to Play"
              aria-label="Open Provably Fair"
              className="w-8 h-8 rounded-lg bg-[#172430] text-emerald-400 hover:bg-[#1E2E3D] flex items-center justify-center transition-colors"
            >
              <ShieldCheck className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="w-8 h-8 rounded-lg text-[#8FA1B3] hover:text-white hover:bg-[#182531] flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Exact 10-item vertical menu list */}
        <nav className="flex-1 overflow-y-auto py-1 space-y-0.5">
          {menuItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                data-testid={`menu-item-${item.key}`}
                onClick={() => {
                  onClose();
                  item.onClick();
                }}
                className="w-full flex items-center gap-4 px-2.5 py-2.5 rounded-lg text-left text-[15px] font-medium text-[#A9B9C9] hover:text-white hover:bg-[#16222E] transition-colors"
              >
                <Icon className="w-[18px] h-[18px] text-[#9EB0C2] shrink-0" />
                <span className="truncate">{item.label}</span>
                {item.badge !== undefined && (
                  <span
                    data-testid="menu-messages-badge"
                    className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-[#1EE082] text-[#051A10] text-[11px] font-extrabold leading-none"
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom pinned bright green Deposit button */}
        <div className="pt-3">
          <button
            type="button"
            data-testid="menu-deposit-btn"
            onClick={() => {
              onClose();
              onDeposit();
            }}
            className="w-full py-3 rounded-md bg-[#1EE082] hover:bg-[#17CC74] active:scale-[0.99] text-[#051810] text-[15px] font-bold tracking-wide transition-all shadow-lg shadow-[#1EE082]/15"
          >
            Deposit
          </button>
        </div>
      </aside>
    </div>
  );
}
