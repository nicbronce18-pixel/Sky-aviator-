import type { PayoutRail } from './types.ts';

export interface RailConfig {
  id: PayoutRail;
  name: string;
  shortName: string;
  minAmount: number;
  maxAmount: number;
  eta: string;
  feeLabel: string;
  destinationLabel: string;
  destinationPlaceholder: string;
  networkLabel: string;
  networkPlaceholder: string;
  securityNote: string;
}

export const WITHDRAWAL_RAILS: Record<PayoutRail, RailConfig> = {
  bank_ach: {
    id: 'bank_ach',
    name: 'Bank Transfer (IMPS / NEFT)',
    shortName: 'Bank IMPS',
    minAmount: 25,
    maxAmount: 25000,
    eta: 'Pending Verification',
    feeLabel: '5% Processing Fee',
    destinationLabel: 'Account Number (Last 4 or Full)',
    destinationPlaceholder: 'e.g. 0048192844',
    networkLabel: 'IFSC Code',
    networkPlaceholder: 'e.g. HDFC0001234',
    securityNote: 'Same-name verified bank account required via encrypted INR escrow.',
  },
  crypto_usdc: {
    id: 'crypto_usdc',
    name: 'USDC Stablecoin (INR Eq.)',
    shortName: 'USDC',
    minAmount: 10,
    maxAmount: 50000,
    eta: 'Pending Verification',
    feeLabel: '5% Processing Fee',
    destinationLabel: 'Wallet Address',
    destinationPlaceholder: 'e.g. 0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    networkLabel: 'Settlement Network',
    networkPlaceholder: 'Base / Arbitrum / Ethereum',
    securityNote: 'On-chain TX hash generated after verification & compliance clearance.',
  },
  card_direct: {
    id: 'card_direct',
    name: 'RuPay / Visa / Mastercard',
    shortName: 'Card Direct',
    minAmount: 15,
    maxAmount: 10000,
    eta: 'Pending Verification',
    feeLabel: '5% Processing Fee',
    destinationLabel: 'Card Number',
    destinationPlaceholder: 'e.g. 4242 4242 4242 8842',
    networkLabel: 'Cardholder Name',
    networkPlaceholder: 'e.g. Aarav Sharma',
    securityNote: 'Push-to-Card INR disbursement encrypted with PCI-tokenized masking.',
  },
  paypal: {
    id: 'paypal',
    name: 'UPI Instant Verified',
    shortName: 'UPI',
    minAmount: 10,
    maxAmount: 25000,
    eta: 'Pending Verification',
    feeLabel: '5% Processing Fee',
    destinationLabel: 'UPI ID',
    destinationPlaceholder: 'e.g. name@okaxis',
    networkLabel: 'Account Holder Name',
    networkPlaceholder: 'e.g. Aarav Sharma',
    securityNote: 'Disbursed exclusively to verified UPI accounts matching profile.',
  },
};

export interface WithdrawalQuote {
  valid: boolean;
  error?: string;
  amount: number;
  fee: number;
  netAmount: number;
}

export function calculateWithdrawalQuote(
  rail: PayoutRail,
  rawAmount: number,
  availableBalance: number
): WithdrawalQuote {
  const cfg = WITHDRAWAL_RAILS[rail];
  if (!cfg) {
    return { valid: false, error: 'Unsupported payout rail selected.', amount: 0, fee: 0, netAmount: 0 };
  }
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { valid: false, error: 'Enter a valid withdrawal amount.', amount: 0, fee: 0, netAmount: 0 };
  }
  const amount = Math.round(rawAmount * 100) / 100;
  if (amount < cfg.minAmount) {
    return {
      valid: false,
      error: `Minimum withdrawal for ${cfg.shortName} is ₹${cfg.minAmount.toFixed(2)}.`,
      amount,
      fee: 0,
      netAmount: 0,
    };
  }
  if (amount > cfg.maxAmount) {
    return {
      valid: false,
      error: `Maximum withdrawal per request for ${cfg.shortName} is ₹${cfg.maxAmount.toLocaleString('en-IN')}.`,
      amount,
      fee: 0,
      netAmount: 0,
    };
  }
  if (amount > availableBalance) {
    return {
      valid: false,
      error: `Insufficient cleared balance (₹${availableBalance.toFixed(2)} available).`,
      amount,
      fee: 0,
      netAmount: 0,
    };
  }

  const { fee, netAmount } = calculateFivePercentFee(amount);
  if (netAmount <= 0) {
    return { valid: false, error: 'Net payout after fees must exceed ₹0.00.', amount, fee, netAmount: 0 };
  }

  return { valid: true, amount, fee, netAmount };
}

export const WITHDRAWAL_FEE_PERCENT = 5;

/**
 * Exact 5% withdrawal fee calculation:
 * Fee = Withdrawal Amount × 5 / 100
 * Final Amount = Withdrawal Amount − Fee
 */
export function calculateFivePercentFee(rawAmount: number): {
  amount: number;
  fee: number;
  netAmount: number;
} {
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { amount: 0, fee: 0, netAmount: 0 };
  }
  const amount = Math.round(rawAmount * 100) / 100;
  const fee = Math.round(((amount * WITHDRAWAL_FEE_PERCENT) / 100) * 100) / 100;
  const netAmount = Math.round((amount - fee) * 100) / 100;
  return { amount, fee, netAmount };
}

export function validateAccountHolderName(raw: string): {
  valid: boolean;
  error?: string;
  clean: string;
} {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (clean.length < 2) {
    return { valid: false, error: 'Enter the account holder name (at least 2 characters).', clean };
  }
  if (clean.length > 80) {
    return { valid: false, error: 'Account holder name is too long (max 80 characters).', clean };
  }
  if (!/^[a-zA-Z][a-zA-Z\s.'-]*$/.test(clean)) {
    return { valid: false, error: 'Account holder name must contain letters and spaces only.', clean };
  }
  return { valid: true, clean };
}

export function validateUpiId(raw: string): {
  valid: boolean;
  error?: string;
  clean: string;
  masked: string;
} {
  const clean = raw.trim().toLowerCase();
  if (!clean) {
    return { valid: false, error: 'Enter your UPI ID (e.g. name@okaxis).', clean, masked: '' };
  }
  if (clean.length > 80 || !/^[a-z0-9._-]{2,64}@[a-z]{2,32}$/.test(clean)) {
    return { valid: false, error: 'Enter a valid UPI ID (e.g. ranjan.kalapa@ptyes).', clean, masked: '' };
  }
  const [user, handle] = clean.split('@');
  const maskedUser = user.length <= 2 ? `${user[0]}*` : `${user.slice(0, 2)}***${user.slice(-1)}`;
  return { valid: true, clean, masked: `${maskedUser}@${handle}` };
}

export function validateIfscCode(raw: string): {
  valid: boolean;
  error?: string;
  clean: string;
} {
  const clean = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(clean)) {
    return { valid: false, error: 'Enter a valid 11-character IFSC code (e.g. HDFC0001234).', clean };
  }
  return { valid: true, clean };
}

export function validateBankWithdrawalDetails(payload: {
  holderName: string;
  bankName: string;
  accountNumber: string;
  confirmAccountNumber: string;
  ifscCode: string;
}): {
  valid: boolean;
  error?: string;
  cleanHolder: string;
  cleanBank: string;
  cleanAccount: string;
  cleanIfsc: string;
  masked: string;
} {
  const holderCheck = validateAccountHolderName(payload.holderName);
  if (!holderCheck.valid) {
    return {
      valid: false,
      error: holderCheck.error,
      cleanHolder: '',
      cleanBank: '',
      cleanAccount: '',
      cleanIfsc: '',
      masked: '',
    };
  }
  const cleanBank = payload.bankName.trim().replace(/\s+/g, ' ').slice(0, 64);
  if (cleanBank.length < 2) {
    return {
      valid: false,
      error: 'Enter your bank name (e.g. HDFC Bank, SBI, ICICI).',
      cleanHolder: holderCheck.clean,
      cleanBank: '',
      cleanAccount: '',
      cleanIfsc: '',
      masked: '',
    };
  }
  const cleanAccount = payload.accountNumber.replace(/\s+/g, '');
  const cleanConfirm = payload.confirmAccountNumber.replace(/\s+/g, '');
  if (!/^\d{9,18}$/.test(cleanAccount)) {
    return {
      valid: false,
      error: 'Account number must be 9 to 18 digits.',
      cleanHolder: holderCheck.clean,
      cleanBank,
      cleanAccount: '',
      cleanIfsc: '',
      masked: '',
    };
  }
  if (cleanAccount !== cleanConfirm) {
    return {
      valid: false,
      error: 'Account numbers do not match. Please re-enter carefully.',
      cleanHolder: holderCheck.clean,
      cleanBank,
      cleanAccount: '',
      cleanIfsc: '',
      masked: '',
    };
  }
  const ifscCheck = validateIfscCode(payload.ifscCode);
  if (!ifscCheck.valid) {
    return {
      valid: false,
      error: ifscCheck.error,
      cleanHolder: holderCheck.clean,
      cleanBank,
      cleanAccount,
      cleanIfsc: '',
      masked: '',
    };
  }
  const last4 = cleanAccount.slice(-4);
  return {
    valid: true,
    cleanHolder: holderCheck.clean,
    cleanBank,
    cleanAccount,
    cleanIfsc: ifscCheck.clean,
    masked: `${cleanBank.slice(0, 14)} •••• ${last4}`,
  };
}

export function validateUtrReference(raw: string): {
  valid: boolean;
  error?: string;
  clean: string;
} {
  const clean = raw.trim().replace(/\s+/g, '');
  if (!/^\d{12}$/.test(clean)) {
    return { valid: false, error: 'Enter a valid 12-digit UPI UTR / Reference number.', clean };
  }
  return { valid: true, clean };
}

export const MIN_DEPOSIT_INR = 100;
export const MAX_DEPOSIT_INR = 25000;

export function validateDepositAmount(rawAmount: number): { valid: boolean; error?: string; amount: number } {
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { valid: false, error: 'Enter a valid deposit amount.', amount: 0 };
  }
  const amount = Math.round(rawAmount * 100) / 100;
  if (amount < MIN_DEPOSIT_INR) {
    return { valid: false, error: `Minimum deposit is ₹${MIN_DEPOSIT_INR.toFixed(2)}.`, amount };
  }
  if (amount > MAX_DEPOSIT_INR) {
    return { valid: false, error: `Maximum single deposit is ₹${MAX_DEPOSIT_INR.toLocaleString('en-IN')}.00.`, amount };
  }
  return { valid: true, amount };
}

export function validateWithdrawalDestination(
  rail: PayoutRail,
  rawDestination: string,
  networkOrRouting: string
): { valid: boolean; error?: string; masked: string; cleanNetwork: string } {
  const dest = rawDestination.trim();
  const net = networkOrRouting.trim();

  if (!dest) {
    return { valid: false, error: 'Destination details are required.', masked: '', cleanNetwork: net };
  }
  if (!net || net.length < 2) {
    return { valid: false, error: `${WITHDRAWAL_RAILS[rail].networkLabel} is required.`, masked: '', cleanNetwork: net };
  }

  if (rail === 'bank_ach') {
    const digits = dest.replace(/\s+/g, '');
    if (!/^[a-zA-Z0-9]{4,24}$/.test(digits)) {
      return { valid: false, error: 'Enter a valid bank account number (4–24 characters).', masked: '', cleanNetwork: net };
    }
    if (!/^[a-zA-Z0-9]{6,18}$/.test(net.replace(/\s+/g, ''))) {
      return { valid: false, error: 'Enter a valid 6–18 character Routing or IBAN code.', masked: '', cleanNetwork: net };
    }
    const last4 = digits.slice(-4);
    return { valid: true, masked: `ACH •••• ${last4}`, cleanNetwork: net.slice(0, 64) };
  }

  if (rail === 'crypto_usdc') {
    const isEvm = /^0x[a-fA-F0-9]{40}$/.test(dest);
    const isSol = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(dest);
    if (!isEvm && !isSol) {
      return {
        valid: false,
        error: 'Enter a valid EVM (0x...) or Solana wallet address.',
        masked: '',
        cleanNetwork: net,
      };
    }
    const masked = `${dest.slice(0, 6)}...${dest.slice(-4)}`;
    return { valid: true, masked, cleanNetwork: net.slice(0, 64) };
  }

  if (rail === 'card_direct') {
    const digits = dest.replace(/[\s-]+/g, '');
    if (!/^\d{13,19}$/.test(digits)) {
      return { valid: false, error: 'Enter a valid 13–19 digit Visa or Mastercard number.', masked: '', cleanNetwork: net };
    }
    const last4 = digits.slice(-4);
    const brand = digits.startsWith('4') ? 'Visa' : 'Card';
    return { valid: true, masked: `${brand} •••• ${last4}`, cleanNetwork: net.slice(0, 64) };
  }

  if (rail === 'paypal') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dest) || dest.length > 80) {
      return { valid: false, error: 'Enter a valid PayPal email address.', masked: '', cleanNetwork: net };
    }
    const [user, domain] = dest.split('@');
    const maskedUser = user.length <= 2 ? `${user[0]}*` : `${user.slice(0, 2)}***`;
    return { valid: true, masked: `${maskedUser}@${domain}`, cleanNetwork: net.slice(0, 64) };
  }

  return { valid: false, error: 'Unsupported rail.', masked: '', cleanNetwork: net };
}

export function isValidPinFormat(pin: string): boolean {
  return /^\d{4,6}$/.test(pin.trim());
}

export async function hashSecurityPin(pin: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable');
  }
  const enc = new TextEncoder();
  const digest = await subtle.digest('SHA-256', enc.encode(`aerovault-pin-v1:${pin.trim()}`));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateReferenceCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'WD-';
  const bytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  for (let i = 0; i < 8; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}
