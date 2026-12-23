import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFintechTimestamp,
  formatInrTabular,
  mapDepositUnifiedStatus,
  mapWithdrawalUnifiedStatus,
  matchesNotificationFilter,
} from './walletFormatting';

test('formatFintechTimestamp returns standardized DD MMM YYYY, hh:mm A format', () => {
  const pm = new Date(2026, 11, 23, 14, 22, 0).getTime();
  assert.equal(formatFintechTimestamp(pm), '23 Dec 2026, 02:22 PM');

  const midnight = new Date(2026, 0, 5, 0, 7, 0).getTime();
  assert.equal(formatFintechTimestamp(midnight), '05 Jan 2026, 12:07 AM');

  const noon = new Date(2026, 5, 19, 12, 0, 0).getTime();
  assert.equal(formatFintechTimestamp(noon), '19 Jun 2026, 12:00 PM');

  assert.equal(formatFintechTimestamp(Number.NaN), '—');
});

test('formatInrTabular formats Indian rupee amounts with two decimals', () => {
  assert.equal(formatInrTabular(4750), '₹4,750.00');
  assert.equal(formatInrTabular(250.5), '₹250.50');
  assert.equal(formatInrTabular(0), '₹0.00');
});

test('mapWithdrawalUnifiedStatus maps backend states to SUCCESS, FAILED, PENDING', () => {
  assert.equal(mapWithdrawalUnifiedStatus('completed'), 'SUCCESS');
  assert.equal(mapWithdrawalUnifiedStatus('cancelled'), 'FAILED');
  assert.equal(mapWithdrawalUnifiedStatus('pending_review'), 'PENDING');
  assert.equal(mapWithdrawalUnifiedStatus('processing'), 'PENDING');
});

test('mapDepositUnifiedStatus maps backend states to SUCCESS, FAILED, PENDING', () => {
  assert.equal(mapDepositUnifiedStatus('approved'), 'SUCCESS');
  assert.equal(mapDepositUnifiedStatus('rejected'), 'FAILED');
  assert.equal(mapDepositUnifiedStatus('pending'), 'PENDING');
});

test('matchesNotificationFilter classifies All, Withdrawals, Deposits, and Alerts tabs', () => {
  assert.equal(matchesNotificationFilter('withdrawal', 'all'), true);
  assert.equal(matchesNotificationFilter('deposit', 'all'), true);
  assert.equal(matchesNotificationFilter('system', 'all'), true);
  assert.equal(matchesNotificationFilter('issue', 'all'), true);

  assert.equal(matchesNotificationFilter('withdrawal', 'withdrawals'), true);
  assert.equal(matchesNotificationFilter('deposit', 'withdrawals'), false);

  assert.equal(matchesNotificationFilter('deposit', 'deposits'), true);
  assert.equal(matchesNotificationFilter('withdrawal', 'deposits'), false);

  assert.equal(matchesNotificationFilter('system', 'alerts'), true);
  assert.equal(matchesNotificationFilter('issue', 'alerts'), true);
  assert.equal(matchesNotificationFilter('deposit', 'alerts'), false);
});
