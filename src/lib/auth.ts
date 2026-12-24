/**
 * Client-Side JWT Helper & Prototype Auth Service
 *
 * PRODUCTION SECURITY NOTE:
 * - Never hardcode real JWT signing secrets in frontend code.
 * - In production, issue cryptographically signed JWTs exclusively from your
 *   backend server (Node/Express/etc.) and prefer `HttpOnly; Secure; SameSite=Lax`
 *   session cookies instead of storing bearer tokens in `localStorage`.
 * - Password hashing below is strictly a client-side prototype fallback for
 *   offline AI Studio preview mode; real authentication must hash passwords
 *   server-side using Argon2id or bcrypt.
 *
 * Swap points for real backend endpoints:
 * - POST /api/auth/register
 * - POST /api/auth/login
 * - POST /api/auth/refresh
 * - POST /api/auth/logout
 */

import {
  DEFAULT_DEMO_BALANCE,
  DEFAULT_TOKEN_TTL_SECONDS,
  type AuthSession,
  type JwtHeader,
  type JwtPayload,
  type PublicUser,
  type User,
} from '../shared/localPersistenceTypes';
import {
  clearAuthToken,
  loadAuthToken,
  loadUsersMap,
  saveAuthToken,
  saveBalanceSnapshot,
  saveUsersMap,
  type StorageLike,
} from './storage';

const PROTOTYPE_SIG_TAG = 'aviator-prototype-v1';

/** UTF-8 safe Base64URL encoder (works in both browser and Node.js). */
export function base64UrlEncode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** UTF-8 safe Base64URL decoder returning null on malformed input. */
export function base64UrlDecode(segment: string): string | null {
  try {
    if (!segment || !/^[A-Za-z0-9\-_]+$/.test(segment)) return null;
    const padded = segment
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(segment.length / 4) * 4, '=');
    if (typeof atob === 'function') {
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder().decode(bytes);
    }
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/** Non-cryptographic deterministic prototype tag (no hardcoded secret). */
function computePrototypeIntegrityTag(signingInput: string): string {
  let h1 = 0xdeadbeef ^ signingInput.length;
  let h2 = 0x41c6ce57 ^ signingInput.length;
  for (let i = 0; i < signingInput.length; i += 1) {
    const ch = signingInput.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const digest = `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0)
    .toString(16)
    .padStart(8, '0')}${PROTOTYPE_SIG_TAG}`;
  return base64UrlEncode(digest);
}

/** Builds a prototype client-side JWT (`header.payload.signature`). */
export function createMockJwt(
  claims: Omit<JwtPayload, 'iat' | 'exp'>,
  ttlSeconds = DEFAULT_TOKEN_TTL_SECONDS,
  nowMs = Date.now()
): string {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + Math.max(60, Math.floor(ttlSeconds));
  const header: JwtHeader = { alg: 'HS256', typ: 'JWT' };
  const payload: JwtPayload = {
    sub: claims.sub,
    username: claims.username,
    iat,
    exp,
    ...(claims.displayName ? { displayName: claims.displayName } : {}),
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = computePrototypeIntegrityTag(signingInput);
  return `${signingInput}.${signature}`;
}

function isValidJwtPayload(value: unknown): value is JwtPayload {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<JwtPayload>;
  return (
    typeof p.sub === 'string' &&
    p.sub.trim().length > 0 &&
    typeof p.username === 'string' &&
    p.username.trim().length > 0 &&
    typeof p.iat === 'number' &&
    Number.isFinite(p.iat) &&
    typeof p.exp === 'number' &&
    Number.isFinite(p.exp) &&
    p.exp > p.iat
  );
}

/** Decodes a JWT string without throwing; returns null if malformed. */
export function decodeJwt(
  token: string
): { header: JwtHeader; payload: JwtPayload; signature: string; signingInput: string } | null {
  if (typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, signature] = parts;
  if (!encodedHeader || !encodedPayload || !signature) return null;

  const headerJson = base64UrlDecode(encodedHeader);
  const payloadJson = base64UrlDecode(encodedPayload);
  if (!headerJson || !payloadJson) return null;

  try {
    const header = JSON.parse(headerJson) as Partial<JwtHeader>;
    const payload = JSON.parse(payloadJson) as unknown;
    if (header.typ !== 'JWT' || !header.alg || !isValidJwtPayload(payload)) {
      return null;
    }
    return {
      header: { alg: 'HS256', typ: 'JWT' },
      payload,
      signature,
      signingInput: `${encodedHeader}.${encodedPayload}`,
    };
  } catch {
    return null;
  }
}

export function isJwtExpired(payload: JwtPayload, nowMs = Date.now()): boolean {
  const nowSeconds = Math.floor(nowMs / 1000);
  return payload.exp <= nowSeconds;
}

/**
 * Validates JWT structure, prototype integrity signature, and expiration (`exp`).
 * For externally issued backend/Firebase JWTs, use `decodeJwt` + backend verification.
 */
export function verifyMockJwt(token: string, nowMs = Date.now()): JwtPayload | null {
  const decoded = decodeJwt(token);
  if (!decoded) return null;
  const expectedSig = computePrototypeIntegrityTag(decoded.signingInput);
  if (decoded.signature !== expectedSig) return null;
  if (isJwtExpired(decoded.payload, nowMs)) return null;
  return decoded.payload;
}

export function toPublicUser(user: User): PublicUser {
  const { passwordHash: _hash, passwordSalt: _salt, ...safe } = user;
  return safe;
}

function generateSalt(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint8Array(12);
      crypto.getRandomValues(buf);
      return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback below
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Prototype-only salted password digest for standalone client mode.
 * Uses Web Crypto SHA-256 when available with a deterministic fallback for
 * non-secure contexts; NEVER use client-side hashing in production.
 */
export async function hashPasswordPrototype(
  password: string,
  salt = generateSalt()
): Promise<{ hash: string; salt: string }> {
  const input = `${salt}:${password}`;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
      const data = new TextEncoder().encode(input);
      const digestBuf = await crypto.subtle.digest('SHA-256', data);
      const hash = Array.from(new Uint8Array(digestBuf), (b) =>
        b.toString(16).padStart(2, '0')
      ).join('');
      return { hash, salt };
    }
  } catch {
    // Fall through to deterministic prototype digest
  }
  return { hash: computePrototypeIntegrityTag(input), salt };
}

export interface AuthActionResult {
  ok: boolean;
  session?: AuthSession;
  error?: string;
}

export function normalizeUsername(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

/**
 * Registers a local prototype user in `aviator_users_v1`, seeds demo credits,
 * and issues a stored JWT under `aviator_auth_token_v1`.
 *
 * // TODO(production): Replace with `POST /api/auth/register`.
 */
export async function registerLocalUser(
  input: { username: string; password: string; displayName?: string },
  storage?: StorageLike | null,
  nowMs = Date.now()
): Promise<AuthActionResult> {
  const username = normalizeUsername(input.username);
  if (username.length < 3 || username.length > 120) {
    return { ok: false, error: 'Username or email must be between 3 and 120 characters.' };
  }
  if (!input.password || input.password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }

  const users = loadUsersMap(storage);
  const exists = Object.values(users).some((u) => u.username === username);
  if (exists) {
    return { ok: false, error: 'An account with this username already exists.' };
  }

  const { hash, salt } = await hashPasswordPrototype(input.password);
  const userId = `usr_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const displayName = (input.displayName || username.split('@')[0] || 'Pilot').trim().slice(0, 60);

  const user: User = {
    id: userId,
    username,
    displayName,
    passwordHash: hash,
    passwordSalt: salt,
    createdAt: nowMs,
  };

  users[userId] = user;
  saveUsersMap(users, storage);
  saveBalanceSnapshot(userId, DEFAULT_DEMO_BALANCE, storage, nowMs);

  const token = createMockJwt(
    { sub: user.id, username: user.username, displayName: user.displayName },
    DEFAULT_TOKEN_TTL_SECONDS,
    nowMs
  );
  saveAuthToken(token, storage);

  const payload = decodeJwt(token)!.payload;
  return {
    ok: true,
    session: {
      token,
      user: toPublicUser(user),
      payload,
      isAuthenticated: true,
    },
  };
}

/**
 * Authenticates a user against `aviator_users_v1` and stores a fresh JWT
 * under `aviator_auth_token_v1`.
 *
 * // TODO(production): Replace with `POST /api/auth/login`.
 */
export async function loginLocalUser(
  input: { username: string; password: string },
  storage?: StorageLike | null,
  nowMs = Date.now()
): Promise<AuthActionResult> {
  const username = normalizeUsername(input.username);
  if (!username || !input.password) {
    return { ok: false, error: 'Enter both your username and password.' };
  }

  const users = loadUsersMap(storage);
  const match = Object.values(users).find((u) => u.username === username);
  if (!match) {
    return { ok: false, error: 'Invalid username or password.' };
  }

  const { hash } = await hashPasswordPrototype(input.password, match.passwordSalt);
  if (hash !== match.passwordHash) {
    return { ok: false, error: 'Invalid username or password.' };
  }

  const token = createMockJwt(
    { sub: match.id, username: match.username, displayName: match.displayName },
    DEFAULT_TOKEN_TTL_SECONDS,
    nowMs
  );
  saveAuthToken(token, storage);

  const payload = decodeJwt(token)!.payload;
  return {
    ok: true,
    session: {
      token,
      user: toPublicUser(match),
      payload,
      isAuthenticated: true,
    },
  };
}

/**
 * Restores and validates the active JWT from `aviator_auth_token_v1`.
 * Expired or malformed tokens are cleared immediately.
 */
export function restoreAuthSession(
  storage?: StorageLike | null,
  nowMs = Date.now()
): { session: AuthSession | null; reason?: 'missing' | 'expired' | 'malformed' } {
  const token = loadAuthToken(storage);
  if (!token) return { session: null, reason: 'missing' };

  const decoded = decodeJwt(token);
  if (!decoded) {
    clearAuthToken(storage);
    return { session: null, reason: 'malformed' };
  }

  if (isJwtExpired(decoded.payload, nowMs)) {
    clearAuthToken(storage);
    return { session: null, reason: 'expired' };
  }

  // Ensure prototype-issued tokens still match their integrity tag
  const verifiedPayload = verifyMockJwt(token, nowMs);
  if (!verifiedPayload) {
    clearAuthToken(storage);
    return { session: null, reason: 'malformed' };
  }

  const users = loadUsersMap(storage);
  const storedUser = users[verifiedPayload.sub];
  const publicUser: PublicUser = storedUser
    ? toPublicUser(storedUser)
    : {
        id: verifiedPayload.sub,
        username: verifiedPayload.username,
        displayName:
          verifiedPayload.displayName || verifiedPayload.username.split('@')[0] || 'Pilot',
        createdAt: verifiedPayload.iat * 1000,
      };

  return {
    session: {
      token,
      user: publicUser,
      payload: verifiedPayload,
      isAuthenticated: true,
    },
  };
}

/**
 * Refreshes a valid prototype session token with a new expiration window.
 *
 * // TODO(production): Replace with `POST /api/auth/refresh` using an HttpOnly refresh cookie.
 */
export function refreshLocalSession(
  storage?: StorageLike | null,
  ttlSeconds = DEFAULT_TOKEN_TTL_SECONDS,
  nowMs = Date.now()
): AuthActionResult {
  const restored = restoreAuthSession(storage, nowMs);
  if (!restored.session) {
    return { ok: false, error: 'Session expired. Please sign in again.' };
  }

  const nextToken = createMockJwt(
    {
      sub: restored.session.user.id,
      username: restored.session.user.username,
      displayName: restored.session.user.displayName,
    },
    ttlSeconds,
    nowMs
  );
  saveAuthToken(nextToken, storage);

  const payload = decodeJwt(nextToken)!.payload;
  return {
    ok: true,
    session: {
      ...restored.session,
      token: nextToken,
      payload,
    },
  };
}

/**
 * Issues and persists a prototype JWT mirroring an already-verified external identity
 * (e.g., Firebase Auth sign-in) so `aviator_auth_token_v1` stays synchronized across reloads.
 */
export function issueExternalSessionToken(
  user: { id: string; username: string; displayName: string },
  storage?: StorageLike | null,
  nowMs = Date.now()
): AuthSession {
  const token = createMockJwt(
    {
      sub: user.id,
      username: normalizeUsername(user.username || user.id),
      displayName: user.displayName || 'Pilot',
    },
    DEFAULT_TOKEN_TTL_SECONDS,
    nowMs
  );
  saveAuthToken(token, storage);
  const payload = decodeJwt(token)!.payload;
  return {
    token,
    user: {
      id: user.id,
      username: payload.username,
      displayName: payload.displayName || 'Pilot',
      createdAt: nowMs,
    },
    payload,
    isAuthenticated: true,
  };
}

/** Clears the persisted JWT token (`aviator_auth_token_v1`). */
export function logoutLocalSession(storage?: StorageLike | null): void {
  clearAuthToken(storage);
}
