import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePayout,
  computeCrashMultiplierFromHex,
  elapsedMsForMultiplier,
  getMultiplierTier,
  multiplierAtElapsedMs,
  verifyProvablyFairRound,
} from './aviatorMath';
import {
  calculateWithdrawalQuote,
  generateReferenceCode,
  hashSecurityPin,
  isValidPinFormat,
  validateDepositAmount,
  validateWithdrawalDestination,
} from './cashierRules';

test('multiplierAtElapsedMs starts at 1.00x and grows monotonically', () => {
  assert.equal(multiplierAtElapsedMs(0), 1.0);
  const m1 = multiplierAtElapsedMs(5000);
  const m2 = multiplierAtElapsedMs(15000);
  assert.ok(m1 > 1.0 && m1 < m2);
  const elapsedFor2x = elapsedMsForMultiplier(2.0);
  assert.ok(multiplierAtElapsedMs(elapsedFor2x) >= 2.0);
});

test('computeCrashMultiplierFromHex is deterministic and respects instant crash & bounds', () => {
  // 0x0000000000032 = 50 -> 50 % 50 === 0 -> instant 1.00x
  assert.equal(computeCrashMultiplierFromHex('0000000000032abcdef'), 1.0);
  // Non-multiple of 50 produces >= 1.00x
  const mult = computeCrashMultiplierFromHex('8000000000001abcdef');
  assert.ok(mult >= 1.9 && mult <= 2.1);
});

test('verifyProvablyFairRound reproduces exact crash multiplier and hash', async () => {
  const result = await verifyProvablyFairRound(
    'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    'aerovault-public-client-seed',
    42
  );
  assert.equal(result.serverSeedHash.length, 64);
  assert.ok(result.crashMultiplier >= 1.0);
  const second = await verifyProvablyFairRound(
    'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    'aerovault-public-client-seed',
    42
  );
  assert.equal(result.crashMultiplier, second.crashMultiplier);
  assert.equal(result.serverSeedHash, second.serverSeedHash);
});

test('calculatePayout and getMultiplierTier compute accurate currency and tiers', () => {
  assert.equal(calculatePayout(25, 2.34), 58.5);
  assert.equal(calculatePayout(0, 2.5), 0);
  assert.equal(getMultiplierTier(1.45), 'low');
  assert.equal(getMultiplierTier(4.2), 'medium');
  assert.equal(getMultiplierTier(15.0), 'high');
  assert.equal(getMultiplierTier(75.0), 'epic');
});

test('calculateWithdrawalQuote enforces rail limits, balance, and fee math', () => {
  const okBank = calculateWithdrawalQuote('bank_ach', 250, 1000);
  assert.equal(okBank.valid, true);
  assert.equal(okBank.fee, 0);
  assert.equal(okBank.netAmount, 250);

  const okUsdc = calculateWithdrawalQuote('crypto_usdc', 100, 1000);
  assert.equal(okUsdc.valid, true);
  assert.equal(okUsdc.fee, 1.5);
  assert.equal(okUsdc.netAmount, 98.5);

  const tooLow = calculateWithdrawalQuote('bank_ach', 10, 1000);
  assert.equal(tooLow.valid, false);

  const insufficient = calculateWithdrawalQuote('crypto_usdc', 500, 200);
  assert.equal(insufficient.valid, false);
});

test('validateWithdrawalDestination masks sensitive identifiers and rejects malformed destinations', () => {
  const evm = validateWithdrawalDestination(
    'crypto_usdc',
    '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    'Base'
  );
  assert.equal(evm.valid, true);
  assert.equal(evm.masked, '0x71C7...976F');

  const badCrypto = validateWithdrawalDestination('crypto_usdc', 'not-a-wallet', 'Base');
  assert.equal(badCrypto.valid, false);

  const bank = validateWithdrawalDestination('bank_ach', '0048192844', '021000021');
  assert.equal(bank.valid, true);
  assert.equal(bank.masked, 'ACH •••• 2844');

  const paypal = validateWithdrawalDestination('paypal', 'alex.morgan@example.com', 'US');
  assert.equal(paypal.valid, true);
  assert.equal(paypal.masked, 'al***@example.com');
});

test('validateDepositAmount, PIN format, hashing, and reference code format', async () => {
  assert.equal(validateDepositAmount(5).valid, false);
  assert.equal(validateDepositAmount(100).valid, true);
  assert.equal(isValidPinFormat('1234'), true);
  assert.equal(isValidPinFormat('12a4'), false);

  const h1 = await hashSecurityPin('4829');
  const h2 = await hashSecurityPin('4829');
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);

  const ref = generateReferenceCode();
  assert.match(ref, /^WD-[A-Z0-9]{6,12}$/);
});
