import { Download, Share, WifiOff, X } from 'lucide-react';
import { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'drawer' | 'header';
  onAfterPrompt?: () => void;
}

export function PWAInstallButton({ variant = 'drawer', onAfterPrompt }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  const handleInstall = async () => {
    if (isInstallable) {
      await install();
      onAfterPrompt?.();
      return;
    }
    setShowIOSGuide(true);
  };

  if (variant === 'header') {
    if (!isInstallable && !isIOS) return null;
    return (
      <>
        <button
          type="button"
          data-testid="pwa-install-header-btn"
          aria-label="Install SkyAviator app"
          onClick={() => void handleInstall()}
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] font-bold text-zinc-100 transition-colors shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-[#E5A321]" />
          <span>Install</span>
        </button>
        {showIOSGuide && (
          <IOSInstallModal isIOS={isIOS} onClose={() => setShowIOSGuide(false)} />
        )}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        data-testid="pwa-install-drawer-btn"
        onClick={() => void handleInstall()}
        className="w-full flex items-center gap-4 px-2.5 py-2.5 rounded-lg text-left text-[15px] font-medium text-[#A9B9C9] hover:text-white hover:bg-[#16222E] transition-colors cursor-pointer"
      >
        <Download className="w-[18px] h-[18px] text-[#E5A321] shrink-0" />
        <span className="truncate">{isInstallable ? 'Install App' : 'Add to Home Screen'}</span>
      </button>

      {showIOSGuide && (
        <IOSInstallModal isIOS={isIOS} onClose={() => setShowIOSGuide(false)} />
      )}
    </>
  );
}

function IOSInstallModal({ isIOS, onClose }: { isIOS: boolean; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[140] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Install SkyAviator"
    >
      <div className="w-full max-w-sm rounded-2xl bg-[#11151C] border border-white/12 p-5 shadow-2xl space-y-3 text-left">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-base font-bold text-white">Install SkyAviator</h3>
          <button
            type="button"
            aria-label="Close install instructions"
            onClick={onClose}
            className="w-7 h-7 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {isIOS ? (
          <p className="text-xs leading-relaxed text-zinc-300 flex flex-col gap-1.5">
            <span className="inline-flex items-center gap-1.5">
              1. Tap the <Share className="w-3.5 h-3.5 text-[#E5A321]" /> <strong className="text-white">Share</strong> button in Safari.
            </span>
            <span>
              2. Scroll down and tap <strong className="text-white">Add to Home Screen</strong>.
            </span>
          </p>
        ) : (
          <p className="text-xs leading-relaxed text-zinc-300">
            Open your browser menu and select <strong className="text-white">Install app</strong> or <strong className="text-white">Add to Home screen</strong> to launch SkyAviator like a native app.
          </p>
        )}
        <button
          type="button"
          onClick={onClose}
          className="w-full h-10 rounded-xl bg-[#28A909] hover:bg-[#2EC20B] text-white text-xs font-extrabold transition-colors cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-offline-banner"
      className="fixed bottom-4 left-4 z-[130] inline-flex items-center gap-2 rounded-xl bg-amber-500/95 border border-amber-300/50 px-3.5 py-2 text-xs font-bold text-[#1A1405] shadow-xl backdrop-blur-md"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Cached shell active</span>
    </div>
  );
}
