import type { WalletSummary } from './types.ts';

export interface WalletTotalsSnapshot {
  balance: number;
  lockedBalance: number;
  totalDeposited: number;
  totalWithdrawn: number;
}

export function roundCurrency(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100) / 100;
}

function roundSignedDelta(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function snapshotTotals(wallet: WalletSummary): WalletTotalsSnapshot {
  return {
    balance: roundCurrency(wallet.balance),
    lockedBalance: roundCurrency(wallet.lockedBalance),
    totalDeposited: roundCurrency(wallet.totalDeposited),
    totalWithdrawn: roundCurrency(wallet.totalWithdrawn),
  };
}

/**
 * Merges a database wallet snapshot (Firestore users/{uid}) into an account's
 * current in-session wallet additively using the delta from the last synced DB
 * baseline. Never overwrites existing session funds with 0, and never double-
 * counts the same DB balance across reconnects or refreshes.
 */
export function mergeWalletWithDbBaseline(
  current: WalletSummary,
  dbWallet: WalletSummary,
  previousBaseline: WalletTotalsSnapshot | null
): {
  wallet: WalletSummary;
  nextBaseline: WalletTotalsSnapshot;
  changed: boolean;
} {
  const dbSnap = snapshotTotals(dbWallet);
  const base = previousBaseline ?? {
    balance: 0,
    lockedBalance: 0,
    totalDeposited: 0,
    totalWithdrawn: 0,
  };

  const dBalance = roundSignedDelta(dbSnap.balance - base.balance);
  const dLocked = roundSignedDelta(dbSnap.lockedBalance - base.lockedBalance);
  const dDeposited = roundSignedDelta(dbSnap.totalDeposited - base.totalDeposited);
  const dWithdrawn = roundSignedDelta(dbSnap.totalWithdrawn - base.totalWithdrawn);

  const nextBalance = roundCurrency(current.balance + dBalance);
  const nextLocked = roundCurrency(current.lockedBalance + dLocked);
  const nextDeposited = roundCurrency(current.totalDeposited + dDeposited);
  const nextWithdrawn = roundCurrency(current.totalWithdrawn + dWithdrawn);
  const nextHasPin = current.hasPin || dbWallet.hasPin;
  const nextKycTier =
    current.kycTier === 'verified' || dbWallet.kycTier === 'verified'
      ? 'verified'
      : 'standard';

  const changed =
    nextBalance !== current.balance ||
    nextLocked !== current.lockedBalance ||
    nextDeposited !== current.totalDeposited ||
    nextWithdrawn !== current.totalWithdrawn ||
    nextHasPin !== current.hasPin ||
    nextKycTier !== current.kycTier;

  return {
    wallet: {
      balance: nextBalance,
      lockedBalance: nextLocked,
      totalDeposited: nextDeposited,
      totalWithdrawn: nextWithdrawn,
      hasPin: nextHasPin,
      kycTier: nextKycTier,
    },
    nextBaseline: dbSnap,
    changed,
  };
}

/**
 * Adds a prior/new session wallet's balance and totals onto an existing user
 * account wallet instead of overwriting it. Guarded by mergedSessionIds so the
 * same session can never be added twice on reconnect or page reload.
 */
export function mergeSessionWalletAdditive(input: {
  targetKey: string;
  targetWallet: WalletSummary;
  sourceSessionId: string;
  sourceWallet: WalletSummary;
  mergedSessionIds: Set<string>;
}): {
  merged: boolean;
  addedBalance: number;
  targetWallet: WalletSummary;
  sourceWallet: WalletSummary;
} {
  const sourceId = input.sourceSessionId.trim();
  const src = snapshotTotals(input.sourceWallet);
  const hasFunds =
    src.balance > 0 ||
    src.lockedBalance > 0 ||
    src.totalDeposited > 0 ||
    src.totalWithdrawn > 0;

  if (
    !sourceId ||
    sourceId === input.targetKey ||
    input.mergedSessionIds.has(sourceId) ||
    !hasFunds
  ) {
    return {
      merged: false,
      addedBalance: 0,
      targetWallet: { ...input.targetWallet },
      sourceWallet: { ...input.sourceWallet },
    };
  }

  const nextTarget: WalletSummary = {
    balance: roundCurrency(input.targetWallet.balance + src.balance),
    lockedBalance: roundCurrency(input.targetWallet.lockedBalance + src.lockedBalance),
    totalDeposited: roundCurrency(input.targetWallet.totalDeposited + src.totalDeposited),
    totalWithdrawn: roundCurrency(input.targetWallet.totalWithdrawn + src.totalWithdrawn),
    hasPin: input.targetWallet.hasPin || input.sourceWallet.hasPin,
    kycTier:
      input.targetWallet.kycTier === 'verified' || input.sourceWallet.kycTier === 'verified'
        ? 'verified'
        : 'standard',
  };

  const clearedSource: WalletSummary = {
    ...input.sourceWallet,
    balance: 0,
    lockedBalance: 0,
    totalDeposited: 0,
    totalWithdrawn: 0,
  };

  input.mergedSessionIds.add(sourceId);

  return {
    merged: true,
    addedBalance: src.balance,
    targetWallet: nextTarget,
    sourceWallet: clearedSource,
  };
}

function readFirestoreNumber(field: unknown): number {
  if (!field || typeof field !== 'object') return 0;
  const f = field as Record<string, unknown>;
  if (typeof f.doubleValue === 'number') return roundCurrency(f.doubleValue);
  if (typeof f.integerValue === 'string' || typeof f.integerValue === 'number') {
    return roundCurrency(Number(f.integerValue));
  }
  return 0;
}

function readFirestoreString(field: unknown): string {
  if (!field || typeof field !== 'object') return '';
  const f = field as Record<string, unknown>;
  return typeof f.stringValue === 'string' ? f.stringValue : '';
}

export function parseFirestoreUserWalletDoc(docJson: unknown): WalletSummary | null {
  if (!docJson || typeof docJson !== 'object') return null;
  const fields = (docJson as { fields?: Record<string, unknown> }).fields;
  if (!fields || typeof fields !== 'object') return null;

  const pinHash = readFirestoreString(fields.pinHash);
  const kycRaw = readFirestoreString(fields.kycTier);

  return {
    balance: readFirestoreNumber(fields.balance),
    lockedBalance: readFirestoreNumber(fields.lockedBalance),
    totalDeposited: readFirestoreNumber(fields.totalDeposited),
    totalWithdrawn: readFirestoreNumber(fields.totalWithdrawn),
    hasPin: pinHash.length > 0,
    kycTier: kycRaw === 'verified' ? 'verified' : 'standard',
  };
}
