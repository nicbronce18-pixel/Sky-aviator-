import {
  DEFAULT_DEMO_BALANCE,
  MAX_BET_HISTORY_ENTRIES,
  type BetRecord,
  type WalletActionResult,
  type WalletState,
} from '../shared/localPersistenceTypes';
import {
  loadBalanceSnapshot,
  loadBetHistory,
  roundCurrency,
  saveBalanceSnapshot,
  saveBetHistory,
  type StorageLike,
} from './storage';

function buildSlotKey(roundId: string, panelIndex: 0 | 1): string {
  return `${roundId}::${panelIndex}`;
}

/**
 * Hydrates a user's wallet state from localStorage.
 * Mid-round reload recovery: restores exact saved balance and latest 50 bet records,
 * while resetting any interrupted activeRoundBets UI state cleanly without crashing.
 */
export function hydrateWalletState(
  userId: string,
  storage?: StorageLike | null,
  fallbackBalance = DEFAULT_DEMO_BALANCE
): WalletState {
  const snapshot = loadBalanceSnapshot(userId, storage, fallbackBalance);
  const history = loadBetHistory(userId, storage);
  return {
    userId,
    balance: snapshot.balance,
    updatedAt: snapshot.updatedAt,
    activeRoundBets: {},
    history,
    lastError: null,
  };
}

/**
 * Places a guarded bet:
 * - Rejects NaN, non-finite, `<= 0`, or amounts exceeding current balance
 * - Prevents double-betting on the same roundId + panelIndex slot
 * - Rounds currency to 2 decimal places and persists immediately
 */
export function placeBetAction(
  state: WalletState,
  input: { roundId: string; panelIndex: 0 | 1; amount: number; timestamp?: number },
  storage?: StorageLike | null
): WalletActionResult {
  const { roundId, panelIndex, amount, timestamp = Date.now() } = input;
  if (!roundId || typeof roundId !== 'string') {
    const error = 'Invalid round identifier.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || Number.isNaN(amount)) {
    const error = 'Enter a valid bet amount.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  const roundedAmount = roundCurrency(amount);
  if (roundedAmount <= 0) {
    const error = 'Bet amount must be greater than zero.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  const slotKey = buildSlotKey(roundId, panelIndex);
  if (state.activeRoundBets[slotKey]) {
    const error = 'You already placed a bet in this slot for the current round.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  if (roundedAmount > state.balance) {
    const error = 'Insufficient balance for this bet.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  const nextBalance = roundCurrency(state.balance - roundedAmount);
  const betId = `bet_${timestamp.toString(36)}_${panelIndex}_${Math.random().toString(36).slice(2, 6)}`;
  const record: BetRecord = {
    id: betId,
    roundId,
    panelIndex,
    betAmount: roundedAmount,
    multiplier: 0,
    payout: 0,
    status: 'pending',
    timestamp,
  };

  const snap = saveBalanceSnapshot(state.userId, nextBalance, storage, timestamp);
  const nextHistory = saveBetHistory(
    state.userId,
    [record, ...state.history].slice(0, MAX_BET_HISTORY_ENTRIES),
    storage
  );

  return {
    ok: true,
    record,
    state: {
      ...state,
      balance: snap.balance,
      updatedAt: snap.updatedAt,
      activeRoundBets: {
        ...state.activeRoundBets,
        [slotKey]: {
          id: betId,
          roundId,
          panelIndex,
          betAmount: roundedAmount,
          placedAt: timestamp,
          cashedOut: false,
        },
      },
      history: nextHistory,
      lastError: null,
    },
  };
}

/**
 * Cashes out an active bet:
 * - Prevents double-cashing-out in the same round slot
 * - Rounds multiplier & payout to 2 decimal places
 * - Persists updated balance and settled bet record immediately
 */
export function cashOutAction(
  state: WalletState,
  input: { roundId: string; panelIndex: 0 | 1; multiplier: number; timestamp?: number },
  storage?: StorageLike | null
): WalletActionResult {
  const { roundId, panelIndex, multiplier, timestamp = Date.now() } = input;
  const slotKey = buildSlotKey(roundId, panelIndex);
  const active = state.activeRoundBets[slotKey];

  if (!active) {
    const error = 'No active bet found to cash out for this slot.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }
  if (active.cashedOut) {
    const error = 'This bet has already been cashed out.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier < 1) {
    const error = 'Invalid cashout multiplier.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  const roundedMult = roundCurrency(multiplier);
  const payout = roundCurrency(active.betAmount * roundedMult);
  const nextBalance = roundCurrency(state.balance + payout);

  const settledRecord: BetRecord = {
    id: active.id,
    roundId: active.roundId,
    panelIndex: active.panelIndex,
    betAmount: active.betAmount,
    multiplier: roundedMult,
    payout,
    status: 'won',
    timestamp,
  };

  const snap = saveBalanceSnapshot(state.userId, nextBalance, storage, timestamp);
  const mergedHistory = state.history.some((entry) => entry.id === active.id)
    ? state.history.map((entry) => (entry.id === active.id ? settledRecord : entry))
    : [settledRecord, ...state.history];
  const nextHistory = saveBetHistory(state.userId, mergedHistory, storage);

  const nextActive = { ...state.activeRoundBets };
  delete nextActive[slotKey];

  return {
    ok: true,
    record: settledRecord,
    state: {
      ...state,
      balance: snap.balance,
      updatedAt: snap.updatedAt,
      activeRoundBets: nextActive,
      history: nextHistory,
      lastError: null,
    },
  };
}

/** Cancels a pending bet and refunds the stake atomically. */
export function cancelBetAction(
  state: WalletState,
  input: { roundId: string; panelIndex: 0 | 1; timestamp?: number },
  storage?: StorageLike | null
): WalletActionResult {
  const { roundId, panelIndex, timestamp = Date.now() } = input;
  const slotKey = buildSlotKey(roundId, panelIndex);
  const active = state.activeRoundBets[slotKey];

  if (!active || active.cashedOut) {
    const error = 'No pending bet available to cancel.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  const nextBalance = roundCurrency(state.balance + active.betAmount);
  const cancelledRecord: BetRecord = {
    id: active.id,
    roundId: active.roundId,
    panelIndex: active.panelIndex,
    betAmount: active.betAmount,
    multiplier: 0,
    payout: active.betAmount,
    status: 'cancelled',
    timestamp,
  };

  const snap = saveBalanceSnapshot(state.userId, nextBalance, storage, timestamp);
  const mergedHistory = state.history.some((entry) => entry.id === active.id)
    ? state.history.map((entry) => (entry.id === active.id ? cancelledRecord : entry))
    : [cancelledRecord, ...state.history];
  const nextHistory = saveBetHistory(state.userId, mergedHistory, storage);

  const nextActive = { ...state.activeRoundBets };
  delete nextActive[slotKey];

  return {
    ok: true,
    record: cancelledRecord,
    state: {
      ...state,
      balance: snap.balance,
      updatedAt: snap.updatedAt,
      activeRoundBets: nextActive,
      history: nextHistory,
      lastError: null,
    },
  };
}

/** Marks an un-cashed active bet as lost after a round crashes. */
export function settleLostBetAction(
  state: WalletState,
  input: { roundId: string; panelIndex: 0 | 1; crashMultiplier?: number; timestamp?: number },
  storage?: StorageLike | null
): WalletActionResult {
  const { roundId, panelIndex, crashMultiplier = 0, timestamp = Date.now() } = input;
  const slotKey = buildSlotKey(roundId, panelIndex);
  const active = state.activeRoundBets[slotKey];
  if (!active) {
    return { ok: false, state };
  }

  const lostRecord: BetRecord = {
    id: active.id,
    roundId: active.roundId,
    panelIndex: active.panelIndex,
    betAmount: active.betAmount,
    multiplier: roundCurrency(Math.max(0, crashMultiplier)),
    payout: 0,
    status: 'lost',
    timestamp,
  };

  const mergedHistory = state.history.some((entry) => entry.id === active.id)
    ? state.history.map((entry) => (entry.id === active.id ? lostRecord : entry))
    : [lostRecord, ...state.history];
  const nextHistory = saveBetHistory(state.userId, mergedHistory, storage);

  const nextActive = { ...state.activeRoundBets };
  delete nextActive[slotKey];

  return {
    ok: true,
    record: lostRecord,
    state: {
      ...state,
      activeRoundBets: nextActive,
      history: nextHistory,
      lastError: null,
    },
  };
}

/** Credits demo funds cleanly with 2-decimal precision and immediate persistence. */
export function depositDemoCreditsAction(
  state: WalletState,
  amount: number,
  storage?: StorageLike | null,
  timestamp = Date.now()
): WalletActionResult {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || Number.isNaN(amount)) {
    const error = 'Enter a valid deposit amount.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }
  const roundedAmount = roundCurrency(amount);
  if (roundedAmount <= 0) {
    const error = 'Deposit amount must be greater than zero.';
    return { ok: false, state: { ...state, lastError: error }, error };
  }

  const nextBalance = roundCurrency(state.balance + roundedAmount);
  const snap = saveBalanceSnapshot(state.userId, nextBalance, storage, timestamp);
  return {
    ok: true,
    state: {
      ...state,
      balance: snap.balance,
      updatedAt: snap.updatedAt,
      lastError: null,
    },
  };
}

/** Resets balance safely (default ₹1,000.00) and clears any interrupted active round bets. */
export function resetBalanceAction(
  state: WalletState,
  nextAmount = DEFAULT_DEMO_BALANCE,
  storage?: StorageLike | null,
  timestamp = Date.now()
): WalletActionResult {
  const safeAmount =
    typeof nextAmount === 'number' && Number.isFinite(nextAmount) && nextAmount >= 0
      ? roundCurrency(nextAmount)
      : DEFAULT_DEMO_BALANCE;
  const snap = saveBalanceSnapshot(state.userId, safeAmount, storage, timestamp);
  return {
    ok: true,
    state: {
      ...state,
      balance: snap.balance,
      updatedAt: snap.updatedAt,
      activeRoundBets: {},
      lastError: null,
    },
  };
}
