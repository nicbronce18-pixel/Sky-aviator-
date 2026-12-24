/**
 * Strongly typed schemas and versioned storage keys for client-side
 * JWT authentication, wallet balance, bet history, and UI preferences.
 */

export const STORAGE_KEYS = {
  /** Active JWT token string (header.payload.signature). */
  AUTH_TOKEN: 'aviator_auth_token_v1',
  /** Map of registered user records keyed by user ID. */
  USERS: 'aviator_users_v1',
  /** Key prefix for per-user wallet balance snapshot. */
  BALANCE_PREFIX: 'aviator_balance_v1_',
  /** Key prefix for per-user bounded bet history array. */
  HISTORY_PREFIX: 'aviator_history_v1_',
  /** Non-sensitive UI preferences (sound, music, auto-cashout default). */
  SETTINGS: 'aviator_settings_v1',
} as const;

export const MAX_BET_HISTORY_ENTRIES = 50;
export const DEFAULT_DEMO_BALANCE = 1000.0;
export const DEFAULT_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

/** Sanitizes userId segments before embedding inside localStorage keys. */
export function sanitizeStorageSegment(rawId: string): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'guest';
}

export function getUserBalanceKey(userId: string): string {
  return `${STORAGE_KEYS.BALANCE_PREFIX}${sanitizeStorageSegment(userId)}`;
}

export function getUserHistoryKey(userId: string): string {
  return `${STORAGE_KEYS.HISTORY_PREFIX}${sanitizeStorageSegment(userId)}`;
}

/** Full persisted user record stored under `aviator_users_v1`. */
export interface User {
  id: string;
  username: string;
  displayName: string;
  /**
   * Prototype-only salted hash (NEVER store raw passwords in production;
   * production auth must verify credentials on the backend with Argon2id/bcrypt).
   */
  passwordHash: string;
  passwordSalt: string;
  createdAt: number;
}

/** Safe user representation exposed to UI state (excludes hash & salt). */
export type PublicUser = Omit<User, 'passwordHash' | 'passwordSalt'>;

export interface JwtHeader {
  alg: 'HS256';
  typ: 'JWT';
}

export interface JwtPayload {
  /** Subject: unique user ID. */
  sub: string;
  /** Canonical lowercase username (or email). */
  username: string;
  /** Issued-at timestamp in Unix seconds. */
  iat: number;
  /** Expiration timestamp in Unix seconds. */
  exp: number;
  /** Optional display name for immediate UI hydration. */
  displayName?: string;
}

export interface AuthSession {
  token: string;
  user: PublicUser;
  payload: JwtPayload;
  isAuthenticated: boolean;
}

export type BetStatus = 'pending' | 'won' | 'lost' | 'cancelled';

export interface BetRecord {
  id: string;
  roundId: string;
  panelIndex: 0 | 1;
  betAmount: number;
  multiplier: number;
  payout: number;
  status: BetStatus;
  timestamp: number;
}

export interface BalanceSnapshot {
  balance: number;
  updatedAt: number;
}

export interface ActiveBetSlot {
  id: string;
  roundId: string;
  panelIndex: 0 | 1;
  betAmount: number;
  placedAt: number;
  cashedOut: boolean;
}

export interface WalletState {
  userId: string;
  balance: number;
  updatedAt: number;
  /** Ephemeral in-memory active bets for the current round (reset cleanly on reload). */
  activeRoundBets: Record<string, ActiveBetSlot>;
  history: BetRecord[];
  lastError: string | null;
}

export interface AppSettings {
  soundEnabled: boolean;
  musicEnabled: boolean;
  muted: boolean;
  autoCashoutEnabled: boolean;
  autoCashoutDefault: number;
}

export interface WalletActionResult {
  ok: boolean;
  state: WalletState;
  error?: string;
  record?: BetRecord;
}
