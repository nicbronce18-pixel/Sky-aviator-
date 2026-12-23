import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getInitialBootPhase,
  shouldAllowFirestoreBalanceWrite,
  shouldAutoEnterGame,
  shouldMountGameSurface,
  transitionBootPhase,
} from './bootFlowLogic';

test('getInitialBootPhase always opens on login screen by default', () => {
  assert.equal(getInitialBootPhase(''), 'auth');
  assert.equal(getInitialBootPhase('?ref=ABC123'), 'auth');
  assert.equal(getInitialBootPhase('?autostart=0'), 'auth');
});

test('getInitialBootPhase honors autostart=1 for direct testing', () => {
  assert.equal(getInitialBootPhase('?autostart=1'), 'game');
  assert.equal(getInitialBootPhase('?foo=bar&autostart=1'), 'game');
});

test('transitionBootPhase enforces Login -> Aviator Loading -> Game sequence', () => {
  assert.equal(transitionBootPhase('auth', 'AUTHENTICATED'), 'loading');
  assert.equal(transitionBootPhase('auth', 'LOADING_COMPLETE'), 'auth');
  assert.equal(transitionBootPhase('loading', 'LOADING_COMPLETE'), 'game');
  assert.equal(transitionBootPhase('loading', 'AUTHENTICATED'), 'loading');
  assert.equal(transitionBootPhase('game', 'AUTHENTICATED'), 'game');
});

test('transitionBootPhase skips login directly to game on SESSION_RESTORED', () => {
  assert.equal(transitionBootPhase('auth', 'SESSION_RESTORED'), 'game');
  assert.equal(transitionBootPhase('loading', 'SESSION_RESTORED'), 'loading');
  assert.equal(transitionBootPhase('game', 'SESSION_RESTORED'), 'game');
});

test('transitionBootPhase returns to Login screen on sign out from any state', () => {
  assert.equal(transitionBootPhase('game', 'SIGNED_OUT'), 'auth');
  assert.equal(transitionBootPhase('loading', 'SIGNED_OUT'), 'auth');
  assert.equal(transitionBootPhase('auth', 'SIGNED_OUT'), 'auth');
});

test('shouldAutoEnterGame keeps active session logged in until explicit sign out', () => {
  assert.equal(
    shouldAutoEnterGame({ hasUser: true, explicitlySignedOut: false, bootPhase: 'auth' }),
    true
  );
  assert.equal(
    shouldAutoEnterGame({ hasUser: true, explicitlySignedOut: true, bootPhase: 'auth' }),
    false
  );
  assert.equal(
    shouldAutoEnterGame({ hasUser: false, explicitlySignedOut: false, bootPhase: 'auth' }),
    false
  );
  assert.equal(
    shouldAutoEnterGame({ hasUser: true, explicitlySignedOut: false, bootPhase: 'loading' }),
    false
  );
});

test('shouldAllowFirestoreBalanceWrite blocks stale identify zeros from wiping saved balances', () => {
  assert.equal(
    shouldAllowFirestoreBalanceWrite({
      emailVerified: true,
      firestoreLoaded: true,
      incomingBalance: 0,
      knownBalance: 5138,
      source: 'identify',
    }),
    false
  );
  assert.equal(
    shouldAllowFirestoreBalanceWrite({
      emailVerified: true,
      firestoreLoaded: false,
      incomingBalance: 0,
      knownBalance: 0,
      source: 'mutation',
    }),
    false
  );
  assert.equal(
    shouldAllowFirestoreBalanceWrite({
      emailVerified: false,
      firestoreLoaded: true,
      incomingBalance: 500,
      knownBalance: 0,
      source: 'mutation',
    }),
    false
  );
  assert.equal(
    shouldAllowFirestoreBalanceWrite({
      emailVerified: true,
      firestoreLoaded: true,
      incomingBalance: 5200,
      knownBalance: 5138,
      source: 'mutation',
    }),
    true
  );
  assert.equal(
    shouldAllowFirestoreBalanceWrite({
      emailVerified: true,
      firestoreLoaded: true,
      incomingBalance: 0,
      knownBalance: 100,
      source: 'mutation',
    }),
    true
  );
});

test('shouldMountGameSurface keeps game hidden during auth and mounts for loading/game', () => {
  assert.equal(shouldMountGameSurface('auth'), false);
  assert.equal(shouldMountGameSurface('loading'), true);
  assert.equal(shouldMountGameSurface('game'), true);
});
