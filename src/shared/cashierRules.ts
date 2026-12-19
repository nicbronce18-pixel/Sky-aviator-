import type { PayoutRail } from './types';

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
    eta: 'Instant – 2 Hours',
    feeLabel: 'No Fee (₹0.00)',
    destinationLabel: 'Account Number (Last 4 or Full)',
    destinationPlaceholder: 'e.g. 0048192844',
    networkLabel: 'IFSC / Routing Code',
    networkPlaceholder: 'e.g. HDFC0001234',
    securityNote: 'Same-name verified bank account required via encrypted INR escrow.',
  },
  crypto_usdc: {
    id: 'crypto_usdc',
    name: 'USDC Stablecoin (INR Eq.)',
    shortName: 'USDC',
    minAmount: 10,
    maxAmount: 50000,
    eta: '~2 Minutes',
    feeLabel: '₹1.50 Network Fee',
    destinationLabel: 'Wallet Address',
    destinationPlaceholder: 'e.g. 0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    networkLabel: 'Settlement Network',
    networkPlaceholder: 'Base / Arbitrum / Ethereum',
    securityNote: 'On-chain TX hash generated immediately after PIN & risk clearance.',
  },
  card_direct: {
    id: 'card_direct',
    name: 'RuPay / Visa / Mastercard',
    shortName: 'Card Direct',
    minAmount: 15,
    maxAmount: 10000,
    eta: 'Instant – 30 Mins',
    feeLabel: '1.5% (Min ₹1 / Max ₹25)',
    destinationLabel: 'Card Number',
    destinationPlaceholder: 'e.g. 4242 4242 4242 8842',
    networkLabel: 'Cardholder Name',
    networkPlaceholder: 'e.g. Aarav Sharma',
    securityNote: 'Push-to-Card INR disbursement encrypted with PCI-tokenized masking.',
  },
  paypal: {
    id: 'paypal',
    name: 'UPI / Wallet Verified',
    shortName: 'UPI / Wallet',
    minAmount: 10,
    maxAmount: 15000,
    eta: 'Instant – 15 Mins',
    feeLabel: '1.0% (Max ₹15)',
    destinationLabel: 'Verified Payout Email',
    destinationPlaceholder: 'e.g. payouts@domain.com',
    networkLabel: 'Region / Handle',
    networkPlaceholder: 'IN / Global',
    securityNote: 'Disbursed exclusively to verified accounts matching profile.',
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

  let fee = 0;
  if (rail === 'crypto_usdc') {
    fee = 1.5;
  } else if (rail === 'card_direct') {
    fee = Math.min(25, Math.max(1, Math.round(amount * 0.015 * 100) / 100));
  } else if (rail === 'paypal') {
    fee = Math.min(15, Math.round(amount * 0.01 * 100) / 100);
  }

  const netAmount = Math.round((amount - fee) * 100) / 100;
  if (netAmount <= 0) {
    return { valid: false, error: 'Net payout after fees must exceed ₹0.00.', amount, fee, netAmount: 0 };
  }

  return { valid: true, amount, fee, netAmount };
}

export function validateDepositAmount(rawAmount: number): { valid: boolean; error?: string; amount: number } {
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { valid: false, error: 'Enter a valid deposit amount.', amount: 0 };
  }
  const amount = Math.round(rawAmount * 100) / 100;
  if (amount < 10) {
    return { valid: false, error: 'Minimum deposit is ₹10.00.', amount };
  }
  if (amount > 25000) {
    return { valid: false, error: 'Maximum single deposit is ₹25,000.00.', amount };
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
