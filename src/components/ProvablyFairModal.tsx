import React, { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { verifyProvablyFairRound } from '../shared/aviatorMath';
import type { RoundHistoryItem } from '../shared/types';

interface ProvablyFairModalProps {
  open: boolean;
  initialRound: RoundHistoryItem | null;
  currentServerSeedHash: string;
  currentClientSeed: string;
  currentNonce: number;
  onClose: () => void;
}

export const ProvablyFairModal: React.FC<ProvablyFairModalProps> = ({
  open,
  initialRound,
  currentServerSeedHash,
  currentClientSeed,
  currentNonce,
  onClose,
}) => {
  const [serverSeed, setServerSeed] = useState('');
  const [clientSeed, setClientSeed] = useState(currentClientSeed);
  const [nonce, setNonce] = useState(String(currentNonce));
  const [verifiedResult, setVerifiedResult] = useState<{
    serverSeedHash: string;
    crashMultiplier: number;
    hmacHex: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialRound) {
      setServerSeed(initialRound.serverSeed);
      setClientSeed(initialRound.clientSeed);
      setNonce(String(initialRound.nonce));
      void verifyProvablyFairRound(initialRound.serverSeed, initialRound.clientSeed, initialRound.nonce)
        .then(setVerifiedResult)
        .catch(() => {});
    } else {
      setServerSeed('');
      setClientSeed(currentClientSeed);
      setNonce(String(currentNonce));
      setVerifiedResult(null);
    }
    setError(null);
  }, [initialRound, currentClientSeed, currentNonce, open]);

  if (!open) return null;

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedSeed = serverSeed.trim();
    const trimmedClient = clientSeed.trim();
    const parsedNonce = Number.parseInt(nonce, 10);
    if (!trimmedSeed || !trimmedClient || !Number.isInteger(parsedNonce) || parsedNonce < 0) {
      setError('Enter a revealed server seed, client seed, and valid round nonce.');
      return;
    }
    try {
      const res = await verifyProvablyFairRound(trimmedSeed, trimmedClient, parsedNonce);
      setVerifiedResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="provably-fair-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="bg-[#131B29] border border-slate-700/80 rounded-xl max-w-xl w-full overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <h2 id="provably-fair-title" className="font-display text-lg font-bold text-white">
              Provably Fair Verifier &amp; Rules
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close verifier modal"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 text-xs text-slate-300 space-y-1.5">
            <p className="font-semibold text-white">How AeroVault Guarantees Fair Crash Outcomes</p>
            <p className="text-slate-400 leading-relaxed">
              Before takeoff, the server commits to a cryptographic SHA-256 hash of a 256-bit
              Server Seed. Once the flight ends, the plaintext Server Seed is revealed so you can
              recompute HMAC-SHA256(ServerSeed, ClientSeed:Nonce) locally in your browser.
            </p>
            <div className="pt-1 font-mono-tabular text-[11px] text-slate-400 break-all">
              Active Round Hash: <span className="text-sky-400">{currentServerSeedHash}</span>
            </div>
          </div>

          <form onSubmit={handleVerify} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Revealed Server Seed
              </label>
              <input
                type="text"
                value={serverSeed}
                onChange={(e) => setServerSeed(e.target.value)}
                placeholder="Paste 64-character hex server seed from a completed round"
                className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-300 mb-1">Client Seed</label>
                <input
                  type="text"
                  value={clientSeed}
                  onChange={(e) => setClientSeed(e.target.value)}
                  className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Nonce</label>
                <input
                  type="number"
                  value={nonce}
                  onChange={(e) => setNonce(e.target.value)}
                  className="w-full bg-[#0B0F17] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {error && <p className="text-xs text-rose-400">{error}</p>}

            <button
              type="submit"
              className="w-full py-2.5 px-4 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm rounded-lg transition-colors"
            >
              Verify Round Cryptographically
            </button>
          </form>

          {verifiedResult && (
            <div
              data-testid="verified-fair-output"
              className="bg-[#0E1420] border border-emerald-500/40 rounded-lg p-3.5 space-y-2 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Verified Crash Multiplier</span>
                <span className="font-mono-tabular text-base font-bold text-emerald-400">
                  {verifiedResult.crashMultiplier.toFixed(2)}x
                </span>
              </div>
              <div className="font-mono-tabular text-[11px] text-slate-400 break-all">
                SHA-256 Hash: <span className="text-slate-200">{verifiedResult.serverSeedHash}</span>
              </div>
              <div className="font-mono-tabular text-[11px] text-slate-400 break-all">
                HMAC Output: <span className="text-slate-200">{verifiedResult.hmacHex}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
