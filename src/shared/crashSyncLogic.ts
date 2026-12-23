import type { RoundPhase } from './types';

export type CanonicalRoundState = 'waiting' | 'flying' | 'crashed';

const PHASE_ORDER: Record<RoundPhase, number> = {
  betting: 0,
  flying: 1,
  crashed: 2,
};

/**
 * Extracts the numeric sequence from a roundId such as "R-1045" -> 1045.
 */
export function parseRoundSequence(roundId: string | null | undefined): number | null {
  if (!roundId || typeof roundId !== 'string') return null;
  const match = roundId.trim().match(/(\d+)$/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Maps canonical server roundState ("waiting" | "flying" | "crashed") to UI RoundPhase.
 */
export function normalizeRoundPhase(state: string | undefined | null): RoundPhase {
  if (state === 'flying' || state === 'started') return 'flying';
  if (state === 'crashed') return 'crashed';
  return 'betting';
}

/**
 * Rejects stale roundIds and regressive phase transitions within the same round.
 */
export function shouldAcceptRoundEvent(
  currentRoundId: string | null | undefined,
  currentPhase: RoundPhase,
  incomingRoundId: string | null | undefined,
  incomingPhase: RoundPhase
): boolean {
  if (!incomingRoundId || typeof incomingRoundId !== 'string' || !incomingRoundId.trim()) {
    return false;
  }
  if (!currentRoundId || currentRoundId === 'R-0000' || currentRoundId === 'R-1000') {
    return true;
  }
  const currentSeq = parseRoundSequence(currentRoundId);
  const incomingSeq = parseRoundSequence(incomingRoundId);

  if (currentSeq !== null && incomingSeq !== null) {
    if (incomingSeq < currentSeq) {
      return false;
    }
    if (incomingSeq > currentSeq) {
      return true;
    }
    // Same roundId: only accept forward or equal phase progression
    return PHASE_ORDER[incomingPhase] >= PHASE_ORDER[currentPhase];
  }

  if (incomingRoundId !== currentRoundId) {
    return true;
  }
  return PHASE_ORDER[incomingPhase] >= PHASE_ORDER[currentPhase];
}

/**
 * Smoothly tracks server-client clock offset (serverTime - Date.now()).
 */
export function computeClockOffsetUpdate(
  currentOffsetMs: number,
  synced: boolean,
  serverTimeMs: number,
  localNowMs: number
): { offsetMs: number; synced: boolean } {
  if (!Number.isFinite(serverTimeMs) || !Number.isFinite(localNowMs)) {
    return { offsetMs: currentOffsetMs, synced };
  }
  const sample = serverTimeMs - localNowMs;
  if (!synced || Math.abs(sample - currentOffsetMs) > 400) {
    return { offsetMs: sample, synced: true };
  }
  return {
    offsetMs: currentOffsetMs + (sample - currentOffsetMs) * 0.2,
    synced: true,
  };
}

/**
 * Clamps displayed multiplier strictly at crashPoint once the round crashes.
 */
export function clampMultiplierAtCrash(multiplier: number, crashPoint: number | null | undefined): number {
  const safeMult = Number.isFinite(multiplier) && multiplier >= 1 ? multiplier : 1.0;
  if (typeof crashPoint === 'number' && Number.isFinite(crashPoint) && crashPoint >= 1) {
    return Math.min(safeMult, crashPoint);
  }
  return safeMult;
}
