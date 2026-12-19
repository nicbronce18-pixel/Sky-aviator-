import React, { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { STACK_AVATARS, getPilotAvatarUrl } from '../lib/avatars';
import { getMultiplierTier } from '../shared/aviatorMath';
import type { LiveBetEntry, RoundLobbyStats, SettledBetRecord } from '../shared/types';

interface LiveBetsFeedProps {
  liveBets: LiveBetEntry[];
  previousRoundBets: LiveBetEntry[];
  myHistory: SettledBetRecord[];
  activeSessionId: string;
  userPhotoUrl?: string | null;
  stats: RoundLobbyStats;
  onOpenFairModal: () => void;
}

const PlayerAvatar: React.FC<{
  src: string;
  alt: string;
  className?: string;
}> = ({ src, alt, className = 'w-6 h-6' }) => (
  <span
    className={`${className} rounded-full overflow-hidden inline-flex items-center justify-center shrink-0 border border-white/20 bg-zinc-800`}
  >
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      className="w-full h-full object-cover object-center scale-110"
    />
  </span>
);

function getMultiplierTextColor(mult: number): string {
  const tier = getMultiplierTier(mult);
  if (tier === 'epic' || tier === 'high') return 'text-[#F472B6]';
  if (tier === 'medium') return 'text-[#C084FC]';
  return 'text-[#38BDF8]';
}

function formatInrAmount(value: number): string {
  return value.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export const LiveBetsFeed: React.FC<LiveBetsFeedProps> = ({
  liveBets,
  previousRoundBets,
  activeSessionId,
  userPhotoUrl = null,
  stats,
  onOpenFairModal,
}) => {
  const [tab, setTab] = useState<'all' | 'previous' | 'top'>('all');

  const displayedRows = useMemo(() => {
    if (tab === 'all' || tab === 'previous') {
      const source = tab === 'previous' ? previousRoundBets : liveBets;
      return [...source].sort((a, b) => {
        const aMine = a.sessionId === activeSessionId ? 1 : 0;
        const bMine = b.sessionId === activeSessionId ? 1 : 0;
        if (aMine !== bMine) return bMine - aMine;
        const aWon = a.status === 'cashed_out' ? 1 : 0;
        const bWon = b.status === 'cashed_out' ? 1 : 0;
        if (aWon !== bWon) return bWon - aWon;
        return (b.payout ?? b.amount) - (a.payout ?? a.amount);
      });
    }

    const combined = [...liveBets, ...previousRoundBets].filter(
      (b) => b.status === 'cashed_out' && (b.payout ?? 0) > 0
    );
    const seen = new Set<string>();
    const unique = combined.filter((b) => {
      if (seen.has(b.betId)) return false;
      seen.add(b.betId);
      return true;
    });
    return unique.sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0)).slice(0, 20);
  }, [tab, liveBets, previousRoundBets, activeSessionId]);

  const progressPct =
    stats.totalBetsCount > 0
      ? Math.min(100, Math.round((stats.cashedOutCount / stats.totalBetsCount) * 100))
      : 0;

  return (
    <aside
      aria-label="Live Bets Feed"
      data-testid="live-bets-feed"
      className="bg-[#1B1C20] border border-[#2B2D34] rounded-2xl flex flex-col overflow-hidden h-full max-h-[580px] lg:max-h-[640px]"
    >
      {/* Top Pill Tabs: All Bets | Previous | Top */}
      <div className="p-2.5 pb-2 border-b border-[#25272E] space-y-2">
        <div className="grid grid-cols-3 p-0.5 bg-[#111215] border border-[#26282F] rounded-full">
          <button
            type="button"
            onClick={() => setTab('all')}
            className={`py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              tab === 'all' ? 'bg-[#2C2E35] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            All Bets
          </button>
          <button
            type="button"
            onClick={() => setTab('previous')}
            className={`py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              tab === 'previous' ? 'bg-[#2C2E35] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => setTab('top')}
            className={`py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              tab === 'top' ? 'bg-[#2C2E35] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Top
          </button>
        </div>

        {/* Summary Card matching classic Aviator reference */}
        <div className="bg-[#141519] border border-[#23252C] rounded-xl px-3 pt-2.5 pb-2">
          <div className="flex items-end justify-between gap-2">
            <div className="flex flex-col gap-1 min-w-0">
              <div className="flex items-center -space-x-2 shrink-0">
                {STACK_AVATARS.map((src, idx) => (
                  <PlayerAvatar
                    key={idx}
                    src={src}
                    alt={`Player ${idx + 1}`}
                    className="w-6 h-6 border border-[#3E8E22] ring-1 ring-[#141519]"
                  />
                ))}
              </div>
              <span className="font-mono-tabular text-[13px] font-semibold text-zinc-100 whitespace-nowrap leading-none">
                {stats.cashedOutCount}/{stats.totalBetsCount}{' '}
                <span className="font-sans font-normal text-zinc-400 text-xs">Bets</span>
              </span>
            </div>

            <div className="text-right leading-tight shrink-0">
              <div className="font-mono-tabular text-lg sm:text-xl font-extrabold text-white tracking-tight">
                {stats.totalWinUsd.toLocaleString('en-IN', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </div>
              <div className="text-[11px] text-zinc-400 font-medium mt-0.5">Total win INR</div>
            </div>
          </div>

          <div className="mt-2 h-1.5 w-full bg-[#26282E] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#61B522] rounded-full transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-12 items-center px-3 py-1.5 text-[10px] font-semibold text-zinc-500 border-b border-[#23252C]">
        <div className="col-span-3">User</div>
        <div className="col-span-3 text-right">Bet INR</div>
        <div className="col-span-2 text-center">X</div>
        <div className="col-span-4 text-right">Cash out INR</div>
      </div>

      {/* Rows */}
      <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
        {displayedRows.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-zinc-500">
            {tab === 'previous'
              ? 'No previous round results yet.'
              : 'Waiting for pilots to board this flight...'}
          </div>
        ) : (
          displayedRows.map((bet) => {
            const won = bet.status === 'cashed_out';
            const isMine = bet.sessionId === activeSessionId;
            const avatarSrc = isMine
              ? userPhotoUrl || getPilotAvatarUrl(bet.avatarId ?? 0, activeSessionId)
              : getPilotAvatarUrl(bet.avatarId ?? 0, `${bet.playerName}_${bet.sessionId}`);
            const mult = bet.cashoutMultiplier ?? 0;

            return (
              <div
                key={bet.betId}
                className={`grid grid-cols-12 items-center px-2 py-1.5 rounded-lg border text-xs transition-colors ${
                  won
                    ? 'bg-[#16391C]/90 border-[#28A728]/55'
                    : isMine
                      ? 'bg-[#1F2430] border-sky-500/40'
                      : 'bg-[#141519] border-[#22242B]'
                }`}
              >
                <div className="col-span-3 flex items-center gap-1.5 min-w-0">
                  <PlayerAvatar
                    src={avatarSrc}
                    alt={isMine ? 'You' : bet.playerName}
                    className={`w-6 h-6 ${isMine ? 'border-emerald-400/60' : 'border-white/20'}`}
                  />
                  <span
                    className={`truncate font-medium ${
                      isMine ? 'text-emerald-300 font-bold' : 'text-zinc-300'
                    }`}
                  >
                    {isMine ? 'You' : bet.playerName}
                  </span>
                </div>

                <div className="col-span-3 text-right font-mono-tabular text-[11px] font-semibold text-zinc-100 whitespace-nowrap">
                  {formatInrAmount(bet.amount)}
                </div>

                <div className="col-span-2 flex justify-center">
                  {won ? (
                    <span
                      className={`px-1.5 py-0.5 rounded-full bg-[#0B0C0F] font-mono-tabular text-[10px] font-bold whitespace-nowrap ${getMultiplierTextColor(
                        mult
                      )}`}
                    >
                      {mult.toFixed(2)}x
                    </span>
                  ) : bet.status === 'lost' && bet.cashoutMultiplier ? (
                    <span className="px-1.5 py-0.5 rounded-full bg-[#0B0C0F] font-mono-tabular text-[10px] font-bold whitespace-nowrap text-rose-400">
                      {bet.cashoutMultiplier.toFixed(2)}x
                    </span>
                  ) : (
                    <span className="text-zinc-600">—</span>
                  )}
                </div>

                <div className="col-span-4 text-right font-mono-tabular text-[11px] font-bold text-white whitespace-nowrap">
                  {won && bet.payout !== null ? formatInrAmount(bet.payout) : ''}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer matching Screenshot 2 */}
      <div className="px-3 py-2 bg-[#141519] border-t border-[#23252C] flex items-center justify-between text-[11px] text-zinc-400">
        <button
          type="button"
          onClick={onOpenFairModal}
          className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
        >
          <span>This game is</span>
          <ShieldCheck className="w-3.5 h-3.5 text-[#28A728]" />
          <span className="font-semibold text-zinc-200">Provably Fair</span>
        </button>
        <span className="text-[10px] tracking-wide text-zinc-500">
          Powered by <strong className="text-zinc-300 font-bold">AeroVault</strong>
        </span>
      </div>
    </aside>
  );
};
