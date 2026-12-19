export type SmsDirection = 'credit' | 'debit' | 'unknown';

export interface SmsConfig {
  receivingAccountNumber: string;
  forwarderPhone: string;
}

export interface ParsedSmsTransaction {
  isValidCredit: boolean;
  direction: SmsDirection;
  amount: number | null;
  utr: string | null;
  accountHint: string | null;
  accountMatches: boolean;
  senderNormalized: string;
  senderMatches: boolean;
  rejectionReason: string | null;
}

export interface StoredSmsCredit {
  id: string;
  utr: string;
  amount: number;
  senderMasked: string;
  accountMasked: string;
  receivedAt: number;
  status: 'unmatched' | 'matched';
  matchedAccountKey: string | null;
  matchedDepositId: string | null;
  matchedAt: number | null;
}

export function normalizeDigits(raw: string): string {
  return String(raw || '').replace(/\D/g, '');
}

export function normalizePhoneLast10(raw: string): string {
  const digits = normalizeDigits(raw);
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits;
}

export function maskAccountNumber(accountNumber: string): string {
  const digits = normalizeDigits(accountNumber);
  if (digits.length <= 4) return digits;
  return `${'•'.repeat(Math.min(8, digits.length - 4))}${digits.slice(-4)}`;
}

export function maskPhoneNumber(phone: string): string {
  const digits = normalizePhoneLast10(phone);
  if (digits.length <= 4) return digits;
  return `${'•'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

const OTP_PATTERN = /\b(otp|one[\s-]?time[\s-]?password|verification\s+code|login\s+code|do\s+not\s+share)\b/i;
const CREDIT_PATTERN = /\b(credited|received|deposited|credit\s+of|cr\.?\s+by|received\s+rs|money\s+received)\b/i;
const DEBIT_PATTERN = /\b(debited|sent\s+rs|paid\s+to|withdrawn|spent|dr\.?\s+from|purchase\s+of|failed|declined|reversed)\b/i;

const AMOUNT_PATTERNS = [
  /(?:inr|rs\.?|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  /(?:amount|amt|credited\s+by|received)\s*(?:of|:)?\s*(?:inr|rs\.?|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
];

const UTR_PATTERNS = [
  /(?:utr|upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?)?|rrn|imps\s*ref|txn(?:\s*id|\s*ref)?)\s*[:#\-]?\s*([0-9]{12})/i,
  /\b([0-9]{12})\b/,
];

const ACCOUNT_PATTERNS = [
  /(?:a\/c|acct?|account)(?:\s*no\.?)?\s*(?:is\s*)?([x*•\d\-]{4,24})/i,
  /(?:to|in)\s+(?:a\/c|acct?|account)\s*[:#\-]?\s*([x*•\d\-]{4,24})/i,
];

export function extractAmountInr(message: string): number | null {
  for (const pattern of AMOUNT_PATTERNS) {
    const match = message.match(pattern);
    if (match && match[1]) {
      const cleaned = match[1].replace(/,/g, '');
      const parsed = Number.parseFloat(cleaned);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000000) {
        return Math.round(parsed * 100) / 100;
      }
    }
  }
  return null;
}

export function extractUtr12(message: string): string | null {
  for (const pattern of UTR_PATTERNS) {
    const match = message.match(pattern);
    if (match && match[1] && /^\d{12}$/.test(match[1])) {
      return match[1];
    }
  }
  return null;
}

export function extractAccountHint(message: string): string | null {
  for (const pattern of ACCOUNT_PATTERNS) {
    const match = message.match(pattern);
    if (match && match[1]) {
      const digits = normalizeDigits(match[1]);
      if (digits.length >= 4) {
        return digits;
      }
    }
  }
  return null;
}

export function classifySmsDirection(message: string): SmsDirection {
  const hasCredit = CREDIT_PATTERN.test(message);
  const hasDebit = DEBIT_PATTERN.test(message);
  if (hasCredit && !hasDebit) return 'credit';
  if (hasDebit && !hasCredit) return 'debit';
  // If both appear (e.g., "debited ... credited" rare bank alert), prefer explicit credit target phrasing
  if (hasCredit && /\bcredited\s+to\b/i.test(message)) return 'credit';
  if (hasDebit) return 'debit';
  return 'unknown';
}

export function doesAccountMatch(accountHint: string | null, configuredAccount: string): boolean {
  const targetDigits = normalizeDigits(configuredAccount);
  if (!targetDigits) return false;
  if (!accountHint) return false;
  const hintDigits = normalizeDigits(accountHint);
  if (hintDigits.length < 4) return false;
  // Exact full account match or trailing-suffix match (handles XX1860, *31860, full number)
  return hintDigits === targetDigits || targetDigits.endsWith(hintDigits);
}

export function doesSenderMatch(senderPhone: string, configuredForwarderPhone: string): boolean {
  const expected = normalizePhoneLast10(configuredForwarderPhone);
  if (!expected) return true;
  const incoming = normalizePhoneLast10(senderPhone);
  if (!incoming || incoming.length < 10) return false;
  return incoming === expected;
}

export function parseIncomingSmsTransaction(
  input: { message: string; senderPhone: string; targetAccountNumber?: string },
  config: SmsConfig
): ParsedSmsTransaction {
  const message = String(input.message || '').trim().slice(0, 1000);
  const senderNormalized = normalizePhoneLast10(input.senderPhone);
  const senderMatches = doesSenderMatch(input.senderPhone, config.forwarderPhone);

  const reject = (
    reason: string,
    partial: Partial<ParsedSmsTransaction> = {}
  ): ParsedSmsTransaction => ({
    isValidCredit: false,
    direction: partial.direction ?? 'unknown',
    amount: partial.amount ?? null,
    utr: partial.utr ?? null,
    accountHint: partial.accountHint ?? null,
    accountMatches: partial.accountMatches ?? false,
    senderNormalized,
    senderMatches,
    rejectionReason: reason,
  });

  if (!message) {
    return reject('Empty SMS body.');
  }

  if (OTP_PATTERN.test(message)) {
    return reject('Ignored OTP or verification message.');
  }

  const direction = classifySmsDirection(message);
  const amount = extractAmountInr(message);
  const utr = extractUtr12(message);
  const accountHint = extractAccountHint(message) ?? (input.targetAccountNumber ? normalizeDigits(input.targetAccountNumber) : null);
  const accountMatches = doesAccountMatch(accountHint, config.receivingAccountNumber);

  if (!senderMatches) {
    return reject('SMS forwarder phone number does not match the authorized device.', {
      direction,
      amount,
      utr,
      accountHint,
      accountMatches,
    });
  }

  if (direction !== 'credit') {
    return reject('SMS is not an incoming credit transaction.', {
      direction,
      amount,
      utr,
      accountHint,
      accountMatches,
    });
  }

  if (amount === null) {
    return reject('Could not parse a valid INR amount from SMS body.', {
      direction,
      amount,
      utr,
      accountHint,
      accountMatches,
    });
  }

  if (utr === null) {
    return reject('Could not parse a valid 12-digit UTR/UPI reference from SMS body.', {
      direction,
      amount,
      utr,
      accountHint,
      accountMatches,
    });
  }

  if (!accountMatches) {
    return reject('Account number in SMS does not match the configured receiving account.', {
      direction,
      amount,
      utr,
      accountHint,
      accountMatches,
    });
  }

  return {
    isValidCredit: true,
    direction: 'credit',
    amount,
    utr,
    accountHint,
    accountMatches: true,
    senderNormalized,
    senderMatches: true,
    rejectionReason: null,
  };
}

export type TransactionMismatchCode =
  | 'UTR_NOT_FOUND'
  | 'UTR_MISMATCH'
  | 'AMOUNT_MISMATCH'
  | 'SMS_ALREADY_USED'
  | 'INVALID_STATUS';

export interface TransactionValidationResult {
  matched: boolean;
  status: 'approved' | 'rejected';
  mismatchCode: TransactionMismatchCode | null;
  reason: string | null;
  submittedUtr: string;
  submittedAmount: number;
  smsUtr: string | null;
  smsAmount: number | null;
}

export interface DepositValidationAuditLog {
  id: string;
  depositId: string;
  accountKey: string;
  referenceCode: string;
  submittedUtr: string;
  submittedAmount: number;
  smsUtr: string | null;
  smsAmount: number | null;
  outcome: 'approved' | 'rejected';
  mismatchCode: TransactionMismatchCode | null;
  reason: string;
  checkedAt: number;
  source: 'sms_webhook' | 'utr_submit' | 'manual_check';
}

function formatInrPlain(amount: number): string {
  return `₹${amount.toFixed(2)}`;
}

export function validateDepositAgainstSms(
  deposit: { utr: string; amount: number; status: 'pending' | 'approved' | 'rejected' },
  smsCredit: { utr: string; amount: number; status: 'unmatched' | 'matched' } | null | undefined
): TransactionValidationResult {
  const submittedUtr = String(deposit.utr || '').trim();
  const submittedAmount = Math.round(Number(deposit.amount) * 100) / 100;

  if (deposit.status !== 'pending') {
    return {
      matched: false,
      status: 'rejected',
      mismatchCode: 'INVALID_STATUS',
      reason: `Deposit request status is already ${deposit.status.toUpperCase()} and cannot be re-validated.`,
      submittedUtr,
      submittedAmount,
      smsUtr: smsCredit?.utr ?? null,
      smsAmount: smsCredit ? Math.round(Number(smsCredit.amount) * 100) / 100 : null,
    };
  }

  if (!smsCredit) {
    return {
      matched: false,
      status: 'rejected',
      mismatchCode: 'UTR_NOT_FOUND',
      reason: `No parsed bank SMS credit was found for UTR ${submittedUtr}.`,
      submittedUtr,
      submittedAmount,
      smsUtr: null,
      smsAmount: null,
    };
  }

  const smsUtr = String(smsCredit.utr || '').trim();
  const smsAmount = Math.round(Number(smsCredit.amount) * 100) / 100;

  if (smsCredit.status !== 'unmatched') {
    return {
      matched: false,
      status: 'rejected',
      mismatchCode: 'SMS_ALREADY_USED',
      reason: `Parsed bank SMS for UTR ${smsUtr} has already been matched and credited.`,
      submittedUtr,
      submittedAmount,
      smsUtr,
      smsAmount,
    };
  }

  if (smsUtr !== submittedUtr) {
    return {
      matched: false,
      status: 'rejected',
      mismatchCode: 'UTR_MISMATCH',
      reason: `UTR mismatch: submitted ${submittedUtr} but parsed bank SMS shows ${smsUtr}.`,
      submittedUtr,
      submittedAmount,
      smsUtr,
      smsAmount,
    };
  }

  if (Math.abs(smsAmount - submittedAmount) >= 0.01) {
    return {
      matched: false,
      status: 'rejected',
      mismatchCode: 'AMOUNT_MISMATCH',
      reason: `Amount mismatch for UTR ${submittedUtr}: submitted ${formatInrPlain(submittedAmount)} but parsed bank SMS credited ${formatInrPlain(smsAmount)}.`,
      submittedUtr,
      submittedAmount,
      smsUtr,
      smsAmount,
    };
  }

  return {
    matched: true,
    status: 'approved',
    mismatchCode: null,
    reason: null,
    submittedUtr,
    submittedAmount,
    smsUtr,
    smsAmount,
  };
}

export function canReconcileDeposit(
  smsCredit: { utr: string; amount: number; status: 'unmatched' | 'matched' },
  deposit: { utr: string; amount: number; status: 'pending' | 'approved' | 'rejected' }
): boolean {
  return validateDepositAgainstSms(deposit, smsCredit).matched;
}
