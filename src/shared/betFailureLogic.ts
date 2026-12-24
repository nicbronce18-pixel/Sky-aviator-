import type { WalletSummary } from './types';

export interface BetErrorContext {
  code: string;
  message: string;
  displayedBalance: number;
  serverBalance?: number;
  betAmount?: number;
  serverAccountKey?: string;
  activeAccountKey?: string;
  authoritative?: boolean;
  serverWallet?: WalletSummary;
}

export interface BetErrorNotice {
  title: string;
  message: string;
  tone: 'failed' | 'pending';
  shouldResyncRound: boolean;
  shouldReidentify: boolean;
  shouldReconcileWallet: boolean;
  hasBalanceMismatch: boolean;
}

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatBetErrorNotice(ctx: BetErrorContext): BetErrorNotice {
  const code = (ctx.code || '').trim().toUpperCase();
  const fallbackMsg = ctx.message || 'Unable to place bet right now. Please try again.';

  if (code === 'INSUFFICIENT_FUNDS') {
    const isGuestMismatch =
      Boolean(ctx.serverAccountKey && ctx.activeAccountKey) &&
      ctx.serverAccountKey !== ctx.activeAccountKey;

    if (isGuestMismatch) {
      return {
        title: 'Syncing Account Wallet',
        message: 'Your session is still linking to your account balance. Please tap BET again in a moment.',
        tone: 'pending',
        shouldResyncRound: false,
        shouldReidentify: true,
        shouldReconcileWallet: false,
        hasBalanceMismatch: false,
      };
    }

    const hasServerBalance =
      typeof ctx.serverBalance === 'number' && Number.isFinite(ctx.serverBalance);
    const displayed = Number.isFinite(ctx.displayedBalance) ? ctx.displayedBalance : 0;
    const mismatch =
      hasServerBalance && Math.abs(displayed - (ctx.serverBalance as number)) >= 0.01;

    if (mismatch) {
      const betPart =
        typeof ctx.betAmount === 'number' && Number.isFinite(ctx.betAmount)
          ? ` for your ${formatInr(ctx.betAmount)} bet`
          : '';
      return {
        title: ctx.authoritative ? 'Balance Synced' : 'Balance Out of Sync',
        message: ctx.authoritative
          ? `Verified server balance is ${formatInr(ctx.serverBalance as number)}${betPart} (was showing ${formatInr(displayed)}). Deposit funds in the Cashier to bet.`
          : `Server has ${formatInr(ctx.serverBalance as number)}${betPart} while screen shows ${formatInr(displayed)}. Re-syncing wallet.`,
        tone: 'failed',
        shouldResyncRound: false,
        shouldReidentify: !ctx.authoritative,
        shouldReconcileWallet: Boolean(ctx.authoritative && ctx.serverWallet),
        hasBalanceMismatch: true,
      };
    }

    return {
      title: 'Insufficient Balance',
      message: hasServerBalance
        ? `Available balance is ${formatInr(ctx.serverBalance as number)}. Deposit funds in the Cashier to place this bet.`
        : fallbackMsg,
      tone: 'failed',
      shouldResyncRound: false,
      shouldReidentify: false,
      shouldReconcileWallet: Boolean(ctx.authoritative && ctx.serverWallet),
      hasBalanceMismatch: false,
    };
  }

  if (code === 'STALE_ROUND' || code === 'BET_WINDOW_CLOSED') {
    return {
      title: 'Boarding Window Closed',
      message: fallbackMsg,
      tone: 'pending',
      shouldResyncRound: true,
      shouldReidentify: false,
      shouldReconcileWallet: false,
      hasBalanceMismatch: false,
    };
  }

  if (code === 'MAINTENANCE_MODE') {
    return {
      title: 'Betting Paused',
      message: fallbackMsg,
      tone: 'pending',
      shouldResyncRound: false,
      shouldReidentify: false,
      shouldReconcileWallet: false,
      hasBalanceMismatch: false,
    };
  }

  if (code === 'INVALID_STAKE') {
    return {
      title: 'Invalid Bet Amount',
      message: fallbackMsg,
      tone: 'failed',
      shouldResyncRound: false,
      shouldReidentify: false,
      shouldReconcileWallet: false,
      hasBalanceMismatch: false,
    };
  }

  if (code === 'DUPLICATE_PANEL_BET') {
    return {
      title: 'Bet Already Active',
      message: fallbackMsg,
      tone: 'pending',
      shouldResyncRound: false,
      shouldReidentify: false,
      shouldReconcileWallet: false,
      hasBalanceMismatch: false,
    };
  }

  return {
    title: 'Bet Not Placed',
    message: fallbackMsg,
    tone: 'failed',
    shouldResyncRound: code === 'NOT_FLYING' || code === 'FLEW_AWAY',
    shouldReidentify: false,
    shouldReconcileWallet: false,
    hasBalanceMismatch: false,
  };
}
