export type RoundPhase = 'betting' | 'flying' | 'crashed';

export type PayoutRail = 'bank_ach' | 'crypto_usdc' | 'card_direct' | 'paypal';

export type WithdrawalStatus = 'pending_review' | 'processing' | 'completed' | 'cancelled';

export interface RoundHistoryItem {
  roundId: string;
  crashMultiplier: number;
  crashPoint?: number;
  serverSeedHash: string;
  serverSeed: string;
  revealedServerSeed?: string;
  hmacHex?: string;
  clientSeed: string;
  nonce: number;
  timestamp: number;
}

export interface LiveBetEntry {
  betId: string;
  sessionId: string;
  playerName: string;
  roundId: string;
  panelIndex: 0 | 1;
  amount: number;
  autoCashout: number | null;
  status: 'active' | 'cashed_out' | 'lost';
  cashoutMultiplier: number | null;
  payout: number | null;
  createdAt: number;
  avatarId?: number;
  isBot?: boolean;
}

export interface RoundLobbyStats {
  totalBetsCount: number;
  cashedOutCount: number;
  totalWinUsd: number;
}

export interface PublicRoundState {
  roundId: string;
  phase: RoundPhase;
  roundState?: 'waiting' | 'flying' | 'crashed';
  multiplier: number;
  elapsedMs: number;
  bettingEndsAt: number | null;
  phaseStartedAt: number;
  roundStartTime?: number | null;
  startTimestamp?: number | null;
  serverTime?: number;
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
  revealedServerSeed: string | null;
  crashMultiplier: number | null;
  crashPoint?: number | null;
  hmacHex?: string | null;
}

export interface SavedPaymentMethod {
  id: string;
  userId: string;
  rail: PayoutRail;
  label: string;
  destinationMasked: string;
  networkOrRouting: string;
  isVerified: boolean;
  createdAt: number;
}

export interface WithdrawalRecord {
  id: string;
  userId: string;
  methodId: string;
  rail: PayoutRail;
  destinationMasked: string;
  amount: number;
  fee: number;
  netAmount: number;
  referenceCode: string;
  status: WithdrawalStatus;
  securityVerified: boolean;
  createdAt: number;
  updatedAt: number;
  holderName?: string;
  bankName?: string;
  ifscCode?: string;
  upiApp?: string;
  methodKind?: 'upi' | 'bank' | 'card' | 'crypto';
}

export interface QrDepositRequestRecord {
  id: string;
  referenceCode: string;
  utr: string;
  upiId: string;
  amount: number;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  updatedAt?: number;
  verifiedViaSms?: boolean;
  verifiedAt?: number;
  mismatchCode?: string | null;
  rejectionReason?: string | null;
  smsAmount?: number | null;
  methodKind?: 'upi' | 'bank';
  bankName?: string;
  ifscCode?: string;
  holderName?: string;
}

export interface SettledBetRecord {
  id: string;
  userId: string;
  roundId: string;
  panelIndex: 0 | 1;
  amount: number;
  autoCashout: number;
  cashoutMultiplier: number;
  payout: number;
  profit: number;
  status: 'won' | 'lost';
  serverSeedHash: string;
  createdAt: number;
}

export type InboxMessageCategory = 'withdrawal' | 'deposit' | 'issue' | 'system';

export type InboxMessageDirection = 'incoming' | 'outgoing';

export type InboxMessageSeverity = 'info' | 'success' | 'warning' | 'error';

export interface InboxMessage {
  id: string;
  category: InboxMessageCategory;
  direction: InboxMessageDirection;
  title: string;
  body: string;
  referenceId?: string | null;
  statusTag?: string | null;
  severity: InboxMessageSeverity;
  read: boolean;
  createdAt: number;
}

export interface WalletSummary {
  balance: number;
  lockedBalance: number;
  totalDeposited: number;
  totalWithdrawn: number;
  hasPin: boolean;
  kycTier: 'standard' | 'verified';
}

export type ServerWsMessage =
  | {
      type: 'init';
      sessionId: string;
      streamToken?: string;
      round: PublicRoundState;
      history: RoundHistoryItem[];
      liveBets: LiveBetEntry[];
      previousBets: LiveBetEntry[];
      stats: RoundLobbyStats;
      wallet: WalletSummary;
      serverTime?: number;
    }
  | {
      type: 'round_waiting';
      roundId: string;
      roundState: 'waiting';
      serverSeedHash: string;
      clientSeed: string;
      nonce: number;
      bettingEndsAt: number | null;
      serverTime: number;
      round: PublicRoundState;
      stats?: RoundLobbyStats;
    }
  | {
      type: 'round_started';
      roundId: string;
      roundState: 'flying';
      startTimestamp: number;
      serverSeedHash: string;
      clientSeed: string;
      nonce: number;
      serverTime: number;
      round: PublicRoundState;
    }
  | {
      type: 'round_tick';
      roundId: string;
      roundState: 'flying';
      elapsedMs: number;
      multiplier: number;
      startTimestamp: number;
      roundStartTime: number;
      serverTime: number;
    }
  | {
      type: 'round_crashed';
      roundId: string;
      roundState: 'crashed';
      crashPoint: number;
      crashMultiplier: number;
      revealedServerSeed: string;
      serverSeedHash: string;
      hmacHex: string;
      clientSeed: string;
      nonce: number;
      elapsedMs: number;
      serverTime: number;
      round: PublicRoundState;
      history: RoundHistoryItem[];
      stats?: RoundLobbyStats;
      previousBets?: LiveBetEntry[];
    }
  | {
      type: 'round:state';
      round: PublicRoundState;
      history?: RoundHistoryItem[];
      stats?: RoundLobbyStats;
      previousBets?: LiveBetEntry[];
      serverTime?: number;
    }
  | {
      type: 'round:tick';
      roundId: string;
      multiplier: number;
      elapsedMs: number;
      roundStartTime?: number;
      serverTime?: number;
    }
  | {
      type: 'bets:snapshot';
      roundId: string;
      liveBets: LiveBetEntry[];
      stats?: RoundLobbyStats;
    }
  | {
      type: 'bet:placed';
      bet: LiveBetEntry;
      stats?: RoundLobbyStats;
    }
  | {
      type: 'bet:cancelled';
      betId: string;
      roundId: string;
      stats?: RoundLobbyStats;
    }
  | {
      type: 'bet:cashed_out';
      bet: LiveBetEntry;
      stats?: RoundLobbyStats;
    }
  | {
      type: 'wallet:update';
      wallet: WalletSummary;
      sessionId?: string;
      source?: 'identify' | 'mutation' | 'sync' | 'logout';
    }
  | {
      type: 'session:pong';
      serverTime: number;
    }
  | {
      type: 'deposit:verified';
      depositRequest: QrDepositRequestRecord;
      wallet: WalletSummary;
    }
  | {
      type: 'deposit:rejected';
      depositRequest: QrDepositRequestRecord;
    }
  | {
      type: 'message:new';
      message: InboxMessage;
    }
  | {
      type: 'messages:sync';
      messages: InboxMessage[];
    }
  | {
      type: 'error';
      code: string;
      message: string;
      accountKey?: string;
      serverBalance?: number;
      betAmount?: number;
      authoritative?: boolean;
      wallet?: WalletSummary;
    };

export type WalletTransactionKind =
  | 'deposit_verified'
  | 'withdrawal_request'
  | 'withdrawal_approved'
  | 'withdrawal_rejected'
  | 'withdrawal_cancelled'
  | 'bet_placed'
  | 'bet_cancelled'
  | 'bet_win';

export interface WalletTransaction {
  id: string;
  accountKey: string;
  displayName: string;
  kind: WalletTransactionKind;
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  referenceId: string | null;
  note: string;
  actor: 'system' | 'user' | 'sms_webhook' | 'admin';
  createdAt: number;
}

export interface AdminOverview {
  totalUsers: number;
  totalDepositsAmount: number;
  pendingDepositsCount: number;
  approvedDepositsCount: number;
  rejectedDepositsCount: number;
  pendingWithdrawalsCount: number;
  approvedWithdrawalsCount: number;
  rejectedWithdrawalsCount: number;
  totalWithdrawnAmount: number;
  smsCreditsCount: number;
  openTicketsCount: number;
  transactionsCount: number;
}

