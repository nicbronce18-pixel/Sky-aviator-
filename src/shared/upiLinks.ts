import { MIN_DEPOSIT_INR, MAX_DEPOSIT_INR } from './cashierRules.ts';

export const OFFICIAL_RECEIVER_UPI_ID = 'ranjan.kalapa@ptyes';
export const OFFICIAL_PAYEE_NAME = 'AeroVault Aviator';

export type UpiAppId = 'phonepe' | 'gpay' | 'paytm' | 'bhim' | 'cred' | 'amazon';

export interface UpiAppMeta {
  id: UpiAppId;
  label: string;
}

export const UPI_APP_CATALOG: readonly UpiAppMeta[] = [
  { id: 'phonepe', label: 'PhonePe' },
  { id: 'gpay', label: 'Google Pay' },
  { id: 'paytm', label: 'Paytm' },
  { id: 'bhim', label: 'BHIM' },
  { id: 'cred', label: 'CRED' },
  { id: 'amazon', label: 'Amazon Pay' },
] as const;

export interface DynamicUpiLinks {
  orderRef: string;
  amount: number;
  upiId: string;
  payeeName: string;
  upiUri: string;
  phonePeUri: string;
  paytmUri: string;
  gpayUri: string;
  bhimUri: string;
  credUri: string;
  amazonPayUri: string;
}

export function getUpiAppUri(links: DynamicUpiLinks, appId: UpiAppId): string {
  switch (appId) {
    case 'phonepe':
      return links.phonePeUri;
    case 'gpay':
      return links.gpayUri;
    case 'paytm':
      return links.paytmUri;
    case 'bhim':
      return links.bhimUri;
    case 'cred':
      return links.credUri;
    case 'amazon':
      return links.amazonPayUri;
  }
}

export function generateDepositOrderRef(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `AV-${suffix}`;
}

export function buildDynamicUpiLinks(params: {
  amount: number;
  orderRef?: string;
  upiId?: string;
  payeeName?: string;
  note?: string;
}): DynamicUpiLinks {
  const amount = Math.round(Number(params.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount < MIN_DEPOSIT_INR || amount > MAX_DEPOSIT_INR) {
    throw new Error(
      `Deposit amount must be between ₹${MIN_DEPOSIT_INR} and ₹${MAX_DEPOSIT_INR.toLocaleString('en-IN')}.`
    );
  }
  const cleanOrderRef = (params.orderRef || generateDepositOrderRef())
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
  const upiId = (params.upiId || OFFICIAL_RECEIVER_UPI_ID).trim().toLowerCase();
  const payeeName = (params.payeeName || OFFICIAL_PAYEE_NAME).trim().slice(0, 60);
  const note = (params.note || `AeroVault Deposit ${cleanOrderRef}`).trim().slice(0, 60);

  const query = new URLSearchParams({
    pa: upiId,
    pn: payeeName,
    am: amount.toFixed(2),
    cu: 'INR',
    tr: cleanOrderRef,
    tn: note,
  }).toString();

  const genericUri = `upi://pay?${query}`;

  return {
    orderRef: cleanOrderRef,
    amount,
    upiId,
    payeeName,
    upiUri: genericUri,
    phonePeUri: `phonepe://pay?${query}`,
    paytmUri: `paytmmp://pay?${query}`,
    gpayUri: `tez://upi/pay?${query}`,
    bhimUri: genericUri,
    credUri: genericUri,
    amazonPayUri: genericUri,
  };
}
