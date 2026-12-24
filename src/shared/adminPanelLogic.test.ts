import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterDepositsByStatus,
  filterUsersByQuery,
  filterWithdrawalsByStatus,
  formatAdminInr,
  formatAdminTimestamp,
  isAdminRouteRequested,
  validateBalanceAdjustment,
  validateGameConfigDraft,
} from './adminPanelLogic';

test('isAdminRouteRequested matches /admin and ?admin=1 only', () => {
  assert.equal(isAdminRouteRequested('/admin', ''), true);
  assert.equal(isAdminRouteRequested('/admin/', ''), true);
  assert.equal(isAdminRouteRequested('/', '?admin=1'), true);
  assert.equal(isAdminRouteRequested('/', '?panel=admin'), true);
  assert.equal(isAdminRouteRequested('/', ''), false);
  assert.equal(isAdminRouteRequested('/invite/AVI-1234', '?ref=1'), false);
});

test('validateBalanceAdjustment enforces bounds and audit reason', () => {
  const badAmt = validateBalanceAdjustment('credit', 0, 'Manual bonus');
  assert.equal(badAmt.valid, false);

  const badReason = validateBalanceAdjustment('debit', 100, 'ok');
  assert.equal(badReason.valid, false);

  const good = validateBalanceAdjustment('credit', '250.556', '  Verified UPI payout  ');
  assert.equal(good.valid, true);
  if (good.valid) {
    assert.equal(good.amount, 250.56);
    assert.equal(good.reason, 'Verified UPI payout');
    assert.equal(good.mode, 'credit');
  }
});

test('validateGameConfigDraft enforces server limits', () => {
  const bad = validateGameConfigDraft({
    minBet: 500,
    maxBet: 100,
    bettingDurationMs: 6000,
    crashedCooldownMs: 3000,
    maintenanceMode: false,
  });
  assert.equal(bad.valid, false);

  const badTiming = validateGameConfigDraft({
    minBet: 10,
    maxBet: 10000,
    bettingDurationMs: 1000,
    crashedCooldownMs: 3000,
    maintenanceMode: false,
  });
  assert.equal(badTiming.valid, false);

  const ok = validateGameConfigDraft({
    minBet: 10,
    maxBet: 25000,
    bettingDurationMs: 6000,
    crashedCooldownMs: 3500,
    maintenanceMode: true,
  });
  assert.equal(ok.valid, true);
});

test('deposit, withdrawal, and user filters behave deterministically', () => {
  const deps = [
    { id: '1', status: 'pending' },
    { id: '2', status: 'approved' },
    { id: '3', status: 'rejected' },
  ] as Parameters<typeof filterDepositsByStatus>[0];
  assert.equal(filterDepositsByStatus(deps, 'pending').length, 1);
  assert.equal(filterDepositsByStatus(deps, 'all').length, 3);

  const wds = [
    { id: '1', status: 'pending_review' },
    { id: '2', status: 'processing' },
    { id: '3', status: 'completed' },
    { id: '4', status: 'cancelled' },
  ] as Parameters<typeof filterWithdrawalsByStatus>[0];
  assert.equal(filterWithdrawalsByStatus(wds, 'pending').length, 2);
  assert.equal(filterWithdrawalsByStatus(wds, 'completed').length, 1);

  const users = [
    { accountKey: 'uid_alpha', displayName: 'Ranjan', referralCode: 'AVI-1111' },
    { accountKey: 'uid_beta', displayName: 'Priya', referralCode: 'AVI-2222' },
  ] as Parameters<typeof filterUsersByQuery>[0];
  assert.equal(filterUsersByQuery(users, 'avi-2222').length, 1);
  assert.equal(filterUsersByQuery(users, 'ranj').length, 1);
  assert.equal(filterUsersByQuery(users, '').length, 2);
});

test('formatAdminInr and formatAdminTimestamp format reliably', () => {
  assert.equal(formatAdminInr(4750), '₹4,750.00');
  assert.equal(formatAdminTimestamp(0), '—');
  assert.match(formatAdminTimestamp(new Date(2026, 11, 24, 14, 5).getTime()), /24 Dec 2026, 02:05 PM/);
});
