import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapFirebaseAuthError,
  normalizeEmail,
  validateEmailLoginRequest,
  validateEmailRegisterRequest,
  validatePassword,
} from './authLogic.ts';

test('normalizeEmail validates emails and rejects phone numbers', () => {
  const phone = normalizeEmail('9876543210');
  assert.equal(phone.valid, false);
  assert.match(phone.error || '', /email address only/i);

  const phoneIntl = normalizeEmail('+91 98765 43210');
  assert.equal(phoneIntl.valid, false);
  assert.match(phoneIntl.error || '', /email address only/i);

  const ok = normalizeEmail('  Pilot.User@Example.COM ');
  assert.equal(ok.valid, true);
  assert.equal(ok.email, 'pilot.user@example.com');

  assert.equal(normalizeEmail('').valid, false);
  assert.equal(normalizeEmail('not-an-email').valid, false);
  assert.equal(normalizeEmail('a@b').valid, false);
});

test('validatePassword enforces non-empty on login and 6+ chars on register', () => {
  assert.equal(validatePassword('', 'login').valid, false);
  assert.equal(validatePassword('1234', 'login').valid, true);
  assert.equal(validatePassword('12345', 'register').valid, false);
  assert.equal(validatePassword('123456', 'register').valid, true);
  assert.equal(validatePassword('a'.repeat(129), 'register').valid, false);
});

test('validateEmailLoginRequest and validateEmailRegisterRequest validate strictly', () => {
  assert.equal(
    validateEmailLoginRequest({ email: '9876543210', password: 'secret' }).valid,
    false
  );
  assert.equal(
    validateEmailLoginRequest({ email: 'pilot@example.com', password: '' }).valid,
    false
  );
  const loginOk = validateEmailLoginRequest({
    email: 'Pilot@Example.com',
    password: 'secret',
  });
  assert.equal(loginOk.valid, true);
  assert.equal(loginOk.email, 'pilot@example.com');

  assert.equal(
    validateEmailRegisterRequest({
      name: 'A',
      email: 'pilot@example.com',
      password: 'secret',
      confirmPassword: 'secret',
    }).valid,
    false
  );
  assert.equal(
    validateEmailRegisterRequest({
      name: 'Ranjan Kumar',
      email: '9876543210',
      password: 'secret',
      confirmPassword: 'secret',
    }).valid,
    false
  );
  assert.equal(
    validateEmailRegisterRequest({
      name: 'Ranjan Kumar',
      email: 'ranjan@example.com',
      password: '123',
      confirmPassword: '123',
    }).valid,
    false
  );
  const missingConfirm = validateEmailRegisterRequest({
    name: 'Ranjan Kumar',
    email: 'ranjan@example.com',
    password: 'secret',
    confirmPassword: '',
  });
  assert.equal(missingConfirm.valid, false);
  assert.match(missingConfirm.error || '', /confirm/i);

  const mismatch = validateEmailRegisterRequest({
    name: 'Ranjan Kumar',
    email: 'ranjan@example.com',
    password: 'secret',
    confirmPassword: 'different',
  });
  assert.equal(mismatch.valid, false);
  assert.match(mismatch.error || '', /do not match/i);

  const regOk = validateEmailRegisterRequest({
    name: '  Ranjan   Kumar ',
    email: 'Ranjan@Example.com',
    password: 'secret',
    confirmPassword: 'secret',
  });
  assert.equal(regOk.valid, true);
  assert.equal(regOk.name, 'Ranjan Kumar');
  assert.equal(regOk.email, 'ranjan@example.com');
});

test('mapFirebaseAuthError returns clear messages for Firebase Email/Password codes', () => {
  assert.match(
    mapFirebaseAuthError({ code: 'auth/operation-not-allowed' }),
    /Email\/Password/i
  );
  assert.match(
    mapFirebaseAuthError({ code: 'auth/invalid-credential' }),
    /Invalid email or password/i
  );
  assert.match(
    mapFirebaseAuthError({ code: 'auth/email-already-in-use' }),
    /already exists/i
  );
  assert.match(
    mapFirebaseAuthError({ code: 'auth/weak-password' }),
    /6 characters/i
  );
});
