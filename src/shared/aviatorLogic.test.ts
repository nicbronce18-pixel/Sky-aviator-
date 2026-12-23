import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BETTING_DURATION_MS,
  CRASHED_COOLDOWN_MS,
  FLIGHT_TICK_MS,
  GROWTH_RATE_PER_MS,
  HOUSE_EDGE_RATE,
  RTP_RATE,
  calculatePayout,
  computeCrashMultiplierFromHex,
  elapsedMsForMultiplier,
  getMultiplierTier,
  multiplierAtElapsedMs,
  verifyProvablyFairRound,
} from './aviatorMath.ts';
import {
  calculateFivePercentFee,
  calculateWithdrawalQuote,
  generateReferenceCode,
  hashSecurityPin,
  isValidPinFormat,
  validateAccountHolderName,
  validateBankWithdrawalDetails,
  validateDepositAmount,
  validateIfscCode,
  validateUpiId,
  validateUtrReference,
  validateWithdrawalDestination,
} from './cashierRules.ts';

test('Aviator timing and curve constants match industry standard', () => {
  assert.equal(GROWTH_RATE_PER_MS, 0.00006);
  assert.equal(HOUSE_EDGE_RATE, 0.03);
  assert.equal(RTP_RATE, 0.97);
  assert.equal(BETTING_DURATION_MS, 5000);
  assert.equal(CRASHED_COOLDOWN_MS, 3500);
  assert.ok(FLIGHT_TICK_MS >= 50 && FLIGHT_TICK_MS <= 100);
});

test('multiplierAtElapsedMs matches exact exponential pacing landmarks', () => {
  assert.equal(multiplierAtElapsedMs(0), 1.0);
  assert.equal(multiplierAtElapsedMs(-250), 1.0);
  assert.equal(multiplierAtElapsedMs(11553), 2.0);
  assert.equal(multiplierAtElapsedMs(18311), 3.0);
  assert.equal(multiplierAtElapsedMs(26825), 5.0);
  assert.equal(multiplierAtElapsedMs(38377), 10.0);

  const exact2x = Math.log(2) / 0.00006;
  assert.ok(Math.abs(elapsedMsForMultiplier(2.0) - exact2x) < 1e-9);
  assert.equal(elapsedMsForMultiplier(1.0), 0);
  assert.equal(multiplierAtElapsedMs(Math.ceil(exact2x)), 2.0);
});

test('computeCrashMultiplierFromHex applies exact 3% house edge (97% RTP)', () => {
  // u = 0 < 0.03 => instant crash 1.00x
  assert.equal(computeCrashMultiplierFromHex('0000000000000abcdef'), 1.0);
  // u just below 0.03 => 1.00x
  const justBelow = Math.floor(0.029 * 2 ** 52).toString(16).padStart(13, '0');
  assert.equal(computeCrashMultiplierFromHex(`${justBelow}00`), 1.0);
  // u = 0.03 => 0.97 / 0.97 = 1.00x
  const atEdge = Math.ceil(0.03 * 2 ** 52).toString(16).padStart(13, '0');
  assert.equal(computeCrashMultiplierFromHex(`${atEdge}00`), 1.0);
  // u = 0.5 => floor((0.97 / 0.5) * 100) / 100 = 1.94x
  assert.equal(computeCrashMultiplierFromHex('8000000000000abcdef'), 1.94);
  // u = 0.9 => floor((0.97 / 0.1) * 100) / 100 = 9.70x
  const u90 = Math.round(0.9 * 2 ** 52).toString(16).padStart(13, '0');
  assert.equal(computeCrashMultiplierFromHex(`${u90}00`), 9.7);
  // Determinism check
  assert.equal(
    computeCrashMultiplierFromHex('8000000000000abcdef'),
    computeCrashMultiplierFromHex('8000000000000abcdef')
  );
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

test('calculateWithdrawalQuote enforces 5% fee, rail limits, and balance math', () => {
  const sample = calculateFivePercentFee(1000);
  assert.equal(sample.amount, 1000);
  assert.equal(sample.fee, 50);
  assert.equal(sample.netAmount, 950);

  const okBank = calculateWithdrawalQuote('bank_ach', 1000, 2000);
  assert.equal(okBank.valid, true);
  assert.equal(okBank.fee, 50);
  assert.equal(okBank.netAmount, 950);

  const okUsdc = calculateWithdrawalQuote('crypto_usdc', 100, 1000);
  assert.equal(okUsdc.valid, true);
  assert.equal(okUsdc.fee, 5);
  assert.equal(okUsdc.netAmount, 95);

  const tooLow = calculateWithdrawalQuote('bank_ach', 10, 1000);
  assert.equal(tooLow.valid, false);

  const insufficient = calculateWithdrawalQuote('crypto_usdc', 500, 200);
  assert.equal(insufficient.valid, false);
});

test('UPI ID, IFSC, bank account matching, holder name, and UTR validators enforce strict formats', () => {
  const upiOk = validateUpiId('ranjan.kalapa@ptyes');
  assert.equal(upiOk.valid, true);
  assert.equal(upiOk.clean, 'ranjan.kalapa@ptyes');
  assert.equal(validateUpiId('not-a-upi').valid, false);

  assert.equal(validateAccountHolderName('Ranjan Kalapa').valid, true);
  assert.equal(validateAccountHolderName('A').valid, false);

  assert.equal(validateIfscCode('hdfc0001234').valid, true);
  assert.equal(validateIfscCode('HDFC0001234').clean, 'HDFC0001234');
  assert.equal(validateIfscCode('INVALID123').valid, false);

  const bankOk = validateBankWithdrawalDetails({
    holderName: 'Ranjan Kalapa',
    bankName: 'HDFC Bank',
    accountNumber: '50100234567890',
    confirmAccountNumber: '50100234567890',
    ifscCode: 'HDFC0001234',
  });
  assert.equal(bankOk.valid, true);
  assert.equal(bankOk.masked, 'HDFC Bank •••• 7890');

  const bankMismatch = validateBankWithdrawalDetails({
    holderName: 'Ranjan Kalapa',
    bankName: 'HDFC Bank',
    accountNumber: '50100234567890',
    confirmAccountNumber: '50100234567891',
    ifscCode: 'HDFC0001234',
  });
  assert.equal(bankMismatch.valid, false);

  assert.equal(validateUtrReference('412345678901').valid, true);
  assert.equal(validateUtrReference('12345').valid, false);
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
  assert.equal(validateDepositAmount(50).valid, false);
  assert.equal(validateDepositAmount(99.99).valid, false);
  assert.equal(validateDepositAmount(100).valid, true);
  assert.equal(validateDepositAmount(25001).valid, false);
  assert.equal(isValidPinFormat('1234'), true);
  assert.equal(isValidPinFormat('12a4'), false);

  const h1 = await hashSecurityPin('4829');
  const h2 = await hashSecurityPin('4829');
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);

  const ref = generateReferenceCode();
  assert.match(ref, /^WD-[A-Z0-9]{6,12}$/);
});
