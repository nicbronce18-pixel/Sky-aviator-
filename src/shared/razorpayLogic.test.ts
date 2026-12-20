import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRazorpayReceipt,
  classifyRazorpayErrorStatus,
  computeRazorpaySignature,
  verifyRazorpaySignature,
  validateRazorpayOrderInput,
} from './razorpayLogic.ts';

test('validateRazorpayOrderInput enforces minimum 100 paise and integer amounts', () => {
  assert.equal(validateRazorpayOrderInput({ amount: 99, currency: 'INR' }).valid, false);
  assert.equal(validateRazorpayOrderInput({ amount: 0, currency: 'INR' }).valid, false);
  assert.equal(validateRazorpayOrderInput({ amount: -500, currency: 'INR' }).valid, false);
  assert.equal(validateRazorpayOrderInput({ amount: 100.5, currency: 'INR' }).valid, false);
  assert.equal(validateRazorpayOrderInput({ amount: 'abc', currency: 'INR' }).valid, false);
  assert.equal(validateRazorpayOrderInput({ amount: 3000000, currency: 'INR' }).valid, false);

  const okMin = validateRazorpayOrderInput({ amount: 100 });
  assert.equal(okMin.valid, true);
  assert.equal(okMin.amountPaise, 100);
  assert.equal(okMin.currency, 'INR');

  const okUsd = validateRazorpayOrderInput({ amount: '50000', currency: 'inr' });
  assert.equal(okUsd.valid, true);
  assert.equal(okUsd.amountPaise, 50000);
  assert.equal(okUsd.currency, 'INR');

  assert.equal(validateRazorpayOrderInput({ amount: 500, currency: 'RUPEE' }).valid, false);
});

test('buildRazorpayReceipt sanitizes valid receipt or generates unique receipt <= 40 chars', () => {
  assert.equal(buildRazorpayReceipt('order-ref_42'), 'order-ref_42');
  const generated = buildRazorpayReceipt('');
  assert.ok(generated.startsWith('av_rcpt_'));
  assert.ok(generated.length <= 40);
});

test('verifyRazorpaySignature validates genuine HMAC-SHA256 and rejects tampered/missing inputs', () => {
  const secret = 'synthetic_test_secret_only';
  const orderId = 'order_test_12345';
  const paymentId = 'pay_test_67890';
  const validSig = computeRazorpaySignature(orderId, paymentId, secret);

  assert.deepEqual(
    verifyRazorpaySignature({ orderId, paymentId, signature: validSig, keySecret: secret }),
    { valid: true }
  );

  // Uppercase hex still matches safely
  assert.deepEqual(
    verifyRazorpaySignature({
      orderId,
      paymentId,
      signature: validSig.toUpperCase(),
      keySecret: secret,
    }),
    { valid: true }
  );

  // Tampered signature
  const tampered = validSig.slice(0, -1) + (validSig.endsWith('0') ? '1' : '0');
  assert.deepEqual(
    verifyRazorpaySignature({ orderId, paymentId, signature: tampered, keySecret: secret }),
    { valid: false, reason: 'mismatch' }
  );

  // Wrong secret
  assert.deepEqual(
    verifyRazorpaySignature({ orderId, paymentId, signature: validSig, keySecret: 'other_secret' }),
    { valid: false, reason: 'mismatch' }
  );

  // Missing fields
  assert.deepEqual(
    verifyRazorpaySignature({ orderId: '', paymentId, signature: validSig, keySecret: secret }),
    { valid: false, reason: 'missing_fields' }
  );
  assert.deepEqual(
    verifyRazorpaySignature({ orderId, paymentId, signature: '', keySecret: secret }),
    { valid: false, reason: 'missing_fields' }
  );

  // Missing secret
  assert.deepEqual(
    verifyRazorpaySignature({ orderId, paymentId, signature: validSig, keySecret: '' }),
    { valid: false, reason: 'missing_secret' }
  );

  // Non-hex signature
  assert.deepEqual(
    verifyRazorpaySignature({ orderId, paymentId, signature: 'not-a-hex-signature', keySecret: secret }),
    { valid: false, reason: 'mismatch' }
  );
});

test('classifyRazorpayErrorStatus maps 401 auth errors and generic failures cleanly', () => {
  assert.equal(classifyRazorpayErrorStatus({ statusCode: 401 }).status, 401);
  assert.equal(
    classifyRazorpayErrorStatus({ error: { description: 'Authentication failed' } }).status,
    401
  );
  assert.equal(classifyRazorpayErrorStatus({ statusCode: 502, message: 'Bad Gateway' }).status, 500);
});
