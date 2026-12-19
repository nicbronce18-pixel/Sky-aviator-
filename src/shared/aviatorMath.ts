export const GROWTH_RATE_PER_MS = 0.000065;
export const MAX_MULTIPLIER = 10000;

/**
 * Computes a deterministic provably-fair crash multiplier from a 64-char SHA-256 HMAC hex string.
 * Uses 52 bits of entropy with a ~2% instant-crash house edge (1.00x).
 */
export function computeCrashMultiplierFromHex(hmacHex: string): number {
  if (!/^[0-9a-fA-F]{13,}$/.test(hmacHex)) {
    throw new Error('Invalid HMAC hex input for crash calculation');
  }
  const h = Number.parseInt(hmacHex.slice(0, 13), 16);
  const e = 2 ** 52;

  if (h % 50 === 0) {
    return 1.0;
  }

  const raw = Math.floor((100 * e - h) / (e - h)) / 100;
  return Math.min(MAX_MULTIPLIER, Math.max(1.0, Number(raw.toFixed(2))));
}

/**
 * Computes the current multiplier at a given flight elapsed time in milliseconds.
 */
export function multiplierAtElapsedMs(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return 1.0;
  }
  const raw = Math.exp(GROWTH_RATE_PER_MS * elapsedMs);
  const floored = Math.floor(raw * 100) / 100;
  return Math.min(MAX_MULTIPLIER, Math.max(1.0, Number(floored.toFixed(2))));
}

/**
 * Computes exact elapsed milliseconds required to reach a target multiplier.
 */
export function elapsedMsForMultiplier(multiplier: number): number {
  if (!Number.isFinite(multiplier) || multiplier <= 1.0) {
    return 0;
  }
  const clamped = Math.min(MAX_MULTIPLIER, multiplier);
  return Math.ceil(Math.log(clamped) / GROWTH_RATE_PER_MS);
}

/**
 * Computes rounded currency payout for a stake and cashout multiplier.
 */
export function calculatePayout(stake: number, multiplier: number): number {
  if (!Number.isFinite(stake) || !Number.isFinite(multiplier) || stake <= 0 || multiplier < 1) {
    return 0;
  }
  return Math.round(stake * multiplier * 100) / 100;
}

export function getMultiplierTier(multiplier: number): 'low' | 'medium' | 'high' | 'epic' {
  if (multiplier >= 50) return 'epic';
  if (multiplier >= 10) return 'high';
  if (multiplier >= 2) return 'medium';
  return 'low';
}

export function formatCurrency(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

/**
 * Browser & Node compatible HMAC-SHA256 verification using Web Crypto API.
 */
export async function computeHmacSha256Hex(key: string, message: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable');
  }
  const enc = new TextEncoder();
  const cryptoKey = await subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await subtle.sign('HMAC', cryptoKey, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(message: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable');
  }
  const enc = new TextEncoder();
  const hash = await subtle.digest('SHA-256', enc.encode(message));
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyProvablyFairRound(
  serverSeed: string,
  clientSeed: string,
  nonce: number
): Promise<{ serverSeedHash: string; crashMultiplier: number; hmacHex: string }> {
  const serverSeedHash = await sha256Hex(serverSeed);
  const hmacHex = await computeHmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
  const crashMultiplier = computeCrashMultiplierFromHex(hmacHex);
  return { serverSeedHash, crashMultiplier, hmacHex };
}
