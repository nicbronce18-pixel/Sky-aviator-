import assert from 'node:assert/strict';
import test from 'node:test';
import type { WalletSummary } from './types.ts';
import {
  mergeSessionWalletAdditive,
  mergeWalletWithDbBaseline,
  parseFirestoreUserWalletDoc,
  roundCurrency,
} from './walletSyncLogic.ts';

const zeroWallet = (): WalletSummary => ({
  balance: 0,
  lockedBalance: 0,
  totalDeposited: 0,
  totalWithdrawn: 0,
  hasPin: false,
  kycTier: 'standard',
});

test('roundCurrency sanitizes invalid and negative values to 2 decimals', () => {
  assert.equal(roundCurrency(10.129), 10.13);
  assert.equal(roundCurrency(-5), 0);
  assert.equal(roundCurrency(Number.NaN), 0);
  assert.equal(roundCurrency('5138.00'), 5138);
});

test('mergeWalletWithDbBaseline loads DB balance into fresh session without double-counting on repeat sync', () => {
  const dbWallet: WalletSummary = {
    balance: 5138,
    lockedBalance: 0,
    totalDeposited: 6000,
    totalWithdrawn: 862,
    hasPin: true,
    kycTier: 'verified',
  };

  // First sync into empty session
  const first = mergeWalletWithDbBaseline(zeroWallet(), dbWallet, null);
  assert.equal(first.changed, true);
  assert.equal(first.wallet.balance, 5138);
  assert.equal(first.wallet.totalDeposited, 6000);
  assert.equal(first.wallet.hasPin, true);
  assert.equal(first.wallet.kycTier, 'verified');

  // Reconnect / repeat sync with unchanged DB wallet must NOT add 5138 again
  const second = mergeWalletWithDbBaseline(first.wallet, dbWallet, first.nextBaseline);
  assert.equal(second.changed, false);
  assert.equal(second.wallet.balance, 5138);
});

test('mergeWalletWithDbBaseline adds new DB credits onto existing session balance instead of overwriting', () => {
  const sessionWithWinnings: WalletSummary = {
    balance: 5438, // started at 5138, won +300 in session
    lockedBalance: 0,
    totalDeposited: 6000,
    totalWithdrawn: 862,
    hasPin: false,
    kycTier: 'standard',
  };
  const previousBaseline = {
    balance: 5138,
    lockedBalance: 0,
    totalDeposited: 6000,
    totalWithdrawn: 862,
  };
  const updatedDb: WalletSummary = {
    balance: 6138, // admin added +1000 in DB
    lockedBalance: 0,
    totalDeposited: 7000,
    totalWithdrawn: 862,
    hasPin: false,
    kycTier: 'standard',
  };

  const merged = mergeWalletWithDbBaseline(sessionWithWinnings, updatedDb, previousBaseline);
  assert.equal(merged.changed, true);
  assert.equal(merged.wallet.balance, 6438);
  assert.equal(merged.wallet.totalDeposited, 7000);
});

test('mergeWalletWithDbBaseline preserves session funds when DB starts at 0 and adds DB balance when new session already has funds', () => {
  const existingSession: WalletSummary = {
    balance: 500,
    lockedBalance: 0,
    totalDeposited: 500,
    totalWithdrawn: 0,
    hasPin: false,
    kycTier: 'standard',
  };
  const dbWithZero = zeroWallet();
  const withZero = mergeWalletWithDbBaseline(existingSession, dbWithZero, null);
  assert.equal(withZero.wallet.balance, 500);

  const dbWithFunds: WalletSummary = {
    balance: 5138,
    lockedBalance: 0,
    totalDeposited: 5138,
    totalWithdrawn: 0,
    hasPin: false,
    kycTier: 'standard',
  };
  const additive = mergeWalletWithDbBaseline(existingSession, dbWithFunds, null);
  assert.equal(additive.wallet.balance, 5638);
  assert.equal(additive.wallet.totalDeposited, 5638);
});

test('mergeSessionWalletAdditive adds guest session balance once and prevents double merge', () => {
  const target: WalletSummary = {
    balance: 5138,
    lockedBalance: 100,
    totalDeposited: 5138,
    totalWithdrawn: 0,
    hasPin: true,
    kycTier: 'verified',
  };
  const guest: WalletSummary = {
    balance: 250,
    lockedBalance: 0,
    totalDeposited: 250,
    totalWithdrawn: 0,
    hasPin: false,
    kycTier: 'standard',
  };
  const mergedSessionIds = new Set<string>();

  const first = mergeSessionWalletAdditive({
    targetKey: 'uid_abc',
    targetWallet: target,
    sourceSessionId: 'guest_001',
    sourceWallet: guest,
    mergedSessionIds,
  });
  assert.equal(first.merged, true);
  assert.equal(first.addedBalance, 250);
  assert.equal(first.targetWallet.balance, 5388);
  assert.equal(first.targetWallet.totalDeposited, 5388);
  assert.equal(first.sourceWallet.balance, 0);

  // Calling again with same guestSessionId must be a no-op
  const repeat = mergeSessionWalletAdditive({
    targetKey: 'uid_abc',
    targetWallet: first.targetWallet,
    sourceSessionId: 'guest_001',
    sourceWallet: { ...guest, balance: 250 },
    mergedSessionIds,
  });
  assert.equal(repeat.merged, false);
  assert.equal(repeat.targetWallet.balance, 5388);
});

test('parseFirestoreUserWalletDoc reads integer and double Firestore REST fields', () => {
  const parsed = parseFirestoreUserWalletDoc({
    fields: {
      balance: { doubleValue: 5138.5 },
      lockedBalance: { integerValue: '100' },
      totalDeposited: { integerValue: '6000' },
      totalWithdrawn: { doubleValue: 761.5 },
      pinHash: { stringValue: 'abc123' },
      kycTier: { stringValue: 'verified' },
    },
  });
  assert.deepEqual(parsed, {
    balance: 5138.5,
    lockedBalance: 100,
    totalDeposited: 6000,
    totalWithdrawn: 761.5,
    hasPin: true,
    kycTier: 'verified',
  });
  assert.equal(parseFirestoreUserWalletDoc(null), null);
});
