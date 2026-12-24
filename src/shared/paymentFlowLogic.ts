/**
 * Pure Payment State Machine, Idempotency, Redirect Callback Sanitizer,
 * and Exponential-Backoff Polling helpers.
 *
 * SECURITY RULE:
 * Redirect query/hash parameters and client-side storage drafts are
 * strictly UNTRUSTED hints. Never mark an order paid from client data alone;
 * always verify authoritatively against the backend server.
 */

export type PaymentFlowState =
  | 'idle'
  | 'creating_order'
  | 'awaiting_payment'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'pending';

export const TERMINAL_PAYMENT_STATES = new Set<PaymentFlowState>([
  'succeeded',
  'failed',
  'cancelled',
]);

export const PAYMENT_DRAFT_STORAGE_KEY = 'aerovault_payment_draft_v1';
export const PAYMENT_BROADCAST_CHANNEL = 'aerovault_payment_sync_v1';
export const PAYMENT_SYNC_STORAGE_KEY = 'aerovault_payment_sync_event_v1';

export const MAX_PAYMENT_POLL_ATTEMPTS = 12;
export const PAYMENT_POLL_BASE_DELAY_MS = 1500;
export const PAYMENT_POLL_MAX_DELAY_MS = 15_000;
export const PAYMENT_DRAFT_TTL_MS = 20 * 60 * 1000; // 20 minutes

export const PAYMENT_CALLBACK_PARAM_KEYS = [
  'razorpay_order_id',
  'razorpay_payment_id',
  'razorpay_signature',
  'order_id',
  'payment_id',
  'payment_intent',
  'payment_intent_client_secret',
  'redirect_status',
  'txnid',
  'status',
  'payment_status',
] as const;

const ALLOWED_TRANSITIONS: Record<PaymentFlowState, ReadonlySet<PaymentFlowState>> = {
  idle: new Set(['creating_order', 'awaiting_payment', 'verifying', 'pending', 'cancelled']),
  creating_order: new Set(['awaiting_payment', 'failed', 'cancelled', 'idle']),
  awaiting_payment: new Set(['verifying', 'pending', 'succeeded', 'failed', 'cancelled', 'idle']),
  verifying: new Set(['succeeded', 'failed', 'cancelled', 'pending']),
  pending: new Set(['verifying', 'succeeded', 'failed', 'cancelled', 'awaiting_payment', 'idle']),
  succeeded: new Set(['idle', 'creating_order']),
  failed: new Set(['idle', 'creating_order', 'verifying']),
  cancelled: new Set(['idle', 'creating_order', 'verifying']),
};

export function canTransitionPaymentState(
  from: PaymentFlowState,
  to: PaymentFlowState
): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function transitionPaymentState(
  from: PaymentFlowState,
  to: PaymentFlowState
): PaymentFlowState {
  return canTransitionPaymentState(from, to) ? to : from;
}

export function shouldAutoPollPaymentState(state: PaymentFlowState): boolean {
  return state === 'awaiting_payment' || state === 'pending' || state === 'verifying';
}

/** Generates a collision-resistant idempotency key per payment attempt. */
export function generateIdempotencyKey(prefix = 'pay'): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'pay';
  let rand = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      rand = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(10);
      crypto.getRandomValues(bytes);
      rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback below
  }
  if (!rand) {
    rand = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
  return `${safePrefix}_${rand}`;
}

/** Sanitizes and validates client-supplied idempotency keys (8–96 safe chars). */
export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9:_-]/g, '');
  if (cleaned.length < 8 || cleaned.length > 96) return null;
  return cleaned;
}

export interface SanitizedPaymentCallback {
  hasCallback: boolean;
  orderId: string | null;
  paymentId: string | null;
  signature: string | null;
  /** Strictly informational hint from provider redirect; NEVER trusted for fulfillment. */
  statusHint: string | null;
}

function sanitizeCallbackToken(raw: string | null, maxLen = 128): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_\-:.]/g, '').slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Extracts and sanitizes redirect callback parameters from both query string
 * and URL hash fragment (e.g. after 3DS, UPI, or external checkout redirects).
 */
export function extractPaymentCallbackParams(
  search: string,
  hash = ''
): SanitizedPaymentCallback {
  const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const hashQueryIndex = hash.indexOf('?');
  const hashParams = new URLSearchParams(
    hashQueryIndex >= 0
      ? hash.slice(hashQueryIndex + 1)
      : hash.startsWith('#') && hash.includes('=')
        ? hash.slice(1)
        : ''
  );

  const read = (key: string): string | null =>
    searchParams.get(key) ?? hashParams.get(key) ?? null;

  const orderId = sanitizeCallbackToken(
    read('razorpay_order_id') || read('order_id') || read('txnid'),
    96
  );
  const paymentId = sanitizeCallbackToken(
    read('razorpay_payment_id') || read('payment_id') || read('payment_intent'),
    96
  );
  const signature = sanitizeCallbackToken(read('razorpay_signature'), 160);
  const statusHint = sanitizeCallbackToken(
    read('redirect_status') || read('payment_status') || read('status'),
    32
  );

  const hasCallback = Boolean(
    orderId || paymentId || signature || read('payment_intent_client_secret') || statusHint
  );

  return {
    hasCallback,
    orderId,
    paymentId,
    signature,
    statusHint: statusHint ? statusHint.toLowerCase() : null,
  };
}

/**
 * Returns a cleaned relative URL (pathname + non-payment query params + clean hash)
 * suitable for `window.history.replaceState()` so sensitive/stale callback params
 * are removed without triggering a page reload.
 */
export function buildCleanedReturnUrl(href: string): string {
  try {
    const parsed = new URL(href);
    for (const key of PAYMENT_CALLBACK_PARAM_KEYS) {
      parsed.searchParams.delete(key);
    }

    let nextHash = parsed.hash;
    if (nextHash) {
      const qIdx = nextHash.indexOf('?');
      if (qIdx >= 0) {
        const hashPath = nextHash.slice(0, qIdx);
        const hashParams = new URLSearchParams(nextHash.slice(qIdx + 1));
        for (const key of PAYMENT_CALLBACK_PARAM_KEYS) {
          hashParams.delete(key);
        }
        const remaining = hashParams.toString();
        nextHash = remaining ? `${hashPath}?${remaining}` : hashPath;
      } else if (
        PAYMENT_CALLBACK_PARAM_KEYS.some((key) =>
          nextHash.slice(1).split('&').some((pair) => pair.startsWith(`${key}=`))
        )
      ) {
        nextHash = '';
      }
    }

    const qs = parsed.searchParams.toString();
    return `${parsed.pathname}${qs ? `?${qs}` : ''}${nextHash}`;
  } catch {
    return '/';
  }
}

/** Exponential backoff delay for backend payment status polling (1.5s -> 15s cap). */
export function computePollBackoffDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(
    PAYMENT_POLL_MAX_DELAY_MS,
    Math.round(PAYMENT_POLL_BASE_DELAY_MS * Math.pow(1.8, safeAttempt))
  );
}

/** Maps authoritative server-returned payment statuses to UI state machine values. */
export function normalizeServerPaymentStatus(raw: unknown): PaymentFlowState {
  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (normalized) {
    case 'succeeded':
    case 'paid':
    case 'captured':
      return 'succeeded';
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'canceled':
    case 'expired':
      return 'cancelled';
    case 'pending':
    case 'created':
    case 'authorized':
    case 'processing':
      return 'pending';
    default:
      return 'pending';
  }
}

export interface PaymentDraftRecord {
  orderId: string;
  idempotencyKey: string;
  amountPaise: number;
  currency: string;
  receipt?: string;
  keyId?: string;
  mode?: 'live' | 'test';
  state: PaymentFlowState;
  createdAt: number;
  updatedAt: number;
}

export function isFreshPaymentDraft(
  value: unknown,
  nowMs = Date.now()
): value is PaymentDraftRecord {
  if (!value || typeof value !== 'object') return false;
  const d = value as Partial<PaymentDraftRecord>;
  if (typeof d.orderId !== 'string' || d.orderId.trim().length < 4) return false;
  if (typeof d.idempotencyKey !== 'string' || d.idempotencyKey.length < 8) return false;
  if (typeof d.amountPaise !== 'number' || !Number.isFinite(d.amountPaise) || d.amountPaise <= 0) {
    return false;
  }
  if (typeof d.createdAt !== 'number' || !Number.isFinite(d.createdAt)) return false;
  if (nowMs - d.createdAt > PAYMENT_DRAFT_TTL_MS) return false;
  return true;
}
