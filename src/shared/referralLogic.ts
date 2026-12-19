const BASE32_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const REFERRAL_CODE_PATTERN = /^AVI-[2-9A-HJ-NP-Z]{8}$/;

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Generates a deterministic, unique 8-character Base32 referral code
 * prefixed with `AVI-` from a user account key (Firebase UID or session ID).
 */
export function generateReferralCode(accountKey: string): string {
  const cleanKey = String(accountKey || 'guest').trim();
  const h1 = fnv1a32(`aerovault-ref-a:${cleanKey}`, 0x811c9dc5);
  const h2 = fnv1a32(`aerovault-ref-b:${cleanKey}`, 0x9e3779b9);

  let chars = '';
  let v1 = h1;
  let v2 = h2;
  for (let i = 0; i < 4; i += 1) {
    chars += BASE32_ALPHABET[v1 & 31];
    v1 >>>= 5;
  }
  for (let i = 0; i < 4; i += 1) {
    chars += BASE32_ALPHABET[v2 & 31];
    v2 >>>= 5;
  }
  return `AVI-${chars}`;
}

export function normalizeReferralCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = String(raw).trim().toUpperCase().slice(0, 24);
  if (REFERRAL_CODE_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export function extractReferralCodeFromSearch(search: string): string | null {
  if (!search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    return normalizeReferralCode(params.get('ref'));
  } catch {
    return null;
  }
}

export function buildReferralLink(origin: string, code: string): string {
  const safeCode = normalizeReferralCode(code) ?? generateReferralCode(code);
  try {
    const base = new URL(origin);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      return `/?ref=${encodeURIComponent(safeCode)}`;
    }
    base.pathname = '/';
    base.search = '';
    base.hash = '';
    base.searchParams.set('ref', safeCode);
    return base.toString();
  } catch {
    return `/?ref=${encodeURIComponent(safeCode)}`;
  }
}

export function buildShareMessage(code: string, link: string): string {
  return `Join me on AeroVault Aviator! Use my referral code ${code} or open this invite link: ${link}`;
}

export interface DirectShareUrls {
  whatsapp: string;
  telegram: string;
  sms: string;
}

export function buildDirectShareUrls(link: string, code: string): DirectShareUrls {
  const message = buildShareMessage(code, link);
  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(message)}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(
      `Join me on AeroVault Aviator with referral code ${code}!`
    )}`,
    sms: `sms:?&body=${encodeURIComponent(message)}`,
  };
}
