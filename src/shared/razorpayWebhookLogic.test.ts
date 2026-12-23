import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  computeWebhookRetryDelayMs,
  extractRazorpayWebhookEvent,
  verifyRazorpayWebhookSignature,
} from './razorpayWebhookLogic';

const SECRET = 'whsec_unit_test_secret_123456';

function sign(rawBody: string, secret = SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

test('verifyRazorpayWebhookSignature accepts exact valid HMAC-SHA256 signature over raw body', () => {
  const rawBody = JSON.stringify({ event: 'payment.captured', id: 'evt_1' });
  const sig = sign(rawBody);
  const res = verifyRazorpayWebhookSignature({
    rawBody,
    signatureHeader: sig,
    webhookSecret: SECRET,
  });
  assert.equal(res.valid, true);
});

test('verifyRazorpayWebhookSignature rejects tampered body, wrong secret, and malformed signature', () => {
  const rawBody = JSON.stringify({ event: 'payment.captured', amount: 50000 });
  const tamperedBody = JSON.stringify({ event: 'payment.captured', amount: 9999999 });
  const validSig = sign(rawBody);

  assert.equal(
    verifyRazorpayWebhookSignature({
      rawBody: tamperedBody,
      signatureHeader: validSig,
      webhookSecret: SECRET,
    }).valid,
    false
  );
  assert.equal(
    verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: sign(rawBody, 'wrong_secret'),
      webhookSecret: SECRET,
    }).valid,
    false
  );
  assert.equal(
    verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: 'not-a-hex-signature',
      webhookSecret: SECRET,
    }).reason,
    'invalid_format'
  );
  assert.equal(
    verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: '',
      webhookSecret: SECRET,
    }).reason,
    'missing_signature'
  );
  assert.equal(
    verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: validSig,
      webhookSecret: '',
    }).reason,
    'missing_secret'
  );
});

test('extractRazorpayWebhookEvent parses payment.captured and order.paid events accurately', () => {
  const captured = extractRazorpayWebhookEvent(
    {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_ABC123',
            order_id: 'order_XYZ789',
            amount: 50000,
            currency: 'INR',
            status: 'captured',
            notes: { accountKey: 'uid_pilot1' },
          },
        },
      },
    },
    'evt_header_999'
  );
  assert.equal(captured.supported, true);
  assert.equal(captured.eventId, 'evt_header_999');
  assert.equal(captured.orderId, 'order_XYZ789');
  assert.equal(captured.paymentId, 'pay_ABC123');
  assert.equal(captured.amountPaise, 50000);
  assert.equal(captured.currency, 'INR');
  assert.equal(captured.status, 'captured');
  assert.equal(captured.accountKey, 'uid_pilot1');

  const ignored = extractRazorpayWebhookEvent({ event: 'payment.failed' });
  assert.equal(ignored.supported, false);
});

test('computeWebhookRetryDelayMs uses bounded exponential backoff', () => {
  assert.equal(computeWebhookRetryDelayMs(1), 1000);
  assert.equal(computeWebhookRetryDelayMs(2), 2000);
  assert.equal(computeWebhookRetryDelayMs(3), 4000);
  assert.equal(computeWebhookRetryDelayMs(4), 8000);
  assert.equal(computeWebhookRetryDelayMs(5), 16000);
  assert.equal(computeWebhookRetryDelayMs(20), 16000);
});
