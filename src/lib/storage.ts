import {
  DEFAULT_DEMO_BALANCE,
  MAX_BET_HISTORY_ENTRIES,
  STORAGE_KEYS,
  getUserBalanceKey,
  getUserHistoryKey,
  type AppSettings,
  type BalanceSnapshot,
  type BetRecord,
  type BetStatus,
  type User,
} from '../shared/localPersistenceTypes';

/** Minimal Storage interface so unit tests can inject an in-memory map cleanly. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const VALID_BET_STATUSES = new Set<BetStatus>(['pending', 'won', 'lost', 'cancelled']);

function resolveStorage(injected?: StorageLike | null): StorageLike | null {
  if (injected !== undefined) return injected;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Access can throw in restricted iframes or strict privacy modes
  }
  return null;
}

/** Rounds currency amounts to 2 decimal places to prevent floating-point drift. */
export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function getDefaultSettings(): AppSettings {
  return {
    soundEnabled: true,
    musicEnabled: true,
    muted: false,
    autoCashoutEnabled: false,
    autoCashoutDefault: 2.0,
  };
}

export function getDefaultBalanceSnapshot(initialBalance = DEFAULT_DEMO_BALANCE): BalanceSnapshot {
  return {
    balance: Math.max(0, roundCurrency(initialBalance)),
    updatedAt: Date.now(),
  };
}

/** Safely parses JSON from localStorage, returning `fallback` on missing or corrupted data. */
export function readStorage<T>(
  key: string,
  fallback: T,
  validator?: (value: unknown) => value is T,
  storage?: StorageLike | null
): T {
  const store = resolveStorage(storage);
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (validator && !validator(parsed)) return fallback;
    return parsed as T;
  } catch {
    // Gracefully recover from corrupted JSON without throwing
    return fallback;
  }
}

/** Safely serializes JSON to localStorage; returns false when storage is unavailable or full. */
export function writeStorage<T>(
  key: string,
  value: T,
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // Ignore QuotaExceededError or private-mode write failures
    return false;
  }
}

/** Safely removes a key from localStorage. */
export function removeStorage(key: string, storage?: StorageLike | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Reads the raw JWT string stored under `aviator_auth_token_v1`. */
export function loadAuthToken(storage?: StorageLike | null): string | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(STORAGE_KEYS.AUTH_TOKEN);
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/** Writes the active JWT string under `aviator_auth_token_v1`. */
export function saveAuthToken(token: string, storage?: StorageLike | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(STORAGE_KEYS.AUTH_TOKEN, token.trim());
    return true;
  } catch {
    return false;
  }
}

/** Clears the active JWT token from `aviator_auth_token_v1`. */
export function clearAuthToken(storage?: StorageLike | null): boolean {
  return removeStorage(STORAGE_KEYS.AUTH_TOKEN, storage);
}

function isValidUserRecord(value: unknown): value is User {
  if (!value || typeof value !== 'object') return false;
  const u = value as Partial<User>;
  return (
    typeof u.id === 'string' &&
    u.id.length > 0 &&
    typeof u.username === 'string' &&
    u.username.length > 0 &&
    typeof u.displayName === 'string' &&
    typeof u.passwordHash === 'string' &&
    typeof u.passwordSalt === 'string' &&
    typeof u.createdAt === 'number' &&
    Number.isFinite(u.createdAt)
  );
}

/** Loads the registered user map from `aviator_users_v1`, skipping malformed entries. */
export function loadUsersMap(storage?: StorageLike | null): Record<string, User> {
  const raw = readStorage<Record<string, unknown>>(STORAGE_KEYS.USERS, {}, undefined, storage);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: Record<string, User> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (isValidUserRecord(entry) && key === entry.id) {
      clean[key] = entry;
    }
  }
  return clean;
}

/** Persists the registered user map under `aviator_users_v1`. */
export function saveUsersMap(
  users: Record<string, User>,
  storage?: StorageLike | null
): boolean {
  return writeStorage(STORAGE_KEYS.USERS, users, storage);
}

function isValidBalanceSnapshot(value: unknown): value is BalanceSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snap = value as Partial<BalanceSnapshot>;
  return (
    typeof snap.balance === 'number' &&
    Number.isFinite(snap.balance) &&
    snap.balance >= 0 &&
    typeof snap.updatedAt === 'number' &&
    Number.isFinite(snap.updatedAt)
  );
}

/** Loads a user's persisted wallet balance snapshot (`aviator_balance_v1_<userId>`). */
export function loadBalanceSnapshot(
  userId: string,
  storage?: StorageLike | null,
  fallbackBalance = DEFAULT_DEMO_BALANCE
): BalanceSnapshot {
  const key = getUserBalanceKey(userId);
  const parsed = readStorage<unknown>(key, null, undefined, storage);
  if (isValidBalanceSnapshot(parsed)) {
    return {
      balance: roundCurrency(parsed.balance),
      updatedAt: parsed.updatedAt,
    };
  }
  return getDefaultBalanceSnapshot(fallbackBalance);
}

/** Persists a user's wallet balance rounded to 2 decimal places (`aviator_balance_v1_<userId>`). */
export function saveBalanceSnapshot(
  userId: string,
  balance: number,
  storage?: StorageLike | null,
  updatedAt = Date.now()
): BalanceSnapshot {
  const snapshot: BalanceSnapshot = {
    balance: Math.max(0, roundCurrency(balance)),
    updatedAt,
  };
  writeStorage(getUserBalanceKey(userId), snapshot, storage);
  return snapshot;
}

function isValidBetRecord(value: unknown): value is BetRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<BetRecord>;
  return (
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.roundId === 'string' &&
    r.roundId.length > 0 &&
    (r.panelIndex === 0 || r.panelIndex === 1) &&
    typeof r.betAmount === 'number' &&
    Number.isFinite(r.betAmount) &&
    r.betAmount >= 0 &&
    typeof r.multiplier === 'number' &&
    Number.isFinite(r.multiplier) &&
    r.multiplier >= 0 &&
    typeof r.payout === 'number' &&
    Number.isFinite(r.payout) &&
    r.payout >= 0 &&
    typeof r.status === 'string' &&
    VALID_BET_STATUSES.has(r.status as BetStatus) &&
    typeof r.timestamp === 'number' &&
    Number.isFinite(r.timestamp)
  );
}

/** Loads up to the latest 50 bet records (`aviator_history_v1_<userId>`). */
export function loadBetHistory(
  userId: string,
  storage?: StorageLike | null
): BetRecord[] {
  const parsed = readStorage<unknown>(getUserHistoryKey(userId), [], undefined, storage);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isValidBetRecord)
    .map((entry) => ({
      ...entry,
      betAmount: roundCurrency(entry.betAmount),
      multiplier: roundCurrency(entry.multiplier),
      payout: roundCurrency(entry.payout),
    }))
    .slice(0, MAX_BET_HISTORY_ENTRIES);
}

/** Persists a bounded bet history (max 50 latest entries) under `aviator_history_v1_<userId>`. */
export function saveBetHistory(
  userId: string,
  history: BetRecord[],
  storage?: StorageLike | null
): BetRecord[] {
  const bounded = history
    .filter(isValidBetRecord)
    .map((entry) => ({
      ...entry,
      betAmount: roundCurrency(entry.betAmount),
      multiplier: roundCurrency(entry.multiplier),
      payout: roundCurrency(entry.payout),
    }))
    .slice(0, MAX_BET_HISTORY_ENTRIES);
  writeStorage(getUserHistoryKey(userId), bounded, storage);
  return bounded;
}

/** Loads non-sensitive UI preferences from `aviator_settings_v1`, merging with defaults. */
export function loadAppSettings(storage?: StorageLike | null): AppSettings {
  const defaults = getDefaultSettings();
  const parsed = readStorage<unknown>(STORAGE_KEYS.SETTINGS, null, undefined, storage);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return defaults;
  }
  const s = parsed as Partial<AppSettings>;
  const rawAutoCashout =
    typeof s.autoCashoutDefault === 'number' && Number.isFinite(s.autoCashoutDefault)
      ? Math.min(1000, Math.max(1.01, roundCurrency(s.autoCashoutDefault)))
      : defaults.autoCashoutDefault;

  return {
    soundEnabled: typeof s.soundEnabled === 'boolean' ? s.soundEnabled : defaults.soundEnabled,
    musicEnabled: typeof s.musicEnabled === 'boolean' ? s.musicEnabled : defaults.musicEnabled,
    muted: typeof s.muted === 'boolean' ? s.muted : defaults.muted,
    autoCashoutEnabled:
      typeof s.autoCashoutEnabled === 'boolean'
        ? s.autoCashoutEnabled
        : defaults.autoCashoutEnabled,
    autoCashoutDefault: rawAutoCashout,
  };
}

/** Persists UI preferences safely under `aviator_settings_v1`. */
export function saveAppSettings(
  settings: Partial<AppSettings>,
  storage?: StorageLike | null
): AppSettings {
  const merged: AppSettings = {
    ...loadAppSettings(storage),
    ...settings,
  };
  merged.autoCashoutDefault = Math.min(
    1000,
    Math.max(1.01, roundCurrency(merged.autoCashoutDefault))
  );
  writeStorage(STORAGE_KEYS.SETTINGS, merged, storage);
  return merged;
}
