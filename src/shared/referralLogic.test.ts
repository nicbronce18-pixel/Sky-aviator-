import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectShareUrls,
  buildReferralLink,
  extractReferralCodeFromSearch,
  generateReferralCode,
  normalizeReferralCode,
  REFERRAL_CODE_PATTERN,
} from './referralLogic.ts';

test('generateReferralCode produces deterministic unique AVI- codes matching pattern', () => {
  const codeA1 = generateReferralCode('firebase_uid_alpha_123');
  const codeA2 = generateReferralCode('firebase_uid_alpha_123');
  const codeB = generateReferralCode('firebase_uid_beta_456');

  assert.equal(codeA1, codeA2);
  assert.notEqual(codeA1, codeB);
  assert.match(codeA1, REFERRAL_CODE_PATTERN);
  assert.match(codeB, REFERRAL_CODE_PATTERN);
});

test('normalizeReferralCode and extractReferralCodeFromSearch validate strictly', () => {
  const code = generateReferralCode('user_99');
  assert.equal(normalizeReferralCode(`  ${code.toLowerCase()}  `), code);
  assert.equal(normalizeReferralCode('BAD-CODE'), null);
  assert.equal(normalizeReferralCode(''), null);

  assert.equal(extractReferralCodeFromSearch(`?ref=${code}&foo=1`), code);
  assert.equal(extractReferralCodeFromSearch('?ref=<script>alert(1)</script>'), null);
  assert.equal(extractReferralCodeFromSearch('?other=123'), null);
});

test('buildReferralLink builds safe HTTP/HTTPS invite URLs and rejects unsafe schemes', () => {
  const code = generateReferralCode('pilot_7');
  assert.equal(
    buildReferralLink('https://aviator.example.com/lobby?x=1', code),
    `https://aviator.example.com/?ref=${code}`
  );
  assert.equal(buildReferralLink('javascript:alert(1)', code), `/?ref=${code}`);
});

test('buildDirectShareUrls creates encoded WhatsApp, Telegram, and SMS share links', () => {
  const code = generateReferralCode('pilot_8');
  const link = buildReferralLink('https://aviator.example.com', code);
  const urls = buildDirectShareUrls(link, code);

  assert.ok(urls.whatsapp.startsWith('https://wa.me/?text='));
  assert.ok(urls.whatsapp.includes(encodeURIComponent(code)));
  assert.ok(urls.telegram.startsWith('https://t.me/share/url?url='));
  assert.ok(urls.telegram.includes(encodeURIComponent(link)));
  assert.ok(urls.sms.startsWith('sms:?&body='));
  assert.ok(urls.sms.includes(encodeURIComponent(code)));
});
