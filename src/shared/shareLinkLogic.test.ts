import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectAppUrl,
  buildQuickSharePayload,
  buildShareChannelUrls,
} from './shareLinkLogic';

test('buildDirectAppUrl sanitizes unsafe schemes and strips callback query params', () => {
  assert.equal(buildDirectAppUrl('javascript:alert(1)'), '/');
  assert.equal(buildDirectAppUrl('data:text/html,hi'), '/');

  const cleaned = buildDirectAppUrl(
    'https://play.skyaviator.app/callback?razorpay_payment_id=pay_123&status=paid&txnid=abc',
    { source: 'whatsapp', medium: 'share', campaign: 'skyaviator_app' }
  );
  const parsed = new URL(cleaned);
  assert.equal(parsed.origin, 'https://play.skyaviator.app');
  assert.equal(parsed.pathname, '/');
  assert.equal(parsed.searchParams.get('razorpay_payment_id'), null);
  assert.equal(parsed.searchParams.get('status'), null);
  assert.equal(parsed.searchParams.get('txnid'), null);
  assert.equal(parsed.searchParams.get('utm_source'), 'whatsapp');
  assert.equal(parsed.searchParams.get('utm_medium'), 'share');
  assert.equal(parsed.searchParams.get('utm_campaign'), 'skyaviator_app');
});

test('buildShareChannelUrls encodes all direct sharing channels safely', () => {
  const channels = buildShareChannelUrls({
    url: 'https://play.skyaviator.app/?utm_source=direct',
    title: 'SkyAviator Live',
    text: 'Play now!',
    channelUrlBuilder: (source) => `https://play.skyaviator.app/?utm_source=${source}`,
  });

  assert.ok(channels.whatsapp.startsWith('https://wa.me/?text='));
  assert.ok(channels.whatsapp.includes(encodeURIComponent('utm_source=whatsapp')));
  assert.ok(channels.telegram.startsWith('https://t.me/share/url?'));
  assert.ok(channels.telegram.includes(encodeURIComponent('utm_source=telegram')));
  assert.ok(channels.sms.startsWith('sms:?&body='));
  assert.ok(channels.twitter.startsWith('https://twitter.com/intent/tweet?'));
  assert.ok(channels.facebook.startsWith('https://www.facebook.com/sharer/sharer.php?u='));
  assert.ok(channels.email.startsWith('mailto:?subject='));
  assert.ok(channels.email.includes(encodeURIComponent('utm_source=email')));
});

test('buildQuickSharePayload supports both app and invite sharing modes', () => {
  const appPayload = buildQuickSharePayload({
    mode: 'app',
    runtimeOrigin: 'https://ais-pre.example.run.app',
    accountKey: 'user_abc123',
  });
  assert.equal(appPayload.mode, 'app');
  assert.ok(appPayload.url.startsWith('https://ais-pre.example.run.app/?'));
  assert.ok(appPayload.url.includes('utm_source=direct_share'));
  assert.ok(appPayload.channels.whatsapp.includes(encodeURIComponent('utm_source=whatsapp')));

  const invitePayload = buildQuickSharePayload({
    mode: 'invite',
    runtimeOrigin: 'https://ais-pre.example.run.app',
    accountKey: 'user_abc123',
    referralConfig: {
      customDomain: 'https://go.skyaviator.in',
      slug: 'invite',
      utmCampaign: 'vip_drop',
      forceDeepLink: true,
    },
  });
  assert.equal(invitePayload.mode, 'invite');
  assert.ok(invitePayload.url.startsWith(`https://go.skyaviator.in/invite/${invitePayload.referralCode}?`));
  assert.ok(invitePayload.url.includes('deeplink=1'));
  assert.ok(invitePayload.url.includes('utm_campaign=vip_drop'));
  assert.ok(invitePayload.text.includes(invitePayload.referralCode));
});
