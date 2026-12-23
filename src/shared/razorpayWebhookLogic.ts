import crypto from 'node:crypto';

export type SupportedRazorpayWebhookEvent = 'payment.captured' | 'order.paid';

export interface ParsedRazorpayWebhookEvent {
  supported: boolean;
  eventType: string;
  eventId: string | null;
  orderId: string | null;
  paymentId: string | null;
  amountPaise: number | null;
  currency: string;
  status: string | null;
  accountKey: string | null;
}

export interface WebhookAuditRecord {
  id: string;
  eventId: string;
  eventType: string;
  orderId: string | null;
  paymentId: string | null;
  amountPaise: number | null;
  currency: string;
  outcome:
    | 'credited'
    | 'duplicate_event'
    | 'duplicate_payment'
    | 'ignored_event'
    | 'order_not_found'
    | 'amount_mismatch'
    | 'not_captured'
    | 'invalid_signature'
    | 'queued_retry'
    | 'dead_letter';
  source: 'webhook' | 'retry_worker' | 'checkout_verify';
  note: string;
  attempt: number;
  createdAt: number;
}

export const WEBHOOK_MAX_RETRY_ATTEMPTS = 5;

export function verifyRazorpayWebhookSignature(params: {
  rawBody: Buffer | string;
  signatureHeader: string | undefined | null;
  webhookSecret: string;
}): { valid: boolean; reason?: 'missing_secret' | 'missing_signature' | 'invalid_format' | 'signature_mismatch' } {
  const secret = (params.webhookSecret || '').trim();
  if (!secret) return { valid: false, reason: 'missing_secret' };

  const provided = typeof params.signatureHeader === 'string' ? params.signatureHeader.trim() : '';
  if (!provided) return { valid: false, reason: 'missing_signature' };

  if (!/^[a-fA-F0-9]{64}$/.test(provided)) {
    return { valid: false, reason: 'invalid_format' };
  }

  const bodyBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(String(params.rawBody || ''), 'utf8');

  const expectedHex = crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(provided, 'hex');

  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf)
    ? { valid: true }
    : { valid: false, reason: 'signature_mismatch' };
}

export function extractRazorpayWebhookEvent(
  payload: unknown,
  headerEventId?: string | null
): ParsedRazorpayWebhookEvent {
  if (!payload || typeof payload !== 'object') {
    return {
      supported: false,
      eventType: 'unknown',
      eventId: null,
      orderId: null,
      paymentId: null,
      amountPaise: null,
      currency: 'INR',
      status: null,
      accountKey: null,
    };
  }

  const body = payload as {
    event?: unknown;
    id?: unknown;
    created_at?: unknown;
    payload?: {
      payment?: { entity?: Record<string, unknown> };
      order?: { entity?: Record<string, unknown> };
    };
  };

  const eventType = typeof body.event === 'string' ? body.event.trim() : 'unknown';
  const supported = eventType === 'payment.captured' || eventType === 'order.paid';

  const paymentEntity = body.payload?.payment?.entity ?? null;
  const orderEntity = body.payload?.order?.entity ?? null;

  const paymentId =
    typeof paymentEntity?.id === 'string' && paymentEntity.id.trim()
      ? paymentEntity.id.trim()
      : null;
  const orderId =
    (typeof paymentEntity?.order_id === 'string' && paymentEntity.order_id.trim()
      ? paymentEntity.order_id.trim()
      : null) ||
    (typeof orderEntity?.id === 'string' && orderEntity.id.trim() ? orderEntity.id.trim() : null);

  const rawAmount =
    paymentEntity?.amount !== undefined ? Number(paymentEntity.amount) : Number(orderEntity?.amount);
  const amountPaise = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : null;

  const rawCurrency =
    (typeof paymentEntity?.currency === 'string' && paymentEntity.currency) ||
    (typeof orderEntity?.currency === 'string' && orderEntity.currency) ||
    'INR';
  const currency = rawCurrency.trim().toUpperCase() || 'INR';

  const status =
    (typeof paymentEntity?.status === 'string' && paymentEntity.status.trim().toLowerCase()) ||
    (typeof orderEntity?.status === 'string' && orderEntity.status.trim().toLowerCase()) ||
    null;

  const paymentNotes =
    paymentEntity?.notes && typeof paymentEntity.notes === 'object'
      ? (paymentEntity.notes as Record<string, unknown>)
      : null;
  const orderNotes =
    orderEntity?.notes && typeof orderEntity.notes === 'object'
      ? (orderEntity.notes as Record<string, unknown>)
      : null;
  const rawAccountKey = paymentNotes?.accountKey ?? orderNotes?.accountKey;
  const accountKey =
    typeof rawAccountKey === 'string' && rawAccountKey.trim() ? rawAccountKey.trim() : null;

  const cleanedHeaderId =
    typeof headerEventId === 'string' && headerEventId.trim() ? headerEventId.trim() : null;
  const bodyId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : null;
  const deterministicFallback =
    paymentId || orderId
      ? `evt_${eventType}_${orderId || 'noorder'}_${paymentId || 'nopay'}`
      : null;
  const eventId = cleanedHeaderId || bodyId || deterministicFallback;

  return {
    supported,
    eventType,
    eventId,
    orderId,
    paymentId,
    amountPaise,
    currency,
    status,
    accountKey,
  };
}

export function computeWebhookRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.min(attempt, WEBHOOK_MAX_RETRY_ATTEMPTS));
  // Exponential backoff: 1s, 2s, 4s, 8s, 16s (capped at 30s)
  return Math.min(30_000, 1000 * Math.pow(2, safeAttempt - 1));
}
