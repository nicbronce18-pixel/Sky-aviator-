import {
  ArrowRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDeepLinkUrls,
  DEFAULT_REFERRAL_LINK_CONFIG,
  detectMobilePlatform,
  normalizeReferralCode,
  normalizeReferralLinkConfig,
  resolveEffectiveReferralDomain,
  shouldAutoTriggerNativeDeepLink,
  SKYAVIATOR_BRAND_NAME,
  type ReferralLinkConfig,
  type ReferralUtmConfig,
} from '../shared/referralLogic';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface SkyAviatorLandingPageProps {
  referralCode: string | null;
  slug?: string | null;
  utm?: Partial<ReferralUtmConfig>;
  deepLinkRequested?: boolean;
  onContinueInBrowser: () => void;
  onSignIn?: () => void;
}

interface ResolvedInvitePreview {
  inviterHandle: string;
  verifiedOwner: boolean;
  referralConfig: ReferralLinkConfig;
}

export function SkyAviatorLandingPage({
  referralCode,
  slug,
  utm,
  deepLinkRequested = false,
  onContinueInBrowser,
}: SkyAviatorLandingPageProps) {
  const safeCode = normalizeReferralCode(referralCode);
  const [resolved, setResolved] = useState<ResolvedInvitePreview | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [launchStatus, setLaunchStatus] = useState<'idle' | 'launching' | 'fallback' | 'ios-hint'>('idle');
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const attemptedAutoLaunchRef = useRef(false);

  const platform = useMemo(
    () => (typeof navigator !== 'undefined' ? detectMobilePlatform(navigator.userAgent) : 'desktop'),
    []
  );

  const runtimeOrigin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  useEffect(() => {
    if (!safeCode) return;
    let active = true;
    void fetch(`/api/referrals/resolve/${encodeURIComponent(safeCode)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !data.ok) return;
        setResolved({
          inviterHandle: typeof data.inviterHandle === 'string' ? data.inviterHandle : 'SkyAviator VIP',
          verifiedOwner: Boolean(data.verifiedOwner),
          referralConfig: normalizeReferralLinkConfig(data.referralConfig),
        });
      })
      .catch(() => {
        // Fallback cleanly to live app URL
      });
    return () => {
      active = false;
    };
  }, [safeCode]);

  const effectiveConfig = useMemo<ReferralLinkConfig>(() => {
    const base = resolved?.referralConfig ?? DEFAULT_REFERRAL_LINK_CONFIG;
    return normalizeReferralLinkConfig({
      ...base,
      customDomain: resolveEffectiveReferralDomain(base.customDomain, runtimeOrigin),
      ...(slug ? { slug } : {}),
      ...(utm?.source ? { utmSource: utm.source } : {}),
      ...(utm?.medium ? { utmMedium: utm.medium } : {}),
      ...(utm?.campaign ? { utmCampaign: utm.campaign } : {}),
      ...(utm?.content ? { utmContent: utm.content } : {}),
    });
  }, [resolved, runtimeOrigin, slug, utm]);

  const hasNativeAppConfigured = Boolean(effectiveConfig.iosAppId.trim());

  const deepLinks = useMemo(
    () => (safeCode ? buildDeepLinkUrls(safeCode, effectiveConfig, utm) : null),
    [safeCode, effectiveConfig, utm]
  );

  const launchNativeDeepLink = () => {
    if (!deepLinks || platform === 'desktop') return;
    setLaunchStatus('launching');
    const targetUrl = platform === 'android' ? deepLinks.androidIntentUrl : deepLinks.customSchemeUrl;

    try {
      const link = document.createElement('a');
      link.href = targetUrl;
      link.rel = 'noopener noreferrer';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      // Ignore blocked scheme launches
    }

    window.setTimeout(() => {
      setLaunchStatus((prev) => (prev === 'launching' ? 'fallback' : prev));
    }, 1800);
  };

  const handlePrimaryAction = async () => {
    // If a native App Store / Play Store ID is configured on mobile, open via deep link
    if (hasNativeAppConfigured && platform !== 'desktop') {
      launchNativeDeepLink();
      return;
    }
    // No store ID needed: if PWA install prompt is ready, offer instant app install, otherwise launch right in
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice;
        setInstallPrompt(null);
        if (choice.outcome === 'accepted') return;
      } catch {
        // Fall through to opening the live game immediately
      }
    }
    onContinueInBrowser();
  };

  const handleInstallHint = () => {
    if (installPrompt) {
      void handlePrimaryAction();
      return;
    }
    if (platform === 'ios') {
      setLaunchStatus('ios-hint');
      return;
    }
    onContinueInBrowser();
  };

  // Auto-launch native app scheme ONLY when a real native app ID is configured
  useEffect(() => {
    if (
      !shouldAutoTriggerNativeDeepLink({
        platform,
        deepLinkRequested,
        config: effectiveConfig,
        hasNativeAppId: hasNativeAppConfigured,
      })
    ) {
      return;
    }
    if (!deepLinks || attemptedAutoLaunchRef.current) return;
    attemptedAutoLaunchRef.current = true;
    const key = `skyaviator_dl_attempted_${safeCode ?? 'home'}`;
    try {
      if (window.sessionStorage.getItem(key) === '1') return;
      window.sessionStorage.setItem(key, '1');
    } catch {
      // Ignore sessionStorage errors
    }
    const timer = window.setTimeout(() => {
      launchNativeDeepLink();
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkRequested, effectiveConfig, hasNativeAppConfigured, platform, deepLinks, safeCode]);

  const handleCopyCode = async () => {
    if (!safeCode) return;
    try {
      await navigator.clipboard.writeText(safeCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard denials
    }
  };

  const utmSummary = [effectiveConfig.utmSource, effectiveConfig.utmCampaign]
    .filter(Boolean)
    .join(' · ');

  const displayHost = effectiveConfig.customDomain.replace(/^https?:\/\//, '');

  return (
    <div
      data-testid="skyaviator-landing-page"
      className="fixed inset-0 z-[110] bg-[#050507] flex items-stretch justify-center overflow-y-auto overscroll-y-contain"
    >
      {/* Desktop ambient blurred backdrop */}
      <div
        aria-hidden="true"
        className="hidden sm:block pointer-events-none fixed inset-0 overflow-hidden"
      >
        <img
          src="/assets/aistudio/Aviator_slot___Casino_games_73fd911b.jpeg"
          alt=""
          className="w-full h-full object-cover object-center scale-110 blur-2xl opacity-30"
        />
        <div className="absolute inset-0 bg-black/65" />
      </div>

      <div className="relative w-full max-w-[440px] min-h-full bg-[#050507] flex flex-col justify-between overflow-x-hidden sm:border-x sm:border-white/10 sm:shadow-[0_0_80px_rgba(229,25,55,0.24)]">
        {/* Hero poster art */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 overflow-hidden bg-[#050507]"
        >
          <img
            src="/assets/aistudio/Aviator_slot___Casino_games_73fd911b.jpeg"
            alt=""
            className="w-full h-full object-contain object-top opacity-90"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(5,5,7,0.35) 0%, rgba(5,5,7,0.18) 32%, rgba(5,5,7,0.82) 62%, rgba(5,5,7,0.96) 84%, rgba(5,5,7,1) 100%)',
            }}
          />
        </div>

        {/* Top Brand Bar */}
        <header className="relative z-10 flex items-center justify-between gap-3 px-5 pt-5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-aviator-script text-[28px] leading-none font-bold italic tracking-tight text-[#E31E24] whitespace-nowrap">
              {SKYAVIATOR_BRAND_NAME}
            </span>
          </div>
          {safeCode && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/55 border border-emerald-400/35 text-emerald-300 text-[11px] font-bold backdrop-blur-md whitespace-nowrap shrink-0">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>{resolved?.verifiedOwner ? 'Verified Invite' : 'Invite Ready'}</span>
            </div>
          )}
        </header>

        {/* Main Content Stack */}
        <main className="relative z-10 flex-1 flex flex-col justify-end px-5 pb-7 pt-[180px] sm:pt-[200px]">
          <div className="rounded-3xl bg-[#101217]/88 backdrop-blur-xl border border-white/12 p-5 shadow-[0_20px_50px_rgba(0,0,0,0.7)] space-y-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#E5A321]">
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {resolved?.inviterHandle
                    ? `Invited by ${resolved.inviterHandle}`
                    : 'Exclusive Aviator Invite'}
                </span>
              </div>
              <h1 className="font-display text-[28px] leading-[1.12] font-extrabold text-white tracking-tight">
                Take flight on {SKYAVIATOR_BRAND_NAME}
              </h1>
              <p className="text-[13px] leading-relaxed text-zinc-300">
                No app store or setup needed — open directly on your phone or install {SKYAVIATOR_BRAND_NAME} to your home screen with your invite locked in.
              </p>
            </div>

            {safeCode && (
              <div className="rounded-2xl bg-[#171A21] border border-white/10 px-3.5 py-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Referral Code
                  </div>
                  <div
                    data-testid="landing-referral-code"
                    className="font-mono-tabular text-base font-extrabold tracking-wide text-white truncate"
                  >
                    {safeCode}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="landing-copy-code-btn"
                  onClick={() => void handleCopyCode()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white transition-colors shrink-0 cursor-pointer"
                >
                  {copiedCode ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Primary & Secondary CTAs */}
            <div className="space-y-2.5">
              <button
                type="button"
                data-testid="landing-open-app-btn"
                onClick={() => void handlePrimaryAction()}
                className="w-full h-12 rounded-2xl bg-[#28A909] hover:bg-[#2EC20B] active:scale-[0.99] text-white text-[15px] font-extrabold tracking-wide flex items-center justify-center gap-2 transition-all shadow-[0_8px_24px_rgba(40,169,9,0.28)] cursor-pointer"
              >
                {hasNativeAppConfigured && platform !== 'desktop' ? (
                  <Smartphone className="w-4.5 h-4.5 shrink-0" />
                ) : installPrompt ? (
                  <Download className="w-4.5 h-4.5 shrink-0" />
                ) : (
                  <Smartphone className="w-4.5 h-4.5 shrink-0" />
                )}
                <span>
                  {hasNativeAppConfigured && platform !== 'desktop'
                    ? `Open in ${SKYAVIATOR_BRAND_NAME} App`
                    : installPrompt
                    ? `Install ${SKYAVIATOR_BRAND_NAME} App`
                    : `Open ${SKYAVIATOR_BRAND_NAME}`}
                </span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>

              <button
                type="button"
                data-testid="landing-continue-web-btn"
                onClick={platform === 'ios' && !hasNativeAppConfigured ? handleInstallHint : onContinueInBrowser}
                className="w-full h-11 rounded-2xl bg-white/8 hover:bg-white/12 border border-white/14 text-zinc-100 text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <ExternalLink className="w-4 h-4 text-[#E5A321] shrink-0" />
                <span>
                  {platform === 'ios' && !hasNativeAppConfigured
                    ? 'Add to Home Screen Tip'
                    : 'Play Now in Browser'}
                </span>
              </button>
            </div>

            {launchStatus === 'launching' && (
              <p className="text-[11px] text-amber-300 text-center font-medium">
                Opening the {SKYAVIATOR_BRAND_NAME} app on your device…
              </p>
            )}
            {launchStatus === 'fallback' && (
              <p className="text-[11px] text-zinc-300 text-center">
                App not installed? Tap <span className="font-bold text-white">Play Now in Browser</span> to continue with your invite code saved.
              </p>
            )}
            {launchStatus === 'ios-hint' && (
              <p className="text-[11px] text-amber-300 text-center font-medium">
                On iPhone/iPad: tap Share in Safari, then choose &ldquo;Add to Home Screen&rdquo; to install {SKYAVIATOR_BRAND_NAME} with no App Store ID needed.
              </p>
            )}

            <div className="pt-2 border-t border-white/8 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
              <span className="truncate font-mono-tabular">
                {displayHost}/{effectiveConfig.slug}
              </span>
              {utmSummary && (
                <span className="truncate shrink-0 text-zinc-500">{utmSummary}</span>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
