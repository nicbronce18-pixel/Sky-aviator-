import React, { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { calculatePayout } from '../shared/aviatorMath';
import { resolveBetButtonPresentation } from '../shared/betButtonLogic';
import { formatInrExact } from '../shared/transactionFormat';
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

const PRESET_STAKES = [100, 200, 500, 1000];
const MIN_STAKE = 10;
const MAX_STAKE = 10000;

export const BettingPanel: React.FC<BettingPanelProps> = ({
  panelIndex,
  phase,
  currentMultiplier,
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
  const [stakeInput, setStakeInput] = useState<string>('100.00');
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

  const presentation = resolveBetButtonPresentation({
    isLockedInRound,
    phase,
    hasQueuedBet: Boolean(queuedBet),
  });

  const primaryWord = presentation.label;
  let subAmount = formatInrExact(parsedStake);
  let hasAmountDisplay = true;

  if (presentation.state === 'cancel_active' && activeBet) {
    subAmount = formatInrExact(activeBet.amount);
  } else if (presentation.state === 'cashout') {
    subAmount = formatInrExact(potentialPayout);
  } else if (presentation.state === 'wait') {
    subAmount = 'Round Ended';
    hasAmountDisplay = false;
  } else if (presentation.state === 'cancel_queued') {
    subAmount = 'Waiting for next round';
    hasAmountDisplay = false;
  }

  return (
    <section
      aria-label={`Betting Slot ${panelIndex + 1}`}
      data-testid={`bet-panel-${panelIndex}`}
      className="bg-[#18191D] border border-[#2A2C32] rounded-[20px] px-3.5 py-3 flex flex-col gap-3"
    >
      {/* Top Row: Centered Bet | Auto Toggle Pill */}
      <div className="relative flex items-center justify-center">
        <div className="grid grid-cols-2 w-[224px] p-[2px] bg-[#101112] border border-[#26282E] rounded-full">
          <button
            type="button"
            onClick={() => {
              setMode('manual');
              setAutoCashoutEnabled(false);
            }}
            className={`py-1 text-[13px] font-medium rounded-full transition-colors whitespace-nowrap leading-none border ${
              mode === 'manual'
                ? 'bg-[#2C2D30] border-transparent text-white'
                : 'border-transparent text-[#7E8084] hover:text-zinc-200'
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
            className={`py-1 text-[13px] font-medium rounded-full transition-colors whitespace-nowrap leading-none border ${
              mode === 'auto'
                ? 'bg-[#2C2D30] border-transparent text-white'
                : 'border-transparent text-[#7E8084] hover:text-zinc-200'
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
            className="hidden sm:flex absolute right-0 w-6 h-6 rounded-full border border-zinc-700 text-zinc-400 hover:text-white items-center justify-center text-xs"
          >
            {collapsed ? '+' : '−'}
          </button>
        )}
      </div>

      {!collapsed && (
        <>
          <div className="grid grid-cols-12 gap-2.5 items-stretch">
            {/* Left Side: Black Value (-)(+) Stepper + 2x2 Quick Stakes (100, 200, 500, 1000 ₹) */}
            <div className="col-span-6 sm:col-span-5 flex flex-col gap-1.5 justify-between">
              <div className="flex items-center justify-between bg-[#000000] border border-[#2C2E33] rounded-full pl-3 pr-1.5 py-1.5 gap-1.5">
                <input
                  type="number"
                  step="1"
                  min={MIN_STAKE}
                  max={MAX_STAKE}
                  aria-label={`Bet amount slot ${panelIndex + 1}`}
                  disabled={isLockedInRound || Boolean(queuedBet)}
                  value={stakeInput}
                  onChange={(e) => setStakeInput(e.target.value)}
                  className="w-full min-w-0 bg-transparent text-left font-mono-tabular tabular-nums text-[16px] sm:text-[17px] font-bold text-white leading-none focus:outline-none disabled:opacity-60 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={`Decrease stake slot ${panelIndex + 1}`}
                    disabled={isLockedInRound || Boolean(queuedBet)}
                    onClick={() => adjustStake(-10)}
                    className="w-5 h-5 sm:w-[22px] sm:h-[22px] rounded-full bg-[#9AA0A6] hover:bg-[#B2B7BD] text-[#0B0C0E] flex items-center justify-center shrink-0 disabled:opacity-40 transition-colors"
                  >
                    <Minus className="w-3 h-3 stroke-[3]" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Increase stake slot ${panelIndex + 1}`}
                    disabled={isLockedInRound || Boolean(queuedBet)}
                    onClick={() => adjustStake(10)}
                    className="w-5 h-5 sm:w-[22px] sm:h-[22px] rounded-full bg-[#9AA0A6] hover:bg-[#B2B7BD] text-[#0B0C0E] flex items-center justify-center shrink-0 disabled:opacity-40 transition-colors"
                  >
                    <Plus className="w-3 h-3 stroke-[3]" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {PRESET_STAKES.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={isLockedInRound || Boolean(queuedBet)}
                    onClick={() => setStakeInput(preset.toFixed(2))}
                    className={`py-1 text-[12px] sm:text-[13px] font-mono-tabular tabular-nums font-semibold rounded-full disabled:opacity-40 transition-colors leading-tight border whitespace-nowrap ${
                      parsedStake === preset
                        ? 'bg-[#30333B] border-[#43464F] text-white'
                        : 'bg-[#23252A] hover:bg-[#2E3138] border-transparent text-[#8F939A] hover:text-zinc-100'
                    }`}
                  >
                    {preset} ₹
                  </button>
                ))}
              </div>
            </div>

            {/* Right Side: Signature BET (Green) / CANCEL (Deep Red) / CASH OUT (Prominent Yellow) Button */}
            <div className="col-span-6 sm:col-span-7 flex">
              <button
                type="button"
                data-testid={`bet-action-${panelIndex}`}
                data-btn-state={presentation.state}
                disabled={isLockedInRound && phase === 'crashed'}
                onClick={handlePrimaryClick}
                className={`w-full min-h-[90px] px-4 py-2 rounded-[16px] font-display transition-[transform,opacity,background-color,border-color,color] duration-150 ease-out will-change-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed flex flex-col items-center justify-center ${presentation.classes}`}
              >
                <span className="text-[19px] sm:text-[21px] font-bold tracking-[0.04em] leading-none whitespace-nowrap">
                  {primaryWord}
                </span>
                <span
                  className={
                    hasAmountDisplay
                      ? 'mt-1.5 text-[22px] sm:text-[24px] font-bold font-mono-tabular tabular-nums leading-none whitespace-nowrap'
                      : 'mt-1 text-[11px] sm:text-[12px] font-medium font-display tracking-wide leading-tight text-white/95 text-center'
                  }
                >
                  {subAmount}
                </span>
              </button>
            </div>
          </div>

          {/* Auto Cashout Row (shown in Auto mode) */}
          {mode === 'auto' && (
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#26282E]">
              <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-zinc-300 select-none">
                <input
                  type="checkbox"
                  checked={autoCashoutEnabled}
                  disabled={isLockedInRound || Boolean(queuedBet)}
                  onChange={(e) => setAutoCashoutEnabled(e.target.checked)}
                  className="w-3.5 h-3.5 rounded bg-[#0E0F12] border-[#4A4D55] accent-zinc-400"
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
