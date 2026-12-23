import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeepLinkUrls,
  buildDirectShareUrls,
  buildReferralLink,
  buildSkyAviatorReferralLink,
  detectMobilePlatform,
  extractReferralCodeFromSearch,
  extractReferralFromLocation,
  generateReferralCode,
  isSocialCrawlerUserAgent,
  isValidCustomDomainInput,
  normalizeCustomDomain,
  normalizeReferralCode,
  normalizeReferralSlug,
  REFERRAL_CODE_PATTERN,
  resolveEffectiveReferralDomain,
  shouldAutoTriggerNativeDeepLink,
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
  assert.equal(extractReferralCodeFromSearch(`?refer_code=${code}`), code);
  assert.equal(extractReferralCodeFromSearch('?ref=<script>alert(1)</script>'), null);
  assert.equal(extractReferralCodeFromSearch('?other=123'), null);
});

test('custom domain and slug normalization reject unsafe inputs and reserved paths', () => {
  assert.equal(normalizeCustomDomain('play.skyaviator.app/foo'), 'https://play.skyaviator.app');
  assert.equal(normalizeCustomDomain('javascript:alert(1)'), 'https://play.skyaviator.app');
  assert.equal(isValidCustomDomainInput('go.skyaviator.in'), true);
  assert.equal(isValidCustomDomainInput('javascript:alert(1)'), false);

  assert.equal(normalizeReferralSlug('VIP Sky!'), 'vip-sky');
  assert.equal(normalizeReferralSlug('/api/'), 'invite');
  assert.equal(normalizeReferralSlug('admin'), 'invite');
});

test('buildReferralLink builds safe HTTP/HTTPS invite URLs and SkyAviator slug+UTM links', () => {
  const code = generateReferralCode('pilot_7');
  assert.equal(
    buildReferralLink('https://aviator.example.com/lobby?x=1', code),
    `https://aviator.example.com/?ref=${code}`
  );
  assert.equal(buildReferralLink('javascript:alert(1)', code), `/?ref=${code}`);

  const skyUrl = buildSkyAviatorReferralLink(code, {
    customDomain: 'https://go.skyaviator.app',
    slug: 'vip-join',
    utmSource: 'whatsapp',
    utmMedium: 'social',
    utmCampaign: 'launch_2026',
    utmContent: 'hero_cta',
    forceDeepLink: true,
  });
  const parsed = new URL(skyUrl);
  assert.equal(parsed.origin, 'https://go.skyaviator.app');
  assert.equal(parsed.pathname, `/vip-join/${code}`);
  assert.equal(parsed.searchParams.get('ref'), code);
  assert.equal(parsed.searchParams.get('utm_source'), 'whatsapp');
  assert.equal(parsed.searchParams.get('utm_medium'), 'social');
  assert.equal(parsed.searchParams.get('utm_campaign'), 'launch_2026');
  assert.equal(parsed.searchParams.get('utm_content'), 'hero_cta');
  assert.equal(parsed.searchParams.get('deeplink'), '1');
});

test('extractReferralFromLocation extracts slug, code, UTM, and landing state', () => {
  const code = generateReferralCode('pilot_9');
  const loc = extractReferralFromLocation(
    `/vip-join/${code}`,
    '?utm_source=telegram&utm_medium=share&utm_campaign=sky_bonus&deeplink=1'
  );
  assert.equal(loc.code, code);
  assert.equal(loc.slug, 'vip-join');
  assert.equal(loc.isLandingRoute, true);
  assert.equal(loc.deepLinkRequested, true);
  assert.deepEqual(loc.utm, {
    source: 'telegram',
    medium: 'share',
    campaign: 'sky_bonus',
  });
});

test('buildDeepLinkUrls generates universal, custom scheme, and Android intent URLs', () => {
  const code = generateReferralCode('pilot_deep');
  const links = buildDeepLinkUrls(code, {
    customDomain: 'https://play.skyaviator.app',
    slug: 'invite',
    appScheme: 'skyaviator',
    androidPackage: 'app.skyaviator.play',
    utmSource: 'referral',
    utmMedium: 'share',
    utmCampaign: 'skyaviator_invite',
    forceDeepLink: true,
  });

  assert.ok(links.universalUrl.startsWith(`https://play.skyaviator.app/invite/${code}?`));
  assert.ok(links.customSchemeUrl.startsWith(`skyaviator://invite/${code}?`));
  assert.ok(links.androidIntentUrl.startsWith(`intent://play.skyaviator.app/invite/${code}?`));
  assert.ok(links.androidIntentUrl.includes('package=app.skyaviator.play'));
  assert.ok(links.androidIntentUrl.includes('S.browser_fallback_url='));
});

test('platform detection and crawler detection classify user agents accurately', () => {
  assert.equal(
    detectMobilePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120'),
    'android'
  );
  assert.equal(
    detectMobilePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'),
    'ios'
  );
  assert.equal(detectMobilePlatform('Mozilla/5.0 (X11; Linux x86_64) Chrome/120'), 'desktop');
  assert.equal(isSocialCrawlerUserAgent('WhatsApp/2.23.20 A'), true);
  assert.equal(isSocialCrawlerUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)'), false);
});

test('buildDirectShareUrls creates channel-tagged WhatsApp, Telegram, and SMS share links', () => {
  const code = generateReferralCode('pilot_8');
  const link = buildReferralLink('https://aviator.example.com', code);
  const urls = buildDirectShareUrls(link, code, {
    customDomain: 'https://play.skyaviator.app',
    slug: 'invite',
    utmCampaign: 'skyaviator_invite',
    forceDeepLink: true,
  });

  assert.ok(urls.whatsapp.startsWith('https://wa.me/?text='));
  assert.ok(urls.whatsapp.includes(encodeURIComponent('utm_source=whatsapp')));
  assert.ok(urls.telegram.startsWith('https://t.me/share/url?url='));
  assert.ok(urls.telegram.includes(encodeURIComponent('utm_source=telegram')));
  assert.ok(urls.sms.startsWith('sms:?&body='));
  assert.ok(urls.sms.includes(encodeURIComponent('utm_source=sms')));
});

test('resolveEffectiveReferralDomain falls back to live app origin when default placeholder is unset', () => {
  assert.equal(
    resolveEffectiveReferralDomain('https://play.skyaviator.app', 'https://ais-pre.example.run.app'),
    'https://ais-pre.example.run.app'
  );
  assert.equal(
    resolveEffectiveReferralDomain('', 'https://ais-pre.example.run.app'),
    'https://ais-pre.example.run.app'
  );
  assert.equal(
    resolveEffectiveReferralDomain('https://go.customdomain.in', 'https://ais-pre.example.run.app'),
    'https://go.customdomain.in'
  );
});

test('shouldAutoTriggerNativeDeepLink stays in web app/PWA when no native app ID exists', () => {
  assert.equal(
    shouldAutoTriggerNativeDeepLink({
      platform: 'android',
      deepLinkRequested: true,
      config: { forceDeepLink: true, iosAppId: '' },
    }),
    false
  );
  assert.equal(
    shouldAutoTriggerNativeDeepLink({
      platform: 'ios',
      deepLinkRequested: true,
      config: { forceDeepLink: true, iosAppId: '1234567890' },
    }),
    true
  );
  assert.equal(
    shouldAutoTriggerNativeDeepLink({
      platform: 'desktop',
      deepLinkRequested: true,
      config: { forceDeepLink: true, iosAppId: '1234567890' },
    }),
    false
  );
});
