import type { WalletSummary } from './types';

export type WalletUpdateSource = 'identify' | 'mutation' | 'sync' | 'logout' | 'cache';

export const WALLET_CACHE_PREFIX = 'aerovault_wallet_v1:';

export function getWalletCacheKey(accountKey: string): string {
  const sanitized = (accountKey || 'guest').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128) || 'guest';
  return `${WALLET_CACHE_PREFIX}${sanitized}`;
}

export function isValidWalletSnapshot(value: unknown): value is WalletSummary {
  if (!value || typeof value !== 'object') return false;
  const w = value as Partial<WalletSummary>;
  if (typeof w.balance !== 'number' || !Number.isFinite(w.balance) || w.balance < 0) return false;
  if (typeof w.lockedBalance !== 'number' || !Number.isFinite(w.lockedBalance) || w.lockedBalance < 0) {
    return false;
  }
  if (typeof w.totalDeposited !== 'number' || !Number.isFinite(w.totalDeposited) || w.totalDeposited < 0) {
    return false;
  }
  if (typeof w.totalWithdrawn !== 'number' || !Number.isFinite(w.totalWithdrawn) || w.totalWithdrawn < 0) {
    return false;
  }
  return true;
}

export function resolveLockedWalletUpdate(params: {
  current: WalletSummary;
  incoming: unknown;
  source?: WalletUpdateSource;
  isSameAccount?: boolean;
}): { next: WalletSummary; applied: boolean; lockedRegression: boolean } {
  const { current, incoming, source = 'sync', isSameAccount = true } = params;

  if (!isSameAccount) {
    return { next: current, applied: false, lockedRegression: false };
  }

  if (!isValidWalletSnapshot(incoming)) {
    return { next: current, applied: false, lockedRegression: false };
  }

  // Explicit logout resets back to the detached guest wallet snapshot
  if (source === 'logout') {
    return { next: incoming, applied: true, lockedRegression: false };
  }

  // Authoritative server mutations (bets, cashouts, deposits, withdrawals, PIN) apply exact values
  if (source === 'mutation') {
    return {
      next: {
        ...current,
        ...incoming,
        balance: Math.round(incoming.balance * 100) / 100,
        lockedBalance: Math.round(incoming.lockedBalance * 100) / 100,
        totalDeposited: Math.round(incoming.totalDeposited * 100) / 100,
        totalWithdrawn: Math.round(incoming.totalWithdrawn * 100) / 100,
        hasPin: Boolean(incoming.hasPin || current.hasPin),
      },
      applied: true,
      lockedRegression: false,
    };
  }

  // Non-mutation syncs (init, identify, REST refresh, cache hydration) must never zero out
  // or regress a positive locked balance with a stale zero snapshot.
  const incomingIsZero = incoming.balance === 0;
  const currentIsPositive = current.balance > 0;
  if (incomingIsZero && currentIsPositive) {
    return {
      next: {
        ...current,
        hasPin: Boolean(current.hasPin || incoming.hasPin),
        kycTier: incoming.kycTier || current.kycTier,
        totalDeposited: Math.max(current.totalDeposited, incoming.totalDeposited),
        totalWithdrawn: Math.max(current.totalWithdrawn, incoming.totalWithdrawn),
        lockedBalance:
          incoming.lockedBalance > 0 ? incoming.lockedBalance : current.lockedBalance,
      },
      applied: false,
      lockedRegression: true,
    };
  }

  return {
    next: {
      ...current,
      ...incoming,
      balance: Math.round(incoming.balance * 100) / 100,
      lockedBalance: Math.round(incoming.lockedBalance * 100) / 100,
      totalDeposited: Math.round(Math.max(current.totalDeposited, incoming.totalDeposited) * 100) / 100,
      totalWithdrawn: Math.round(Math.max(current.totalWithdrawn, incoming.totalWithdrawn) * 100) / 100,
      hasPin: Boolean(incoming.hasPin || current.hasPin),
    },
    applied: true,
    lockedRegression: false,
  };
}

export function computeReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const raw = 600 * Math.pow(2, safeAttempt);
  return Math.min(4000, raw);
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readCachedWallet(accountKey: string, storage?: StorageLike | null): WalletSummary | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return null;
    const raw = store.getItem(getWalletCacheKey(accountKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidWalletSnapshot(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCachedWallet(
  accountKey: string,
  wallet: WalletSummary,
  storage?: StorageLike | null
): void {
  if (!isValidWalletSnapshot(wallet)) return;
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return;
    store.setItem(getWalletCacheKey(accountKey), JSON.stringify(wallet));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
