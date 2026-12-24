import {
  SKYAVIATOR_BRAND_NAME,
  buildSkyAviatorReferralLink,
  generateReferralCode,
  normalizeReferralLinkConfig,
  resolveEffectiveReferralDomain,
  type ReferralLinkConfig,
} from './referralLogic';

export type ShareMode = 'app' | 'invite';

export interface ShareChannelUrls {
  whatsapp: string;
  telegram: string;
  sms: string;
  twitter: string;
  facebook: string;
  email: string;
}

export interface DirectAppUrlOptions {
  source?: string;
  medium?: string;
  campaign?: string;
}

export interface SharePayload {
  mode: ShareMode;
  url: string;
  title: string;
  text: string;
  referralCode: string;
  channels: ShareChannelUrls;
}

const SENSITIVE_OR_CALLBACK_PARAMS = new Set([
  'razorpay_order_id',
  'razorpay_payment_id',
  'razorpay_signature',
  'payment_intent',
  'payment_intent_client_secret',
  'redirect_status',
  'txnid',
  'order_id',
  'status',
  'error',
]);

function sanitizeUtmToken(value: string | undefined): string {
  if (!value) return '';
  return value.trim().toLowerCase().replace(/[^a-z0-9_\-]/g, '').slice(0, 48);
}

/**
 * Builds a clean, safe HTTP/HTTPS direct link to the app without payment callback
 * or sensitive query parameters. Rejects non-HTTP(S) protocols.
 */
export function buildDirectAppUrl(
  originOrUrl: string,
  options?: DirectAppUrlOptions
): string {
  try {
    const parsed = new URL((originOrUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '/';
    }
    parsed.pathname = '/';
    parsed.hash = '';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_OR_CALLBACK_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    // Keep only clean share tracking params if provided
    parsed.search = '';
    const source = sanitizeUtmToken(options?.source);
    const medium = sanitizeUtmToken(options?.medium);
    const campaign = sanitizeUtmToken(options?.campaign);
    if (source) parsed.searchParams.set('utm_source', source);
    if (medium) parsed.searchParams.set('utm_medium', medium);
    if (campaign) parsed.searchParams.set('utm_campaign', campaign);
    return parsed.toString();
  } catch {
    return '/';
  }
}

export function buildShareChannelUrls(params: {
  url: string;
  title: string;
  text: string;
  channelUrlBuilder?: (source: string) => string;
}): ShareChannelUrls {
  const urlFor = (source: string) =>
    params.channelUrlBuilder ? params.channelUrlBuilder(source) : params.url;

  const waUrl = urlFor('whatsapp');
  const tgUrl = urlFor('telegram');
  const smsUrl = urlFor('sms');
  const xUrl = urlFor('twitter');
  const fbUrl = urlFor('facebook');
  const emailUrl = urlFor('email');

  const composeBody = (targetUrl: string) => `${params.text} ${targetUrl}`.trim();

  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(composeBody(waUrl))}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(tgUrl)}&text=${encodeURIComponent(params.text)}`,
    sms: `sms:?&body=${encodeURIComponent(composeBody(smsUrl))}`,
    twitter: `https://twitter.com/intent/tweet?text=${encodeURIComponent(params.text)}&url=${encodeURIComponent(xUrl)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(fbUrl)}`,
    email: `mailto:?subject=${encodeURIComponent(params.title)}&body=${encodeURIComponent(composeBody(emailUrl))}`,
  };
}

export function buildQuickSharePayload(params: {
  mode: ShareMode;
  runtimeOrigin: string;
  accountKey: string;
  referralConfig?: Partial<ReferralLinkConfig> | null;
}): SharePayload {
  const referralCode = generateReferralCode(params.accountKey || 'guest');
  const rawConfig = normalizeReferralLinkConfig(params.referralConfig);
  const effectiveDomain = resolveEffectiveReferralDomain(
    rawConfig.customDomain,
    params.runtimeOrigin
  );
  const activeConfig: ReferralLinkConfig = {
    ...rawConfig,
    customDomain: effectiveDomain,
  };

  if (params.mode === 'invite') {
    const url = buildSkyAviatorReferralLink(referralCode, activeConfig);
    const title = `Join me on ${SKYAVIATOR_BRAND_NAME}`;
    const text = `Play ${SKYAVIATOR_BRAND_NAME} with me! Use my invite code ${referralCode}:`;
    return {
      mode: 'invite',
      url,
      title,
      text,
      referralCode,
      channels: buildShareChannelUrls({
        url,
        title,
        text,
        channelUrlBuilder: (source) =>
          buildSkyAviatorReferralLink(referralCode, activeConfig, {
            source,
            medium: 'share',
          }),
      }),
    };
  }

  const baseAppOrigin =
    /^https?:\/\//i.test(params.runtimeOrigin || '') ? params.runtimeOrigin : effectiveDomain;
  const url = buildDirectAppUrl(baseAppOrigin, {
    source: 'direct_share',
    medium: 'share',
    campaign: 'skyaviator_app',
  });
  const title = `${SKYAVIATOR_BRAND_NAME} — Live Crash Game`;
  const text = `Check out ${SKYAVIATOR_BRAND_NAME} — play live right in your browser or install the app:`;

  return {
    mode: 'app',
    url,
    title,
    text,
    referralCode,
    channels: buildShareChannelUrls({
      url,
      title,
      text,
      channelUrlBuilder: (source) =>
        buildDirectAppUrl(baseAppOrigin, {
          source,
          medium: 'share',
          campaign: 'skyaviator_app',
        }),
    }),
  };
}

export async function copyToClipboardSafe(value: string): Promise<boolean> {
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
