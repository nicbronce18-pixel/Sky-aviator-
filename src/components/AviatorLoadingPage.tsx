import React, { useCallback, useEffect, useRef, useState } from 'react';

interface AviatorLoadingPageProps {
  onComplete: () => void;
  durationMs?: number;
  authReady?: boolean;
  isSignedIn?: boolean;
  onGoogleSignIn?: () => Promise<void> | void;
}

const BOOT_STAGES = [
  { threshold: 0, label: 'Syncing Account' },
  { threshold: 38, label: 'Optimizing Graphics & Ping' },
  { threshold: 78, label: 'Entering Live Flight Deck' },
] as const;

export const AviatorLoadingPage: React.FC<AviatorLoadingPageProps> = ({
  onComplete,
  durationMs = 1750,
  authReady = false,
  isSignedIn = false,
  onGoogleSignIn,
}) => {
  const [progress, setProgress] = useState(0);
  const [fadingOut, setFadingOut] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const completedRef = useRef(false);
  const finishTimerRef = useRef<number | null>(null);

  const triggerExit = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setProgress(100);
    finishTimerRef.current = window.setTimeout(() => {
      setFadingOut(true);
      finishTimerRef.current = window.setTimeout(() => {
        onComplete();
      }, 280);
    }, 120);
  }, [onComplete]);

  useEffect(() => {
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      if (completedRef.current) return;
      const elapsed = now - start;
      const ratio = Math.max(0, Math.min(1, elapsed / durationMs));
      // Smooth ease-out curve for authentic game boot feel
      const eased = 1 - Math.pow(1 - ratio, 2.4);
      setProgress(Math.round(eased * 100));

      if (ratio < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        triggerExit();
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      if (finishTimerRef.current !== null) {
        window.clearTimeout(finishTimerRef.current);
      }
    };
  }, [durationMs, triggerExit]);

  const activeStageIndex =
    progress >= BOOT_STAGES[2].threshold ? 2 : progress >= BOOT_STAGES[1].threshold ? 1 : 0;
  const stageLabel = BOOT_STAGES[activeStageIndex].label;

  const handleGoogleClick = async () => {
    if (!onGoogleSignIn || signingIn) return;
    setSigningIn(true);
    try {
      await onGoogleSignIn();
      triggerExit();
    } catch {
      setSigningIn(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading Aviator"
      data-testid="aviator-loading-page"
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#090A0D] px-6 select-none transition-opacity duration-300 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Subtle Ambient Crimson & Gold Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, rgba(229, 25, 55, 0.24) 0%, rgba(229, 25, 55, 0.06) 36%, rgba(9, 10, 13, 0) 70%)',
        }}
      />

      <div className="relative z-10 flex flex-col items-center text-center max-w-xs w-full">
        {/* Spinning Red Aviator Propeller Emblem */}
        <div className="relative w-24 h-24 sm:w-28 sm:h-28 mb-5 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full border-2 border-[#E51937]/25" />
          <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-[#E51937] border-r-[#E51937]/55 av-spin-slow" />
          <svg
            viewBox="0 0 100 100"
            className="w-16 h-16 sm:w-20 sm:h-20 text-[#E51937] animate-[spin_1.4s_linear_infinite]"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M50 50C40 30 38 14 50 10C62 14 60 30 50 50Z"
              fill="currentColor"
              opacity="0.95"
            />
            <path
              d="M50 50C70 40 86 38 90 50C86 62 70 60 50 50Z"
              fill="currentColor"
              opacity="0.72"
            />
            <path
              d="M50 50C60 70 62 86 50 90C38 86 40 70 50 50Z"
              fill="currentColor"
              opacity="0.95"
            />
            <path
              d="M50 50C30 60 14 62 10 50C14 38 30 40 50 50Z"
              fill="currentColor"
              opacity="0.72"
            />
            <circle cx="50" cy="50" r="10" fill="#090A0D" stroke="currentColor" strokeWidth="4" />
            <circle cx="50" cy="50" r="3.5" fill="#F5C542" />
          </svg>
        </div>

        {/* Classic Italic Red Aviator Wordmark */}
        <h1 className="font-aviator-script text-[52px] sm:text-[62px] leading-none font-bold italic tracking-tight text-[#E51937] drop-shadow-[0_4px_18px_rgba(229,25,55,0.45)]">
          Aviator
        </h1>

        <p
          data-testid="aviator-loading-stage"
          className="mt-2.5 text-[11px] font-bold uppercase tracking-[0.22em] text-zinc-300 transition-opacity duration-200"
        >
          {stageLabel}
        </p>

        {/* Smooth Red Progress Bar */}
        <div className="mt-6 w-full max-w-[244px] h-1.5 bg-[#202229] rounded-full overflow-hidden border border-white/5">
          <div
            className="h-full bg-gradient-to-r from-[#B8102A] via-[#E51937] to-[#FF4D67] rounded-full"
            style={{ width: `${progress}%` }}
          />
        </div>

        {/* Minimal 3-stage bar indicators */}
        <div className="mt-2.5 flex items-center justify-between w-full max-w-[244px] text-[10px] font-mono-tabular">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            {BOOT_STAGES.map((stage, idx) => (
              <span
                key={stage.label}
                className={`h-1 rounded-full transition-all duration-300 ${
                  idx <= activeStageIndex ? 'w-5 bg-[#E51937]' : 'w-2 bg-zinc-700'
                }`}
              />
            ))}
          </div>
          <span className="font-bold text-[#F5C542]">{progress}%</span>
        </div>

        {/* Optional Google Sign-In & Instant Enter action */}
        <div className="mt-7 w-full max-w-[244px] min-h-[76px] flex flex-col items-center gap-2">
          {authReady && !isSignedIn && onGoogleSignIn && (
            <button
              type="button"
              data-testid="loading-google-signin-btn"
              onClick={() => void handleGoogleClick()}
              disabled={signingIn}
              className="w-full h-10 rounded-xl bg-white hover:bg-zinc-100 text-[#111215] text-xs font-bold flex items-center justify-center gap-2.5 shadow-lg shadow-black/40 transition-colors disabled:opacity-70"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                />
              </svg>
              <span>{signingIn ? 'Signing in...' : 'Continue with Google'}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="loading-enter-game-btn"
            onClick={triggerExit}
            className="text-[11px] font-semibold tracking-wider uppercase text-zinc-400 hover:text-white transition-colors py-1"
          >
            Enter Game
          </button>
        </div>
      </div>
    </div>
  );
};
