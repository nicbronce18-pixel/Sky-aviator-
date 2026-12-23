import type { RoundPhase } from './types.ts';

export type BetButtonState = 'bet' | 'cancel_active' | 'cancel_queued' | 'cashout' | 'wait';

export interface BetButtonPresentation {
  state: BetButtonState;
  label: 'BET' | 'CANCEL' | 'CASH OUT' | 'WAIT';
  classes: string;
}

export function resolveBetButtonPresentation(params: {
  isLockedInRound: boolean;
  phase: RoundPhase;
  hasQueuedBet: boolean;
}): BetButtonPresentation {
  if (params.isLockedInRound) {
    if (params.phase === 'betting') {
      return {
        state: 'cancel_active',
        label: 'CANCEL',
        classes:
          'bg-[#B71C1C] hover:bg-[#DC2626] active:scale-[0.985] border border-[#DC2626] text-white',
      };
    }
    if (params.phase === 'flying') {
      return {
        state: 'cashout',
        label: 'CASH OUT',
        classes:
          'bg-[#FFB300] hover:bg-[#FACC15] active:scale-[0.985] border border-[#FACC15] text-[#111215]',
      };
    }
    return {
      state: 'wait',
      label: 'WAIT',
      classes: 'bg-zinc-700 border border-zinc-500 text-zinc-200',
    };
  }

  if (params.hasQueuedBet) {
    return {
      state: 'cancel_queued',
      label: 'CANCEL',
      classes:
        'bg-[#B71C1C] hover:bg-[#DC2626] active:scale-[0.985] border border-[#DC2626] text-white',
    };
  }

  return {
    state: 'bet',
    label: 'BET',
    classes:
      'bg-[#28A909] hover:bg-[#2EC00B] active:scale-[0.985] border border-[#54D834] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.32)]',
  };
}
