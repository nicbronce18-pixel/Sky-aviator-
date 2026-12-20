import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import Razorpay from 'razorpay';
import { WebSocket, WebSocketServer } from 'ws';
import {
  calculatePayout,
  computeCrashMultiplierFromHex,
  elapsedMsForMultiplier,
  multiplierAtElapsedMs,
} from './src/shared/aviatorMath.ts';
import {
  calculateWithdrawalQuote,
  generateReferenceCode,
  isValidPinFormat,
  validateAccountHolderName,
  validateBankWithdrawalDetails,
  validateDepositAmount,
  validateUpiId,
  validateUtrReference,
  validateWithdrawalDestination,
} from './src/shared/cashierRules.ts';
import {
  maskAccountNumber,
  maskPhoneNumber,
  parseIncomingSmsTransaction,
  validateDepositAgainstSms,
  type DepositValidationAuditLog,
  type StoredSmsCredit,
  type TransactionValidationResult,
} from './src/shared/smsTransactionLogic.ts';
import {
  generateReferralCode,
  normalizeReferralCode,
} from './src/shared/referralLogic.ts';
import { buildDynamicUpiLinks } from './src/shared/upiLinks.ts';
import {
  buildRazorpayReceipt,
  classifyRazorpayErrorStatus,
  validateRazorpayOrderInput,
  verifyRazorpaySignature,
} from './src/shared/razorpayLogic.ts';
import type {
  AdminOverview,
  InboxMessage,
  InboxMessageCategory,
  InboxMessageDirection,
  InboxMessageSeverity,
  LiveBetEntry,
  PayoutRail,
  PublicRoundState,
  QrDepositRequestRecord,
  RoundHistoryItem,
  SavedPaymentMethod,
  ServerWsMessage,
  WalletSummary,
  WalletTransaction,
  WalletTransactionKind,
  WithdrawalRecord,
} from './src/shared/types.ts';
import {
  isAuthorizedAdminToken,
  verifyFirebaseIdToken,
  type VerifiedFirebaseToken,
} from './serverFirebaseAuth.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;

const BETTING_DURATION_MS = 5500;
const CRASHED_COOLDOWN_MS = 3200;
const FLIGHT_TICK_MS = 50;
const PUBLIC_CLIENT_SEED = 'aerovault-global-flight-deck-v1';

interface InternalRound {
  roundId: string;
  nonce: number;
  serverSeed: string;
  serverSeedHash: string;
  clientSeed: string;
  crashMultiplier: number;
  targetCrashElapsedMs: number;
  phase: 'betting' | 'flying' | 'crashed';
  multiplier: number;
  elapsedMs: number;
  phaseStartedAt: number;
  bettingEndsAt: number | null;
}

interface SessionAccount {
  key: string;
  displayName: string;
  wallet: WalletSummary;
  pinHash: string;
  paymentMethods: SavedPaymentMethod[];
  withdrawals: WithdrawalRecord[];
  depositRequests: QrDepositRequestRecord[];
  messages: InboxMessage[];
  seenIdempotencyKeys: Set<string>;
  referralCode: string;
  referredBy: string | null;
  recentReferrals: Array<{ id: string; maskedHandle: string; joinedAt: number }>;
}

interface ClientConnection {
  ws: WebSocket;
  sessionId: string;
  accountKey: string;
}

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key: string, message: string): string {
  return crypto.createHmac('sha256', key).update(message).digest('hex');
}

function hashPinServer(pin: string): string {
  return crypto.createHash('sha256').update(`aerovault-pin-v1:${pin.trim()}`).digest('hex');
}

const accounts = new Map<string, SessionAccount>();
const referralCodeToAccountKey = new Map<string, string>();
const smsCreditsByUtr = new Map<string, StoredSmsCredit>();
const depositAuditLogs: DepositValidationAuditLog[] = [];
const walletTransactions: WalletTransaction[] = [];
const connections = new Set<ClientConnection>();

interface StoredRazorpayOrder {
  orderId: string;
  accountKey: string;
  amountPaise: number;
  currency: string;
  receipt: string;
  status: 'created' | 'paid';
  paymentId: string | null;
  createdAt: number;
  paidAt: number | null;
}

const razorpayOrders = new Map<string, StoredRazorpayOrder>();

function getRazorpayCredentials(): { keyId: string; keySecret: string } {
  return {
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
  };
}

function createRazorpayClient(): Razorpay | null {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) return null;
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

function recordWalletTransaction(input: {
  acc: SessionAccount;
  kind: WalletTransactionKind;
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  referenceId?: string | null;
  note: string;
  actor: WalletTransaction['actor'];
}): WalletTransaction {
  const tx: WalletTransaction = {
    id: `tx_${crypto.randomBytes(6).toString('hex')}`,
    accountKey: input.acc.key,
    displayName: input.acc.displayName,
    kind: input.kind,
    amount: Math.round(input.amount * 100) / 100,
    balanceBefore: Math.round(input.balanceBefore * 100) / 100,
    balanceAfter: Math.round(input.balanceAfter * 100) / 100,
    referenceId: input.referenceId ?? null,
    note: input.note.slice(0, 240),
    actor: input.actor,
    createdAt: Date.now(),
  };
  walletTransactions.unshift(tx);
  if (walletTransactions.length > 1000) {
    walletTransactions.length = 1000;
  }
  return tx;
}

function maskReferralHandle(name: string): string {
  const clean = String(name || 'Pilot').trim().replace(/\s+/g, ' ');
  if (clean.length <= 2) return `${clean[0] ?? 'P'}***`;
  return `${clean.slice(0, 2)}***${clean.slice(-1)}`;
}

function getSmsConfig() {
  return {
    receivingAccountNumber: (process.env.RECEIVING_ACCOUNT_NUMBER || '028301000031860').trim(),
    forwarderPhone: (process.env.SMS_FORWARDER_PHONE || '8328994428').trim(),
    webhookSecret: (process.env.SMS_WEBHOOK_SECRET || '').trim(),
  };
}

function verifyWebhookSecret(req: express.Request, expectedSecret: string): boolean {
  if (!expectedSecret) return false;
  const authHeader = req.header('authorization') || '';
  const customHeader = req.header('x-sms-webhook-secret') || '';
  const provided = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : customHeader.trim();
  if (!provided) return false;
  const expectedDigest = crypto.createHash('sha256').update(expectedSecret).digest();
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

function recordDepositAuditLog(
  acc: SessionAccount,
  deposit: QrDepositRequestRecord,
  validation: TransactionValidationResult,
  source: DepositValidationAuditLog['source']
): DepositValidationAuditLog {
  const entry: DepositValidationAuditLog = {
    id: `aud_${crypto.randomBytes(6).toString('hex')}`,
    depositId: deposit.id,
    accountKey: acc.key,
    referenceCode: deposit.referenceCode,
    submittedUtr: validation.submittedUtr,
    submittedAmount: validation.submittedAmount,
    smsUtr: validation.smsUtr,
    smsAmount: validation.smsAmount,
    outcome: validation.status,
    mismatchCode: validation.mismatchCode,
    reason:
      validation.reason ??
      `Exact UTR (${validation.submittedUtr}) and amount (₹${validation.submittedAmount.toFixed(2)}) match verified via incoming bank SMS.`,
    checkedAt: Date.now(),
    source,
  };
  depositAuditLogs.unshift(entry);
  if (depositAuditLogs.length > 500) {
    depositAuditLogs.length = 500;
  }
  return entry;
}

function pushAccountMessage(
  acc: SessionAccount,
  input: {
    category: InboxMessageCategory;
    direction?: InboxMessageDirection;
    title: string;
    body: string;
    referenceId?: string | null;
    statusTag?: string | null;
    severity?: InboxMessageSeverity;
    read?: boolean;
  }
): InboxMessage {
  const message: InboxMessage = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    category: input.category,
    direction: input.direction ?? 'incoming',
    title: input.title,
    body: input.body,
    referenceId: input.referenceId ?? null,
    statusTag: input.statusTag ?? null,
    severity: input.severity ?? 'info',
    read: input.read ?? false,
    createdAt: Date.now(),
  };
  acc.messages.unshift(message);
  if (acc.messages.length > 100) {
    acc.messages.length = 100;
  }
  sendToAccount(acc.key, { type: 'message:new', message });
  return message;
}

function creditAccountForVerifiedDeposit(
  acc: SessionAccount,
  deposit: QrDepositRequestRecord,
  smsCredit: StoredSmsCredit,
  source: DepositValidationAuditLog['source']
): DepositValidationAuditLog {
  const now = Date.now();
  const validation = validateDepositAgainstSms(deposit, smsCredit);
  const balanceBefore = acc.wallet.balance;
  acc.wallet.balance = Math.round((acc.wallet.balance + deposit.amount) * 100) / 100;
  acc.wallet.totalDeposited = Math.round((acc.wallet.totalDeposited + deposit.amount) * 100) / 100;
  deposit.status = 'approved';
  deposit.verifiedViaSms = true;
  deposit.verifiedAt = now;
  deposit.updatedAt = now;
  deposit.mismatchCode = null;
  deposit.rejectionReason = null;
  deposit.smsAmount = smsCredit.amount;
  smsCredit.status = 'matched';
  smsCredit.matchedAccountKey = acc.key;
  smsCredit.matchedDepositId = deposit.id;
  smsCredit.matchedAt = now;

  recordWalletTransaction({
    acc,
    kind: 'deposit_verified',
    amount: deposit.amount,
    balanceBefore,
    balanceAfter: acc.wallet.balance,
    referenceId: deposit.utr,
    note: `SMS-verified UPI deposit (${deposit.referenceCode})`,
    actor: source === 'sms_webhook' ? 'sms_webhook' : 'system',
  });

  const auditEntry = recordDepositAuditLog(acc, deposit, validation, source);

  pushAccountMessage(acc, {
    category: 'deposit',
    title: `Deposit Credited · ₹${deposit.amount.toFixed(2)}`,
    body: `Your UPI deposit (UTR ${deposit.utr}) matched the verified incoming bank SMS and has been credited to your wallet. Available balance: ₹${acc.wallet.balance.toFixed(2)}.`,
    referenceId: deposit.utr,
    statusTag: 'CREDITED',
    severity: 'success',
  });

  sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });
  sendToAccount(acc.key, {
    type: 'deposit:verified',
    depositRequest: deposit,
    wallet: acc.wallet,
  });
  return auditEntry;
}

function rejectDepositForMismatch(
  acc: SessionAccount,
  deposit: QrDepositRequestRecord,
  validation: TransactionValidationResult,
  source: DepositValidationAuditLog['source']
): DepositValidationAuditLog {
  const now = Date.now();
  deposit.status = 'rejected';
  deposit.verifiedViaSms = false;
  deposit.updatedAt = now;
  deposit.mismatchCode = validation.mismatchCode;
  deposit.rejectionReason = validation.reason;
  deposit.smsAmount = validation.smsAmount;

  const auditEntry = recordDepositAuditLog(acc, deposit, validation, source);

  pushAccountMessage(acc, {
    category: 'deposit',
    title: `Deposit Rejected · ₹${deposit.amount.toFixed(2)}`,
    body: validation.reason ?? `UTR ${deposit.utr} could not be matched against bank SMS records.`,
    referenceId: deposit.utr,
    statusTag: 'REJECTED',
    severity: 'error',
  });

  sendToAccount(acc.key, {
    type: 'deposit:rejected',
    depositRequest: deposit,
  });
  return auditEntry;
}
const roundBets = new Map<string, LiveBetEntry>();
let previousRoundBets: LiveBetEntry[] = [];
const roundHistory: RoundHistoryItem[] = [];
let roundCounter = 1040;
let lobbyStats: { totalBetsCount: number; cashedOutCount: number; totalWinUsd: number } = {
  totalBetsCount: 284,
  cashedOutCount: 0,
  totalWinUsd: 0,
};
let lobbyScaleMultiplier = 14;
let lastBotBroadcastAt = 0;

const LOBBY_HANDLES = [
  'd***3',
  'd***0',
  'd***7',
  'd***4',
  'k***8',
  'm***2',
  'v***5',
  'a***9',
  'r***1',
  's***6',
  'j***3',
  'p***4',
  't***7',
  'n***2',
  'l***8',
  'b***5',
  'c***1',
  'e***9',
  'r***4',
  's***9',
  'p***2',
  'v***8',
  'a***1',
  'k***5',
  'm***7',
  'n***3',
  't***6',
  'h***2',
  'g***9',
  'y***4',
];
const LOBBY_STAKES = [
  5000, 10000, 15000, 20000, 25000, 25000, 35000, 50000, 50000, 75000, 100000, 125000, 150000,
  200000,
];

function getOrCreateAccount(key: string, displayName = 'Pilot Guest'): SessionAccount {
  let acc = accounts.get(key);
  if (!acc) {
    acc = {
      key,
      displayName,
      wallet: {
        balance: 0,
        lockedBalance: 0,
        totalDeposited: 0,
        totalWithdrawn: 0,
        hasPin: false,
        kycTier: 'standard',
      },
      pinHash: '',
      paymentMethods: [
        {
          id: `pm_${key.slice(0, 8)}_ach`,
          userId: key,
          rail: 'bank_ach',
          label: 'Primary Checking',
          destinationMasked: 'ACH •••• 4821',
          networkOrRouting: '021000021',
          isVerified: true,
          createdAt: Date.now() - 86400000,
        },
        {
          id: `pm_${key.slice(0, 8)}_usdc`,
          userId: key,
          rail: 'crypto_usdc',
          label: 'Base USDC Vault',
          destinationMasked: '0x71C7...976F',
          networkOrRouting: 'Base',
          isVerified: true,
          createdAt: Date.now() - 43200000,
        },
      ],
      withdrawals: [],
      depositRequests: [],
      messages: [
        {
          id: `msg_welcome_${key.slice(0, 8)}`,
          category: 'system',
          direction: 'incoming',
          title: 'Welcome aboard Aviator',
          body: 'All withdrawal updates, deposit verification results, rejections, and support replies arrive here automatically. Use the composer below to report any withdrawal, deposit, or game issue.',
          referenceId: null,
          statusTag: 'NEW',
          severity: 'info',
          read: false,
          createdAt: Date.now(),
        },
      ],
      seenIdempotencyKeys: new Set<string>(),
      referralCode: generateReferralCode(key),
      referredBy: null,
      recentReferrals: [],
    };
    accounts.set(key, acc);
    referralCodeToAccountKey.set(acc.referralCode, key);
  } else {
    if (displayName && displayName !== 'Pilot Guest' && acc.displayName === 'Pilot Guest') {
      acc.displayName = displayName;
    }
    if (!referralCodeToAccountKey.has(acc.referralCode)) {
      referralCodeToAccountKey.set(acc.referralCode, key);
    }
  }
  return acc;
}

// Seed initial provably-fair cryptographic round history
function seedInitialRoundHistory(): void {
  const now = Date.now();
  for (let i = 14; i >= 1; i--) {
    const nonce = roundCounter - i;
    const serverSeed = crypto
      .createHash('sha256')
      .update(`aerovault-genesis-round-${nonce}`)
      .digest('hex');
    const serverSeedHash = sha256(serverSeed);
    const hmac = hmacSha256(serverSeed, `${PUBLIC_CLIENT_SEED}:${nonce}`);
    const crashMultiplier = computeCrashMultiplierFromHex(hmac);
    roundHistory.push({
      roundId: `R-${nonce}`,
      crashMultiplier,
      serverSeedHash,
      serverSeed,
      clientSeed: PUBLIC_CLIENT_SEED,
      nonce,
      timestamp: now - i * 18000,
    });
  }
}

function seedPreviousRoundBetsFromHistory(): void {
  const latest = roundHistory[0];
  if (!latest) return;
  const crash = latest.crashMultiplier;
  const seeded: LiveBetEntry[] = [];
  for (let i = 0; i < 24; i++) {
    const stake = LOBBY_STAKES[(i + 4) % LOBBY_STAKES.length];
    const target = Number((1.28 + ((i * 0.73) % 14.5)).toFixed(2));
    const won = target < crash;
    const payout = won ? calculatePayout(stake, target) : 0;
    seeded.push({
      betId: `prev_${latest.roundId}_${i}`,
      sessionId: `lobby_${i}`,
      playerName: LOBBY_HANDLES[i % LOBBY_HANDLES.length],
      roundId: latest.roundId,
      panelIndex: i % 2 === 0 ? 0 : 1,
      amount: stake,
      autoCashout: target,
      status: won ? 'cashed_out' : 'lost',
      cashoutMultiplier: won ? target : crash,
      payout,
      createdAt: latest.timestamp,
      avatarId: i % 8,
      isBot: true,
    });
  }
  seeded.sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0));
  previousRoundBets = seeded;
}

seedInitialRoundHistory();
seedPreviousRoundBetsFromHistory();

function seedLobbyBetsForRound(round: InternalRound, immediate = false): void {
  const count = 26;
  const baseTotal = 1280 + Math.floor(Math.random() * 820);
  lobbyScaleMultiplier = Math.max(25, Math.round(baseTotal / count));
  lobbyStats = {
    totalBetsCount: immediate ? baseTotal : Math.max(85, Math.floor(baseTotal * 0.35)),
    cashedOutCount: 0,
    totalWinUsd: 0,
  };

  for (let i = 0; i < count; i++) {
    const delayMs = immediate ? 0 : 180 + Math.floor((i / count) * 3400);
    const spawn = () => {
      if (currentRound.roundId !== round.roundId || currentRound.phase !== 'betting') return;
      const stake = LOBBY_STAKES[Math.floor(Math.random() * LOBBY_STAKES.length)];
      // Mix of early (1.08x-3.2x), medium (3.2x-10x), and high (10x-20x) targets
      const roll = Math.random();
      const targetRaw =
        roll < 0.65
          ? 1.08 + Math.random() * 2.15
          : roll < 0.9
            ? 3.2 + Math.random() * 6.8
            : 10.0 + Math.random() * 9.5;
      const autoCashout = Math.round(targetRaw * 100) / 100;
      const bet: LiveBetEntry = {
        betId: `lobby_${round.roundId}_${i}_${crypto.randomBytes(3).toString('hex')}`,
        sessionId: `lobby_${i}`,
        playerName: LOBBY_HANDLES[(i + round.nonce) % LOBBY_HANDLES.length],
        roundId: round.roundId,
        panelIndex: i % 2 === 0 ? 0 : 1,
        amount: stake,
        autoCashout,
        status: 'active',
        cashoutMultiplier: null,
        payout: null,
        createdAt: Date.now(),
        avatarId: (i + round.nonce) % 8,
        isBot: true,
      };
      roundBets.set(bet.betId, bet);
      if (!immediate) {
        lobbyStats.totalBetsCount = Math.min(baseTotal, lobbyStats.totalBetsCount + lobbyScaleMultiplier);
        broadcast({
          type: 'bet:placed',
          bet,
          stats: { ...lobbyStats },
        });
      }
    };
    if (immediate) {
      spawn();
    } else {
      setTimeout(spawn, delayMs);
    }
  }
}

function createNextRound(): InternalRound {
  roundCounter += 1;
  const nonce = roundCounter;
  const serverSeed = crypto.randomBytes(32).toString('hex');
  const serverSeedHash = sha256(serverSeed);
  const hmac = hmacSha256(serverSeed, `${PUBLIC_CLIENT_SEED}:${nonce}`);
  const crashMultiplier = computeCrashMultiplierFromHex(hmac);
  const targetCrashElapsedMs = Math.max(0, elapsedMsForMultiplier(crashMultiplier));
  const now = Date.now();

  return {
    roundId: `R-${nonce}`,
    nonce,
    serverSeed,
    serverSeedHash,
    clientSeed: PUBLIC_CLIENT_SEED,
    crashMultiplier,
    targetCrashElapsedMs,
    phase: 'betting',
    multiplier: 1.0,
    elapsedMs: 0,
    phaseStartedAt: now,
    bettingEndsAt: now + BETTING_DURATION_MS,
  };
}

let currentRound: InternalRound = createNextRound();
seedLobbyBetsForRound(currentRound, true);

function toPublicRound(r: InternalRound): PublicRoundState {
  return {
    roundId: r.roundId,
    phase: r.phase,
    multiplier: r.multiplier,
    elapsedMs: r.elapsedMs,
    bettingEndsAt: r.bettingEndsAt,
    phaseStartedAt: r.phaseStartedAt,
    serverSeedHash: r.serverSeedHash,
    clientSeed: r.clientSeed,
    nonce: r.nonce,
    revealedServerSeed: r.phase === 'crashed' ? r.serverSeed : null,
    crashMultiplier: r.phase === 'crashed' ? r.crashMultiplier : null,
  };
}

function broadcast(msg: ServerWsMessage): void {
  const payload = JSON.stringify(msg);
  for (const conn of connections) {
    if (conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(payload);
    }
  }
}

function sendToAccount(accountKey: string, msg: ServerWsMessage): void {
  const payload = JSON.stringify(msg);
  for (const conn of connections) {
    if (conn.accountKey === accountKey && conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(payload);
    }
  }
}

function settleBetCashout(bet: LiveBetEntry, multiplier: number, emitIndividual = true): boolean {
  if (bet.status !== 'active') return false;
  const payout = calculatePayout(bet.amount, multiplier);
  bet.status = 'cashed_out';
  bet.cashoutMultiplier = multiplier;
  bet.payout = payout;

  if (bet.isBot) {
    lobbyStats.cashedOutCount = Math.min(
      lobbyStats.totalBetsCount,
      lobbyStats.cashedOutCount + lobbyScaleMultiplier
    );
    lobbyStats.totalWinUsd =
      Math.round((lobbyStats.totalWinUsd + payout * (lobbyScaleMultiplier * 0.04)) * 100) / 100;
    return true;
  }

  lobbyStats.cashedOutCount += 1;
  lobbyStats.totalWinUsd = Math.round((lobbyStats.totalWinUsd + payout) * 100) / 100;

  const acc = getOrCreateAccount(bet.sessionId, bet.playerName);
  const balanceBefore = acc.wallet.balance;
  acc.wallet.balance = Math.round((acc.wallet.balance + payout) * 100) / 100;
  recordWalletTransaction({
    acc,
    kind: 'bet_win',
    amount: payout,
    balanceBefore,
    balanceAfter: acc.wallet.balance,
    referenceId: bet.roundId,
    note: `Cashout at ${multiplier.toFixed(2)}x on stake ₹${bet.amount.toFixed(2)}`,
    actor: 'system',
  });

  if (emitIndividual) {
    broadcast({ type: 'bet:cashed_out', bet, stats: { ...lobbyStats } });
  }
  sendToAccount(bet.sessionId, { type: 'wallet:update', wallet: acc.wallet });
  return true;
}

function startFlightPhase(): void {
  currentRound.phase = 'flying';
  currentRound.phaseStartedAt = Date.now();
  currentRound.bettingEndsAt = null;
  currentRound.multiplier = 1.0;
  currentRound.elapsedMs = 0;

  broadcast({
    type: 'round:state',
    round: toPublicRound(currentRound),
  });

  if (currentRound.crashMultiplier <= 1.0) {
    triggerCrashPhase();
    return;
  }

  const flightInterval = setInterval(() => {
    if (currentRound.phase !== 'flying') {
      clearInterval(flightInterval);
      return;
    }

    const elapsed = Date.now() - currentRound.phaseStartedAt;
    if (elapsed >= currentRound.targetCrashElapsedMs) {
      clearInterval(flightInterval);
      triggerCrashPhase();
      return;
    }

    const nextMult = multiplierAtElapsedMs(elapsed);
    currentRound.elapsedMs = elapsed;
    currentRound.multiplier = nextMult;

    // Server-side auto-cashout execution (real bets + live lobby stream)
    let botSettledInTick = false;
    for (const bet of roundBets.values()) {
      if (
        bet.status === 'active' &&
        bet.autoCashout !== null &&
        bet.autoCashout >= 1.01 &&
        nextMult >= bet.autoCashout &&
        bet.autoCashout < currentRound.crashMultiplier
      ) {
        settleBetCashout(bet, bet.autoCashout, !bet.isBot);
        if (bet.isBot) {
          botSettledInTick = true;
        }
      }
    }

    const nowTs = Date.now();
    if (botSettledInTick && nowTs - lastBotBroadcastAt >= 280) {
      lastBotBroadcastAt = nowTs;
      broadcast({
        type: 'bets:snapshot',
        roundId: currentRound.roundId,
        liveBets: Array.from(roundBets.values()),
        stats: { ...lobbyStats },
      });
    }

    broadcast({
      type: 'round:tick',
      roundId: currentRound.roundId,
      multiplier: nextMult,
      elapsedMs: elapsed,
    });
  }, FLIGHT_TICK_MS);
}

function triggerCrashPhase(): void {
  currentRound.phase = 'crashed';
  currentRound.multiplier = currentRound.crashMultiplier;
  currentRound.elapsedMs = currentRound.targetCrashElapsedMs;
  currentRound.phaseStartedAt = Date.now();

  for (const bet of roundBets.values()) {
    if (bet.status === 'active') {
      bet.status = 'lost';
      bet.cashoutMultiplier = currentRound.crashMultiplier;
      bet.payout = 0;
    }
  }

  roundHistory.unshift({
    roundId: currentRound.roundId,
    crashMultiplier: currentRound.crashMultiplier,
    serverSeedHash: currentRound.serverSeedHash,
    serverSeed: currentRound.serverSeed,
    clientSeed: currentRound.clientSeed,
    nonce: currentRound.nonce,
    timestamp: Date.now(),
  });
  if (roundHistory.length > 40) {
    roundHistory.length = 40;
  }

  const snapshotBets = Array.from(roundBets.values());
  previousRoundBets = snapshotBets.map((b) => ({ ...b }));

  broadcast({
    type: 'round:state',
    round: toPublicRound(currentRound),
    history: roundHistory.slice(0, 24),
    stats: { ...lobbyStats },
    previousBets: previousRoundBets,
  });
  broadcast({
    type: 'bets:snapshot',
    roundId: currentRound.roundId,
    liveBets: snapshotBets,
    stats: { ...lobbyStats },
  });

  setTimeout(() => {
    roundBets.clear();
    currentRound = createNextRound();
    seedLobbyBetsForRound(currentRound, false);
    broadcast({
      type: 'round:state',
      round: toPublicRound(currentRound),
      stats: { ...lobbyStats },
    });
    broadcast({
      type: 'bets:snapshot',
      roundId: currentRound.roundId,
      liveBets: Array.from(roundBets.values()),
      stats: { ...lobbyStats },
    });
    setTimeout(startFlightPhase, BETTING_DURATION_MS);
  }, CRASHED_COOLDOWN_MS);
}

// Kick off the continuous round lifecycle
setTimeout(startFlightPhase, BETTING_DURATION_MS);

function getSessionFromReq(req: express.Request): SessionAccount {
  const raw = req.header('x-session-id') || '';
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  const key = cleaned || 'guest-default';
  return getOrCreateAccount(key);
}

async function createAppServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, roundId: currentRound.roundId, phase: currentRound.phase });
  });

  app.get('/api/ping', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, serverTime: Date.now() });
  });

  app.get('/api/rounds', (_req, res) => {
    res.json({
      current: toPublicRound(currentRound),
      history: roundHistory.slice(0, 24),
    });
  });

  app.get('/api/cashier/state', (req, res) => {
    const acc = getSessionFromReq(req);
    res.json({
      wallet: acc.wallet,
      paymentMethods: acc.paymentMethods,
      withdrawals: acc.withdrawals,
      depositRequests: acc.depositRequests,
    });
  });

  app.get('/api/referrals/me', (req, res) => {
    const acc = getSessionFromReq(req);
    res.json({
      ok: true,
      referralCode: acc.referralCode,
      referredBy: acc.referredBy,
      referredCount: acc.recentReferrals.length,
      recentReferrals: acc.recentReferrals,
    });
  });

  app.post('/api/referrals/apply', (req, res) => {
    const acc = getSessionFromReq(req);
    const rawCode = typeof req.body?.code === 'string' ? req.body.code : '';
    const cleanCode = normalizeReferralCode(rawCode);
    if (!cleanCode) {
      res.status(400).json({ error: 'Invalid referral code format.' });
      return;
    }
    if (cleanCode === acc.referralCode) {
      res.status(400).json({ error: 'You cannot use your own referral code.' });
      return;
    }
    if (acc.referredBy) {
      res.status(409).json({
        error: 'A referral code has already been applied to this account.',
        referredBy: acc.referredBy,
      });
      return;
    }

    acc.referredBy = cleanCode;
    const ownerKey = referralCodeToAccountKey.get(cleanCode);
    if (ownerKey && ownerKey !== acc.key) {
      const owner = accounts.get(ownerKey);
      if (owner) {
        const display =
          typeof req.body?.displayName === 'string' && req.body.displayName.trim()
            ? req.body.displayName.trim()
            : acc.displayName;
        owner.recentReferrals = [
          {
            id: `ref_${crypto.randomBytes(6).toString('hex')}`,
            maskedHandle: maskReferralHandle(display),
            joinedAt: Date.now(),
          },
          ...owner.recentReferrals,
        ].slice(0, 20);
      }
    }

    res.json({
      ok: true,
      referredBy: acc.referredBy,
    });
  });

  app.post('/api/cashier/pin', (req, res) => {
    const acc = getSessionFromReq(req);
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
    if (!isValidPinFormat(pin)) {
      res.status(400).json({ error: 'Security PIN must be 4 to 6 digits.' });
      return;
    }
    acc.pinHash = hashPinServer(pin);
    acc.wallet.hasPin = true;
    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });
    res.json({ ok: true, wallet: acc.wallet, pinHash: acc.pinHash });
  });

  app.post('/api/cashier/deposit', (_req, res) => {
    res.status(403).json({
      error:
        'Direct unverified deposits are disabled. Please deposit ₹100 or more via UPI QR and submit your 12-digit UTR for verification.',
      code: 'DIRECT_DEPOSIT_DISABLED',
    });
  });

  // =========================================================================
  // PRIVATE ADMIN API (/api/admin/*) — Strictly verified Firebase ID Token
  // =========================================================================
  const DEFAULT_ADMIN_PANEL_ORIGIN = 'https://ranjan-game-ui-2026.ai.studio';
  const DEFAULT_ADMIN_PANEL_ORIGINS = [
    DEFAULT_ADMIN_PANEL_ORIGIN,
    'https://ais-dev-u5di77hxkp27yskrwfaicp-292300629456.asia-southeast1.run.app',
    'https://ais-pre-u5di77hxkp27yskrwfaicp-292300629456.asia-southeast1.run.app',
  ];

  const normalizeOrigin = (value: string): string | null => {
    const trimmed = value.trim();
    if (!trimmed || trimmed === '*') return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      if (
        parsed.protocol === 'http:' &&
        parsed.hostname !== 'localhost' &&
        parsed.hostname !== '127.0.0.1'
      ) {
        return null;
      }
      return parsed.origin;
    } catch {
      return null;
    }
  };

  const getAllowedAdminOrigins = (): Set<string> => {
    const allowed = new Set<string>();
    const defaults = [
      ...DEFAULT_ADMIN_PANEL_ORIGINS,
      process.env.ADMIN_PANEL_URL || '',
      process.env.APP_URL || '',
    ];
    for (const candidate of defaults) {
      const normalized = normalizeOrigin(candidate);
      if (normalized) allowed.add(normalized);
    }
    const rawList = process.env.ADMIN_PANEL_ORIGINS || '';
    for (const entry of rawList.split(',')) {
      const normalized = normalizeOrigin(entry);
      if (normalized) allowed.add(normalized);
    }
    return allowed;
  };

  const adminCorsMiddleware: express.RequestHandler = (req, res, next) => {
    const originHeader = req.header('origin');
    if (!originHeader) {
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    res.append('Vary', 'Origin');
    const normalizedOrigin = normalizeOrigin(originHeader);
    if (!normalizedOrigin) {
      res.status(403).json({ error: 'Origin not allowed for admin API.' });
      return;
    }

    const requestHost = (req.header('host') || '').trim().toLowerCase();
    let originHost = '';
    try {
      originHost = new URL(normalizedOrigin).host.toLowerCase();
    } catch {
      res.status(403).json({ error: 'Origin not allowed for admin API.' });
      return;
    }

    const isSameOrigin = Boolean(requestHost && originHost === requestHost);
    const allowedOrigins = getAllowedAdminOrigins();
    const isAllowlisted = allowedOrigins.has(normalizedOrigin);

    if (!isSameOrigin && !isAllowlisted) {
      res.status(403).json({ error: 'Origin not allowed for admin API.' });
      return;
    }

    if (isAllowlisted) {
      res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '86400');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };

  app.use('/api/admin', adminCorsMiddleware);

  const extractBearerToken = (req: express.Request): string => {
    const header = req.header('authorization') || '';
    if (!header.toLowerCase().startsWith('bearer ')) return '';
    return header.slice(7).trim();
  };

  type AdminRequest = express.Request & { adminToken?: VerifiedFirebaseToken };

  const requireAdmin: express.RequestHandler = async (req, res, next) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Sign in with an authorized admin account.' });
      return;
    }
    try {
      const decoded = await verifyFirebaseIdToken(token);
      if (!isAuthorizedAdminToken(decoded)) {
        res.status(403).json({ error: 'Forbidden. This account does not have administrator privileges.' });
        return;
      }
      (req as AdminRequest).adminToken = decoded;
      next();
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
      });
    }
  };

  app.get('/api/admin/me', requireAdmin, (req, res) => {
    const token = (req as AdminRequest).adminToken!;
    res.json({
      ok: true,
      admin: {
        uid: token.uid,
        email: token.email,
        name: token.name,
      },
      connectedAdminUrl:
        normalizeOrigin(process.env.ADMIN_PANEL_URL || '') || DEFAULT_ADMIN_PANEL_ORIGIN,
    });
  });

  app.get('/api/admin/overview', requireAdmin, (_req, res) => {
    let totalDepositsAmount = 0;
    let pendingDepositsCount = 0;
    let approvedDepositsCount = 0;
    let rejectedDepositsCount = 0;
    let pendingWithdrawalsCount = 0;
    let approvedWithdrawalsCount = 0;
    let rejectedWithdrawalsCount = 0;
    let totalWithdrawnAmount = 0;
    let openTicketsCount = 0;

    for (const acc of accounts.values()) {
      for (const dep of acc.depositRequests) {
        if (dep.status === 'pending') pendingDepositsCount += 1;
        else if (dep.status === 'approved') {
          approvedDepositsCount += 1;
          totalDepositsAmount += dep.amount;
        } else if (dep.status === 'rejected') rejectedDepositsCount += 1;
      }
      for (const wd of acc.withdrawals) {
        if (wd.status === 'pending_review' || wd.status === 'processing') pendingWithdrawalsCount += 1;
        else if (wd.status === 'completed') {
          approvedWithdrawalsCount += 1;
          totalWithdrawnAmount += wd.amount;
        } else if (wd.status === 'cancelled') rejectedWithdrawalsCount += 1;
      }
      for (const msg of acc.messages) {
        if (msg.statusTag === 'OPEN') openTicketsCount += 1;
      }
    }

    const overview: AdminOverview = {
      totalUsers: accounts.size,
      totalDepositsAmount: Math.round(totalDepositsAmount * 100) / 100,
      pendingDepositsCount,
      approvedDepositsCount,
      rejectedDepositsCount,
      pendingWithdrawalsCount,
      approvedWithdrawalsCount,
      rejectedWithdrawalsCount,
      totalWithdrawnAmount: Math.round(totalWithdrawnAmount * 100) / 100,
      smsCreditsCount: smsCreditsByUtr.size,
      openTicketsCount,
      transactionsCount: walletTransactions.length,
    };

    res.json({ ok: true, overview });
  });

  app.get('/api/admin/users', requireAdmin, (_req, res) => {
    const users = Array.from(accounts.values()).map((acc) => ({
      accountKey: acc.key,
      displayName: acc.displayName,
      balance: acc.wallet.balance,
      lockedBalance: acc.wallet.lockedBalance,
      totalDeposited: acc.wallet.totalDeposited,
      totalWithdrawn: acc.wallet.totalWithdrawn,
      kycTier: acc.wallet.kycTier,
      hasPin: acc.wallet.hasPin,
      depositsCount: acc.depositRequests.length,
      withdrawalsCount: acc.withdrawals.length,
      referralCode: acc.referralCode,
    }));
    users.sort((a, b) => b.totalDeposited + b.balance - (a.totalDeposited + a.balance));
    res.json({ ok: true, users });
  });

  app.get('/api/admin/deposits', requireAdmin, (_req, res) => {
    const deposits: Array<
      QrDepositRequestRecord & {
        accountKey: string;
        displayName: string;
        smsMatchStatus: 'matched' | 'amount_mismatch' | 'unmatched_sms_present' | 'no_sms';
        smsFoundAmount: number | null;
      }
    > = [];
    for (const acc of accounts.values()) {
      for (const dep of acc.depositRequests) {
        const sms = smsCreditsByUtr.get(dep.utr) ?? null;
        let smsMatchStatus: 'matched' | 'amount_mismatch' | 'unmatched_sms_present' | 'no_sms' = 'no_sms';
        if (sms) {
          if (Math.abs(sms.amount - dep.amount) < 0.01) {
            smsMatchStatus = sms.status === 'matched' ? 'matched' : 'unmatched_sms_present';
          } else {
            smsMatchStatus = 'amount_mismatch';
          }
        }
        deposits.push({
          ...dep,
          accountKey: acc.key,
          displayName: acc.displayName,
          smsMatchStatus,
          smsFoundAmount: sms ? sms.amount : null,
        });
      }
    }
    deposits.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, deposits });
  });

  app.post('/api/admin/deposits/:accountKey/:depositId/verify', requireAdmin, (req, res) => {
    const adminToken = (req as AdminRequest).adminToken!;
    const { accountKey, depositId } = req.params;
    const acc = accounts.get(accountKey);
    if (!acc) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const deposit = acc.depositRequests.find((d) => d.id === depositId);
    if (!deposit) {
      res.status(404).json({ error: 'Deposit request not found.' });
      return;
    }
    if (deposit.status !== 'pending') {
      res.status(409).json({ error: `Deposit is already ${deposit.status.toUpperCase()}.` });
      return;
    }
    if (deposit.amount < 100) {
      res.status(400).json({ error: 'Deposits below ₹100.00 cannot be credited.' });
      return;
    }

    // Strict cross-account duplicate UTR credit prevention
    for (const other of accounts.values()) {
      const alreadyApproved = other.depositRequests.find(
        (d) => d.id !== deposit.id && d.utr === deposit.utr && d.status === 'approved'
      );
      if (alreadyApproved) {
        res.status(409).json({ error: `Duplicate UTR ${deposit.utr} was already credited.` });
        return;
      }
    }

    const smsCredit = smsCreditsByUtr.get(deposit.utr) ?? null;
    if (smsCredit && Math.abs(smsCredit.amount - deposit.amount) >= 0.01) {
      res.status(409).json({
        error: `Amount mismatch: user submitted ₹${deposit.amount.toFixed(2)} but bank SMS recorded ₹${smsCredit.amount.toFixed(2)}.`,
      });
      return;
    }

    if (smsCredit && smsCredit.status !== 'matched') {
      const auditEntry = creditAccountForVerifiedDeposit(acc, deposit, smsCredit, 'manual_check');
      res.json({ ok: true, deposit, wallet: acc.wallet, auditLog: auditEntry, verifiedViaSms: true });
      return;
    }

    const now = Date.now();
    const balanceBefore = acc.wallet.balance;
    acc.wallet.balance = Math.round((acc.wallet.balance + deposit.amount) * 100) / 100;
    acc.wallet.totalDeposited = Math.round((acc.wallet.totalDeposited + deposit.amount) * 100) / 100;
    deposit.status = 'approved';
    deposit.verifiedViaSms = false;
    deposit.verifiedAt = now;
    deposit.updatedAt = now;
    deposit.mismatchCode = null;
    deposit.rejectionReason = null;

    recordWalletTransaction({
      acc,
      kind: 'deposit_verified',
      amount: deposit.amount,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: deposit.utr,
      note: `Admin-verified deposit (${deposit.referenceCode}) by ${adminToken.email || adminToken.uid}`,
      actor: 'admin',
    });

    pushAccountMessage(acc, {
      category: 'deposit',
      title: `Deposit Approved · ₹${deposit.amount.toFixed(2)}`,
      body: `Your deposit request ${deposit.referenceCode} (UTR ${deposit.utr}) has been verified by our finance team and credited to your wallet. Available balance: ₹${acc.wallet.balance.toFixed(2)}.`,
      referenceId: deposit.utr,
      statusTag: 'CREDITED',
      severity: 'success',
    });

    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });
    sendToAccount(acc.key, {
      type: 'deposit:verified',
      depositRequest: deposit,
      wallet: acc.wallet,
    });
    res.json({ ok: true, deposit, wallet: acc.wallet, verifiedViaSms: false });
  });

  app.post('/api/admin/deposits/:accountKey/:depositId/reject', requireAdmin, (req, res) => {
    const { accountKey, depositId } = req.params;
    const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 220) : '';
    const reason = rawReason || 'Payment could not be verified against bank settlement records.';
    const acc = accounts.get(accountKey);
    if (!acc) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const deposit = acc.depositRequests.find((d) => d.id === depositId);
    if (!deposit) {
      res.status(404).json({ error: 'Deposit request not found.' });
      return;
    }
    if (deposit.status !== 'pending') {
      res.status(409).json({ error: `Deposit is already ${deposit.status.toUpperCase()}.` });
      return;
    }

    const auditEntry = rejectDepositForMismatch(
      acc,
      deposit,
      {
        matched: false,
        status: 'rejected',
        mismatchCode: 'UTR_MISMATCH',
        reason,
        submittedUtr: deposit.utr,
        submittedAmount: deposit.amount,
        smsUtr: null,
        smsAmount: null,
      },
      'manual_check'
    );
    res.json({ ok: true, deposit, auditLog: auditEntry });
  });

  app.get('/api/admin/withdrawals', requireAdmin, (_req, res) => {
    const withdrawals: Array<WithdrawalRecord & { accountKey: string; displayName: string }> = [];
    for (const acc of accounts.values()) {
      for (const wd of acc.withdrawals) {
        withdrawals.push({
          ...wd,
          accountKey: acc.key,
          displayName: acc.displayName,
        });
      }
    }
    withdrawals.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, withdrawals });
  });

  app.post('/api/admin/withdrawals/:accountKey/:withdrawalId/process', requireAdmin, (req, res) => {
    const adminToken = (req as AdminRequest).adminToken!;
    const { accountKey, withdrawalId } = req.params;
    const action = req.body?.action === 'approve' ? 'approve' : req.body?.action === 'reject' ? 'reject' : '';
    const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 220) : '';
    if (!action) {
      res.status(400).json({ error: 'Action must be "approve" or "reject".' });
      return;
    }
    const acc = accounts.get(accountKey);
    if (!acc) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const wd = acc.withdrawals.find((w) => w.id === withdrawalId);
    if (!wd) {
      res.status(404).json({ error: 'Withdrawal request not found.' });
      return;
    }
    if (wd.status !== 'pending_review' && wd.status !== 'processing') {
      res.status(409).json({ error: `Withdrawal is already ${wd.status.toUpperCase()}.` });
      return;
    }

    const now = Date.now();
    wd.updatedAt = now;

    if (action === 'approve') {
      wd.status = 'completed';
      acc.wallet.lockedBalance = Math.max(
        0,
        Math.round((acc.wallet.lockedBalance - wd.amount) * 100) / 100
      );
      acc.wallet.totalWithdrawn = Math.round((acc.wallet.totalWithdrawn + wd.amount) * 100) / 100;

      recordWalletTransaction({
        acc,
        kind: 'withdrawal_approved',
        amount: -wd.amount,
        balanceBefore: acc.wallet.balance,
        balanceAfter: acc.wallet.balance,
        referenceId: wd.referenceCode,
        note: rawNote || `Withdrawal approved & settled (net ₹${wd.netAmount.toFixed(2)}) by ${adminToken.email || adminToken.uid}`,
        actor: 'admin',
      });

      pushAccountMessage(acc, {
        category: 'withdrawal',
        title: `Withdrawal Approved · ₹${wd.netAmount.toFixed(2)}`,
        body: `Txn ${wd.referenceCode} to ${wd.destinationMasked} has been approved (Gross ₹${wd.amount.toFixed(2)}, 5% fee ₹${wd.fee.toFixed(2)}, Net payout ₹${wd.netAmount.toFixed(2)}).${rawNote ? ` Note: ${rawNote}` : ''}`,
        referenceId: wd.referenceCode,
        statusTag: 'APPROVED',
        severity: 'success',
      });
    } else {
      const balanceBefore = acc.wallet.balance;
      wd.status = 'cancelled';
      acc.wallet.lockedBalance = Math.max(
        0,
        Math.round((acc.wallet.lockedBalance - wd.amount) * 100) / 100
      );
      acc.wallet.balance = Math.round((acc.wallet.balance + wd.amount) * 100) / 100;

      recordWalletTransaction({
        acc,
        kind: 'withdrawal_rejected',
        amount: wd.amount,
        balanceBefore,
        balanceAfter: acc.wallet.balance,
        referenceId: wd.referenceCode,
        note: rawNote || `Withdrawal rejected & refunded by ${adminToken.email || adminToken.uid}`,
        actor: 'admin',
      });

      pushAccountMessage(acc, {
        category: 'withdrawal',
        title: `Withdrawal Rejected · ₹${wd.amount.toFixed(2)}`,
        body: `Txn ${wd.referenceCode} could not be processed and ₹${wd.amount.toFixed(2)} has been refunded to your wallet.${rawNote ? ` Reason: ${rawNote}` : ''}`,
        referenceId: wd.referenceCode,
        statusTag: 'REJECTED',
        severity: 'error',
      });
    }

    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });
    res.json({ ok: true, withdrawal: wd, wallet: acc.wallet });
  });

  app.get('/api/admin/transactions', requireAdmin, (_req, res) => {
    res.json({ ok: true, transactions: walletTransactions.slice(0, 250) });
  });

  app.get('/api/admin/messages', requireAdmin, (_req, res) => {
    const messages: Array<InboxMessage & { accountKey: string; displayName: string }> = [];
    for (const acc of accounts.values()) {
      for (const msg of acc.messages) {
        messages.push({
          ...msg,
          accountKey: acc.key,
          displayName: acc.displayName,
        });
      }
    }
    messages.sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, messages: messages.slice(0, 200) });
  });

  app.post('/api/admin/messages/reply', requireAdmin, (req, res) => {
    const accountKey = typeof req.body?.accountKey === 'string' ? req.body.accountKey.trim() : '';
    const rawBody = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const rawRef = typeof req.body?.referenceId === 'string' ? req.body.referenceId.trim().slice(0, 48) : '';
    const rawCategory = typeof req.body?.category === 'string' ? req.body.category.trim().toLowerCase() : 'system';
    const allowed: InboxMessageCategory[] = ['withdrawal', 'deposit', 'issue', 'system'];
    const category: InboxMessageCategory = allowed.includes(rawCategory as InboxMessageCategory)
      ? (rawCategory as InboxMessageCategory)
      : 'system';

    const acc = accounts.get(accountKey);
    if (!acc) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (rawBody.length < 2 || rawBody.length > 1000) {
      res.status(400).json({ error: 'Reply must be between 2 and 1,000 characters.' });
      return;
    }
    const msg = pushAccountMessage(acc, {
      category,
      direction: 'incoming',
      title: 'Support Reply',
      body: rawBody,
      referenceId: rawRef || null,
      statusTag: 'REPLIED',
      severity: 'info',
    });
    res.status(201).json({ ok: true, message: msg });
  });

  app.get('/api/messages', (req, res) => {
    const acc = getSessionFromReq(req);
    const unreadCount = acc.messages.filter((m) => !m.read).length;
    res.json({ ok: true, messages: acc.messages, unreadCount });
  });

  app.post('/api/messages', (req, res) => {
    const acc = getSessionFromReq(req);
    const rawCategory = typeof req.body?.category === 'string' ? req.body.category.trim().toLowerCase() : 'issue';
    const allowedCategories: InboxMessageCategory[] = ['withdrawal', 'deposit', 'issue', 'system'];
    const category: InboxMessageCategory = allowedCategories.includes(rawCategory as InboxMessageCategory)
      ? (rawCategory as InboxMessageCategory)
      : 'issue';
    const rawBody = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const rawRef = typeof req.body?.referenceId === 'string' ? req.body.referenceId.trim().slice(0, 48) : '';

    if (rawBody.length < 3) {
      res.status(400).json({ error: 'Please write at least 3 characters describing your message or issue.' });
      return;
    }
    if (rawBody.length > 1000) {
      res.status(400).json({ error: 'Message must be 1,000 characters or fewer.' });
      return;
    }

    const ticketCode = `MSG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const labelMap: Record<InboxMessageCategory, string> = {
      withdrawal: 'Withdrawal Support',
      deposit: 'Deposit Support',
      issue: 'Issue Report',
      system: 'General Message',
    };

    const outgoing = pushAccountMessage(acc, {
      category,
      direction: 'outgoing',
      title: labelMap[category],
      body: rawBody,
      referenceId: rawRef || ticketCode,
      statusTag: 'SENT',
      severity: 'info',
      read: true,
    });

    const refSummary = rawRef ? ` Reference ${rawRef} attached.` : '';
    const ack = pushAccountMessage(acc, {
      category,
      direction: 'incoming',
      title: `Ticket Received · ${ticketCode}`,
      body: `We received your ${labelMap[category].toLowerCase()} message.${refSummary} Status updates will appear right here in your inbox.`,
      referenceId: ticketCode,
      statusTag: 'OPEN',
      severity: 'success',
      read: false,
    });

    const unreadCount = acc.messages.filter((m) => !m.read).length;
    res.status(201).json({
      ok: true,
      ticketCode,
      message: outgoing,
      ack,
      messages: acc.messages,
      unreadCount,
    });
  });

  app.post('/api/messages/mark-read', (req, res) => {
    const acc = getSessionFromReq(req);
    const targetId = typeof req.body?.messageId === 'string' ? req.body.messageId.trim() : '';
    if (targetId) {
      const target = acc.messages.find((m) => m.id === targetId);
      if (target) target.read = true;
    } else {
      for (const m of acc.messages) {
        m.read = true;
      }
    }
    const unreadCount = acc.messages.filter((m) => !m.read).length;
    sendToAccount(acc.key, { type: 'messages:sync', messages: acc.messages });
    res.json({ ok: true, unreadCount, messages: acc.messages });
  });

  app.get('/api/sms/status', (_req, res) => {
    const cfg = getSmsConfig();
    let matchedCount = 0;
    let awaitingMatchCount = 0;
    for (const entry of smsCreditsByUtr.values()) {
      if (entry.status === 'matched') matchedCount += 1;
      else awaitingMatchCount += 1;
    }
    res.json({
      ok: true,
      webhookConfigured: Boolean(cfg.webhookSecret),
      accountMasked: maskAccountNumber(cfg.receivingAccountNumber),
      phoneMasked: maskPhoneNumber(cfg.forwarderPhone),
      matchedCount,
      awaitingMatchCount,
    });
  });

  app.post('/api/sms/webhook', (req, res) => {
    const cfg = getSmsConfig();
    if (!cfg.webhookSecret) {
      res.status(503).json({
        error: 'SMS_WEBHOOK_SECRET is not configured on the server.',
      });
      return;
    }
    if (!verifyWebhookSecret(req, cfg.webhookSecret)) {
      res.status(401).json({ error: 'Unauthorized SMS webhook request.' });
      return;
    }

    const message = typeof req.body?.message === 'string' ? req.body.message : '';
    const senderPhone = typeof req.body?.senderPhone === 'string' ? req.body.senderPhone : '';
    const targetAccountNumber =
      typeof req.body?.targetAccountNumber === 'string' ? req.body.targetAccountNumber : undefined;
    const rawTs = Number(req.body?.receivedAt);
    const receivedAt = Number.isFinite(rawTs) && rawTs > 0 ? Math.floor(rawTs) : Date.now();

    const parsed = parseIncomingSmsTransaction(
      { message, senderPhone, targetAccountNumber },
      {
        receivingAccountNumber: cfg.receivingAccountNumber,
        forwarderPhone: cfg.forwarderPhone,
      }
    );

    if (!parsed.isValidCredit || parsed.amount === null || parsed.utr === null) {
      res.status(422).json({
        ok: false,
        accepted: false,
        reason: parsed.rejectionReason || 'Message did not match a valid credit alert.',
      });
      return;
    }

    // Idempotency guard: prevent duplicate webhook deliveries from double-crediting
    const existingSms = smsCreditsByUtr.get(parsed.utr);
    if (existingSms) {
      res.status(200).json({
        ok: true,
        duplicate: true,
        utr: existingSms.utr,
        status: existingSms.status,
      });
      return;
    }

    const smsCredit: StoredSmsCredit = {
      id: `sms_${crypto.randomBytes(6).toString('hex')}`,
      utr: parsed.utr,
      amount: parsed.amount,
      senderMasked: maskPhoneNumber(senderPhone),
      accountMasked: maskAccountNumber(parsed.accountHint || cfg.receivingAccountNumber),
      receivedAt,
      status: 'unmatched',
      matchedAccountKey: null,
      matchedDepositId: null,
      matchedAt: null,
    };
    smsCreditsByUtr.set(parsed.utr, smsCredit);
    if (smsCreditsByUtr.size > 500) {
      const oldestKey = smsCreditsByUtr.keys().next().value;
      if (oldestKey) smsCreditsByUtr.delete(oldestKey);
    }

    // Search pending QR deposit requests sharing this exact UTR:
    // approve on exact UTR + amount match, or reject & log specific mismatch reason.
    for (const acc of accounts.values()) {
      const pendingByUtr = acc.depositRequests.find(
        (dep) => dep.status === 'pending' && dep.utr === smsCredit.utr
      );
      if (pendingByUtr) {
        const validation = validateDepositAgainstSms(pendingByUtr, smsCredit);
        if (validation.matched) {
          creditAccountForVerifiedDeposit(acc, pendingByUtr, smsCredit, 'sms_webhook');
          res.status(200).json({
            ok: true,
            matched: true,
            status: 'approved',
            utr: smsCredit.utr,
            amount: smsCredit.amount,
            referenceCode: pendingByUtr.referenceCode,
          });
        } else {
          const auditEntry = rejectDepositForMismatch(acc, pendingByUtr, validation, 'sms_webhook');
          res.status(200).json({
            ok: true,
            matched: false,
            status: 'rejected',
            mismatchCode: validation.mismatchCode,
            reason: validation.reason,
            auditLogId: auditEntry.id,
            referenceCode: pendingByUtr.referenceCode,
          });
        }
        return;
      }
    }

    res.status(202).json({
      ok: true,
      matched: false,
      status: 'awaiting_user_utr',
      utr: smsCredit.utr,
      amount: smsCredit.amount,
    });
  });

  app.get('/api/cashier/deposit-audit-logs', (req, res) => {
    const acc = getSessionFromReq(req);
    const logs = depositAuditLogs.filter((entry) => entry.accountKey === acc.key).slice(0, 50);
    res.json({ ok: true, logs });
  });

  app.post('/api/cashier/deposit/:id/validate', (req, res) => {
    const acc = getSessionFromReq(req);
    const id = req.params.id;
    const deposit = acc.depositRequests.find((r) => r.id === id);
    if (!deposit) {
      res.status(404).json({ error: 'Deposit request not found.' });
      return;
    }
    if (deposit.status !== 'pending') {
      res.status(409).json({
        error: `Deposit request is already ${deposit.status.toUpperCase()}.`,
        depositRequest: deposit,
      });
      return;
    }
    const smsCredit = smsCreditsByUtr.get(deposit.utr) ?? null;
    const validation = validateDepositAgainstSms(deposit, smsCredit);

    if (validation.matched && smsCredit) {
      const auditEntry = creditAccountForVerifiedDeposit(acc, deposit, smsCredit, 'manual_check');
      res.json({
        ok: true,
        autoCredited: true,
        status: 'approved',
        depositRequest: deposit,
        depositRequests: acc.depositRequests,
        wallet: acc.wallet,
        auditLog: auditEntry,
      });
      return;
    }

    const auditEntry = rejectDepositForMismatch(acc, deposit, validation, 'manual_check');
    res.json({
      ok: true,
      autoCredited: false,
      rejected: true,
      status: 'rejected',
      mismatchCode: validation.mismatchCode,
      rejectionReason: validation.reason,
      depositRequest: deposit,
      depositRequests: acc.depositRequests,
      auditLog: auditEntry,
    });
  });

  app.post('/api/cashier/deposit/order', (req, res) => {
    const acc = getSessionFromReq(req);
    const rawAmount = Number(req.body?.amount);
    const amountCheck = validateDepositAmount(rawAmount);
    if (!amountCheck.valid) {
      res.status(400).json({ error: amountCheck.error });
      return;
    }
    const links = buildDynamicUpiLinks({ amount: amountCheck.amount });
    const expiresAt = Date.now() + 15 * 60 * 1000;
    res.status(201).json({
      ok: true,
      accountKey: acc.key,
      expiresAt,
      ...links,
    });
  });

  // =========================================================================
  // RAZORPAY STANDARD WEB CHECKOUT (create-order & verify-payment)
  // Credentials are strictly read from process.env; KEY_SECRET never leaves server.
  // =========================================================================
  app.get('/api/razorpay/config', (_req, res) => {
    const { keyId, keySecret } = getRazorpayCredentials();
    res.json({
      configured: Boolean(keyId && keySecret),
      key_id: keyId || null,
    });
  });

  app.post('/api/create-order', async (req, res) => {
    const acc = getSessionFromReq(req);
    const validation = validateRazorpayOrderInput({
      amount: req.body?.amount,
      currency: req.body?.currency,
    });
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const { keyId, keySecret } = getRazorpayCredentials();
    if (!keyId || !keySecret) {
      res.status(503).json({
        error:
          'Razorpay is not configured on the server. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in environment secrets.',
      });
      return;
    }

    const client = createRazorpayClient();
    if (!client) {
      res.status(503).json({ error: 'Razorpay client could not be initialized.' });
      return;
    }

    const receipt = buildRazorpayReceipt(req.body?.receipt);

    try {
      const order = await client.orders.create({
        amount: validation.amountPaise,
        currency: validation.currency,
        receipt,
        notes: {
          accountKey: acc.key,
        },
      });

      const orderId = String(order.id);
      const orderAmount = Number(order.amount);
      const orderCurrency = String(order.currency || validation.currency);

      razorpayOrders.set(orderId, {
        orderId,
        accountKey: acc.key,
        amountPaise: orderAmount,
        currency: orderCurrency,
        receipt,
        status: 'created',
        paymentId: null,
        createdAt: Date.now(),
        paidAt: null,
      });

      res.status(201).json({
        order_id: orderId,
        amount: orderAmount,
        currency: orderCurrency,
        key_id: keyId,
      });
    } catch (err) {
      const classified = classifyRazorpayErrorStatus(err);
      res.status(classified.status).json({ error: classified.message });
    }
  });

  app.post('/api/verify-payment', (req, res) => {
    const acc = getSessionFromReq(req);
    const orderId =
      typeof req.body?.razorpay_order_id === 'string' ? req.body.razorpay_order_id.trim() : '';
    const paymentId =
      typeof req.body?.razorpay_payment_id === 'string' ? req.body.razorpay_payment_id.trim() : '';
    const signature =
      typeof req.body?.razorpay_signature === 'string' ? req.body.razorpay_signature.trim() : '';

    if (!orderId || !paymentId || !signature) {
      res.status(400).json({
        verified: false,
        error: 'Missing required fields: razorpay_order_id, razorpay_payment_id, razorpay_signature.',
      });
      return;
    }

    const { keySecret } = getRazorpayCredentials();
    if (!keySecret) {
      res.status(503).json({
        verified: false,
        error: 'Razorpay secret is not configured on the server.',
      });
      return;
    }

    const verification = verifyRazorpaySignature({
      orderId,
      paymentId,
      signature,
      keySecret,
    });

    if (!verification.valid) {
      res.status(400).json({
        verified: false,
        error:
          verification.reason === 'missing_fields'
            ? 'Missing payment verification fields.'
            : 'Invalid payment signature. Payment was NOT marked as paid.',
      });
      return;
    }

    const storedOrder = razorpayOrders.get(orderId);
    if (!storedOrder) {
      // Valid HMAC signature, but order was not originated by this server instance.
      // Return verified status without crediting an arbitrary unknown amount.
      res.json({
        ok: true,
        verified: true,
        credited: false,
        order_id: orderId,
        payment_id: paymentId,
      });
      return;
    }

    if (storedOrder.accountKey !== acc.key) {
      res.status(403).json({
        verified: false,
        error: 'This payment order belongs to a different session account.',
      });
      return;
    }

    if (storedOrder.status === 'paid') {
      res.status(409).json({
        verified: true,
        credited: false,
        code: 'ALREADY_VERIFIED',
        error: 'This payment has already been verified and credited.',
        wallet: acc.wallet,
      });
      return;
    }

    // Mark paid and credit wallet atomically on the server using the server-created amount.
    const creditAmountInr = Math.round(storedOrder.amountPaise) / 100;
    const balanceBefore = acc.wallet.balance;
    storedOrder.status = 'paid';
    storedOrder.paymentId = paymentId;
    storedOrder.paidAt = Date.now();

    acc.wallet.balance = Math.round((acc.wallet.balance + creditAmountInr) * 100) / 100;
    acc.wallet.totalDeposited = Math.round((acc.wallet.totalDeposited + creditAmountInr) * 100) / 100;

    recordWalletTransaction({
      acc,
      kind: 'deposit_verified',
      amount: creditAmountInr,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: paymentId,
      note: `Razorpay payment verified (Order: ${orderId})`,
      actor: 'system',
    });

    pushAccountMessage(acc, {
      category: 'deposit',
      direction: 'incoming',
      title: 'Razorpay Deposit Verified',
      body: `₹${creditAmountInr.toLocaleString('en-IN')} has been credited to your wallet via Razorpay.`,
      referenceId: paymentId,
      statusTag: 'APPROVED',
      severity: 'success',
    });

    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });

    res.json({
      ok: true,
      verified: true,
      credited: true,
      order_id: orderId,
      payment_id: paymentId,
      amount: storedOrder.amountPaise,
      currency: storedOrder.currency,
      wallet: acc.wallet,
    });
  });

  app.post('/api/cashier/deposit/qr-request', (req, res) => {
    const acc = getSessionFromReq(req);
    const rawAmount = Number(req.body?.amount);
    const rawUtr = typeof req.body?.utr === 'string' ? req.body.utr : '';
    const amountCheck = validateDepositAmount(rawAmount);
    if (!amountCheck.valid) {
      res.status(400).json({ error: amountCheck.error });
      return;
    }
    const utrCheck = validateUtrReference(rawUtr);
    if (!utrCheck.valid) {
      res.status(400).json({ error: utrCheck.error });
      return;
    }

    // Cross-account duplicate UTR check prevents double-claiming a single transaction
    for (const otherAcc of accounts.values()) {
      const existingDep = otherAcc.depositRequests.find((r) => r.utr === utrCheck.clean);
      if (existingDep) {
        res.status(409).json({
          error: `UTR ${utrCheck.clean} has already been submitted and is ${existingDep.status.toUpperCase()}.`,
        });
        return;
      }
    }

    const now = Date.now();
    const record: QrDepositRequestRecord = {
      id: `qr_${crypto.randomBytes(6).toString('hex')}`,
      referenceCode: `QR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      utr: utrCheck.clean,
      upiId: 'ranjan.kalapa@ptyes',
      amount: amountCheck.amount,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      verifiedViaSms: false,
      mismatchCode: null,
      rejectionReason: null,
      smsAmount: null,
    };
    acc.depositRequests.unshift(record);
    if (acc.depositRequests.length > 50) {
      acc.depositRequests.length = 50;
    }

    // Compare submitted UTR & amount against any already-parsed bank SMS credit
    const smsCredit = smsCreditsByUtr.get(utrCheck.clean);
    if (smsCredit) {
      const validation = validateDepositAgainstSms(record, smsCredit);
      if (validation.matched) {
        const auditEntry = creditAccountForVerifiedDeposit(acc, record, smsCredit, 'utr_submit');
        res.status(200).json({
          ok: true,
          autoCredited: true,
          rejected: false,
          depositRequest: record,
          depositRequests: acc.depositRequests,
          wallet: acc.wallet,
          auditLog: auditEntry,
        });
      } else {
        const auditEntry = rejectDepositForMismatch(acc, record, validation, 'utr_submit');
        res.status(200).json({
          ok: true,
          autoCredited: false,
          rejected: true,
          mismatchCode: validation.mismatchCode,
          rejectionReason: validation.reason,
          depositRequest: record,
          depositRequests: acc.depositRequests,
          auditLog: auditEntry,
        });
      }
      return;
    }

    pushAccountMessage(acc, {
      category: 'deposit',
      title: `Deposit Submitted · ₹${amountCheck.amount.toFixed(2)}`,
      body: `QR deposit request ${record.referenceCode} with UTR ${record.utr} is pending SMS verification. You will receive a message here once verified or if there is a mismatch.`,
      referenceId: record.utr,
      statusTag: 'PENDING',
      severity: 'warning',
    });

    res.status(201).json({
      ok: true,
      autoCredited: false,
      rejected: false,
      depositRequest: record,
      depositRequests: acc.depositRequests,
    });
  });

  app.post('/api/cashier/payment-methods', (req, res) => {
    const acc = getSessionFromReq(req);
    const rail = req.body?.rail as PayoutRail;
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 64) : '';
    const destination = typeof req.body?.destination === 'string' ? req.body.destination : '';
    const networkOrRouting =
      typeof req.body?.networkOrRouting === 'string' ? req.body.networkOrRouting : '';

    if (!['bank_ach', 'crypto_usdc', 'card_direct', 'paypal'].includes(rail)) {
      res.status(400).json({ error: 'Unsupported payout rail.' });
      return;
    }
    if (label.length < 2) {
      res.status(400).json({ error: 'Provide a short nickname (2+ characters) for this payout method.' });
      return;
    }

    const destCheck = validateWithdrawalDestination(rail, destination, networkOrRouting);
    if (!destCheck.valid) {
      res.status(400).json({ error: destCheck.error });
      return;
    }

    const method: SavedPaymentMethod = {
      id: `pm_${crypto.randomBytes(6).toString('hex')}`,
      userId: acc.key,
      rail,
      label,
      destinationMasked: destCheck.masked,
      networkOrRouting: destCheck.cleanNetwork,
      isVerified: true,
      createdAt: Date.now(),
    };
    acc.paymentMethods.unshift(method);
    if (acc.paymentMethods.length > 12) {
      acc.paymentMethods.length = 12;
    }
    res.status(201).json({ ok: true, paymentMethod: method, paymentMethods: acc.paymentMethods });
  });

  app.post('/api/cashier/withdraw', (req, res) => {
    const acc = getSessionFromReq(req);
    const methodId = typeof req.body?.methodId === 'string' ? req.body.methodId.trim() : '';
    const rawAmount = Number(req.body?.amount);

    const method = acc.paymentMethods.find((m) => m.id === methodId);
    if (!method) {
      res.status(404).json({ error: 'Selected payout destination was not found.' });
      return;
    }

    const quote = calculateWithdrawalQuote(method.rail, rawAmount, acc.wallet.balance);
    if (!quote.valid) {
      res.status(400).json({ error: quote.error });
      return;
    }

    // Atomic escrow lock
    const balanceBefore = acc.wallet.balance;
    acc.wallet.balance = Math.round((acc.wallet.balance - quote.amount) * 100) / 100;
    acc.wallet.lockedBalance = Math.round((acc.wallet.lockedBalance + quote.amount) * 100) / 100;

    const now = Date.now();
    // Keep withdrawals genuinely pending_review until verified & approved (no fake auto-complete)
    const withdrawal: WithdrawalRecord = {
      id: `wd_${crypto.randomBytes(6).toString('hex')}`,
      userId: acc.key,
      methodId: method.id,
      rail: method.rail,
      destinationMasked: method.destinationMasked,
      amount: quote.amount,
      fee: quote.fee,
      netAmount: quote.netAmount,
      referenceCode: generateReferenceCode(),
      status: 'pending_review',
      securityVerified: true,
      createdAt: now,
      updatedAt: now,
      methodKind:
        method.rail === 'paypal'
          ? 'upi'
          : method.rail === 'bank_ach'
            ? 'bank'
            : method.rail === 'card_direct'
              ? 'card'
              : 'crypto',
    };
    acc.withdrawals.unshift(withdrawal);
    recordWalletTransaction({
      acc,
      kind: 'withdrawal_request',
      amount: -quote.amount,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: withdrawal.referenceCode,
      note: `Withdrawal escrow hold (${method.destinationMasked})`,
      actor: 'user',
    });
    pushAccountMessage(acc, {
      category: 'withdrawal',
      title: `Withdrawal Requested · ₹${quote.amount.toFixed(2)}`,
      body: `Txn ${withdrawal.referenceCode} to ${method.destinationMasked}. 5% fee: ₹${quote.fee.toFixed(2)} · Final payout: ₹${quote.netAmount.toFixed(2)}. Status: Pending review.`,
      referenceId: withdrawal.referenceCode,
      statusTag: 'PENDING',
      severity: 'warning',
    });
    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });

    res.status(201).json({
      ok: true,
      withdrawal,
      wallet: acc.wallet,
      withdrawals: acc.withdrawals,
    });
  });

  app.post('/api/cashier/withdraw/direct', (req, res) => {
    const acc = getSessionFromReq(req);
    const kind = req.body?.kind === 'bank' ? 'bank' : req.body?.kind === 'upi' ? 'upi' : '';
    if (!kind) {
      res.status(400).json({ error: 'Select either UPI or Bank withdrawal.' });
      return;
    }

    const idempotencyKey =
      typeof req.body?.idempotencyKey === 'string'
        ? req.body.idempotencyKey.trim().slice(0, 80)
        : '';
    if (idempotencyKey && acc.seenIdempotencyKeys.has(idempotencyKey)) {
      res.status(409).json({
        error: 'Duplicate withdrawal request detected. Please check Withdrawal History.',
      });
      return;
    }

    const rawAmount = Number(req.body?.amount);

    const rail: PayoutRail = kind === 'upi' ? 'paypal' : 'bank_ach';
    const quote = calculateWithdrawalQuote(rail, rawAmount, acc.wallet.balance);
    if (!quote.valid) {
      res.status(400).json({ error: quote.error });
      return;
    }

    let label = '';
    let masked = '';
    let networkOrRouting = '';
    let holderName = '';
    let bankName: string | undefined;
    let ifscCode: string | undefined;
    let upiApp: string | undefined;

    if (kind === 'upi') {
      const holderCheck = validateAccountHolderName(String(req.body?.holderName ?? ''));
      if (!holderCheck.valid) {
        res.status(400).json({ error: holderCheck.error });
        return;
      }
      const upiCheck = validateUpiId(String(req.body?.upiId ?? ''));
      if (!upiCheck.valid) {
        res.status(400).json({ error: upiCheck.error });
        return;
      }
      const rawApp = typeof req.body?.upiApp === 'string' ? req.body.upiApp.trim() : 'UPI';
      upiApp = ['PhonePe', 'GPay', 'Paytm', 'BHIM', 'UPI'].includes(rawApp) ? rawApp : 'UPI';
      holderName = holderCheck.clean;
      label = `${upiApp} · ${holderName}`.slice(0, 64);
      masked = upiCheck.masked;
      networkOrRouting = holderName.slice(0, 64);
    } else {
      const bankCheck = validateBankWithdrawalDetails({
        holderName: String(req.body?.holderName ?? ''),
        bankName: String(req.body?.bankName ?? ''),
        accountNumber: String(req.body?.accountNumber ?? ''),
        confirmAccountNumber: String(req.body?.confirmAccountNumber ?? ''),
        ifscCode: String(req.body?.ifscCode ?? ''),
      });
      if (!bankCheck.valid) {
        res.status(400).json({ error: bankCheck.error });
        return;
      }
      holderName = bankCheck.cleanHolder;
      bankName = bankCheck.cleanBank;
      ifscCode = bankCheck.cleanIfsc;
      label = `${bankName} · ${holderName}`.slice(0, 64);
      masked = bankCheck.masked;
      networkOrRouting = ifscCode;
    }

    // Prevent duplicate active pending withdrawal for the same destination & amount
    const existingDuplicate = acc.withdrawals.find(
      (w) =>
        (w.status === 'pending_review' || w.status === 'processing') &&
        w.rail === rail &&
        w.destinationMasked === masked &&
        Math.abs(w.amount - quote.amount) < 0.01
    );
    if (existingDuplicate) {
      res.status(409).json({
        error: `A pending withdrawal of ₹${quote.amount.toFixed(2)} to ${masked} already exists (${existingDuplicate.referenceCode}).`,
      });
      return;
    }

    if (idempotencyKey) {
      acc.seenIdempotencyKeys.add(idempotencyKey);
      if (acc.seenIdempotencyKeys.size > 100) {
        const first = acc.seenIdempotencyKeys.values().next().value;
        if (first) acc.seenIdempotencyKeys.delete(first);
      }
    }

    const now = Date.now();
    // Save / reuse masked destination so Firestore rules `exists(.../paymentMethods/...)` pass cleanly
    let method = acc.paymentMethods.find(
      (m) => m.rail === rail && m.destinationMasked === masked
    );
    if (!method) {
      method = {
        id: `pm_${crypto.randomBytes(6).toString('hex')}`,
        userId: acc.key,
        rail,
        label,
        destinationMasked: masked,
        networkOrRouting,
        isVerified: true,
        createdAt: now,
      };
      acc.paymentMethods.unshift(method);
      if (acc.paymentMethods.length > 12) {
        acc.paymentMethods.length = 12;
      }
    }

    // Atomic escrow hold until payout verification is approved
    const balanceBefore = acc.wallet.balance;
    acc.wallet.balance = Math.round((acc.wallet.balance - quote.amount) * 100) / 100;
    acc.wallet.lockedBalance = Math.round((acc.wallet.lockedBalance + quote.amount) * 100) / 100;

    const withdrawal: WithdrawalRecord = {
      id: `wd_${crypto.randomBytes(6).toString('hex')}`,
      userId: acc.key,
      methodId: method.id,
      rail,
      destinationMasked: masked,
      amount: quote.amount,
      fee: quote.fee,
      netAmount: quote.netAmount,
      referenceCode: generateReferenceCode(),
      status: 'pending_review',
      securityVerified: true,
      createdAt: now,
      updatedAt: now,
      holderName,
      bankName,
      ifscCode,
      upiApp,
      methodKind: kind,
    };
    acc.withdrawals.unshift(withdrawal);
    recordWalletTransaction({
      acc,
      kind: 'withdrawal_request',
      amount: -quote.amount,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: withdrawal.referenceCode,
      note: `Withdrawal escrow hold via ${kind.toUpperCase()} (${masked})`,
      actor: 'user',
    });
    pushAccountMessage(acc, {
      category: 'withdrawal',
      title: `Withdrawal Requested · ₹${quote.amount.toFixed(2)}`,
      body: `Txn ${withdrawal.referenceCode} via ${kind.toUpperCase()} (${withdrawal.destinationMasked}). 5% fee: ₹${quote.fee.toFixed(2)} · Final payout: ₹${quote.netAmount.toFixed(2)}. Status: Pending review.`,
      referenceId: withdrawal.referenceCode,
      statusTag: 'PENDING',
      severity: 'warning',
    });
    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });

    res.status(201).json({
      ok: true,
      withdrawal,
      paymentMethod: method,
      paymentMethods: acc.paymentMethods,
      wallet: acc.wallet,
      withdrawals: acc.withdrawals,
    });
  });

  app.post('/api/cashier/withdrawals/:id/cancel', (req, res) => {
    const acc = getSessionFromReq(req);
    const id = req.params.id;
    const target = acc.withdrawals.find((w) => w.id === id);
    if (!target) {
      res.status(404).json({ error: 'Withdrawal record not found.' });
      return;
    }
    if (target.status !== 'processing' && target.status !== 'pending_review') {
      res.status(409).json({ error: 'Completed or cancelled withdrawals cannot be reversed.' });
      return;
    }
    const balanceBefore = acc.wallet.balance;
    target.status = 'cancelled';
    target.updatedAt = Date.now();
    acc.wallet.lockedBalance = Math.max(
      0,
      Math.round((acc.wallet.lockedBalance - target.amount) * 100) / 100
    );
    acc.wallet.balance = Math.round((acc.wallet.balance + target.amount) * 100) / 100;
    recordWalletTransaction({
      acc,
      kind: 'withdrawal_cancelled',
      amount: target.amount,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: target.referenceCode,
      note: `User cancelled pending withdrawal (${target.destinationMasked})`,
      actor: 'user',
    });
    pushAccountMessage(acc, {
      category: 'withdrawal',
      title: `Withdrawal Cancelled · ₹${target.amount.toFixed(2)}`,
      body: `Txn ${target.referenceCode} was cancelled and ₹${target.amount.toFixed(2)} has been refunded back to your available balance.`,
      referenceId: target.referenceCode,
      statusTag: 'CANCELLED',
      severity: 'info',
    });
    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });
    res.json({ ok: true, withdrawal: target, wallet: acc.wallet });
  });

  app.post('/api/verify-fair', (req, res) => {
    const serverSeed = typeof req.body?.serverSeed === 'string' ? req.body.serverSeed.trim() : '';
    const clientSeed = typeof req.body?.clientSeed === 'string' ? req.body.clientSeed.trim() : '';
    const nonce = Number(req.body?.nonce);
    if (!serverSeed || !clientSeed || !Number.isInteger(nonce) || nonce < 0) {
      res.status(400).json({ error: 'Provide valid serverSeed, clientSeed, and integer nonce.' });
      return;
    }
    const serverSeedHash = sha256(serverSeed);
    const hmacHex = hmacSha256(serverSeed, `${clientSeed}:${nonce}`);
    const crashMultiplier = computeCrashMultiplierFromHex(hmacHex);
    res.json({ serverSeedHash, hmacHex, crashMultiplier });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
    const rawSession = (reqUrl.searchParams.get('sessionId') || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
    const sessionId = rawSession || `guest_${crypto.randomBytes(6).toString('hex')}`;
    const acc = getOrCreateAccount(sessionId);

    const client: ClientConnection = {
      ws,
      sessionId,
      accountKey: sessionId,
    };
    connections.add(client);

    const initMsg: ServerWsMessage = {
      type: 'init',
      sessionId,
      round: toPublicRound(currentRound),
      history: roundHistory.slice(0, 24),
      liveBets: Array.from(roundBets.values()),
      previousBets: previousRoundBets,
      stats: { ...lobbyStats },
      wallet: acc.wallet,
    };
    ws.send(JSON.stringify(initMsg));

    ws.on('message', (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString());
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'session:identify') {
          const nextKey =
            typeof msg.accountKey === 'string'
              ? msg.accountKey.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128)
              : '';
          const displayName =
            typeof msg.displayName === 'string'
              ? msg.displayName.trim().slice(0, 40) || 'Pilot'
              : 'Pilot';
          if (nextKey) {
            client.accountKey = nextKey;
            const targetAcc = getOrCreateAccount(nextKey, displayName);
            targetAcc.displayName = displayName;
            // SECURITY: Never trust client-supplied syncedBalance; balances originate strictly from verified server transactions.
            if (!targetAcc.pinHash && typeof msg.pinHash === 'string' && /^[a-f0-9]{64}$/.test(msg.pinHash)) {
              targetAcc.pinHash = msg.pinHash;
              targetAcc.wallet.hasPin = true;
            }
            ws.send(JSON.stringify({ type: 'wallet:update', wallet: targetAcc.wallet }));
          }
          return;
        }

        const activeAcc = getOrCreateAccount(client.accountKey);

        if (msg.type === 'bet:place') {
          if (currentRound.phase !== 'betting') {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'BET_WINDOW_CLOSED',
                message: 'Flight already departed. Wait for the next boarding window.',
              })
            );
            return;
          }
          const panelIndex = msg.panelIndex === 1 ? 1 : 0;
          const amount = Math.round(Number(msg.amount) * 100) / 100;
          const rawAuto = msg.autoCashout === null || msg.autoCashout === undefined ? null : Number(msg.autoCashout);
          const autoCashout =
            rawAuto !== null && Number.isFinite(rawAuto) && rawAuto >= 1.01 && rawAuto <= 10000
              ? Math.round(rawAuto * 100) / 100
              : null;
          const playerName =
            typeof msg.playerName === 'string' && msg.playerName.trim()
              ? msg.playerName.trim().slice(0, 28)
              : activeAcc.displayName;

          if (!Number.isFinite(amount) || amount < 10 || amount > 10000) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'INVALID_STAKE',
                message: 'Bet stake must be between ₹10.00 and ₹10,000.00.',
              })
            );
            return;
          }

          const existingForPanel = Array.from(roundBets.values()).find(
            (b) => b.sessionId === client.accountKey && b.panelIndex === panelIndex && b.roundId === currentRound.roundId
          );
          if (existingForPanel) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'DUPLICATE_PANEL_BET',
                message: 'A bet is already active on this slot for the current flight.',
              })
            );
            return;
          }

          if (activeAcc.wallet.balance < amount) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'INSUFFICIENT_FUNDS',
                message: 'Insufficient available balance. Deposit funds in the Cashier.',
              })
            );
            return;
          }

          const balanceBefore = activeAcc.wallet.balance;
          activeAcc.wallet.balance = Math.round((activeAcc.wallet.balance - amount) * 100) / 100;
          recordWalletTransaction({
            acc: activeAcc,
            kind: 'bet_placed',
            amount: -amount,
            balanceBefore,
            balanceAfter: activeAcc.wallet.balance,
            referenceId: currentRound.roundId,
            note: `Bet placed on slot ${panelIndex + 1}`,
            actor: 'user',
          });

          const bet: LiveBetEntry = {
            betId: `bet_${crypto.randomBytes(6).toString('hex')}`,
            sessionId: client.accountKey,
            playerName,
            roundId: currentRound.roundId,
            panelIndex,
            amount,
            autoCashout,
            status: 'active',
            cashoutMultiplier: null,
            payout: null,
            createdAt: Date.now(),
            avatarId: 0,
            isBot: false,
          };

          roundBets.set(bet.betId, bet);
          lobbyStats.totalBetsCount += 1;
          sendToAccount(client.accountKey, { type: 'wallet:update', wallet: activeAcc.wallet });
          broadcast({ type: 'bet:placed', bet, stats: { ...lobbyStats } });
          return;
        }

        if (msg.type === 'bet:cancel') {
          if (currentRound.phase !== 'betting') {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'CANNOT_CANCEL_IN_FLIGHT',
                message: 'Bets cannot be cancelled once the aircraft has taken off.',
              })
            );
            return;
          }
          const panelIndex = msg.panelIndex === 1 ? 1 : 0;
          const target = Array.from(roundBets.values()).find(
            (b) => b.sessionId === client.accountKey && b.panelIndex === panelIndex && b.status === 'active'
          );
          if (!target) return;

          const balanceBefore = activeAcc.wallet.balance;
          roundBets.delete(target.betId);
          lobbyStats.totalBetsCount = Math.max(0, lobbyStats.totalBetsCount - 1);
          activeAcc.wallet.balance = Math.round((activeAcc.wallet.balance + target.amount) * 100) / 100;
          recordWalletTransaction({
            acc: activeAcc,
            kind: 'bet_cancelled',
            amount: target.amount,
            balanceBefore,
            balanceAfter: activeAcc.wallet.balance,
            referenceId: currentRound.roundId,
            note: `Bet cancelled on slot ${panelIndex + 1}`,
            actor: 'user',
          });
          sendToAccount(client.accountKey, { type: 'wallet:update', wallet: activeAcc.wallet });
          broadcast({
            type: 'bet:cancelled',
            betId: target.betId,
            roundId: currentRound.roundId,
            stats: { ...lobbyStats },
          });
          return;
        }

        if (msg.type === 'bet:cashout') {
          if (currentRound.phase !== 'flying') {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'NOT_FLYING',
                message: 'Cash out is only available while the aircraft is airborne.',
              })
            );
            return;
          }
          const panelIndex = msg.panelIndex === 1 ? 1 : 0;
          const target = Array.from(roundBets.values()).find(
            (b) => b.sessionId === client.accountKey && b.panelIndex === panelIndex && b.status === 'active'
          );
          if (!target) return;

          const elapsed = Date.now() - currentRound.phaseStartedAt;
          if (elapsed >= currentRound.targetCrashElapsedMs) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'FLEW_AWAY',
                message: 'Too late — the aircraft already flew away.',
              })
            );
            return;
          }
          const liveMult = multiplierAtElapsedMs(elapsed);
          settleBetCashout(target, liveMult);
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      connections.delete(client);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AeroVault Aviator server running on http://0.0.0.0:${PORT}`);
  });
}

createAppServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
