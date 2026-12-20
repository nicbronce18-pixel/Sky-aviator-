import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDynamicUpiLinks,
  generateDepositOrderRef,
  OFFICIAL_RECEIVER_UPI_ID,
} from './upiLinks.ts';

test('generateDepositOrderRef produces valid AV- codes', () => {
  const ref = generateDepositOrderRef();
  assert.match(ref, /^AV-[A-Z0-9]{8}$/);
});

test('buildDynamicUpiLinks builds exact UPI, PhonePe, and Paytm deep links with ₹100 min', () => {
  assert.throws(() => buildDynamicUpiLinks({ amount: 99.99 }));
  assert.throws(() => buildDynamicUpiLinks({ amount: 0 }));
  assert.throws(() => buildDynamicUpiLinks({ amount: 25001 }));

  const links = buildDynamicUpiLinks({ amount: 500, orderRef: 'AV-TEST1234' });
  assert.equal(links.orderRef, 'AV-TEST1234');
  assert.equal(links.amount, 500);
  assert.equal(links.upiId, OFFICIAL_RECEIVER_UPI_ID);
  assert.ok(links.upiUri.startsWith('upi://pay?'));
  assert.ok(links.phonePeUri.startsWith('phonepe://pay?'));
  assert.ok(links.paytmUri.startsWith('paytmmp://pay?'));
  assert.ok(links.gpayUri.startsWith('tez://upi/pay?'));

  const parsed = new URL(links.upiUri);
  assert.equal(parsed.searchParams.get('pa'), OFFICIAL_RECEIVER_UPI_ID);
  assert.equal(parsed.searchParams.get('am'), '500.00');
  assert.equal(parsed.searchParams.get('cu'), 'INR');
  assert.equal(parsed.searchParams.get('tr'), 'AV-TEST1234');
});
