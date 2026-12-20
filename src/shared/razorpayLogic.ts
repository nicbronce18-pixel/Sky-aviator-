import crypto from 'node:crypto';

export const MIN_RAZORPAY_AMOUNT_PAISE = 100;
export const MAX_RAZORPAY_AMOUNT_PAISE = 2500000; // ₹25,000.00
export const DEFAULT_RAZORPAY_CURRENCY = 'INR';

export interface RazorpayAmountValidation {
  valid: boolean;
  amountPaise: number;
  currency: string;
  error?: string;
}

export function validateRazorpayOrderInput(input: {
  amount?: unknown;
  currency?: unknown;
}): RazorpayAmountValidation {
  const numericAmount =
    typeof input.amount === 'number'
      ? input.amount
      : typeof input.amount === 'string' && input.amount.trim() !== ''
        ? Number(input.amount)
        : Number.NaN;

  if (!Number.isFinite(numericAmount) || !Number.isInteger(numericAmount)) {
    return {
      valid: false,
      amountPaise: 0,
      currency: DEFAULT_RAZORPAY_CURRENCY,
      error: 'Amount must be a whole number in paise (minimum 100 paise = ₹1).',
    };
  }

  if (numericAmount < MIN_RAZORPAY_AMOUNT_PAISE) {
    return {
      valid: false,
      amountPaise: 0,
      currency: DEFAULT_RAZORPAY_CURRENCY,
      error: `Minimum amount is ${MIN_RAZORPAY_AMOUNT_PAISE} paise (₹1).`,
    };
  }

  if (numericAmount > MAX_RAZORPAY_AMOUNT_PAISE) {
    return {
      valid: false,
      amountPaise: 0,
      currency: DEFAULT_RAZORPAY_CURRENCY,
      error: `Maximum single order amount is ₹${(MAX_RAZORPAY_AMOUNT_PAISE / 100).toLocaleString('en-IN')}.`,
    };
  }

  const rawCurrency =
    typeof input.currency === 'string' && input.currency.trim().length > 0
      ? input.currency.trim().toUpperCase()
      : DEFAULT_RAZORPAY_CURRENCY;

  if (!/^[A-Z]{3}$/.test(rawCurrency)) {
    return {
      valid: false,
      amountPaise: 0,
      currency: DEFAULT_RAZORPAY_CURRENCY,
      error: 'Currency must be a valid 3-letter ISO code (for example, INR).',
    };
  }

  return {
    valid: true,
    amountPaise: numericAmount,
    currency: rawCurrency,
  };
}

export function buildRazorpayReceipt(rawReceipt?: unknown): string {
  if (typeof rawReceipt === 'string') {
    const cleaned = rawReceipt.trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (cleaned.length >= 1 && cleaned.length <= 40) {
      return cleaned;
    }
  }
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `av_rcpt_${Date.now().toString(36)}_${suffix}`.slice(0, 40);
}

export function computeRazorpaySignature(
  orderId: string,
  paymentId: string,
  keySecret: string
): string {
  return crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

export function verifyRazorpaySignature(input: {
  orderId?: unknown;
  paymentId?: unknown;
  signature?: unknown;
  keySecret?: string;
}): { valid: boolean; reason?: 'missing_fields' | 'missing_secret' | 'mismatch' } {
  const orderId = typeof input.orderId === 'string' ? input.orderId.trim() : '';
  const paymentId = typeof input.paymentId === 'string' ? input.paymentId.trim() : '';
  const signature = typeof input.signature === 'string' ? input.signature.trim().toLowerCase() : '';
  const keySecret = typeof input.keySecret === 'string' ? input.keySecret.trim() : '';

  if (!orderId || !paymentId || !signature) {
    return { valid: false, reason: 'missing_fields' };
  }
  if (!keySecret) {
    return { valid: false, reason: 'missing_secret' };
  }
  if (!/^[0-9a-f]{64}$/.test(signature)) {
    return { valid: false, reason: 'mismatch' };
  }

  const expectedHex = computeRazorpaySignature(orderId, paymentId, keySecret).toLowerCase();
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(signature, 'hex');

  if (expectedBuf.length !== receivedBuf.length) {
    return { valid: false, reason: 'mismatch' };
  }

  const match = crypto.timingSafeEqual(expectedBuf, receivedBuf);
  return match ? { valid: true } : { valid: false, reason: 'mismatch' };
}

export function classifyRazorpayErrorStatus(err: unknown): {
  status: number;
  message: string;
} {
  if (err && typeof err === 'object') {
    const obj = err as {
      statusCode?: unknown;
      error?: { description?: unknown; code?: unknown; reason?: unknown };
      message?: unknown;
    };
    const statusCode = typeof obj.statusCode === 'number' ? obj.statusCode : 0;
    const desc =
      (typeof obj.error?.description === 'string' && obj.error.description.trim()) ||
      (typeof obj.message === 'string' && obj.message.trim()) ||
      'Unable to communicate with Razorpay.';

    if (statusCode === 401 || /authentication failed/i.test(desc)) {
      return {
        status: 401,
        message: 'Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
      };
    }
    if (statusCode >= 400 && statusCode < 500) {
      return {
        status: 400,
        message: desc,
      };
    }
    return {
      status: 500,
      message: desc,
    };
  }

  return {
    status: 500,
    message: 'Unexpected Razorpay order creation error.',
  };
}
