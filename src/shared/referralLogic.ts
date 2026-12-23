const BASE32_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const REFERRAL_CODE_PATTERN = /^AVI-[2-9A-HJ-NP-Z]{8}$/;
export const REFERRAL_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;

export const SKYAVIATOR_BRAND_NAME = 'SkyAviator';
export const SKYAVIATOR_DEFAULT_DOMAIN = 'https://play.skyaviator.app';
export const SKYAVIATOR_DEFAULT_SLUG = 'invite';
export const SKYAVIATOR_DEFAULT_SCHEME = 'skyaviator';
export const SKYAVIATOR_DEFAULT_ANDROID_PACKAGE = 'app.skyaviator.play';
export const SKYAVIATOR_DEFAULT_IOS_APP_ID = '';

export interface ReferralUtmConfig {
  source: string;
  medium: string;
  campaign: string;
  content?: string;
}

export const SKYAVIATOR_DEFAULT_UTM: ReferralUtmConfig = {
  source: 'referral',
  medium: 'share',
  campaign: 'skyaviator_invite',
  content: '',
};

export interface ReferralLinkConfig {
  customDomain: string;
  slug: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  appScheme: string;
  androidPackage: string;
  iosAppId: string;
  forceDeepLink: boolean;
}

export const DEFAULT_REFERRAL_LINK_CONFIG: ReferralLinkConfig = {
  customDomain: SKYAVIATOR_DEFAULT_DOMAIN,
  slug: SKYAVIATOR_DEFAULT_SLUG,
  utmSource: SKYAVIATOR_DEFAULT_UTM.source,
  utmMedium: SKYAVIATOR_DEFAULT_UTM.medium,
  utmCampaign: SKYAVIATOR_DEFAULT_UTM.campaign,
  utmContent: '',
  appScheme: SKYAVIATOR_DEFAULT_SCHEME,
  androidPackage: SKYAVIATOR_DEFAULT_ANDROID_PACKAGE,
  iosAppId: SKYAVIATOR_DEFAULT_IOS_APP_ID,
  forceDeepLink: true,
};

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Generates a deterministic, unique 8-character Base32 referral code
 * prefixed with `AVI-` from a user account key (Firebase UID or session ID).
 */
export function generateReferralCode(accountKey: string): string {
  const cleanKey = String(accountKey || 'guest').trim();
  const h1 = fnv1a32(`aerovault-ref-a:${cleanKey}`, 0x811c9dc5);
  const h2 = fnv1a32(`aerovault-ref-b:${cleanKey}`, 0x9e3779b9);

  let chars = '';
  let v1 = h1;
  let v2 = h2;
  for (let i = 0; i < 4; i += 1) {
    chars += BASE32_ALPHABET[v1 & 31];
    v1 >>>= 5;
  }
  for (let i = 0; i < 4; i += 1) {
    chars += BASE32_ALPHABET[v2 & 31];
    v2 >>>= 5;
  }
  return `AVI-${chars}`;
}

export function normalizeReferralCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = String(raw).trim().toUpperCase().slice(0, 24);
  if (REFERRAL_CODE_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export function normalizeCustomDomain(
  raw: string | null | undefined,
  fallback: string = SKYAVIATOR_DEFAULT_DOMAIN
): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes(':')
    ? trimmed
    : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    if (!parsed.hostname || !/^[a-z0-9.-]+$/i.test(parsed.hostname)) {
      return fallback;
    }
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

export function isValidCustomDomainInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return false;
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return (
      Boolean(parsed.hostname) &&
      (parsed.hostname === 'localhost' || parsed.hostname.includes('.')) &&
      /^[a-z0-9.-]+$/i.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function normalizeReferralSlug(
  raw: string | null | undefined,
  fallback: string = SKYAVIATOR_DEFAULT_SLUG
): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (cleaned.length < 2 || !REFERRAL_SLUG_PATTERN.test(cleaned)) {
    return fallback;
  }
  const reserved = new Set([
    'api',
    'ws',
    'assets',
    'admin',
    'admin-app',
    'well-known',
    'manifest',
    'favicon',
  ]);
  if (reserved.has(cleaned)) return fallback;
  return cleaned;
}

export function sanitizeUtmValue(raw: string | null | undefined, fallback = ''): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function normalizeAppScheme(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return SKYAVIATOR_DEFAULT_SCHEME;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/:\/\/.*$/, '')
    .replace(/[^a-z0-9+.-]/g, '')
    .slice(0, 32);
  if (!cleaned || !/^[a-z]/.test(cleaned) || cleaned === 'javascript' || cleaned === 'data') {
    return SKYAVIATOR_DEFAULT_SCHEME;
  }
  return cleaned;
}

export function normalizeAndroidPackage(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return SKYAVIATOR_DEFAULT_ANDROID_PACKAGE;
  const cleaned = raw.trim().slice(0, 120);
  if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(cleaned)) {
    return cleaned;
  }
  return SKYAVIATOR_DEFAULT_ANDROID_PACKAGE;
}

export function normalizeReferralLinkConfig(
  raw?: Partial<ReferralLinkConfig> | null,
  fallbackDomain: string = SKYAVIATOR_DEFAULT_DOMAIN
): ReferralLinkConfig {
  const safeFallbackDomain = normalizeCustomDomain(fallbackDomain, SKYAVIATOR_DEFAULT_DOMAIN);
  return {
    customDomain: normalizeCustomDomain(raw?.customDomain, safeFallbackDomain),
    slug: normalizeReferralSlug(raw?.slug, SKYAVIATOR_DEFAULT_SLUG),
    utmSource: sanitizeUtmValue(raw?.utmSource, SKYAVIATOR_DEFAULT_UTM.source),
    utmMedium: sanitizeUtmValue(raw?.utmMedium, SKYAVIATOR_DEFAULT_UTM.medium),
    utmCampaign: sanitizeUtmValue(raw?.utmCampaign, SKYAVIATOR_DEFAULT_UTM.campaign),
    utmContent: sanitizeUtmValue(raw?.utmContent, ''),
    appScheme: normalizeAppScheme(raw?.appScheme),
    androidPackage: normalizeAndroidPackage(raw?.androidPackage),
    iosAppId: typeof raw?.iosAppId === 'string' ? raw.iosAppId.replace(/[^0-9]/g, '').slice(0, 20) : '',
    forceDeepLink: typeof raw?.forceDeepLink === 'boolean' ? raw.forceDeepLink : true,
  };
}

export function extractReferralCodeFromSearch(search: string): string | null {
  if (!search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    return (
      normalizeReferralCode(params.get('ref')) ||
      normalizeReferralCode(params.get('refer_code')) ||
      normalizeReferralCode(params.get('code'))
    );
  } catch {
    return null;
  }
}

export function extractUtmFromSearch(search: string): Partial<ReferralUtmConfig> {
  if (!search) return {};
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    const out: Partial<ReferralUtmConfig> = {};
    const source = sanitizeUtmValue(params.get('utm_source'));
    const medium = sanitizeUtmValue(params.get('utm_medium'));
    const campaign = sanitizeUtmValue(params.get('utm_campaign'));
    const content = sanitizeUtmValue(params.get('utm_content'));
    if (source) out.source = source;
    if (medium) out.medium = medium;
    if (campaign) out.campaign = campaign;
    if (content) out.content = content;
    return out;
  } catch {
    return {};
  }
}

export interface ExtractedReferralLocation {
  code: string | null;
  slug: string | null;
  utm: Partial<ReferralUtmConfig>;
  isLandingRoute: boolean;
  deepLinkRequested: boolean;
}

export function extractReferralFromLocation(
  pathname: string,
  search: string
): ExtractedReferralLocation {
  const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
  const segments = cleanPath.split('/').filter(Boolean);
  let pathCode: string | null = null;
  let pathSlug: string | null = null;
  let isLandingPath = false;

  if (segments.length >= 2) {
    const candidateCode = normalizeReferralCode(segments[1]);
    if (candidateCode) {
      pathCode = candidateCode;
      pathSlug = normalizeReferralSlug(segments[0], SKYAVIATOR_DEFAULT_SLUG);
      isLandingPath = true;
    }
  } else if (segments.length === 1) {
    const only = segments[0].toLowerCase();
    if (only === 'invite' || only === 'r' || only === 'join') {
      pathSlug = only === 'r' ? SKYAVIATOR_DEFAULT_SLUG : only;
      isLandingPath = true;
    }
  }

  let queryLanding = false;
  let deepLinkRequested = false;
  let querySlug: string | null = null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    queryLanding = params.get('landing') === '1';
    deepLinkRequested = params.get('deeplink') === '1';
    const rawSlug = params.get('slug');
    if (rawSlug) querySlug = normalizeReferralSlug(rawSlug, SKYAVIATOR_DEFAULT_SLUG);
  } catch {
    // Ignore malformed query string
  }

  const code = pathCode ?? extractReferralCodeFromSearch(search);
  const utm = extractUtmFromSearch(search);
  const isLandingRoute = isLandingPath || queryLanding;

  return {
    code,
    slug: pathSlug ?? querySlug,
    utm,
    isLandingRoute,
    deepLinkRequested,
  };
}

export interface BuildReferralLinkOptions {
  slug?: string;
  utm?: Partial<ReferralUtmConfig>;
  includeLegacyRef?: boolean;
  deepLink?: boolean;
}

export function buildReferralLink(
  origin: string,
  code: string,
  options?: BuildReferralLinkOptions
): string {
  const safeCode = normalizeReferralCode(code) ?? generateReferralCode(code);
  try {
    const base = new URL(origin);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      return `/?ref=${encodeURIComponent(safeCode)}`;
    }
    if (!options) {
      base.pathname = '/';
      base.search = '';
      base.hash = '';
      base.searchParams.set('ref', safeCode);
      return base.toString();
    }

    const slug = normalizeReferralSlug(options.slug, SKYAVIATOR_DEFAULT_SLUG);
    base.pathname = `/${slug}/${encodeURIComponent(safeCode)}`;
    base.search = '';
    base.hash = '';
    if (options.includeLegacyRef !== false) {
      base.searchParams.set('ref', safeCode);
    }
    const source = sanitizeUtmValue(options.utm?.source);
    const medium = sanitizeUtmValue(options.utm?.medium);
    const campaign = sanitizeUtmValue(options.utm?.campaign);
    const content = sanitizeUtmValue(options.utm?.content);
    if (source) base.searchParams.set('utm_source', source);
    if (medium) base.searchParams.set('utm_medium', medium);
    if (campaign) base.searchParams.set('utm_campaign', campaign);
    if (content) base.searchParams.set('utm_content', content);
    if (options.deepLink) {
      base.searchParams.set('deeplink', '1');
    }
    return base.toString();
  } catch {
    return `/?ref=${encodeURIComponent(safeCode)}`;
  }
}

export function buildSkyAviatorReferralLink(
  code: string,
  config?: Partial<ReferralLinkConfig> | null,
  utmOverride?: Partial<ReferralUtmConfig>
): string {
  const normalized = normalizeReferralLinkConfig(config);
  return buildReferralLink(normalized.customDomain, code, {
    slug: normalized.slug,
    utm: {
      source: utmOverride?.source ?? normalized.utmSource,
      medium: utmOverride?.medium ?? normalized.utmMedium,
      campaign: utmOverride?.campaign ?? normalized.utmCampaign,
      content: utmOverride?.content ?? normalized.utmContent,
    },
    includeLegacyRef: true,
    deepLink: normalized.forceDeepLink,
  });
}

export interface DeepLinkUrls {
  universalUrl: string;
  customSchemeUrl: string;
  androidIntentUrl: string;
}

export function buildDeepLinkUrls(
  code: string,
  config?: Partial<ReferralLinkConfig> | null,
  utmOverride?: Partial<ReferralUtmConfig>
): DeepLinkUrls {
  const safeCode = normalizeReferralCode(code) ?? generateReferralCode(code);
  const normalized = normalizeReferralLinkConfig(config);
  const universalUrl = buildSkyAviatorReferralLink(safeCode, normalized, utmOverride);

  const params = new URLSearchParams();
  params.set('ref', safeCode);
  const source = sanitizeUtmValue(utmOverride?.source ?? normalized.utmSource);
  const medium = sanitizeUtmValue(utmOverride?.medium ?? normalized.utmMedium);
  const campaign = sanitizeUtmValue(utmOverride?.campaign ?? normalized.utmCampaign);
  const content = sanitizeUtmValue(utmOverride?.content ?? normalized.utmContent);
  if (source) params.set('utm_source', source);
  if (medium) params.set('utm_medium', medium);
  if (campaign) params.set('utm_campaign', campaign);
  if (content) params.set('utm_content', content);

  const query = params.toString();
  const customSchemeUrl = `${normalized.appScheme}://${normalized.slug}/${encodeURIComponent(
    safeCode
  )}?${query}`;

  let host = 'play.skyaviator.app';
  let scheme = 'https';
  try {
    const parsed = new URL(normalized.customDomain);
    host = parsed.host;
    scheme = parsed.protocol.replace(':', '');
  } catch {
    // Keep default host
  }
  const androidIntentUrl = `intent://${host}/${normalized.slug}/${encodeURIComponent(
    safeCode
  )}?${query}#Intent;scheme=${scheme};package=${
    normalized.androidPackage
  };S.browser_fallback_url=${encodeURIComponent(universalUrl)};end`;

  return {
    universalUrl,
    customSchemeUrl,
    androidIntentUrl,
  };
}

export function detectMobilePlatform(userAgent: string): 'android' | 'ios' | 'desktop' {
  const ua = (userAgent || '').toLowerCase();
  if (/android/.test(ua)) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  return 'desktop';
}

export function resolveEffectiveReferralDomain(
  configuredDomain: string | null | undefined,
  runtimeOrigin?: string | null
): string {
  const trimmed = (configuredDomain || '').trim();
  const isDefaultPlaceholder =
    !trimmed ||
    trimmed.replace(/\/+$/, '').toLowerCase() === SKYAVIATOR_DEFAULT_DOMAIN.toLowerCase();
  if (isDefaultPlaceholder && runtimeOrigin && /^https?:\/\//i.test(runtimeOrigin)) {
    return normalizeCustomDomain(runtimeOrigin, SKYAVIATOR_DEFAULT_DOMAIN);
  }
  return normalizeCustomDomain(trimmed || runtimeOrigin, SKYAVIATOR_DEFAULT_DOMAIN);
}

/**
 * Only auto-launch a native app scheme (skyaviator:// or Android intent://)
 * when the app owner has explicitly configured a native iOS App ID or verified native target.
 * Otherwise keep mobile clicks smoothly inside the branded web app / installable PWA.
 */
export function shouldAutoTriggerNativeDeepLink(params: {
  platform: 'android' | 'ios' | 'desktop';
  deepLinkRequested: boolean;
  config: Partial<ReferralLinkConfig>;
  hasNativeAppId?: boolean;
}): boolean {
  if (params.platform === 'desktop') return false;
  if (!params.deepLinkRequested || !params.config.forceDeepLink) return false;
  const iosId = (params.config.iosAppId || '').trim();
  return Boolean(params.hasNativeAppId || iosId);
}

export function isSocialCrawlerUserAgent(userAgent: string): boolean {
  const ua = userAgent || '';
  return /facebookexternalhit|WhatsApp|TelegramBot|Twitterbot|Slackbot|Discordbot|LinkedInBot|SkypeUriPreview|Pinterest|Googlebot/i.test(
    ua
  );
}

export function buildShareMessage(code: string, link: string): string {
  return `Join me on ${SKYAVIATOR_BRAND_NAME}! Use my invite code ${code} or tap here to launch directly in the app: ${link}`;
}

export interface DirectShareUrls {
  whatsapp: string;
  telegram: string;
  sms: string;
}

export function buildDirectShareUrls(
  link: string,
  code: string,
  config?: Partial<ReferralLinkConfig> | null
): DirectShareUrls {
  const whatsappLink = config
    ? buildSkyAviatorReferralLink(code, config, { source: 'whatsapp', medium: 'share' })
    : link;
  const telegramLink = config
    ? buildSkyAviatorReferralLink(code, config, { source: 'telegram', medium: 'share' })
    : link;
  const smsLink = config
    ? buildSkyAviatorReferralLink(code, config, { source: 'sms', medium: 'share' })
    : link;

  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(buildShareMessage(code, whatsappLink))}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(
      telegramLink
    )}&text=${encodeURIComponent(
      `Join me on ${SKYAVIATOR_BRAND_NAME} with invite code ${code}!`
    )}`,
    sms: `sms:?&body=${encodeURIComponent(buildShareMessage(code, smsLink))}`,
  };
}
