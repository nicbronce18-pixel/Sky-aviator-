import React, { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { calculatePayout, formatCurrency } from '../shared/aviatorMath';
import type { LiveBetEntry, RoundPhase } from '../shared/types';

interface BettingPanelProps {
  panelIndex: 0 | 1;
  phase: RoundPhase;
  currentMultiplier: number;
  balance: number;
  activeBet: LiveBetEntry | null;
  queuedBet: { amount: number; autoCashout: number | null } | null;
  collapsible?: boolean;
  onPlaceBet: (panelIndex: 0 | 1, amount: number, autoCashout: number | null) => void;
  onCancelBet: (panelIndex: 0 | 1) => void;
  onCashout: (panelIndex: 0 | 1) => void;
  onQueueBet: (panelIndex: 0 | 1, amount: number, autoCashout: number | null) => void;
  onCancelQueue: (panelIndex: 0 | 1) => void;
}

const PRESET_STAKES = [10, 20, 50, 100];
const MIN_STAKE = 10;
const MAX_STAKE = 10000;

export const BettingPanel: React.FC<BettingPanelProps> = ({
  panelIndex,
  phase,
  currentMultiplier,
  balance,
  activeBet,
  queuedBet,
  collapsible = false,
  onPlaceBet,
  onCancelBet,
  onCashout,
  onQueueBet,
  onCancelQueue,
}) => {
  const [mode, setMode] = useState<'manual' | 'auto'>('manual');
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [stakeInput, setStakeInput] = useState<string>('10.00');
  const [autoCashoutEnabled, setAutoCashoutEnabled] = useState<boolean>(false);
  const [autoCashoutTarget, setAutoCashoutTarget] = useState<string>('2.00');

  const parsedStake = Math.max(0, Math.round((Number.parseFloat(stakeInput) || 0) * 100) / 100);
  const parsedAutoTarget = Math.max(
    1.01,
    Math.round((Number.parseFloat(autoCashoutTarget) || 2) * 100) / 100
  );
  const effectiveAuto = mode === 'auto' || autoCashoutEnabled ? parsedAutoTarget : null;

  const adjustStake = (delta: number) => {
    const next = Math.min(MAX_STAKE, Math.max(MIN_STAKE, parsedStake + delta));
    setStakeInput(next.toFixed(2));
  };

  const handlePrimaryClick = () => {
    if (activeBet && activeBet.status === 'active') {
      if (phase === 'betting') {
        onCancelBet(panelIndex);
      } else if (phase === 'flying') {
        onCashout(panelIndex);
      }
      return;
    }

    if (queuedBet) {
      onCancelQueue(panelIndex);
      return;
    }

    const stake = Math.min(MAX_STAKE, Math.max(MIN_STAKE, parsedStake));
    if (phase === 'betting') {
      onPlaceBet(panelIndex, stake, effectiveAuto);
    } else {
      onQueueBet(panelIndex, stake, effectiveAuto);
    }
  };

  const isLockedInRound = Boolean(activeBet && activeBet.status === 'active');
  const potentialPayout =
    isLockedInRound && activeBet ? calculatePayout(activeBet.amount, currentMultiplier) : 0;
  const stakeInvalid =
    parsedStake < MIN_STAKE ||
    parsedStake > MAX_STAKE ||
    (!isLockedInRound && !queuedBet && parsedStake > balance);

  let primaryWord = 'Bet';
  let subAmount = parsedStake.toFixed(2);
  let subCurrency = 'INR';
  let buttonClasses =
    'bg-[#28A728] hover:bg-[#2EC22E] border border-[#3BD13B]/40 border-b-4 border-b-[#1B7A1B] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]';

  if (isLockedInRound && activeBet) {
    if (phase === 'betting') {
      primaryWord = 'Cancel';
      subAmount = activeBet.amount.toFixed(2);
      subCurrency = 'INR';
      buttonClasses =
        'bg-[#D91E36] hover:bg-[#EF233C] border border-rose-400/30 border-b-4 border-b-[#9B1122] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]';
    } else if (phase === 'flying') {
      primaryWord = 'Cash Out';
      subAmount = potentialPayout.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      subCurrency = 'INR';
      buttonClasses =
        'bg-[#D9820B] hover:bg-[#F59E0B] border border-amber-300/35 border-b-4 border-b-[#9A5B04] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]';
    } else {
      primaryWord = 'Wait';
      subAmount = 'Round Ended';
      subCurrency = '';
      buttonClasses = 'bg-zinc-700 border-b-4 border-zinc-800 text-zinc-300';
    }
  } else if (queuedBet) {
    primaryWord = 'Cancel';
    subAmount = 'Waiting for next round';
    subCurrency = '';
    buttonClasses =
      'bg-[#D91E36] hover:bg-[#EF233C] border border-rose-400/30 border-b-4 border-b-[#9B1122] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]';
  }

  return (
    <section
      aria-label={`Betting Slot ${panelIndex + 1}`}
      data-testid={`bet-panel-${panelIndex}`}
      className="bg-[#1B1C20] border border-[#2B2D34] rounded-2xl px-3 py-2.5 sm:p-3.5 flex flex-col gap-2.5"
    >
      {/* Top Row: Centered Bet | Auto Toggle + Optional Collapse Button */}
      <div className="relative flex items-center justify-center">
        <div className="inline-flex items-center p-0.5 bg-[#111215] border border-[#26282F] rounded-full">
          <button
            type="button"
            onClick={() => {
              setMode('manual');
              setAutoCashoutEnabled(false);
            }}
            className={`px-7 py-0.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              mode === 'manual' ? 'bg-[#2C2E35] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Bet
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('auto');
              setAutoCashoutEnabled(true);
            }}
            className={`px-7 py-0.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap ${
              mode === 'auto' ? 'bg-[#2C2E35] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Auto
          </button>
        </div>

        {collapsible && (
          <button
            type="button"
            aria-label={collapsed ? 'Expand second bet slot' : 'Collapse second bet slot'}
            onClick={() => setCollapsed((v) => !v)}
            className="absolute right-0 w-6 h-6 rounded-full border border-zinc-700 text-zinc-400 hover:text-white flex items-center justify-center text-xs"
          >
            {collapsed ? '+' : '−'}
          </button>
        )}
      </div>

      {!collapsed && (
        <>
          <div className="grid grid-cols-12 gap-2.5 items-stretch">
            {/* Left Side: (-) Value (+) Stepper + 2x2 Quick Stakes */}
            <div className="col-span-5 flex flex-col gap-1.5">
              <div className="flex items-center justify-between bg-[#0E0F12] border border-[#2B2D34] rounded-full px-1.5 py-1 gap-1">
                <button
                  type="button"
                  aria-label={`Decrease stake slot ${panelIndex + 1}`}
                  disabled={isLockedInRound || Boolean(queuedBet)}
                  onClick={() => adjustStake(-10)}
                  className="w-5 h-5 rounded-full bg-[#272930] hover:bg-[#353842] text-zinc-200 flex items-center justify-center shrink-0 disabled:opacity-40"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <input
                  type="number"
                  step="1"
                  min={MIN_STAKE}
                  max={MAX_STAKE}
                  aria-label={`Bet amount slot ${panelIndex + 1}`}
                  disabled={isLockedInRound || Boolean(queuedBet)}
                  value={stakeInput}
                  onChange={(e) => setStakeInput(e.target.value)}
                  className="w-full min-w-0 bg-transparent text-center font-mono-tabular text-sm font-bold text-white focus:outline-none disabled:opacity-60"
                />
                <button
                  type="button"
                  aria-label={`Increase stake slot ${panelIndex + 1}`}
                  disabled={isLockedInRound || Boolean(queuedBet)}
                  onClick={() => adjustStake(10)}
                  className="w-5 h-5 rounded-full bg-[#272930] hover:bg-[#353842] text-zinc-200 flex items-center justify-center shrink-0 disabled:opacity-40"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {PRESET_STAKES.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={isLockedInRound || Boolean(queuedBet)}
                    onClick={() => setStakeInput(preset.toFixed(2))}
                    className="py-1 text-xs font-mono-tabular font-semibold bg-[#141519] hover:bg-[#25272E] border border-[#26282F] text-zinc-300 rounded-full disabled:opacity-40 transition-colors"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Right Side: Signature Large Green Bet Button */}
            <div className="col-span-7 flex">
              <button
                type="button"
                data-testid={`bet-action-${panelIndex}`}
                disabled={
                  (!isLockedInRound && !queuedBet && stakeInvalid) ||
                  (isLockedInRound && phase === 'crashed')
                }
                onClick={handlePrimaryClick}
                className={`w-full min-h-[78px] px-4 py-2 rounded-2xl font-display transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-45 disabled:cursor-not-allowed flex flex-col items-center justify-center leading-tight ${buttonClasses}`}
              >
                <span className="text-lg sm:text-xl font-bold tracking-wide whitespace-nowrap">
                  {primaryWord}
                </span>
                <span className="text-sm font-mono-tabular font-semibold whitespace-nowrap">
                  {stakeInvalid && !isLockedInRound && !queuedBet ? (
                    <span className="text-xs">
                      {parsedStake > balance ? 'Insufficient Balance' : 'Min ₹10 · Max ₹10,000'}
                    </span>
                  ) : (
                    <>
                      <span>{subAmount}</span>
                      {subCurrency && (
                        <span className="ml-1 text-xs font-medium opacity-85">{subCurrency}</span>
                      )}
                    </>
                  )}
                </span>
              </button>
            </div>
          </div>

          {/* Auto Cashout Row (shown in Auto mode) */}
          {mode === 'auto' && (
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#26282F]">
              <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-zinc-300 select-none">
                <input
                  type="checkbox"
                  checked={autoCashoutEnabled}
                  disabled={isLockedInRound || Boolean(queuedBet)}
                  onChange={(e) => setAutoCashoutEnabled(e.target.checked)}
                  className="w-3.5 h-3.5 rounded bg-[#0E0F12] border-zinc-700 accent-[#28A728]"
                />
                <span>Auto Cash Out</span>
              </label>

              <div className="flex items-center gap-1 bg-[#0E0F12] border border-[#2B2D34] rounded-full px-3 py-0.5">
                <input
                  type="number"
                  step="0.1"
                  min="1.01"
                  max="1000"
                  aria-label={`Auto cashout target slot ${panelIndex + 1}`}
                  disabled={!autoCashoutEnabled || isLockedInRound || Boolean(queuedBet)}
                  value={autoCashoutTarget}
                  onChange={(e) => setAutoCashoutTarget(e.target.value)}
                  className="w-14 bg-transparent text-right font-mono-tabular text-xs font-bold text-white focus:outline-none disabled:opacity-40"
                />
                <span className="text-xs font-mono-tabular text-zinc-400">x</span>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
};
