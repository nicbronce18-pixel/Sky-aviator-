import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface CachedCerts {
  certs: Record<string, string>;
  expiresAt: number;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  authTime: number;
  exp: number;
  iat: number;
  iss: string;
  aud: string;
}

let cachedCerts: CachedCerts | null = null;
let cachedProjectId: string | null = null;
let cachedDatabaseId: string | null = null;

export function getFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;
  const fromEnv = (process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '').trim();
  if (fromEnv) {
    cachedProjectId = fromEnv;
    return cachedProjectId;
  }
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const raw = fs.readFileSync(cfgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    if (parsed.projectId && typeof parsed.projectId === 'string') {
      cachedProjectId = parsed.projectId.trim();
      return cachedProjectId;
    }
  } catch {
    // Fall through if config file is missing
  }
  throw new Error('Firebase projectId is not configured.');
}

export function getFirestoreDatabaseId(): string {
  if (cachedDatabaseId) return cachedDatabaseId;
  const fromEnv = (process.env.FIRESTORE_DATABASE_ID || '').trim();
  if (fromEnv) {
    cachedDatabaseId = fromEnv;
    return cachedDatabaseId;
  }
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const raw = fs.readFileSync(cfgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { firestoreDatabaseId?: string };
    if (parsed.firestoreDatabaseId && typeof parsed.firestoreDatabaseId === 'string') {
      cachedDatabaseId = parsed.firestoreDatabaseId.trim();
      return cachedDatabaseId;
    }
  } catch {
    // Fall through if config file is missing
  }
  return '(default)';
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return 3600;
  const seconds = Number.parseInt(match[1], 10);
  return Number.isFinite(seconds) && seconds > 60 ? seconds : 3600;
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.certs;
  }
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Failed to load Google token signing certificates (${res.status}).`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const maxAgeSec = parseMaxAgeSeconds(res.headers.get('cache-control'));
  cachedCerts = {
    certs,
    expiresAt: now + maxAgeSec * 1000,
  };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = Buffer.from(padded, 'base64').toString('utf-8');
  return JSON.parse(raw) as T;
}

function decodeBase64UrlBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256) against Google's
 * official x509 public signing certificates without requiring IAM credentials.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken> {
  const token = idToken.trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerSeg);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported ID token algorithm or missing key ID.');
  }

  let certs = await fetchGooglePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await fetchGooglePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new Error('Signing certificate for ID token not found.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();
  const signature = decodeBase64UrlBuffer(sigSeg);
  const isValidSig = verifier.verify(pem, signature);
  if (!isValidSig) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const payload = decodeBase64UrlJson<{
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  }>(payloadSeg);

  const projectId = getFirebaseProjectId();
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const skewSec = 60;

  if (payload.aud !== projectId) {
    throw new Error('ID token audience mismatch.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('ID token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length < 1 || payload.sub.length > 128) {
    throw new Error('ID token subject (uid) missing or invalid.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - skewSec) {
    throw new Error('ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + skewSec) {
    throw new Error('ID token issued-at time is invalid.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name.trim() : null,
    authTime: typeof payload.auth_time === 'number' ? payload.auth_time : payload.iat,
    exp: payload.exp,
    iat: payload.iat,
    iss: payload.iss,
    aud: payload.aud,
  };
}

export function getAdminAllowlist(): { emails: Set<string>; uids: Set<string> } {
  const rawEmails = process.env.ADMIN_EMAILS ?? 'nicbronce18@gmail.com,brojakumar67@gmail.com';
  const rawUids = process.env.ADMIN_UIDS ?? 'KFkqZ6Kfmteus8kCBAqIVPFikjB3';

  const emails = new Set(
    rawEmails
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 3 && s.includes('@'))
  );
  const uids = new Set(
    rawUids
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  );
  return { emails, uids };
}

export function isAuthorizedAdminToken(decoded: VerifiedFirebaseToken): boolean {
  if (!decoded.emailVerified) return false;
  const { emails, uids } = getAdminAllowlist();
  if (uids.has(decoded.uid)) return true;
  if (decoded.email && emails.has(decoded.email)) return true;
  return false;
}
