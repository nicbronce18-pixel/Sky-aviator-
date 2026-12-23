import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDynamicUpiLinks,
  generateDepositOrderRef,
  getUpiAppUri,
  OFFICIAL_RECEIVER_UPI_ID,
  UPI_APP_CATALOG,
} from './upiLinks.ts';

test('generateDepositOrderRef produces valid AV- codes', () => {
  const ref = generateDepositOrderRef();
  assert.match(ref, /^AV-[A-Z0-9]{8}$/);
});

test('buildDynamicUpiLinks builds exact UPI deep links for all apps with ranjan.kalapa@ptyes', () => {
  assert.throws(() => buildDynamicUpiLinks({ amount: 99.99 }));
  assert.throws(() => buildDynamicUpiLinks({ amount: 0 }));
  assert.throws(() => buildDynamicUpiLinks({ amount: 25001 }));

  const links = buildDynamicUpiLinks({ amount: 500, orderRef: 'AV-TEST1234' });
  assert.equal(links.orderRef, 'AV-TEST1234');
  assert.equal(links.amount, 500);
  assert.equal(links.upiId, 'ranjan.kalapa@ptyes');
  assert.equal(links.upiId, OFFICIAL_RECEIVER_UPI_ID);
  assert.ok(links.upiUri.startsWith('upi://pay?'));
  assert.ok(links.phonePeUri.startsWith('phonepe://pay?'));
  assert.ok(links.paytmUri.startsWith('paytmmp://pay?'));
  assert.ok(links.gpayUri.startsWith('tez://upi/pay?'));
  assert.ok(links.bhimUri.startsWith('upi://pay?'));
  assert.ok(links.credUri.startsWith('upi://pay?'));
  assert.ok(links.amazonPayUri.startsWith('upi://pay?'));

  assert.equal(UPI_APP_CATALOG.length, 6);
  for (const app of UPI_APP_CATALOG) {
    const uri = getUpiAppUri(links, app.id);
    const parsed = new URL(uri);
    assert.equal(parsed.searchParams.get('pa'), OFFICIAL_RECEIVER_UPI_ID, `${app.label} pa mismatch`);
    assert.equal(parsed.searchParams.get('am'), '500.00', `${app.label} am mismatch`);
    assert.equal(parsed.searchParams.get('cu'), 'INR', `${app.label} cu mismatch`);
    assert.equal(parsed.searchParams.get('tr'), 'AV-TEST1234', `${app.label} tr mismatch`);
  }
});
