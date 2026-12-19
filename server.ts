import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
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
import type {
  LiveBetEntry,
  PayoutRail,
  PublicRoundState,
  QrDepositRequestRecord,
  RoundHistoryItem,
  SavedPaymentMethod,
  ServerWsMessage,
  WalletSummary,
  WithdrawalRecord,
} from './src/shared/types.ts';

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
const connections = new Set<ClientConnection>();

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

function creditAccountForVerifiedDeposit(
  acc: SessionAccount,
  deposit: QrDepositRequestRecord,
  smsCredit: StoredSmsCredit,
  source: DepositValidationAuditLog['source']
): DepositValidationAuditLog {
  const now = Date.now();
  const validation = validateDepositAgainstSms(deposit, smsCredit);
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

  const auditEntry = recordDepositAuditLog(acc, deposit, validation, source);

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
        balance: 3000,
        lockedBalance: 0,
        totalDeposited: 3000,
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
  acc.wallet.balance = Math.round((acc.wallet.balance + payout) * 100) / 100;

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

  app.post('/api/cashier/deposit', (req, res) => {
    const acc = getSessionFromReq(req);
    const rawAmount = Number(req.body?.amount);
    const check = validateDepositAmount(rawAmount);
    if (!check.valid) {
      res.status(400).json({ error: check.error });
      return;
    }

    acc.wallet.balance = Math.round((acc.wallet.balance + check.amount) * 100) / 100;
    acc.wallet.totalDeposited = Math.round((acc.wallet.totalDeposited + check.amount) * 100) / 100;
    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });
    res.json({ ok: true, wallet: acc.wallet, credited: check.amount });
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
    target.status = 'cancelled';
    target.updatedAt = Date.now();
    acc.wallet.lockedBalance = Math.max(
      0,
      Math.round((acc.wallet.lockedBalance - target.amount) * 100) / 100
    );
    acc.wallet.balance = Math.round((acc.wallet.balance + target.amount) * 100) / 100;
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
            const existed = accounts.has(nextKey);
            client.accountKey = nextKey;
            const targetAcc = getOrCreateAccount(nextKey, displayName);
            targetAcc.displayName = displayName;
            if (!existed && typeof msg.syncedBalance === 'number' && Number.isFinite(msg.syncedBalance) && msg.syncedBalance >= 0) {
              targetAcc.wallet.balance = Math.round(msg.syncedBalance * 100) / 100;
            }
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

          activeAcc.wallet.balance = Math.round((activeAcc.wallet.balance - amount) * 100) / 100;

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

          roundBets.delete(target.betId);
          lobbyStats.totalBetsCount = Math.max(0, lobbyStats.totalBetsCount - 1);
          activeAcc.wallet.balance = Math.round((activeAcc.wallet.balance + target.amount) * 100) / 100;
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
