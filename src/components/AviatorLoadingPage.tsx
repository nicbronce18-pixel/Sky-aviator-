import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AviatorPlaneIcon } from './AviatorPlaneIcon';

interface AviatorLoadingPageProps {
  onComplete: () => void;
  durationMs?: number;
}

const BOOT_STAGES = [
  { threshold: 0, label: 'Syncing Account' },
  { threshold: 38, label: 'Optimizing Graphics & Ping' },
  { threshold: 78, label: 'Entering Live Flight Deck' },
] as const;

export const AviatorLoadingPage: React.FC<AviatorLoadingPageProps> = ({
  onComplete,
  durationMs = 1900,
}) => {
  const [progress, setProgress] = useState(0);
  const [fadingOut, setFadingOut] = useState(false);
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

  // Run the smooth progress bar whenever the post-login loading screen mounts.
  useEffect(() => {
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      if (completedRef.current) return;
      const elapsed = now - start;
      const ratio = Math.max(0, Math.min(1, elapsed / durationMs));
      const eased = 1 - Math.pow(1 - ratio, 2.3);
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

  useEffect(() => {
    return () => {
      if (finishTimerRef.current !== null) {
        window.clearTimeout(finishTimerRef.current);
      }
    };
  }, []);

  const activeStageIndex =
    progress >= BOOT_STAGES[2].threshold ? 2 : progress >= BOOT_STAGES[1].threshold ? 1 : 0;
  const stageLabel = BOOT_STAGES[activeStageIndex].label;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading Aviator"
      data-testid="aviator-loading-page"
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#07080A] px-6 select-none overflow-hidden transition-opacity duration-300 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Crisp Ultra-HD Radiating Sunburst Rays matching reference artwork */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-[45%] opacity-80 animate-[spin_64s_linear_infinite]"
        style={{
          background:
            'repeating-conic-gradient(from 0deg at 50% 50%, rgba(255,255,255,0.055) 0deg 4.5deg, rgba(7,8,10,0) 4.5deg 11.25deg)',
        }}
      />
      {/* Deep Radial Crimson & Vignette Depth */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, rgba(242, 15, 38, 0.24) 0%, rgba(229, 25, 55, 0.06) 34%, rgba(7, 8, 10, 0.88) 72%, rgba(7, 8, 10, 0.98) 100%)',
        }}
      />

      <div className="relative z-10 flex flex-col items-center text-center max-w-xs w-full">
        {/* Ultra-HD Red Aviator Plane Emblem with Luminous Ring */}
        <div className="relative w-44 h-28 sm:w-52 sm:h-32 mb-2 flex items-center justify-center">
          <div className="absolute w-28 h-28 rounded-full border border-[#FF1E38]/20 shadow-[0_0_48px_rgba(242,15,38,0.28)]" />
          <div className="absolute w-28 h-28 rounded-full border-2 border-transparent border-t-[#E31E24] border-r-[#E11D48]/45 av-spin-slow" />
          <AviatorPlaneIcon className="relative z-10 w-40 h-24 sm:w-48 sm:h-28 drop-shadow-[0_10px_24px_rgba(227,30,36,0.45)]" />
        </div>

        {/* Classic Italic Red Aviator Wordmark */}
        <h1 className="font-aviator-script text-[54px] sm:text-[64px] leading-none font-bold italic tracking-tight text-[#E31E24] drop-shadow-[0_4px_24px_rgba(227,30,36,0.52)]">
          Aviator
        </h1>

        <p
          data-testid="aviator-loading-stage"
          className="mt-2.5 text-[11px] font-bold uppercase tracking-[0.22em] text-zinc-300 transition-opacity duration-200"
        >
          {stageLabel}
        </p>

        {/* Smooth Red Progress Bar (GPU-composited scaleX) */}
        <div className="mt-6 w-full max-w-[244px] h-2 bg-[#202229] rounded-full overflow-hidden border border-white/10">
          <div
            data-testid="aviator-loading-progress-bar"
            className="h-full w-full bg-gradient-to-r from-[#B71C1C] via-[#E31E24] to-[#E11D48] rounded-full origin-left will-change-transform transition-transform duration-75 ease-out"
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress / 100))})` }}
          />
        </div>

        {/* Minimal 3-stage bar indicators */}
        <div className="mt-2.5 flex items-center justify-between w-full max-w-[244px] text-[10px] font-mono-tabular">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            {BOOT_STAGES.map((stage, idx) => (
              <span
                key={stage.label}
                className={`h-1 w-5 rounded-full origin-left transition-[transform,opacity,background-color] duration-300 ease-out will-change-transform ${
                  idx <= activeStageIndex ? 'scale-x-100 opacity-100 bg-[#E31E24]' : 'scale-x-50 opacity-60 bg-zinc-700'
                }`}
              />
            ))}
          </div>
          <span className="font-bold text-[#F5C542]">{progress}%</span>
        </div>

        <button
          type="button"
          data-testid="loading-enter-game-btn"
          onClick={triggerExit}
          className="mt-6 text-[11px] font-semibold tracking-wider uppercase text-zinc-400 hover:text-white transition-colors py-1"
        >
          Enter Game
        </button>
      </div>
    </div>
  );
};
