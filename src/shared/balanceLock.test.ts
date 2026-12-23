import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReconnectDelayMs,
  getWalletCacheKey,
  isValidWalletSnapshot,
  readCachedWallet,
  resolveLockedWalletUpdate,
  writeCachedWallet,
} from './balanceLock';
import type { WalletSummary } from './types';

const baseWallet = (overrides: Partial<WalletSummary> = {}): WalletSummary => ({
  balance: 1000,
  lockedBalance: 0,
  totalDeposited: 1000,
  totalWithdrawn: 0,
  hasPin: false,
  kycTier: 'standard',
  ...overrides,
});

test('isValidWalletSnapshot rejects NaN, negative, and malformed objects', () => {
  assert.equal(isValidWalletSnapshot(baseWallet()), true);
  assert.equal(isValidWalletSnapshot(null), false);
  assert.equal(isValidWalletSnapshot({ balance: Number.NaN }), false);
  assert.equal(isValidWalletSnapshot(baseWallet({ balance: -5 })), false);
  assert.equal(isValidWalletSnapshot(baseWallet({ lockedBalance: -1 })), false);
  assert.equal(isValidWalletSnapshot(baseWallet({ totalDeposited: Number.POSITIVE_INFINITY })), false);
});

test('resolveLockedWalletUpdate ignores cross-account and invalid frames', () => {
  const current = baseWallet({ balance: 5432.1 });
  const cross = resolveLockedWalletUpdate({
    current,
    incoming: baseWallet({ balance: 10 }),
    source: 'mutation',
    isSameAccount: false,
  });
  assert.equal(cross.applied, false);
  assert.equal(cross.next.balance, 5432.1);

  const bad = resolveLockedWalletUpdate({
    current,
    incoming: { balance: -100 },
    source: 'mutation',
    isSameAccount: true,
  });
  assert.equal(bad.applied, false);
  assert.equal(bad.next.balance, 5432.1);
});

test('resolveLockedWalletUpdate locks positive balance against stale zero on non-mutation sync', () => {
  const current = baseWallet({ balance: 5432.1, totalDeposited: 6000, hasPin: false });
  const stale = resolveLockedWalletUpdate({
    current,
    incoming: baseWallet({ balance: 0, totalDeposited: 0, hasPin: true, kycTier: 'verified' }),
    source: 'identify',
  });
  assert.equal(stale.applied, false);
  assert.equal(stale.lockedRegression, true);
  assert.equal(stale.next.balance, 5432.1);
  assert.equal(stale.next.totalDeposited, 6000);
  assert.equal(stale.next.hasPin, true);
  assert.equal(stale.next.kycTier, 'verified');
});

test('resolveLockedWalletUpdate accepts exact lower or zero balance for authoritative mutations', () => {
  const current = baseWallet({ balance: 500, totalDeposited: 500 });
  const allIn = resolveLockedWalletUpdate({
    current,
    incoming: baseWallet({ balance: 0, totalDeposited: 500 }),
    source: 'mutation',
  });
  assert.equal(allIn.applied, true);
  assert.equal(allIn.lockedRegression, false);
  assert.equal(allIn.next.balance, 0);
});

test('computeReconnectDelayMs uses bounded exponential backoff', () => {
  assert.equal(computeReconnectDelayMs(0), 600);
  assert.equal(computeReconnectDelayMs(1), 1200);
  assert.equal(computeReconnectDelayMs(2), 2400);
  assert.equal(computeReconnectDelayMs(3), 4000);
  assert.equal(computeReconnectDelayMs(10), 4000);
  assert.equal(computeReconnectDelayMs(-2), 600);
});

test('readCachedWallet and writeCachedWallet persist valid snapshots and ignore corrupted data', () => {
  const map = new Map<string, string>();
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  const key = 'user_123!';
  assert.equal(getWalletCacheKey(key), 'aerovault_wallet_v1:user_123');
  assert.equal(readCachedWallet(key, store), null);

  const sample = baseWallet({ balance: 5432.1, hasPin: true });
  writeCachedWallet(key, sample, store);
  assert.deepEqual(readCachedWallet(key, store), sample);

  store.setItem(getWalletCacheKey(key), '{not-json');
  assert.equal(readCachedWallet(key, store), null);
});
