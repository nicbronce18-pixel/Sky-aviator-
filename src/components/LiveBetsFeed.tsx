import React, { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { STACK_AVATARS, getPilotAvatarUrl } from '../lib/avatars';
import {
  computeRoundBetSummary,
  formatBetTime,
  formatInrExact,
  getMultiplierPillClasses,
} from '../shared/transactionFormat';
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

interface TransactionRowItem {
  id: string;
  sessionId: string;
  playerName: string;
  roundId: string;
  timestampMs: number;
  amount: number;
  status: 'active' | 'cashed_out' | 'lost';
  cashoutMultiplier: number | null;
  payout: number | null;
  avatarId: number;
  isMine: boolean;
}

export const LiveBetsFeed: React.FC<LiveBetsFeedProps> = ({
  liveBets,
  previousRoundBets,
  myHistory,
  activeSessionId,
  userPhotoUrl = null,
  stats,
  onOpenFairModal,
}) => {
  const [tab, setTab] = useState<'all' | 'mine' | 'top'>('all');

  const liveSummary = useMemo(() => computeRoundBetSummary(liveBets), [liveBets]);

  const totalBetsDisplay = Math.max(stats.totalBetsCount, liveSummary.totalBetsCount);
  const cashedOutDisplay = Math.max(stats.cashedOutCount, liveSummary.cashedOutCount);
  const activeCountDisplay = Math.max(0, totalBetsDisplay - cashedOutDisplay - liveBets.filter((b) => b.status === 'lost').length);
  const totalPayoutDisplay =
    liveBets.length > 0 ? liveSummary.totalPayoutInr : Math.max(0, stats.totalWinUsd);

  const displayedRows = useMemo<TransactionRowItem[]>(() => {
    const mapLiveBet = (b: LiveBetEntry): TransactionRowItem => ({
      id: b.betId,
      sessionId: b.sessionId,
      playerName: b.playerName,
      roundId: b.roundId,
      timestampMs: b.createdAt,
      amount: b.amount,
      status: b.status,
      cashoutMultiplier: b.status === 'cashed_out' ? b.cashoutMultiplier : null,
      payout: b.status === 'cashed_out' ? (b.payout ?? 0) : b.status === 'lost' ? 0 : null,
      avatarId: b.avatarId ?? 0,
      isMine: b.sessionId === activeSessionId,
    });

    if (tab === 'all') {
      const activeOrCurrent = liveBets.map(mapLiveBet);
      return activeOrCurrent.sort((a, b) => {
        if (a.isMine !== b.isMine) return a.isMine ? -1 : 1;
        if (a.timestampMs !== b.timestampMs && a.isMine) return b.timestampMs - a.timestampMs;
        const aRank = a.status === 'cashed_out' ? 2 : a.status === 'active' ? 1 : 0;
        const bRank = b.status === 'cashed_out' ? 2 : b.status === 'active' ? 1 : 0;
        if (aRank !== bRank) return bRank - aRank;
        return (b.payout ?? b.amount) - (a.payout ?? a.amount);
      });
    }

    if (tab === 'mine') {
      const currentMine = liveBets.filter((b) => b.sessionId === activeSessionId).map(mapLiveBet);
      const seen = new Set(currentMine.map((r) => r.id));
      const settledMine: TransactionRowItem[] = myHistory
        .filter((rec) => !seen.has(rec.id))
        .map((rec) => ({
          id: rec.id,
          sessionId: rec.userId,
          playerName: 'You',
          roundId: rec.roundId,
          timestampMs: rec.createdAt,
          amount: rec.amount,
          status: rec.status === 'won' ? 'cashed_out' : 'lost',
          cashoutMultiplier: rec.status === 'won' ? rec.cashoutMultiplier : null,
          payout: rec.status === 'won' ? rec.payout : 0,
          avatarId: 0,
          isMine: true,
        }));
      return [...currentMine, ...settledMine].sort((a, b) => b.timestampMs - a.timestampMs);
    }

    // "Top" tab: highest payouts across live and previous round
    const combined = [...liveBets, ...previousRoundBets].filter(
      (b) => b.status === 'cashed_out' && (b.payout ?? 0) > 0
    );
    const seen = new Set<string>();
    const unique: TransactionRowItem[] = [];
    for (const bet of combined) {
      if (seen.has(bet.betId)) continue;
      seen.add(bet.betId);
      unique.push(mapLiveBet(bet));
    }
    return unique.sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0)).slice(0, 24);
  }, [tab, liveBets, previousRoundBets, myHistory, activeSessionId]);

  const progressPct =
    totalBetsDisplay > 0
      ? Math.min(100, Math.round((cashedOutDisplay / totalBetsDisplay) * 100))
      : 0;

  return (
    <aside
      aria-label="Transaction History Panel"
      data-testid="live-bets-feed"
      className="bg-gradient-to-b from-[#17191F] to-[#111216] border border-[#2C2F39] shadow-[0_12px_32px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.07)] rounded-2xl flex flex-col overflow-hidden h-full max-h-[580px] lg:max-h-[660px] [contain:layout_style]"
    >
      {/* Top Pill Tabs: All Bets | My Bets | Top */}
      <div className="p-2.5 pb-2 border-b border-[#252831] space-y-2">
        <div
          role="tablist"
          aria-label="Transaction history filter"
          className="grid grid-cols-3 p-0.5 bg-[#0C0D11] border border-[#292C36] rounded-full"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'all'}
            data-testid="history-tab-all"
            onClick={() => setTab('all')}
            className={`py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              tab === 'all'
                ? 'bg-[#2C303B] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            All Bets
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'mine'}
            data-testid="history-tab-mine"
            onClick={() => setTab('mine')}
            className={`py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              tab === 'mine'
                ? 'bg-[#2C303B] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            My Bets
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'top'}
            data-testid="history-tab-top"
            onClick={() => setTab('top')}
            className={`py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              tab === 'top'
                ? 'bg-[#2C303B] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Top
          </button>
        </div>

        {/* Summary Header: Total Active Bets + Total Current Round Payout in ₹ */}
        <div className="bg-gradient-to-b from-[#13151B] to-[#0E0F13] border border-[#262933] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] rounded-xl px-3 pt-2.5 pb-2">
          <div className="flex items-end justify-between gap-2">
            <div className="flex flex-col gap-1 min-w-0">
              <div className="flex items-center -space-x-2 shrink-0">
                {STACK_AVATARS.map((src, idx) => (
                  <PlayerAvatar
                    key={idx}
                    src={src}
                    alt={`Player ${idx + 1}`}
                    className="w-6 h-6 border border-[#28A745] ring-1 ring-[#111216]"
                  />
                ))}
              </div>
              <div className="flex items-baseline gap-1.5 whitespace-nowrap leading-none">
                <span
                  data-testid="summary-active-bets"
                  className="font-mono-tabular tabular-nums text-[13px] font-bold text-white"
                >
                  {activeCountDisplay > 0
                    ? `${activeCountDisplay} Active`
                    : `${cashedOutDisplay}/${totalBetsDisplay}`}
                </span>
                <span className="font-mono-tabular tabular-nums text-[10px] text-zinc-400">
                  ({cashedOutDisplay}/{totalBetsDisplay} Won)
                </span>
              </div>
            </div>

            <div className="text-right leading-tight shrink-0">
              <div
                data-testid="summary-total-payout"
                className="font-mono-tabular tabular-nums text-lg sm:text-xl font-extrabold text-[#28A745] tracking-tight"
              >
                {formatInrExact(totalPayoutDisplay)}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold mt-0.5">
                Round Payout
              </div>
            </div>
          </div>

          <div className="mt-2 h-1.5 w-full bg-[#21242B] rounded-full overflow-hidden">
            <div
              className="h-full w-full bg-[#28A745] rounded-full origin-left transition-transform duration-150 ease-out will-change-transform"
              style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100))})` }}
            />
          </div>
        </div>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-12 items-center px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-400 bg-[#121318] border-b border-[#22252E]">
        <div className="col-span-4">Time / Round</div>
        <div className="col-span-3 text-right">Bet (₹)</div>
        <div className="col-span-2 text-center">Mult.</div>
        <div className="col-span-3 text-right">Won (₹)</div>
      </div>

      {/* Scrollable Transaction Rows */}
      <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
        {displayedRows.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-zinc-400">
            {tab === 'mine'
              ? 'No bets placed yet. Place a bet in ₹ to see your live history here.'
              : tab === 'top'
                ? 'Waiting for cashed-out wins in this round...'
                : 'Waiting for pilots to board this flight...'}
          </div>
        ) : (
          displayedRows.map((row) => {
            const won = row.status === 'cashed_out';
            const lost = row.status === 'lost';
            const avatarSrc = row.isMine
              ? userPhotoUrl || getPilotAvatarUrl(row.avatarId, activeSessionId)
              : getPilotAvatarUrl(row.avatarId, `${row.playerName}_${row.sessionId}`);
            const mult = row.cashoutMultiplier;

            return (
              <div
                key={row.id}
                data-testid={`tx-row-${row.status}`}
                className={`grid grid-cols-12 items-center px-2 py-1.5 rounded-lg border text-xs transition-colors duration-100 ${
                  won
                    ? 'bg-[#102E1B]/95 border-[#28A745]/60'
                    : lost
                      ? 'bg-[#15161B] border-[#262933]'
                      : row.isMine
                        ? 'bg-[#172030] border-sky-400/45'
                        : 'bg-[#131419] border-[#21242C]'
                }`}
              >
                {/* Time / Round ID */}
                <div className="col-span-4 flex items-center gap-1.5 min-w-0">
                  <PlayerAvatar
                    src={avatarSrc}
                    alt={row.isMine ? 'You' : row.playerName}
                    className={`w-6 h-6 ${row.isMine ? 'border-emerald-400/70' : 'border-white/15'}`}
                  />
                  <div className="min-w-0 leading-tight">
                    <div
                      className={`truncate text-[11px] font-semibold ${
                        row.isMine ? 'text-emerald-300' : 'text-zinc-200'
                      }`}
                    >
                      {row.isMine ? 'You' : row.playerName}
                    </div>
                    <div className="font-mono-tabular tabular-nums text-[9px] text-zinc-400 truncate">
                      {formatBetTime(row.timestampMs)} · {row.roundId}
                    </div>
                  </div>
                </div>

                {/* Bet Placed (₹) */}
                <div className="col-span-3 text-right font-mono-tabular tabular-nums text-[11px] font-semibold text-zinc-100 whitespace-nowrap">
                  {formatInrExact(row.amount)}
                </div>

                {/* Multiplier (or "—" if active / crashed before cash-out) */}
                <div className="col-span-2 flex justify-center">
                  {won && mult !== null && mult >= 1 ? (
                    <span
                      className={`px-1.5 py-0.5 rounded-full border font-mono-tabular tabular-nums text-[10px] font-bold whitespace-nowrap ${getMultiplierPillClasses(
                        mult
                      )}`}
                    >
                      {mult.toFixed(2)}x
                    </span>
                  ) : (
                    <span className="font-mono-tabular text-xs font-semibold text-zinc-500">
                      —
                    </span>
                  )}
                </div>

                {/* Amount Won (₹): exact original Aviator emerald green (#28A745) for wins, muted red ₹0.00 for losses */}
                <div className="col-span-3 flex justify-end">
                  {won && row.payout !== null ? (
                    <span className="px-1.5 py-0.5 rounded-md bg-[#28A745]/20 border border-[#28A745]/55 font-mono-tabular tabular-nums text-[11px] font-bold text-[#28A745] whitespace-nowrap">
                      {formatInrExact(row.payout)}
                    </span>
                  ) : lost ? (
                    <span className="font-mono-tabular tabular-nums text-[11px] font-semibold text-rose-400/75 whitespace-nowrap">
                      {formatInrExact(0)}
                    </span>
                  ) : (
                    <span className="font-mono-tabular text-[11px] font-bold text-zinc-500 whitespace-nowrap">
                      —
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer */}
      <div className="px-3 py-2 bg-[#101115] border-t border-[#22252E] flex items-center justify-between text-[11px] text-zinc-400">
        <button
          type="button"
          onClick={onOpenFairModal}
          className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
        >
          <span>This game is</span>
          <ShieldCheck className="w-3.5 h-3.5 text-[#28A745]" />
          <span className="font-semibold text-zinc-200">Provably Fair</span>
        </button>
        <span className="text-[10px] tracking-wide text-zinc-500">
          Powered by <strong className="text-zinc-300 font-bold">AeroVault</strong>
        </span>
      </div>
    </aside>
  );
};
