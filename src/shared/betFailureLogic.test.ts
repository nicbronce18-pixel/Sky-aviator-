import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBetErrorNotice } from './betFailureLogic';
import type { WalletSummary } from './types';

const sampleWallet = (balance: number): WalletSummary => ({
  balance,
  lockedBalance: 0,
  totalDeposited: balance,
  totalWithdrawn: 0,
  hasPin: false,
  kycTier: 'standard',
});

test('INSUFFICIENT_FUNDS on guest/account mismatch requests re-identify without wiping displayed wallet', () => {
  const notice = formatBetErrorNotice({
    code: 'INSUFFICIENT_FUNDS',
    message: 'Insufficient available balance.',
    displayedBalance: 2345.67,
    serverBalance: 0,
    betAmount: 10,
    serverAccountKey: 'guest_abc123',
    activeAccountKey: 'uid_real_user',
    authoritative: false,
    serverWallet: sampleWallet(0),
  });

  assert.equal(notice.tone, 'pending');
  assert.equal(notice.shouldReidentify, true);
  assert.equal(notice.shouldReconcileWallet, false);
  assert.equal(notice.hasBalanceMismatch, false);
  assert.match(notice.message, /linking to your account balance/i);
});

test('INSUFFICIENT_FUNDS with matching account and authoritative server balance reconciles ghost balance', () => {
  const notice = formatBetErrorNotice({
    code: 'INSUFFICIENT_FUNDS',
    message: 'Insufficient available balance.',
    displayedBalance: 2345.67,
    serverBalance: 0,
    betAmount: 50,
    serverAccountKey: 'uid_real_user',
    activeAccountKey: 'uid_real_user',
    authoritative: true,
    serverWallet: sampleWallet(0),
  });

  assert.equal(notice.tone, 'failed');
  assert.equal(notice.hasBalanceMismatch, true);
  assert.equal(notice.shouldReconcileWallet, true);
  assert.equal(notice.shouldReidentify, false);
  assert.match(notice.message, /₹0\.00/);
  assert.match(notice.message, /₹2,345\.67/);
  assert.match(notice.message, /₹50\.00/);
});

test('INSUFFICIENT_FUNDS with non-authoritative mismatch triggers re-identify instead of wiping wallet', () => {
  const notice = formatBetErrorNotice({
    code: 'INSUFFICIENT_FUNDS',
    message: 'Insufficient available balance.',
    displayedBalance: 500,
    serverBalance: 0,
    betAmount: 10,
    serverAccountKey: 'uid_real_user',
    activeAccountKey: 'uid_real_user',
    authoritative: false,
    serverWallet: sampleWallet(0),
  });

  assert.equal(notice.hasBalanceMismatch, true);
  assert.equal(notice.shouldReidentify, true);
  assert.equal(notice.shouldReconcileWallet, false);
});

test('STALE_ROUND and BET_WINDOW_CLOSED trigger round resync', () => {
  const stale = formatBetErrorNotice({
    code: 'STALE_ROUND',
    message: 'Round expired.',
    displayedBalance: 100,
  });
  assert.equal(stale.shouldResyncRound, true);
  assert.equal(stale.tone, 'pending');

  const closed = formatBetErrorNotice({
    code: 'BET_WINDOW_CLOSED',
    message: 'Flight already departed.',
    displayedBalance: 100,
  });
  assert.equal(closed.shouldResyncRound, true);
});

test('INVALID_STAKE and DUPLICATE_PANEL_BET return crisp non-destructive notices', () => {
  const invalid = formatBetErrorNotice({
    code: 'INVALID_STAKE',
    message: 'Bet stake must be between ₹10.00 and ₹10,000.00.',
    displayedBalance: 1000,
  });
  assert.equal(invalid.tone, 'failed');
  assert.equal(invalid.shouldReconcileWallet, false);
  assert.equal(invalid.shouldResyncRound, false);

  const dup = formatBetErrorNotice({
    code: 'DUPLICATE_PANEL_BET',
    message: 'A bet is already active on this slot.',
    displayedBalance: 1000,
  });
  assert.equal(dup.tone, 'pending');
  assert.equal(dup.shouldReconcileWallet, false);
});
