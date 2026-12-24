import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PAYMENT_DRAFT_TTL_MS,
  buildCleanedReturnUrl,
  canTransitionPaymentState,
  computePollBackoffDelayMs,
  extractPaymentCallbackParams,
  generateIdempotencyKey,
  isFreshPaymentDraft,
  normalizeIdempotencyKey,
  normalizeServerPaymentStatus,
  shouldAutoPollPaymentState,
  transitionPaymentState,
} from './paymentFlowLogic';

test('payment state machine enforces valid transitions and blocks illegal jumps', () => {
  assert.equal(canTransitionPaymentState('idle', 'creating_order'), true);
  assert.equal(canTransitionPaymentState('creating_order', 'awaiting_payment'), true);
  assert.equal(canTransitionPaymentState('awaiting_payment', 'verifying'), true);
  assert.equal(canTransitionPaymentState('verifying', 'succeeded'), true);
  assert.equal(canTransitionPaymentState('verifying', 'pending'), true);
  assert.equal(canTransitionPaymentState('pending', 'verifying'), true);
  assert.equal(canTransitionPaymentState('pending', 'succeeded'), true);

  // Illegal jumps blocked
  assert.equal(canTransitionPaymentState('idle', 'succeeded'), false);
  assert.equal(canTransitionPaymentState('succeeded', 'failed'), false);
  assert.equal(transitionPaymentState('idle', 'succeeded'), 'idle');
  assert.equal(transitionPaymentState('succeeded', 'failed'), 'succeeded');

  assert.equal(shouldAutoPollPaymentState('awaiting_payment'), true);
  assert.equal(shouldAutoPollPaymentState('pending'), true);
  assert.equal(shouldAutoPollPaymentState('verifying'), true);
  assert.equal(shouldAutoPollPaymentState('succeeded'), false);
  assert.equal(shouldAutoPollPaymentState('idle'), false);
});

test('idempotency key generation and sanitization', () => {
  const k1 = generateIdempotencyKey('rzp');
  const k2 = generateIdempotencyKey('rzp');
  assert.notEqual(k1, k2);
  assert.ok(k1.startsWith('rzp_'));
  assert.ok(normalizeIdempotencyKey(k1));

  assert.equal(normalizeIdempotencyKey('short'), null);
  assert.equal(normalizeIdempotencyKey('bad key with <script>!!'), 'badkeywithscript');
  assert.equal(normalizeIdempotencyKey('   '), null);
});

test('redirect callback extraction sanitizes query/hash params and cleans URL', () => {
  const extracted = extractPaymentCallbackParams(
    '?ref=VIP123&razorpay_order_id=order_ABC123<>&razorpay_payment_id=pay_XYZ987&status=succeeded',
    '#section?payment_intent=pi_999'
  );
  assert.equal(extracted.hasCallback, true);
  assert.equal(extracted.orderId, 'order_ABC123');
  assert.equal(extracted.paymentId, 'pay_XYZ987');
  assert.equal(extracted.statusHint, 'succeeded');

  const cleaned = buildCleanedReturnUrl(
    'https://skyaviator.app/?ref=VIP123&razorpay_order_id=order_ABC123&razorpay_payment_id=pay_XYZ987&status=paid#home'
  );
  assert.equal(cleaned, '/?ref=VIP123#home');

  const cleanedHashOnly = buildCleanedReturnUrl(
    'https://skyaviator.app/#checkout?payment_intent=pi_123&redirect_status=succeeded&keep=1'
  );
  assert.equal(cleanedHashOnly, '/#checkout?keep=1');

  const noCallback = extractPaymentCallbackParams('?ref=OXS24A1', '');
  assert.equal(noCallback.hasCallback, false);
});

test('exponential backoff grows cleanly and respects cap', () => {
  const d0 = computePollBackoffDelayMs(0);
  const d1 = computePollBackoffDelayMs(1);
  const d2 = computePollBackoffDelayMs(2);
  const d10 = computePollBackoffDelayMs(10);
  assert.ok(d0 < d1);
  assert.ok(d1 < d2);
  assert.equal(d10, 15_000);
});

test('server status normalization and draft TTL validation', () => {
  assert.equal(normalizeServerPaymentStatus('captured'), 'succeeded');
  assert.equal(normalizeServerPaymentStatus('paid'), 'succeeded');
  assert.equal(normalizeServerPaymentStatus('authorized'), 'pending');
  assert.equal(normalizeServerPaymentStatus('created'), 'pending');
  assert.equal(normalizeServerPaymentStatus('expired'), 'cancelled');
  assert.equal(normalizeServerPaymentStatus('failed'), 'failed');
  assert.equal(normalizeServerPaymentStatus('unknown-garbage'), 'pending');

  const now = 1_800_000_000_000;
  assert.equal(
    isFreshPaymentDraft(
      {
        orderId: 'order_1234',
        idempotencyKey: 'rzp_123456789',
        amountPaise: 50000,
        currency: 'INR',
        state: 'pending',
        createdAt: now - 1000,
        updatedAt: now,
      },
      now
    ),
    true
  );
  assert.equal(
    isFreshPaymentDraft(
      {
        orderId: 'order_1234',
        idempotencyKey: 'rzp_123456789',
        amountPaise: 50000,
        currency: 'INR',
        state: 'pending',
        createdAt: now - PAYMENT_DRAFT_TTL_MS - 1000,
        updatedAt: now,
      },
      now
    ),
    false
  );
});
