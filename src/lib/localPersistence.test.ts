import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_BET_HISTORY_ENTRIES,
  STORAGE_KEYS,
  getUserBalanceKey,
  getUserHistoryKey,
} from '../shared/localPersistenceTypes';
import {
  createMockJwt,
  decodeJwt,
  isJwtExpired,
  loginLocalUser,
  logoutLocalSession,
  refreshLocalSession,
  registerLocalUser,
  restoreAuthSession,
  verifyMockJwt,
} from './auth';
import {
  cancelBetAction,
  cashOutAction,
  depositDemoCreditsAction,
  hydrateWalletState,
  placeBetAction,
  resetBalanceAction,
  settleLostBetAction,
} from './localWalletEngine';
import {
  loadAppSettings,
  loadAuthToken,
  loadBalanceSnapshot,
  loadBetHistory,
  roundCurrency,
  saveAppSettings,
  saveBetHistory,
  type StorageLike,
} from './storage';

function createMemoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('storage safely recovers from missing/corrupted JSON and enforces rounding', () => {
  const store = createMemoryStorage();
  store.setItem(STORAGE_KEYS.SETTINGS, '{not-valid-json');
  store.setItem(getUserBalanceKey('u1'), 'corrupted');
  store.setItem(getUserHistoryKey('u1'), '{"not":"an array"}');

  assert.equal(roundCurrency(0.1 + 0.2), 0.3);
  assert.equal(roundCurrency(100 * 1.335), 133.5);
  assert.deepEqual(loadAppSettings(store).soundEnabled, true);
  assert.equal(loadBalanceSnapshot('u1', store).balance, 1000);
  assert.deepEqual(loadBetHistory('u1', store), []);

  const savedSettings = saveAppSettings({ soundEnabled: false, autoCashoutDefault: 2.555 }, store);
  assert.equal(savedSettings.soundEnabled, false);
  assert.equal(savedSettings.autoCashoutDefault, 2.56);
});

test('JWT creation, decoding, expiry, and tamper rejection', () => {
  const nowMs = 1_800_000_000_000;
  const token = createMockJwt({ sub: 'usr_1', username: 'pilot@example.com' }, 3600, nowMs);
  assert.equal(token.split('.').length, 3);

  const decoded = decodeJwt(token);
  assert.ok(decoded);
  assert.equal(decoded.payload.sub, 'usr_1');
  assert.equal(decoded.payload.username, 'pilot@example.com');
  assert.equal(decoded.payload.iat, Math.floor(nowMs / 1000));
  assert.equal(decoded.payload.exp, Math.floor(nowMs / 1000) + 3600);
  assert.equal(isJwtExpired(decoded.payload, nowMs + 1000), false);
  assert.equal(isJwtExpired(decoded.payload, nowMs + 3601_000), true);

  assert.ok(verifyMockJwt(token, nowMs + 1000));
  assert.equal(verifyMockJwt(token, nowMs + 4000_000), null);

  // Tampering with payload segment fails verification
  const [h, , s] = token.split('.');
  assert.equal(verifyMockJwt(`${h}.eyJzdWIiOiJoYWNrZWQifQ.${s}`, nowMs), null);
  assert.equal(decodeJwt('not-a-jwt'), null);
});

test('register, login, duplicate guard, restore, expiry cleanup, refresh, and logout', async () => {
  const store = createMemoryStorage();
  const t0 = 1_800_000_000_000;

  const reg = await registerLocalUser(
    { username: 'AviatorFan', password: 'password123', displayName: 'Ace Pilot' },
    store,
    t0
  );
  assert.equal(reg.ok, true);
  assert.ok(reg.session);
  assert.equal(loadAuthToken(store), reg.session.token);
  assert.equal(loadBalanceSnapshot(reg.session.user.id, store).balance, 1000);

  // Duplicate username rejected
  const dup = await registerLocalUser(
    { username: 'aviatorfan', password: 'otherpassword' },
    store,
    t0
  );
  assert.equal(dup.ok, false);

  // Wrong password rejected
  const badLogin = await loginLocalUser(
    { username: 'aviatorfan', password: 'wrongpassword' },
    store,
    t0
  );
  assert.equal(badLogin.ok, false);

  // Valid login restores token
  const login = await loginLocalUser(
    { username: 'aviatorfan', password: 'password123' },
    store,
    t0 + 5000
  );
  assert.equal(login.ok, true);

  // Restore valid session
  const restored = restoreAuthSession(store, t0 + 10_000);
  assert.ok(restored.session);
  assert.equal(restored.session.user.username, 'aviatorfan');

  // Refresh extends expiration
  const refreshed = refreshLocalSession(store, 7200, t0 + 20_000);
  assert.equal(refreshed.ok, true);
  assert.ok(refreshed.session);

  // Expired token is automatically cleared on restore
  const expiredRestore = restoreAuthSession(store, t0 + 20_000 + 8000_000);
  assert.equal(expiredRestore.session, null);
  assert.equal(expiredRestore.reason, 'expired');
  assert.equal(loadAuthToken(store), null);

  // Malformed token is automatically cleared on restore
  store.setItem(STORAGE_KEYS.AUTH_TOKEN, 'bad.token.here');
  const malformedRestore = restoreAuthSession(store, t0);
  assert.equal(malformedRestore.session, null);
  assert.equal(malformedRestore.reason, 'malformed');
  assert.equal(loadAuthToken(store), null);

  // Logout clears token
  store.setItem(STORAGE_KEYS.AUTH_TOKEN, createMockJwt({ sub: 'x', username: 'x' }, 3600, t0));
  logoutLocalSession(store);
  assert.equal(loadAuthToken(store), null);
});

test('wallet guards reject invalid bets, double-bets, double-cashouts, and preserve rounding', () => {
  const store = createMemoryStorage();
  let state = hydrateWalletState('user_42', store, 500);
  assert.equal(state.balance, 500);

  // Invalid bets rejected
  assert.equal(placeBetAction(state, { roundId: 'r1', panelIndex: 0, amount: 0 }, store).ok, false);
  assert.equal(placeBetAction(state, { roundId: 'r1', panelIndex: 0, amount: -50 }, store).ok, false);
  assert.equal(placeBetAction(state, { roundId: 'r1', panelIndex: 0, amount: Number.NaN }, store).ok, false);
  assert.equal(placeBetAction(state, { roundId: 'r1', panelIndex: 0, amount: 999 }, store).ok, false);

  // Valid bet deducts & persists
  const bet1 = placeBetAction(state, { roundId: 'r1', panelIndex: 0, amount: 100.25 }, store);
  assert.equal(bet1.ok, true);
  state = bet1.state;
  assert.equal(state.balance, 399.75);

  // Double-bet in same round slot rejected
  assert.equal(placeBetAction(state, { roundId: 'r1', panelIndex: 0, amount: 50 }, store).ok, false);

  // Second slot in same round allowed
  const bet2 = placeBetAction(state, { roundId: 'r1', panelIndex: 1, amount: 50 }, store);
  assert.equal(bet2.ok, true);
  state = bet2.state;
  assert.equal(state.balance, 349.75);

  // Cash out slot 0
  const cash1 = cashOutAction(state, { roundId: 'r1', panelIndex: 0, multiplier: 2.0 }, store);
  assert.equal(cash1.ok, true);
  state = cash1.state;
  assert.equal(state.balance, 550.25);
  assert.equal(cash1.record?.status, 'won');
  assert.equal(cash1.record?.payout, 200.5);

  // Double cashout rejected
  assert.equal(cashOutAction(state, { roundId: 'r1', panelIndex: 0, multiplier: 2.5 }, store).ok, false);

  // Cancel slot 1 refunds stake
  const cancel2 = cancelBetAction(state, { roundId: 'r1', panelIndex: 1 }, store);
  assert.equal(cancel2.ok, true);
  state = cancel2.state;
  assert.equal(state.balance, 600.25);

  // Lost bet settles cleanly
  const bet3 = placeBetAction(state, { roundId: 'r2', panelIndex: 0, amount: 100 }, store);
  state = bet3.state;
  const lost3 = settleLostBetAction(state, { roundId: 'r2', panelIndex: 0, crashMultiplier: 1.12 }, store);
  assert.equal(lost3.ok, true);
  state = lost3.state;
  assert.equal(lost3.record?.status, 'lost');
  assert.equal(state.balance, 500.25);

  // Deposit demo credits & reset
  const dep = depositDemoCreditsAction(state, 250.5, store);
  assert.equal(dep.ok, true);
  assert.equal(dep.state.balance, 750.75);
  assert.equal(depositDemoCreditsAction(dep.state, -10, store).ok, false);

  // Mid-round reload clears activeRoundBets while preserving exact saved balance & history
  const activeMidRound = placeBetAction(dep.state, { roundId: 'r3', panelIndex: 0, amount: 25.75 }, store);
  const reloaded = hydrateWalletState('user_42', store);
  assert.equal(reloaded.balance, 725);
  assert.deepEqual(reloaded.activeRoundBets, {});
  assert.ok(reloaded.history.length > 0);
  assert.equal(activeMidRound.ok, true);

  const reset = resetBalanceAction(reloaded, 1000, store);
  assert.equal(reset.ok, true);
  assert.equal(reset.state.balance, 1000);
  assert.deepEqual(reset.state.activeRoundBets, {});
});

test('bet history strictly caps at latest 50 entries', () => {
  const store = createMemoryStorage();
  const many = Array.from({ length: 65 }, (_, i) => ({
    id: `b_${i}`,
    roundId: `r_${i}`,
    panelIndex: (i % 2) as 0 | 1,
    betAmount: 10,
    multiplier: 1.5,
    payout: 15,
    status: 'won' as const,
    timestamp: 1000 + i,
  }));
  const saved = saveBetHistory('u_cap', many, store);
  assert.equal(saved.length, MAX_BET_HISTORY_ENTRIES);
  assert.equal(loadBetHistory('u_cap', store).length, MAX_BET_HISTORY_ENTRIES);
  assert.equal(saved[0].id, 'b_0');
});
