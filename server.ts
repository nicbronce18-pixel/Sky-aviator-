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
  BETTING_DURATION_MS,
  CRASHED_COOLDOWN_MS,
  FLIGHT_TICK_MS,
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
  buildDeepLinkUrls,
  buildSkyAviatorReferralLink,
  DEFAULT_REFERRAL_LINK_CONFIG,
  generateReferralCode,
  isSocialCrawlerUserAgent,
  normalizeAndroidPackage,
  normalizeAppScheme,
  normalizeCustomDomain,
  normalizeReferralCode,
  normalizeReferralLinkConfig,
  normalizeReferralSlug,
  REFERRAL_CODE_PATTERN,
  resolveEffectiveReferralDomain,
  sanitizeUtmValue,
  SKYAVIATOR_BRAND_NAME,
  type ReferralLinkConfig,
} from './src/shared/referralLogic.ts';
import { buildDynamicUpiLinks } from './src/shared/upiLinks.ts';
import {
  buildRazorpayReceipt,
  classifyRazorpayErrorStatus,
  validateRazorpayOrderInput,
  verifyRazorpaySignature,
} from './src/shared/razorpayLogic.ts';
import { normalizeIdempotencyKey } from './src/shared/paymentFlowLogic.ts';
import {
  WEBHOOK_MAX_RETRY_ATTEMPTS,
  computeWebhookRetryDelayMs,
  extractRazorpayWebhookEvent,
  verifyRazorpayWebhookSignature,
  type ParsedRazorpayWebhookEvent,
  type WebhookAuditRecord,
} from './src/shared/razorpayWebhookLogic.ts';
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
  mergeSessionWalletAdditive,
  mergeWalletWithDbBaseline,
  parseFirestoreUserWalletDoc,
  type WalletTotalsSnapshot,
} from './src/shared/walletSyncLogic.ts';
import {
  getFirebaseProjectId,
  getFirestoreDatabaseId,
  isAuthorizedAdminToken,
  verifyFirebaseIdToken,
  type VerifiedFirebaseToken,
} from './serverFirebaseAuth.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;

const PUBLIC_CLIENT_SEED = 'aerovault-global-flight-deck-v1';

const CRASH_API_HMAC_SECRET =
  (process.env.CRASH_API_HMAC_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

interface InternalRound {
  roundId: string;
  nonce: number;
  serverSeed: string;
  serverSeedHash: string;
  hmacHex: string;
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
  referralConfig: ReferralLinkConfig;
  referralClickCount: number;
  referralUtmCounts: Record<string, number>;
  referralAttribution: {
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    slug?: string;
    appliedAt?: number;
  } | null;
  lastDbBaseline: WalletTotalsSnapshot | null;
  mergedSessionIds: Set<string>;
}

interface ClientConnection {
  ws: WebSocket;
  sessionId: string;
  accountKey: string;
}

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function signCrashPayload(payloadStr: string, timestamp: number): string {
  return crypto
    .createHmac('sha256', CRASH_API_HMAC_SECRET)
    .update(`${timestamp}.${payloadStr}`)
    .digest('hex');
}

function issueCrashStreamToken(sessionId: string): string {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      sid: sessionId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128) || 'guest',
      iat: now,
      exp: now + 24 * 60 * 60 * 1000,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', CRASH_API_HMAC_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyCrashStreamToken(token: string): { sid: string; exp: number } | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  const expectedSig = crypto
    .createHmac('sha256', CRASH_API_HMAC_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.sid !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return { sid: parsed.sid, exp: parsed.exp };
  } catch {
    return null;
  }
}

function verifyCrashApiRequestAuth(req: express.Request): { ok: boolean; error?: string } {
  const rawSig = (req.header('x-av-signature') || '').trim().toLowerCase();
  const rawTs = (req.header('x-av-timestamp') || '').trim();
  if (rawSig || rawTs) {
    const ts = Number(rawTs);
    if (!rawSig || !Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) {
      return { ok: false, error: 'Invalid or expired HMAC request timestamp.' };
    }
    const expected = crypto
      .createHmac('sha256', CRASH_API_HMAC_SECRET)
      .update(`${rawTs}.${req.method.toUpperCase()}.${req.path}`)
      .digest('hex');
    const a = Buffer.from(rawSig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: 'Invalid HMAC request signature.' };
    }
    return { ok: true };
  }

  const rawCrashToken = (req.header('x-crash-token') || '').trim();
  if (rawCrashToken && !verifyCrashStreamToken(rawCrashToken)) {
    return { ok: false, error: 'Invalid or expired crash stream token.' };
  }
  return { ok: true };
}

function sendSignedCrashJson(res: express.Response, payload: Record<string, unknown>): void {
  const serverTime = Date.now();
  const body = JSON.stringify({ ...payload, serverTime });
  const signature = signCrashPayload(body, serverTime);
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('X-Server-Time', String(serverTime));
  res.set('X-Crash-Timestamp', String(serverTime));
  res.set('X-Crash-Signature', signature);
  res.send(body);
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

interface GameConfig {
  minBet: number;
  maxBet: number;
  bettingDurationMs: number;
  crashedCooldownMs: number;
  maintenanceMode: boolean;
  updatedAt: number;
  updatedBy: string;
}

interface AdminAuditEntry {
  id: string;
  action: string;
  actor: string;
  target: string | null;
  detail: string;
  createdAt: number;
}

const gameConfig: GameConfig = {
  minBet: 10,
  maxBet: 10000,
  bettingDurationMs: BETTING_DURATION_MS,
  crashedCooldownMs: CRASHED_COOLDOWN_MS,
  maintenanceMode: false,
  updatedAt: Date.now(),
  updatedBy: 'system',
};

const adminAuditLogs: AdminAuditEntry[] = [];

function recordAdminAudit(entry: Omit<AdminAuditEntry, 'id' | 'createdAt'>): AdminAuditEntry {
  const full: AdminAuditEntry = {
    id: `adm_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: Date.now(),
    ...entry,
  };
  adminAuditLogs.unshift(full);
  if (adminAuditLogs.length > 500) {
    adminAuditLogs.length = 500;
  }
  return full;
}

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

interface WebhookRetryJob {
  eventId: string;
  event: ParsedRazorpayWebhookEvent;
  attempt: number;
  nextRetryAt: number;
  lastError: string;
  status: 'queued' | 'dead_letter';
  createdAt: number;
}

const processedWebhookEventIds = new Set<string>();
const creditedPaymentIds = new Set<string>();
const webhookInFlightLocks = new Set<string>();
const idempotencyKeyToOrderId = new Map<string, string>();
const webhookAuditLogs: WebhookAuditRecord[] = [];
const webhookRetryQueue: WebhookRetryJob[] = [];

function recordWebhookAudit(entry: Omit<WebhookAuditRecord, 'id' | 'createdAt'>): WebhookAuditRecord {
  const full: WebhookAuditRecord = {
    id: `wh_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: Date.now(),
    ...entry,
  };
  webhookAuditLogs.unshift(full);
  if (webhookAuditLogs.length > 500) {
    webhookAuditLogs.length = 500;
  }
  return full;
}

function getRazorpayCredentials(): { keyId: string; keySecret: string; webhookSecret: string } {
  return {
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
    webhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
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
  persistWalletLedger();
  return tx;
}

const WALLET_LEDGER_DIR = path.resolve(__dirname, 'data');
const WALLET_LEDGER_PATH = path.join(WALLET_LEDGER_DIR, 'wallet-ledger.json');

interface PersistedAccountEntry {
  key: string;
  displayName: string;
  wallet: WalletSummary;
  pinHash: string;
  paymentMethods?: SavedPaymentMethod[];
  withdrawals?: WithdrawalRecord[];
  depositRequests?: QrDepositRequestRecord[];
  lastDbBaseline?: WalletTotalsSnapshot | null;
  mergedSessionIds?: string[];
  referralCode?: string;
  referredBy?: string | null;
  referralConfig?: Partial<ReferralLinkConfig>;
  referralClickCount?: number;
  referralUtmCounts?: Record<string, number>;
  referralAttribution?: SessionAccount['referralAttribution'];
}

function persistWalletLedger(): void {
  try {
    fs.mkdirSync(WALLET_LEDGER_DIR, { recursive: true });
    const serialized: PersistedAccountEntry[] = [];
    for (const acc of accounts.values()) {
      const hasData =
        acc.wallet.balance > 0 ||
        acc.wallet.lockedBalance > 0 ||
        acc.wallet.totalDeposited > 0 ||
        acc.wallet.totalWithdrawn > 0 ||
        acc.wallet.hasPin ||
        acc.lastDbBaseline !== null ||
        acc.mergedSessionIds.size > 0 ||
        acc.withdrawals.length > 0 ||
        acc.depositRequests.length > 0 ||
        acc.referralClickCount > 0 ||
        Boolean(acc.referredBy);
      if (!hasData) continue;
      serialized.push({
        key: acc.key,
        displayName: acc.displayName,
        wallet: acc.wallet,
        pinHash: acc.pinHash,
        paymentMethods: acc.paymentMethods,
        withdrawals: acc.withdrawals.slice(0, 50),
        depositRequests: acc.depositRequests.slice(0, 50),
        lastDbBaseline: acc.lastDbBaseline,
        mergedSessionIds: Array.from(acc.mergedSessionIds).slice(-100),
        referralCode: acc.referralCode,
        referredBy: acc.referredBy,
        referralConfig: acc.referralConfig,
        referralClickCount: acc.referralClickCount,
        referralUtmCounts: acc.referralUtmCounts,
        referralAttribution: acc.referralAttribution,
      });
    }
    const tmpPath = `${WALLET_LEDGER_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify(
        {
          version: 2,
          updatedAt: Date.now(),
          accounts: serialized,
          razorpayOrders: Array.from(razorpayOrders.values()).slice(-500),
          processedWebhookEventIds: Array.from(processedWebhookEventIds).slice(-1000),
          creditedPaymentIds: Array.from(creditedPaymentIds).slice(-1000),
          webhookAuditLogs: webhookAuditLogs.slice(0, 300),
          webhookRetryQueue: webhookRetryQueue.slice(0, 200),
          gameConfig,
          adminAuditLogs: adminAuditLogs.slice(0, 300),
        },
        null,
        2
      ),
      'utf-8'
    );
    fs.renameSync(tmpPath, WALLET_LEDGER_PATH);
  } catch (err) {
    console.warn('Wallet ledger persist skipped:', err instanceof Error ? err.message : err);
  }
}

function loadWalletLedger(): void {
  try {
    if (!fs.existsSync(WALLET_LEDGER_PATH)) return;
    const raw = fs.readFileSync(WALLET_LEDGER_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as { accounts?: PersistedAccountEntry[] };
    if (!Array.isArray(parsed.accounts)) return;
    for (const entry of parsed.accounts) {
      if (!entry || typeof entry.key !== 'string' || !entry.key) continue;
      const acc = getOrCreateAccount(entry.key, entry.displayName || 'Pilot Guest');
      if (entry.wallet && typeof entry.wallet === 'object') {
        acc.wallet = {
          balance: Number.isFinite(Number(entry.wallet.balance))
            ? Math.max(0, Math.round(Number(entry.wallet.balance) * 100) / 100)
            : 0,
          lockedBalance: Number.isFinite(Number(entry.wallet.lockedBalance))
            ? Math.max(0, Math.round(Number(entry.wallet.lockedBalance) * 100) / 100)
            : 0,
          totalDeposited: Number.isFinite(Number(entry.wallet.totalDeposited))
            ? Math.max(0, Math.round(Number(entry.wallet.totalDeposited) * 100) / 100)
            : 0,
          totalWithdrawn: Number.isFinite(Number(entry.wallet.totalWithdrawn))
            ? Math.max(0, Math.round(Number(entry.wallet.totalWithdrawn) * 100) / 100)
            : 0,
          hasPin: Boolean(entry.wallet.hasPin),
          kycTier: entry.wallet.kycTier === 'verified' ? 'verified' : 'standard',
        };
      }
      if (typeof entry.pinHash === 'string') acc.pinHash = entry.pinHash;
      if (Array.isArray(entry.paymentMethods) && entry.paymentMethods.length > 0) {
        acc.paymentMethods = entry.paymentMethods;
      }
      if (Array.isArray(entry.withdrawals)) acc.withdrawals = entry.withdrawals;
      if (Array.isArray(entry.depositRequests)) acc.depositRequests = entry.depositRequests;
      if (entry.lastDbBaseline && typeof entry.lastDbBaseline === 'object') {
        acc.lastDbBaseline = {
          balance: Math.max(0, Number(entry.lastDbBaseline.balance) || 0),
          lockedBalance: Math.max(0, Number(entry.lastDbBaseline.lockedBalance) || 0),
          totalDeposited: Math.max(0, Number(entry.lastDbBaseline.totalDeposited) || 0),
          totalWithdrawn: Math.max(0, Number(entry.lastDbBaseline.totalWithdrawn) || 0),
        };
      }
      if (Array.isArray(entry.mergedSessionIds)) {
        for (const sid of entry.mergedSessionIds) {
          if (typeof sid === 'string' && sid) acc.mergedSessionIds.add(sid);
        }
      }
      if (typeof entry.referralCode === 'string' && entry.referralCode) {
        acc.referralCode = entry.referralCode;
        referralCodeToAccountKey.set(entry.referralCode, acc.key);
      }
      if (typeof entry.referredBy === 'string' || entry.referredBy === null) {
        acc.referredBy = entry.referredBy ?? null;
      }
      if (entry.referralConfig && typeof entry.referralConfig === 'object') {
        acc.referralConfig = normalizeReferralLinkConfig(entry.referralConfig, acc.referralConfig.customDomain);
      }
      if (typeof entry.referralClickCount === 'number' && Number.isFinite(entry.referralClickCount)) {
        acc.referralClickCount = Math.max(0, Math.floor(entry.referralClickCount));
      }
      if (entry.referralUtmCounts && typeof entry.referralUtmCounts === 'object') {
        const cleanCounts: Record<string, number> = {};
        for (const [k, v] of Object.entries(entry.referralUtmCounts)) {
          const safeKey = sanitizeUtmValue(k);
          if (safeKey && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
            cleanCounts[safeKey] = Math.floor(v);
          }
        }
        acc.referralUtmCounts = cleanCounts;
      }
      if (entry.referralAttribution && typeof entry.referralAttribution === 'object') {
        acc.referralAttribution = entry.referralAttribution;
      }
    }
    const extra = parsed as {
      razorpayOrders?: StoredRazorpayOrder[];
      processedWebhookEventIds?: string[];
      creditedPaymentIds?: string[];
      webhookAuditLogs?: WebhookAuditRecord[];
      webhookRetryQueue?: WebhookRetryJob[];
      gameConfig?: Partial<GameConfig>;
      adminAuditLogs?: AdminAuditEntry[];
    };
    if (Array.isArray(extra.razorpayOrders)) {
      for (const order of extra.razorpayOrders) {
        if (order && typeof order.orderId === 'string' && order.orderId) {
          razorpayOrders.set(order.orderId, order);
        }
      }
    }
    if (Array.isArray(extra.processedWebhookEventIds)) {
      for (const id of extra.processedWebhookEventIds) {
        if (typeof id === 'string' && id) processedWebhookEventIds.add(id);
      }
    }
    if (Array.isArray(extra.creditedPaymentIds)) {
      for (const id of extra.creditedPaymentIds) {
        if (typeof id === 'string' && id) creditedPaymentIds.add(id);
      }
    }
    if (Array.isArray(extra.webhookAuditLogs)) {
      webhookAuditLogs.splice(0, webhookAuditLogs.length, ...extra.webhookAuditLogs.slice(0, 500));
    }
    if (Array.isArray(extra.webhookRetryQueue)) {
      webhookRetryQueue.splice(0, webhookRetryQueue.length, ...extra.webhookRetryQueue.slice(0, 200));
    }
    if (extra.gameConfig && typeof extra.gameConfig === 'object') {
      const cfg = extra.gameConfig;
      if (Number.isFinite(Number(cfg.minBet)) && Number(cfg.minBet) >= 1) {
        gameConfig.minBet = Math.round(Number(cfg.minBet) * 100) / 100;
      }
      if (Number.isFinite(Number(cfg.maxBet)) && Number(cfg.maxBet) >= gameConfig.minBet) {
        gameConfig.maxBet = Math.round(Number(cfg.maxBet) * 100) / 100;
      }
      if (Number.isFinite(Number(cfg.bettingDurationMs))) {
        gameConfig.bettingDurationMs = Math.min(30000, Math.max(2000, Math.round(Number(cfg.bettingDurationMs))));
      }
      if (Number.isFinite(Number(cfg.crashedCooldownMs))) {
        gameConfig.crashedCooldownMs = Math.min(15000, Math.max(1500, Math.round(Number(cfg.crashedCooldownMs))));
      }
      if (typeof cfg.maintenanceMode === 'boolean') {
        gameConfig.maintenanceMode = cfg.maintenanceMode;
      }
      if (Number.isFinite(Number(cfg.updatedAt))) {
        gameConfig.updatedAt = Number(cfg.updatedAt);
      }
      if (typeof cfg.updatedBy === 'string' && cfg.updatedBy) {
        gameConfig.updatedBy = cfg.updatedBy;
      }
    }
    if (Array.isArray(extra.adminAuditLogs)) {
      adminAuditLogs.splice(0, adminAuditLogs.length, ...extra.adminAuditLogs.slice(0, 500));
    }
  } catch (err) {
    console.warn('Wallet ledger load skipped:', err instanceof Error ? err.message : err);
  }
}

function mergeGuestWalletIntoAccount(targetAcc: SessionAccount, rawGuestSessionId: string): boolean {
  const cleanGuestId = rawGuestSessionId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  if (!cleanGuestId || cleanGuestId === targetAcc.key) return false;
  const guestAcc = accounts.get(cleanGuestId);
  if (!guestAcc) return false;

  const balanceBefore = targetAcc.wallet.balance;
  const res = mergeSessionWalletAdditive({
    targetKey: targetAcc.key,
    targetWallet: targetAcc.wallet,
    sourceSessionId: cleanGuestId,
    sourceWallet: guestAcc.wallet,
    mergedSessionIds: targetAcc.mergedSessionIds,
  });
  if (!res.merged) return false;

  targetAcc.wallet = res.targetWallet;
  guestAcc.wallet = res.sourceWallet;
  if (res.addedBalance > 0) {
    recordWalletTransaction({
      acc: targetAcc,
      kind: 'deposit_verified',
      amount: res.addedBalance,
      balanceBefore,
      balanceAfter: targetAcc.wallet.balance,
      referenceId: cleanGuestId,
      note: 'Added balance from starting session into existing wallet',
      actor: 'system',
    });
  } else {
    persistWalletLedger();
  }
  return true;
}

async function syncAccountFromFirestoreByUid(
  acc: SessionAccount,
  idToken: string,
  decoded: VerifiedFirebaseToken,
  syncMeta?: { reachedDb: boolean; status?: number }
): Promise<boolean> {
  if (decoded.uid !== acc.key) {
    return false;
  }
  try {
    const projectId = getFirebaseProjectId();
    const databaseId = getFirestoreDatabaseId();
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(
      decoded.uid
    )}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (syncMeta) {
      syncMeta.status = res.status;
      syncMeta.reachedDb = res.ok || res.status === 404;
    }
    if (!res.ok) {
      if (res.status !== 404) {
        console.warn(`[wallet-sync] Firestore read returned HTTP ${res.status} for uid ${decoded.uid}`);
      }
      return false;
    }
    const docJson = await res.json();
    const dbWallet = parseFirestoreUserWalletDoc(docJson);
    if (!dbWallet) return false;

    const merged = mergeWalletWithDbBaseline(acc.wallet, dbWallet, acc.lastDbBaseline);
    acc.lastDbBaseline = merged.nextBaseline;
    if (merged.changed) {
      acc.wallet = merged.wallet;
      persistWalletLedger();
      return true;
    }
    persistWalletLedger();
    return false;
  } catch (err) {
    console.warn(
      `[wallet-sync] Firestore read failed for uid ${decoded.uid}:`,
      err instanceof Error ? err.message : err
    );
    return false;
  }
}

async function tryVerifyBearerToken(authHeader: string | undefined): Promise<{
  token: string;
  decoded: VerifiedFirebaseToken;
} | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  try {
    const decoded = await verifyFirebaseIdToken(token);
    return { token, decoded };
  } catch {
    return null;
  }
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
  100, 200, 250, 300, 500, 500, 750, 1000, 1000, 1500, 2000, 2500, 5000,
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
      referralConfig: normalizeReferralLinkConfig({
        customDomain: process.env.SKYAVIATOR_REFERRAL_DOMAIN || DEFAULT_REFERRAL_LINK_CONFIG.customDomain,
        slug: process.env.SKYAVIATOR_REFERRAL_SLUG || DEFAULT_REFERRAL_LINK_CONFIG.slug,
        appScheme: process.env.SKYAVIATOR_APP_SCHEME || DEFAULT_REFERRAL_LINK_CONFIG.appScheme,
        androidPackage: process.env.SKYAVIATOR_ANDROID_PACKAGE || DEFAULT_REFERRAL_LINK_CONFIG.androidPackage,
        iosAppId: process.env.SKYAVIATOR_IOS_APP_ID || DEFAULT_REFERRAL_LINK_CONFIG.iosAppId,
        utmSource: DEFAULT_REFERRAL_LINK_CONFIG.utmSource,
        utmMedium: DEFAULT_REFERRAL_LINK_CONFIG.utmMedium,
        utmCampaign: DEFAULT_REFERRAL_LINK_CONFIG.utmCampaign,
        forceDeepLink: true,
      }),
      referralClickCount: 0,
      referralUtmCounts: {},
      referralAttribution: null,
      lastDbBaseline: null,
      mergedSessionIds: new Set<string>(),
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
      crashPoint: crashMultiplier,
      serverSeedHash,
      serverSeed,
      revealedServerSeed: serverSeed,
      hmacHex: hmac,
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
  lobbyScaleMultiplier = 1;
  lobbyStats = {
    totalBetsCount: immediate ? count : 0,
    cashedOutCount: 0,
    totalWinUsd: 0,
  };

  for (let i = 0; i < count; i++) {
    const delayMs = immediate ? 0 : 120 + Math.floor((i / count) * 3200);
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
        lobbyStats.totalBetsCount = roundBets.size;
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
    hmacHex: hmac,
    clientSeed: PUBLIC_CLIENT_SEED,
    crashMultiplier,
    targetCrashElapsedMs,
    phase: 'betting',
    multiplier: 1.0,
    elapsedMs: 0,
    phaseStartedAt: now,
    bettingEndsAt: now + gameConfig.bettingDurationMs,
  };
}

let currentRound: InternalRound = createNextRound();
seedLobbyBetsForRound(currentRound, true);

function toCanonicalRoundState(phase: InternalRound['phase']): 'waiting' | 'flying' | 'crashed' {
  if (phase === 'flying') return 'flying';
  if (phase === 'crashed') return 'crashed';
  return 'waiting';
}

function toPublicRound(r: InternalRound): PublicRoundState {
  const now = Date.now();
  const isCrashed = r.phase === 'crashed';
  const startTs = r.phase === 'flying' ? r.phaseStartedAt : null;
  return {
    roundId: r.roundId,
    phase: r.phase,
    roundState: toCanonicalRoundState(r.phase),
    multiplier: r.multiplier,
    elapsedMs: r.elapsedMs,
    bettingEndsAt: r.bettingEndsAt,
    phaseStartedAt: r.phaseStartedAt,
    roundStartTime: startTs,
    startTimestamp: startTs,
    serverTime: now,
    serverSeedHash: r.serverSeedHash,
    clientSeed: r.clientSeed,
    nonce: r.nonce,
    revealedServerSeed: isCrashed ? r.serverSeed : null,
    crashMultiplier: isCrashed ? r.crashMultiplier : null,
    crashPoint: isCrashed ? r.crashMultiplier : null,
    hmacHex: isCrashed ? r.hmacHex : null,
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
  let outgoing = msg;
  if (msg.type === 'wallet:update') {
    persistWalletLedger();
    outgoing = {
      ...msg,
      sessionId: msg.sessionId ?? accountKey,
      source: msg.source ?? 'mutation',
    };
  }
  const payload = JSON.stringify(outgoing);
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
      lobbyStats.cashedOutCount + 1
    );
    lobbyStats.totalWinUsd = Math.round((lobbyStats.totalWinUsd + payout) * 100) / 100;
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
  const roundStartTime = Date.now();
  currentRound.phase = 'flying';
  currentRound.phaseStartedAt = roundStartTime;
  currentRound.bettingEndsAt = null;
  currentRound.multiplier = 1.0;
  currentRound.elapsedMs = 0;

  const pubRound = toPublicRound(currentRound);
  broadcast({
    type: 'round_started',
    roundId: currentRound.roundId,
    roundState: 'flying',
    startTimestamp: roundStartTime,
    serverSeedHash: currentRound.serverSeedHash,
    clientSeed: currentRound.clientSeed,
    nonce: currentRound.nonce,
    serverTime: roundStartTime,
    round: pubRound,
  });

  if (currentRound.crashMultiplier <= 1.0 || currentRound.targetCrashElapsedMs <= 0) {
    triggerCrashPhase();
    return;
  }

  const flightInterval = setInterval(() => {
    if (currentRound.phase !== 'flying') {
      clearInterval(flightInterval);
      return;
    }

    const nowTs = Date.now();
    const elapsed = Math.max(0, nowTs - currentRound.phaseStartedAt);
    if (elapsed >= currentRound.targetCrashElapsedMs) {
      clearInterval(flightInterval);
      triggerCrashPhase();
      return;
    }

    const nextMult = Math.min(currentRound.crashMultiplier, multiplierAtElapsedMs(elapsed));
    currentRound.elapsedMs = elapsed;
    currentRound.multiplier = nextMult;

    // Server-side auto-cashout execution (strictly before crashElapsedMs)
    let botSettledInTick = false;
    for (const bet of roundBets.values()) {
      if (
        bet.status === 'active' &&
        bet.autoCashout !== null &&
        bet.autoCashout >= 1.01 &&
        nextMult >= bet.autoCashout &&
        bet.autoCashout < currentRound.crashMultiplier &&
        elapsed < currentRound.targetCrashElapsedMs
      ) {
        settleBetCashout(bet, bet.autoCashout, !bet.isBot);
        if (bet.isBot) {
          botSettledInTick = true;
        }
      }
    }

    if (botSettledInTick && nowTs - lastBotBroadcastAt >= 90) {
      lastBotBroadcastAt = nowTs;
      broadcast({
        type: 'bets:snapshot',
        roundId: currentRound.roundId,
        liveBets: Array.from(roundBets.values()),
        stats: { ...lobbyStats },
      });
    }

    broadcast({
      type: 'round_tick',
      roundId: currentRound.roundId,
      roundState: 'flying',
      multiplier: nextMult,
      elapsedMs: elapsed,
      startTimestamp: currentRound.phaseStartedAt,
      roundStartTime: currentRound.phaseStartedAt,
      serverTime: nowTs,
    });
  }, FLIGHT_TICK_MS);
}

function triggerCrashPhase(): void {
  const crashedAt = Date.now();
  currentRound.phase = 'crashed';
  currentRound.multiplier = currentRound.crashMultiplier;
  currentRound.elapsedMs = currentRound.targetCrashElapsedMs;
  currentRound.phaseStartedAt = crashedAt;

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
    crashPoint: currentRound.crashMultiplier,
    serverSeedHash: currentRound.serverSeedHash,
    serverSeed: currentRound.serverSeed,
    revealedServerSeed: currentRound.serverSeed,
    hmacHex: currentRound.hmacHex,
    clientSeed: currentRound.clientSeed,
    nonce: currentRound.nonce,
    timestamp: crashedAt,
  });
  if (roundHistory.length > 40) {
    roundHistory.length = 40;
  }

  const snapshotBets = Array.from(roundBets.values());
  previousRoundBets = snapshotBets.map((b) => ({ ...b }));
  const pubCrashed = toPublicRound(currentRound);

  broadcast({
    type: 'round_crashed',
    roundId: currentRound.roundId,
    roundState: 'crashed',
    crashPoint: currentRound.crashMultiplier,
    crashMultiplier: currentRound.crashMultiplier,
    revealedServerSeed: currentRound.serverSeed,
    serverSeedHash: currentRound.serverSeedHash,
    hmacHex: currentRound.hmacHex,
    clientSeed: currentRound.clientSeed,
    nonce: currentRound.nonce,
    elapsedMs: currentRound.targetCrashElapsedMs,
    serverTime: crashedAt,
    round: pubCrashed,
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
    const waitingAt = Date.now();
    const pubWaiting = toPublicRound(currentRound);
    broadcast({
      type: 'round_waiting',
      roundId: currentRound.roundId,
      roundState: 'waiting',
      serverSeedHash: currentRound.serverSeedHash,
      clientSeed: currentRound.clientSeed,
      nonce: currentRound.nonce,
      bettingEndsAt: currentRound.bettingEndsAt,
      serverTime: waitingAt,
      round: pubWaiting,
      stats: { ...lobbyStats },
    });
    broadcast({
      type: 'bets:snapshot',
      roundId: currentRound.roundId,
      liveBets: Array.from(roundBets.values()),
      stats: { ...lobbyStats },
    });
    setTimeout(startFlightPhase, gameConfig.bettingDurationMs);
  }, gameConfig.crashedCooldownMs);
}

// Restore persisted account wallets before accepting requests
loadWalletLedger();

// Kick off the continuous round lifecycle
setTimeout(startFlightPhase, BETTING_DURATION_MS);

function getSessionFromReq(req: express.Request): SessionAccount {
  const raw = req.header('x-session-id') || '';
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
  const key = cleaned || 'guest-default';
  return getOrCreateAccount(key);
}

async function resolveRequestAccount(
  req: express.Request,
  res: express.Response
): Promise<SessionAccount | null> {
  const authHeader = req.header('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const rawToken = authHeader.slice(7).trim();
    if (rawToken) {
      const authCtx = await tryVerifyBearerToken(`Bearer ${rawToken}`);
      if (!authCtx) {
        res.status(401).json({ error: 'Your session expired. Please sign in again.' });
        return null;
      }
      const rawSession = (req.header('x-session-id') || '')
        .replace(/[^a-zA-Z0-9_\-]/g, '')
        .slice(0, 128);
      if (rawSession && rawSession !== authCtx.decoded.uid && !rawSession.startsWith('guest_')) {
        res.status(403).json({ error: 'Access denied for this wallet session.' });
        return null;
      }
      return getOrCreateAccount(
        authCtx.decoded.uid,
        authCtx.decoded.name || authCtx.decoded.email?.split('@')[0] || 'Pilot'
      );
    }
  }
  return getSessionFromReq(req);
}

async function createAppServer() {
  const app = express();
  app.use(
    express.json({
      limit: '128kb',
      verify: (req, _res, buf) => {
        const expressReq = req as express.Request & { rawBody?: Buffer };
        if (expressReq.originalUrl?.startsWith('/api/razorpay/webhook')) {
          expressReq.rawBody = Buffer.from(buf);
        }
      },
    })
  );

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
      serverTime: Date.now(),
    });
  });

  // Master Server REST v1 Crash API (signed headers + sealed unrevealed serverSeed)
  app.get('/api/v1/crash/token', async (req, res) => {
    const authCtx = await tryVerifyBearerToken(req.header('authorization'));
    const rawSession = (req.header('x-session-id') || '')
      .replace(/[^a-zA-Z0-9_\-]/g, '')
      .slice(0, 128);
    const sid = authCtx?.decoded.uid || rawSession || `guest_${crypto.randomBytes(6).toString('hex')}`;
    const streamToken = issueCrashStreamToken(sid);
    sendSignedCrashJson(res, { ok: true, sessionId: sid, streamToken });
  });

  app.get('/api/v1/crash/current', (req, res) => {
    const auth = verifyCrashApiRequestAuth(req);
    if (!auth.ok) {
      res.status(401).json({ error: auth.error || 'Unauthorized crash API request.' });
      return;
    }
    const current = toPublicRound(currentRound);
    sendSignedCrashJson(res, {
      ...current,
      current,
    });
  });

  app.get('/api/v1/crash/history', (req, res) => {
    const auth = verifyCrashApiRequestAuth(req);
    if (!auth.ok) {
      res.status(401).json({ error: auth.error || 'Unauthorized crash API request.' });
      return;
    }
    const rawLimit = Number(req.query?.limit);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(40, rawLimit)) : 24;
    const history = roundHistory.slice(0, limit).map((item) => ({
      ...item,
      crashPoint: item.crashPoint ?? item.crashMultiplier,
      revealedServerSeed: item.revealedServerSeed ?? item.serverSeed,
      hmacHex: item.hmacHex ?? hmacSha256(item.serverSeed, `${item.clientSeed}:${item.nonce}`),
    }));
    sendSignedCrashJson(res, { history });
  });

  app.get('/api/cashier/state', async (req, res) => {
    const authCtx = await tryVerifyBearerToken(req.header('authorization'));
    const guestHeader = (req.header('x-guest-session-id') || '')
      .replace(/[^a-zA-Z0-9_\-]/g, '')
      .slice(0, 128);
    const acc = authCtx
      ? getOrCreateAccount(authCtx.decoded.uid, authCtx.decoded.name || authCtx.decoded.email?.split('@')[0] || 'Pilot')
      : getSessionFromReq(req);

    if (guestHeader && guestHeader !== acc.key) {
      const mergedGuest = mergeGuestWalletIntoAccount(acc, guestHeader);
      if (mergedGuest) {
        sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet, source: 'sync' });
      }
    }

    if (authCtx) {
      const synced = await syncAccountFromFirestoreByUid(acc, authCtx.token, authCtx.decoded);
      if (synced) {
        sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet, source: 'sync' });
      }
    }

    res.json({
      accountKey: acc.key,
      wallet: acc.wallet,
      paymentMethods: acc.paymentMethods,
      withdrawals: acc.withdrawals,
      depositRequests: acc.depositRequests,
    });
  });

  app.post('/api/cashier/flush', async (req, res) => {
    const authCtx = await tryVerifyBearerToken(req.header('authorization'));
    const rawHeaderKey = (req.header('x-session-id') || '')
      .replace(/[^a-zA-Z0-9_\-]/g, '')
      .slice(0, 128);

    if (authCtx && rawHeaderKey && rawHeaderKey !== authCtx.decoded.uid) {
      return res.status(403).json({ error: 'Session does not match authenticated user.' });
    }

    const acc = authCtx
      ? getOrCreateAccount(
          authCtx.decoded.uid,
          authCtx.decoded.name || authCtx.decoded.email?.split('@')[0] || 'Pilot'
        )
      : getSessionFromReq(req);

    // Flush the authoritative in-memory wallet ledger to disk before client signs out
    persistWalletLedger();
    return res.json({
      ok: true,
      accountKey: acc.key,
      wallet: acc.wallet,
      savedAt: Date.now(),
    });
  });

  const escapeHtmlAttr = (val: string): string =>
    val
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const getRequestOrigin = (req: express.Request): string => {
    const envAppUrl = (process.env.APP_URL || '').trim();
    if (envAppUrl && /^https?:\/\//i.test(envAppUrl) && envAppUrl !== 'MY_APP_URL') {
      return envAppUrl.replace(/\/+$/, '');
    }
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
    return `${proto}://${host}`;
  };

  const getServerReferralDefaults = (fallbackOrigin?: string): ReferralLinkConfig =>
    normalizeReferralLinkConfig({
      customDomain: resolveEffectiveReferralDomain(
        process.env.SKYAVIATOR_REFERRAL_DOMAIN || '',
        fallbackOrigin || process.env.APP_URL || ''
      ),
      slug: process.env.SKYAVIATOR_REFERRAL_SLUG || DEFAULT_REFERRAL_LINK_CONFIG.slug,
      appScheme: process.env.SKYAVIATOR_APP_SCHEME || DEFAULT_REFERRAL_LINK_CONFIG.appScheme,
      androidPackage: process.env.SKYAVIATOR_ANDROID_PACKAGE || DEFAULT_REFERRAL_LINK_CONFIG.androidPackage,
      iosAppId: process.env.SKYAVIATOR_IOS_APP_ID || DEFAULT_REFERRAL_LINK_CONFIG.iosAppId,
      utmSource: DEFAULT_REFERRAL_LINK_CONFIG.utmSource,
      utmMedium: DEFAULT_REFERRAL_LINK_CONFIG.utmMedium,
      utmCampaign: DEFAULT_REFERRAL_LINK_CONFIG.utmCampaign,
      forceDeepLink: true,
    });

  // iOS Universal Links & Android App Links verification manifests
  app.get('/.well-known/apple-app-site-association', (_req, res) => {
    const defaults = getServerReferralDefaults();
    const teamId = (process.env.SKYAVIATOR_IOS_TEAM_ID || 'TEAMID').replace(/[^A-Z0-9]/gi, '').slice(0, 16) || 'TEAMID';
    const customPaths = new Set<string>(['/invite', '/invite/*', '/r/*', '/join/*', '/*/AVI-*']);
    customPaths.add(`/${defaults.slug}/*`);
    for (const acc of accounts.values()) {
      if (acc.referralConfig?.slug) {
        customPaths.add(`/${normalizeReferralSlug(acc.referralConfig.slug)}/*`);
      }
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      applinks: {
        apps: [],
        details: [
          {
            appID: `${teamId}.${defaults.androidPackage}`,
            paths: Array.from(customPaths),
          },
        ],
      },
    });
  });

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const defaults = getServerReferralDefaults();
    const fingerprints = (process.env.SKYAVIATOR_ANDROID_SHA256 || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-9A-Fa-f:]{64,95}$/.test(s));
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: defaults.androidPackage,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ]);
  });

  app.get('/api/referrals/me', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
    const effectiveCfg = {
      ...acc.referralConfig,
      customDomain: resolveEffectiveReferralDomain(
        acc.referralConfig.customDomain,
        getRequestOrigin(req)
      ),
    };
    const referralLink = buildSkyAviatorReferralLink(acc.referralCode, effectiveCfg);
    const deepLinks = buildDeepLinkUrls(acc.referralCode, effectiveCfg);
    res.json({
      ok: true,
      referralCode: acc.referralCode,
      referredBy: acc.referredBy,
      referredCount: acc.recentReferrals.length,
      recentReferrals: acc.recentReferrals,
      referralConfig: effectiveCfg,
      referralLink,
      deepLinks,
      clickCount: acc.referralClickCount,
      utmCounts: acc.referralUtmCounts,
    });
  });

  app.post('/api/referrals/config', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
    const body = req.body && typeof req.body === 'object' ? (req.body as Partial<ReferralLinkConfig>) : {};
    const nextConfig = normalizeReferralLinkConfig(
      {
        customDomain:
          typeof body.customDomain === 'string'
            ? resolveEffectiveReferralDomain(body.customDomain, getRequestOrigin(req))
            : resolveEffectiveReferralDomain(acc.referralConfig.customDomain, getRequestOrigin(req)),
        slug:
          typeof body.slug === 'string'
            ? normalizeReferralSlug(body.slug, acc.referralConfig.slug)
            : acc.referralConfig.slug,
        utmSource:
          typeof body.utmSource === 'string'
            ? sanitizeUtmValue(body.utmSource, acc.referralConfig.utmSource)
            : acc.referralConfig.utmSource,
        utmMedium:
          typeof body.utmMedium === 'string'
            ? sanitizeUtmValue(body.utmMedium, acc.referralConfig.utmMedium)
            : acc.referralConfig.utmMedium,
        utmCampaign:
          typeof body.utmCampaign === 'string'
            ? sanitizeUtmValue(body.utmCampaign, acc.referralConfig.utmCampaign)
            : acc.referralConfig.utmCampaign,
        utmContent:
          typeof body.utmContent === 'string'
            ? sanitizeUtmValue(body.utmContent, '')
            : acc.referralConfig.utmContent,
        appScheme:
          typeof body.appScheme === 'string'
            ? normalizeAppScheme(body.appScheme)
            : acc.referralConfig.appScheme,
        androidPackage:
          typeof body.androidPackage === 'string'
            ? normalizeAndroidPackage(body.androidPackage)
            : acc.referralConfig.androidPackage,
        iosAppId:
          typeof body.iosAppId === 'string'
            ? body.iosAppId.replace(/[^0-9]/g, '').slice(0, 20)
            : acc.referralConfig.iosAppId,
        forceDeepLink:
          typeof body.forceDeepLink === 'boolean'
            ? body.forceDeepLink
            : acc.referralConfig.forceDeepLink,
      },
      acc.referralConfig.customDomain
    );
    acc.referralConfig = nextConfig;
    persistWalletLedger();
    const referralLink = buildSkyAviatorReferralLink(acc.referralCode, nextConfig);
    const deepLinks = buildDeepLinkUrls(acc.referralCode, nextConfig);
    res.json({
      ok: true,
      referralConfig: nextConfig,
      referralLink,
      deepLinks,
    });
  });

  app.get('/api/referrals/resolve/:code', (req, res) => {
    const cleanCode = normalizeReferralCode(req.params.code);
    if (!cleanCode) {
      res.status(400).json({ ok: false, error: 'Invalid referral code format.' });
      return;
    }
    const ownerKey = referralCodeToAccountKey.get(cleanCode);
    const owner = ownerKey ? accounts.get(ownerKey) : undefined;
    const cfg = owner?.referralConfig ?? getServerReferralDefaults();
    const inviterHandle = owner ? maskReferralHandle(owner.displayName) : 'SkyAviator VIP';
    res.json({
      ok: true,
      valid: true,
      verifiedOwner: Boolean(owner),
      code: cleanCode,
      inviterHandle,
      referralConfig: cfg,
      referralLink: buildSkyAviatorReferralLink(cleanCode, cfg),
      deepLinks: buildDeepLinkUrls(cleanCode, cfg),
    });
  });

  app.post('/api/referrals/apply', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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
    const rawUtm = req.body?.utm && typeof req.body.utm === 'object' ? (req.body.utm as Record<string, unknown>) : {};
    acc.referralAttribution = {
      utmSource: sanitizeUtmValue(typeof rawUtm.source === 'string' ? rawUtm.source : ''),
      utmMedium: sanitizeUtmValue(typeof rawUtm.medium === 'string' ? rawUtm.medium : ''),
      utmCampaign: sanitizeUtmValue(typeof rawUtm.campaign === 'string' ? rawUtm.campaign : ''),
      utmContent: sanitizeUtmValue(typeof rawUtm.content === 'string' ? rawUtm.content : ''),
      slug: normalizeReferralSlug(typeof req.body?.slug === 'string' ? req.body.slug : ''),
      appliedAt: Date.now(),
    };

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
    persistWalletLedger();

    res.json({
      ok: true,
      referredBy: acc.referredBy,
      attribution: acc.referralAttribution,
    });
  });

  // Branded referral landing & mobile deep-link redirect handler
  const handleReferralDeepLinkRoute = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const rawSlug = typeof req.params.slug === 'string' ? req.params.slug : 'invite';
    const rawCode = typeof req.params.code === 'string' ? req.params.code : typeof req.query.ref === 'string' ? req.query.ref : '';
    const cleanCode = normalizeReferralCode(rawCode);

    // For dynamic /:slug/:code routes, only intercept if :code looks like a valid AVI- referral code
    if (req.route?.path === '/:slug/:code' && !cleanCode) {
      next();
      return;
    }

    const safeSlug = normalizeReferralSlug(rawSlug === 'r' ? 'invite' : rawSlug);
    const ownerKey = cleanCode ? referralCodeToAccountKey.get(cleanCode) : undefined;
    const owner = ownerKey ? accounts.get(ownerKey) : undefined;
    const reqOrigin = getRequestOrigin(req);
    const baseCfg = owner?.referralConfig ?? getServerReferralDefaults(reqOrigin);
    const cfg = {
      ...baseCfg,
      customDomain: resolveEffectiveReferralDomain(baseCfg.customDomain, reqOrigin),
    };

    const utmSource = sanitizeUtmValue(typeof req.query.utm_source === 'string' ? req.query.utm_source : cfg.utmSource);
    const utmMedium = sanitizeUtmValue(typeof req.query.utm_medium === 'string' ? req.query.utm_medium : cfg.utmMedium);
    const utmCampaign = sanitizeUtmValue(typeof req.query.utm_campaign === 'string' ? req.query.utm_campaign : cfg.utmCampaign);
    const utmContent = sanitizeUtmValue(typeof req.query.utm_content === 'string' ? req.query.utm_content : cfg.utmContent);

    if (owner) {
      owner.referralClickCount += 1;
      const sourceBucket = utmSource || 'direct';
      owner.referralUtmCounts[sourceBucket] = (owner.referralUtmCounts[sourceBucket] || 0) + 1;
      persistWalletLedger();
    }

    const effectiveCode = cleanCode ?? '';
    const deepLinks = effectiveCode
      ? buildDeepLinkUrls(effectiveCode, { ...cfg, slug: safeSlug }, {
          source: utmSource,
          medium: utmMedium,
          campaign: utmCampaign,
          content: utmContent,
        })
      : null;

    if (req.query.format === 'json') {
      res.json({
        ok: true,
        brand: SKYAVIATOR_BRAND_NAME,
        slug: safeSlug,
        code: effectiveCode || null,
        utm: { source: utmSource, medium: utmMedium, campaign: utmCampaign, content: utmContent },
        deepLinks,
      });
      return;
    }

    const ua = String(req.headers['user-agent'] || '');
    if (isSocialCrawlerUserAgent(ua)) {
      const title = effectiveCode
        ? `${SKYAVIATOR_BRAND_NAME} Invite — Code ${effectiveCode}`
        : `${SKYAVIATOR_BRAND_NAME} — Live Crash Game`;
      const desc = `Join ${owner ? maskReferralHandle(owner.displayName) : 'top pilots'} on ${SKYAVIATOR_BRAND_NAME}. Tap to open directly in the app.`;
      const ogUrl = deepLinks?.universalUrl ?? `${cfg.customDomain}/${safeSlug}`;
      const appArg = deepLinks?.customSchemeUrl ?? `${cfg.appScheme}://${safeSlug}`;
      const imageUrl = `${cfg.customDomain}/assets/aistudio/Aviator_slot___Casino_games_73fd911b.jpeg`;
      const appleMeta = cfg.iosAppId
        ? `<meta name="apple-itunes-app" content="app-id=${escapeHtmlAttr(cfg.iosAppId)}, app-argument=${escapeHtmlAttr(appArg)}" />`
        : '';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtmlAttr(title)}</title>
    <meta name="description" content="${escapeHtmlAttr(desc)}" />
    <meta property="og:title" content="${escapeHtmlAttr(title)}" />
    <meta property="og:description" content="${escapeHtmlAttr(desc)}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${escapeHtmlAttr(ogUrl)}" />
    <meta property="og:image" content="${escapeHtmlAttr(imageUrl)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtmlAttr(title)}" />
    <meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />
    ${appleMeta}
  </head>
  <body style="background:#050507;color:#fff;font-family:sans-serif;text-align:center;padding:48px 20px;">
    <h1>${escapeHtmlAttr(title)}</h1>
    <p>${escapeHtmlAttr(desc)}</p>
  </body>
</html>`);
      return;
    }

    const landingParams = new URLSearchParams();
    landingParams.set('landing', '1');
    landingParams.set('slug', safeSlug);
    if (effectiveCode) landingParams.set('ref', effectiveCode);
    if (utmSource) landingParams.set('utm_source', utmSource);
    if (utmMedium) landingParams.set('utm_medium', utmMedium);
    if (utmCampaign) landingParams.set('utm_campaign', utmCampaign);
    if (utmContent) landingParams.set('utm_content', utmContent);
    if (cfg.forceDeepLink) landingParams.set('deeplink', '1');

    res.redirect(302, `/?${landingParams.toString()}`);
  };

  app.get('/invite', handleReferralDeepLinkRoute);
  app.get('/invite/:code', handleReferralDeepLinkRoute);
  app.get('/r/:code', handleReferralDeepLinkRoute);
  app.get('/join/:code', handleReferralDeepLinkRoute);
  app.get('/:slug/:code', handleReferralDeepLinkRoute);

  app.post('/api/cashier/pin', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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
    'http://localhost:3001',
    'http://127.0.0.1:3001',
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

  app.get('/api/admin/live', requireAdmin, (_req, res) => {
    const activeBets = Array.from(roundBets.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 120);
    const totalStaked = activeBets.reduce((sum, b) => sum + b.amount, 0);
    const totalRoundPayout = activeBets
      .filter((b) => b.status === 'cashed_out')
      .reduce((sum, b) => sum + (b.payout ?? 0), 0);
    res.json({
      ok: true,
      serverTime: Date.now(),
      connectedClients: connections.size,
      round: toPublicRound(currentRound),
      stats: { ...lobbyStats },
      summary: {
        totalStaked: Math.round(totalStaked * 100) / 100,
        totalRoundPayout: Math.round(totalRoundPayout * 100) / 100,
        activeCount: activeBets.filter((b) => b.status === 'active').length,
        cashedOutCount: activeBets.filter((b) => b.status === 'cashed_out').length,
        lostCount: activeBets.filter((b) => b.status === 'lost').length,
      },
      liveBets: activeBets,
      history: roundHistory.slice(0, 24),
    });
  });

  app.get('/api/admin/config', requireAdmin, (_req, res) => {
    res.json({ ok: true, config: { ...gameConfig } });
  });

  app.post('/api/admin/config', requireAdmin, (req, res) => {
    const adminToken = (req as AdminRequest).adminToken!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const nextMin = body.minBet !== undefined ? Number(body.minBet) : gameConfig.minBet;
    const nextMax = body.maxBet !== undefined ? Number(body.maxBet) : gameConfig.maxBet;
    const nextBetMs =
      body.bettingDurationMs !== undefined ? Number(body.bettingDurationMs) : gameConfig.bettingDurationMs;
    const nextCooldownMs =
      body.crashedCooldownMs !== undefined ? Number(body.crashedCooldownMs) : gameConfig.crashedCooldownMs;
    const nextMaint =
      body.maintenanceMode !== undefined ? Boolean(body.maintenanceMode) : gameConfig.maintenanceMode;

    if (!Number.isFinite(nextMin) || nextMin < 1 || nextMin > 100000) {
      res.status(400).json({ error: 'minBet must be between ₹1 and ₹1,00,000.' });
      return;
    }
    if (!Number.isFinite(nextMax) || nextMax < nextMin || nextMax > 500000) {
      res.status(400).json({ error: 'maxBet must be >= minBet and <= ₹5,00,000.' });
      return;
    }
    if (!Number.isFinite(nextBetMs) || nextBetMs < 2000 || nextBetMs > 30000) {
      res.status(400).json({ error: 'bettingDurationMs must be between 2000 and 30000.' });
      return;
    }
    if (!Number.isFinite(nextCooldownMs) || nextCooldownMs < 1500 || nextCooldownMs > 15000) {
      res.status(400).json({ error: 'crashedCooldownMs must be between 1500 and 15000.' });
      return;
    }

    gameConfig.minBet = Math.round(nextMin * 100) / 100;
    gameConfig.maxBet = Math.round(nextMax * 100) / 100;
    gameConfig.bettingDurationMs = Math.round(nextBetMs);
    gameConfig.crashedCooldownMs = Math.round(nextCooldownMs);
    gameConfig.maintenanceMode = nextMaint;
    gameConfig.updatedAt = Date.now();
    gameConfig.updatedBy = adminToken.email || adminToken.uid;

    recordAdminAudit({
      action: 'GAME_CONFIG_UPDATED',
      actor: gameConfig.updatedBy,
      target: 'gameConfig',
      detail: `minBet=₹${gameConfig.minBet}, maxBet=₹${gameConfig.maxBet}, bettingMs=${gameConfig.bettingDurationMs}, cooldownMs=${gameConfig.crashedCooldownMs}, maintenance=${gameConfig.maintenanceMode}`,
    });
    persistWalletLedger();
    res.json({ ok: true, config: { ...gameConfig } });
  });

  app.post('/api/admin/users/:accountKey/balance', requireAdmin, (req, res) => {
    const adminToken = (req as AdminRequest).adminToken!;
    const { accountKey } = req.params;
    const acc = accounts.get(accountKey);
    if (!acc) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const mode = req.body?.mode === 'debit' ? 'debit' : req.body?.mode === 'credit' ? 'credit' : '';
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
    if (!mode || !Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
      res.status(400).json({ error: 'Provide mode ("credit" | "debit") and valid positive amount.' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({ error: 'Provide an audit reason (minimum 3 characters).' });
      return;
    }

    const balanceBefore = acc.wallet.balance;
    const delta = mode === 'credit' ? amount : -amount;
    if (mode === 'debit' && acc.wallet.balance < amount) {
      res.status(409).json({ error: 'Insufficient user balance for debit.' });
      return;
    }
    acc.wallet.balance = Math.round((acc.wallet.balance + delta) * 100) / 100;

    recordWalletTransaction({
      acc,
      kind: mode === 'credit' ? 'deposit_verified' : 'withdrawal_approved',
      amount: delta,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: `ADM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      note: `Admin ${mode} by ${adminToken.email || adminToken.uid}: ${reason}`,
      actor: 'admin',
    });

    recordAdminAudit({
      action: mode === 'credit' ? 'BALANCE_CREDIT' : 'BALANCE_DEBIT',
      actor: adminToken.email || adminToken.uid,
      target: accountKey,
      detail: `${mode === 'credit' ? '+' : '-'}₹${amount.toFixed(2)} (₹${balanceBefore.toFixed(2)} → ₹${acc.wallet.balance.toFixed(2)}) · ${reason}`,
    });

    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet, source: 'mutation' });
    persistWalletLedger();
    res.json({ ok: true, accountKey: acc.key, wallet: acc.wallet });
  });

  app.get('/api/admin/webhooks', requireAdmin, (_req, res) => {
    res.json({
      ok: true,
      auditLogs: webhookAuditLogs.slice(0, 200),
      retryQueueCount: webhookRetryQueue.filter((j) => j.status === 'queued').length,
      deadLetterCount: webhookRetryQueue.filter((j) => j.status === 'dead_letter').length,
      processedEventsCount: processedWebhookEventIds.size,
      creditedPaymentsCount: creditedPaymentIds.size,
    });
  });

  app.get('/api/admin/audit-logs', requireAdmin, (_req, res) => {
    const unified = [
      ...adminAuditLogs.map((a) => ({
        id: a.id,
        source: 'admin' as const,
        action: a.action,
        actor: a.actor,
        target: a.target,
        detail: a.detail,
        createdAt: a.createdAt,
      })),
      ...depositAuditLogs.slice(0, 150).map((d) => ({
        id: d.id,
        source: 'deposit_check' as const,
        action: d.outcome.toUpperCase(),
        actor: d.source,
        target: d.accountKey,
        detail: `${d.reason} · UTR ${d.submittedUtr} · ₹${d.submittedAmount.toFixed(2)}`,
        createdAt: d.checkedAt,
      })),
      ...webhookAuditLogs.slice(0, 150).map((w) => ({
        id: w.id,
        source: 'webhook' as const,
        action: w.outcome.toUpperCase(),
        actor: w.eventType || 'gateway',
        target: w.paymentId || w.orderId || null,
        detail: `${w.note}${w.amountPaise ? ` · ₹${(w.amountPaise / 100).toFixed(2)}` : ''}`,
        createdAt: w.createdAt,
      })),
    ]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 300);
    res.json({ ok: true, logs: unified });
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

  app.get('/api/messages', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
    const unreadCount = acc.messages.filter((m) => !m.read).length;
    res.json({ ok: true, messages: acc.messages, unreadCount });
  });

  app.post('/api/messages', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.post('/api/messages/mark-read', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.get('/api/cashier/deposit-audit-logs', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
    const logs = depositAuditLogs.filter((entry) => entry.accountKey === acc.key).slice(0, 50);
    res.json({ ok: true, logs });
  });

  app.post('/api/cashier/deposit/:id/validate', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.post('/api/cashier/deposit/order', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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
    const { keyId, keySecret, webhookSecret } = getRazorpayCredentials();
    const mode = keyId.startsWith('rzp_live_') ? 'live' : keyId ? 'test' : 'unconfigured';
    res.json({
      configured: Boolean(keyId && keySecret),
      webhookConfigured: Boolean(webhookSecret),
      key_id: keyId || null,
      mode,
    });
  });

  // Shared transactional ledger credit helper used by both checkout verify & S2S webhook
  const creditOrderAtomically = (params: {
    storedOrder: StoredRazorpayOrder;
    paymentId: string;
    source: 'webhook' | 'retry_worker' | 'checkout_verify';
    eventId: string;
    eventType: string;
    attempt?: number;
  }): {
    credited: boolean;
    reason?: 'already_paid' | 'payment_already_used';
    wallet?: WalletSummary;
  } => {
    const { storedOrder, paymentId, source, eventId, eventType, attempt = 1 } = params;

    if (storedOrder.status === 'paid') {
      recordWebhookAudit({
        eventId,
        eventType,
        orderId: storedOrder.orderId,
        paymentId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        outcome: 'duplicate_event',
        source,
        note: `Order ${storedOrder.orderId} already marked paid; skipped credit.`,
        attempt,
      });
      persistWalletLedger();
      return { credited: false, reason: 'already_paid' };
    }

    if (
      creditedPaymentIds.has(paymentId) ||
      walletTransactions.some((tx) => tx.referenceId === paymentId)
    ) {
      recordWebhookAudit({
        eventId,
        eventType,
        orderId: storedOrder.orderId,
        paymentId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        outcome: 'duplicate_payment',
        source,
        note: `Payment ${paymentId} already credited in ledger; blocked duplicate.`,
        attempt,
      });
      persistWalletLedger();
      return { credited: false, reason: 'payment_already_used' };
    }

    const acc = getOrCreateAccount(storedOrder.accountKey);
    const creditAmountInr = Math.round(storedOrder.amountPaise) / 100;
    const balanceBefore = acc.wallet.balance;

    // Atomic state transition before persistence
    storedOrder.status = 'paid';
    storedOrder.paymentId = paymentId;
    storedOrder.paidAt = Date.now();
    creditedPaymentIds.add(paymentId);
    if (eventId) processedWebhookEventIds.add(eventId);

    acc.wallet.balance = Math.round((acc.wallet.balance + creditAmountInr) * 100) / 100;
    acc.wallet.totalDeposited = Math.round((acc.wallet.totalDeposited + creditAmountInr) * 100) / 100;

    const { keyId } = getRazorpayCredentials();
    const gatewayMode = keyId.startsWith('rzp_live_') ? 'live' : 'test';

    recordWalletTransaction({
      acc,
      kind: 'deposit_verified',
      amount: creditAmountInr,
      balanceBefore,
      balanceAfter: acc.wallet.balance,
      referenceId: paymentId,
      note: `Razorpay ${gatewayMode} ${source === 'checkout_verify' ? 'verified' : 'S2S webhook'} (${eventType}, Order: ${storedOrder.orderId})`,
      actor: 'system',
    });

    recordWebhookAudit({
      eventId,
      eventType,
      orderId: storedOrder.orderId,
      paymentId,
      amountPaise: storedOrder.amountPaise,
      currency: storedOrder.currency,
      outcome: 'credited',
      source,
      note: `Credited ₹${creditAmountInr.toFixed(2)} to ${acc.key} (${balanceBefore.toFixed(2)} -> ${acc.wallet.balance.toFixed(2)})`,
      attempt,
    });

    pushAccountMessage(acc, {
      category: 'deposit',
      direction: 'incoming',
      title: 'Razorpay Deposit Verified',
      body: `₹${creditAmountInr.toLocaleString('en-IN')} has been credited automatically after server-verified capture (Payment ID: ${paymentId}).`,
      referenceId: paymentId,
      statusTag: 'APPROVED',
      severity: 'success',
    });

    persistWalletLedger();
    sendToAccount(acc.key, { type: 'wallet:update', wallet: acc.wallet });

    return { credited: true, wallet: acc.wallet };
  };

  const processWebhookEvent = (
    event: ParsedRazorpayWebhookEvent,
    source: 'webhook' | 'retry_worker',
    attempt = 1
  ): {
    httpStatus: number;
    body: Record<string, unknown>;
    shouldRetry?: boolean;
  } => {
    const eventId = event.eventId || `evt_anon_${Date.now()}`;

    if (!event.supported) {
      recordWebhookAudit({
        eventId,
        eventType: event.eventType,
        orderId: event.orderId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        currency: event.currency,
        outcome: 'ignored_event',
        source,
        note: `Ignored non-settlement event type: ${event.eventType}`,
        attempt,
      });
      persistWalletLedger();
      return {
        httpStatus: 200,
        body: { ok: true, ignored: true, event: event.eventType },
      };
    }

    if (processedWebhookEventIds.has(eventId)) {
      recordWebhookAudit({
        eventId,
        eventType: event.eventType,
        orderId: event.orderId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        currency: event.currency,
        outcome: 'duplicate_event',
        source,
        note: 'Event ID already processed (idempotent no-op).',
        attempt,
      });
      persistWalletLedger();
      return {
        httpStatus: 200,
        body: { ok: true, duplicate: true, eventId },
      };
    }

    if (!event.orderId || !event.paymentId) {
      recordWebhookAudit({
        eventId,
        eventType: event.eventType,
        orderId: event.orderId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        currency: event.currency,
        outcome: 'not_captured',
        source,
        note: 'Webhook payload missing order_id or payment_id.',
        attempt,
      });
      persistWalletLedger();
      return {
        httpStatus: 400,
        body: { ok: false, error: 'Missing order_id or payment_id in webhook payload.' },
      };
    }

    if (event.status && event.status !== 'captured' && event.status !== 'paid') {
      recordWebhookAudit({
        eventId,
        eventType: event.eventType,
        orderId: event.orderId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        currency: event.currency,
        outcome: 'not_captured',
        source,
        note: `Ignored non-captured status: ${event.status}`,
        attempt,
      });
      persistWalletLedger();
      return {
        httpStatus: 200,
        body: { ok: true, ignored: true, status: event.status },
      };
    }

    const lockKey = event.paymentId || eventId;
    if (webhookInFlightLocks.has(lockKey)) {
      return {
        httpStatus: 409,
        body: { ok: false, code: 'LOCKED_IN_PROGRESS', error: 'Concurrent event processing in progress.' },
        shouldRetry: true,
      };
    }

    webhookInFlightLocks.add(lockKey);
    try {
      const storedOrder = razorpayOrders.get(event.orderId);
      if (!storedOrder) {
        // Order may not yet be flushed on race condition; enqueue retry for resilience
        recordWebhookAudit({
          eventId,
          eventType: event.eventType,
          orderId: event.orderId,
          paymentId: event.paymentId,
          amountPaise: event.amountPaise,
          currency: event.currency,
          outcome: 'order_not_found',
          source,
          note: `Order ${event.orderId} not found in local registry.`,
          attempt,
        });
        persistWalletLedger();
        return {
          httpStatus: 404,
          body: { ok: false, code: 'ORDER_NOT_FOUND', error: 'Order not found on server.' },
          shouldRetry: attempt < WEBHOOK_MAX_RETRY_ATTEMPTS,
        };
      }

      if (
        event.amountPaise !== null &&
        (event.amountPaise !== storedOrder.amountPaise ||
          event.currency.toUpperCase() !== storedOrder.currency.toUpperCase())
      ) {
        recordWebhookAudit({
          eventId,
          eventType: event.eventType,
          orderId: event.orderId,
          paymentId: event.paymentId,
          amountPaise: event.amountPaise,
          currency: event.currency,
          outcome: 'amount_mismatch',
          source,
          note: `Expected ${storedOrder.amountPaise} ${storedOrder.currency}, got ${event.amountPaise} ${event.currency}.`,
          attempt,
        });
        persistWalletLedger();
        return {
          httpStatus: 400,
          body: { ok: false, code: 'AMOUNT_MISMATCH', error: 'Webhook amount or currency mismatch.' },
        };
      }

      const creditResult = creditOrderAtomically({
        storedOrder,
        paymentId: event.paymentId,
        source,
        eventId,
        eventType: event.eventType,
        attempt,
      });

      if (!creditResult.credited) {
        processedWebhookEventIds.add(eventId);
        persistWalletLedger();
        return {
          httpStatus: 200,
          body: {
            ok: true,
            duplicate: true,
            reason: creditResult.reason,
            eventId,
            orderId: storedOrder.orderId,
            paymentId: event.paymentId,
          },
        };
      }

      return {
        httpStatus: 200,
        body: {
          ok: true,
          credited: true,
          eventId,
          orderId: storedOrder.orderId,
          paymentId: event.paymentId,
          amount: storedOrder.amountPaise,
          currency: storedOrder.currency,
        },
      };
    } finally {
      webhookInFlightLocks.delete(lockKey);
    }
  };

  const enqueueWebhookRetry = (event: ParsedRazorpayWebhookEvent, lastError: string, attempt: number) => {
    const eventId = event.eventId || `evt_retry_${Date.now()}`;
    const existing = webhookRetryQueue.find((j) => j.eventId === eventId);
    if (attempt >= WEBHOOK_MAX_RETRY_ATTEMPTS) {
      if (existing) {
        existing.status = 'dead_letter';
        existing.attempt = attempt;
        existing.lastError = lastError;
      } else {
        webhookRetryQueue.unshift({
          eventId,
          event,
          attempt,
          nextRetryAt: 0,
          lastError,
          status: 'dead_letter',
          createdAt: Date.now(),
        });
      }
      recordWebhookAudit({
        eventId,
        eventType: event.eventType,
        orderId: event.orderId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        currency: event.currency,
        outcome: 'dead_letter',
        source: 'retry_worker',
        note: `Moved to dead-letter after ${attempt} attempts: ${lastError}`,
        attempt,
      });
      persistWalletLedger();
      return;
    }

    const delayMs = computeWebhookRetryDelayMs(attempt);
    if (existing) {
      existing.attempt = attempt;
      existing.nextRetryAt = Date.now() + delayMs;
      existing.lastError = lastError;
      existing.status = 'queued';
    } else {
      webhookRetryQueue.unshift({
        eventId,
        event,
        attempt,
        nextRetryAt: Date.now() + delayMs,
        lastError,
        status: 'queued',
        createdAt: Date.now(),
      });
    }
    recordWebhookAudit({
      eventId,
      eventType: event.eventType,
      orderId: event.orderId,
      paymentId: event.paymentId,
      amountPaise: event.amountPaise,
      currency: event.currency,
      outcome: 'queued_retry',
      source: 'retry_worker',
      note: `Queued retry #${attempt + 1} in ${delayMs}ms: ${lastError}`,
      attempt,
    });
    if (webhookRetryQueue.length > 200) webhookRetryQueue.length = 200;
    persistWalletLedger();
  };

  const flushWebhookRetryQueue = (forceAll = false): { processed: number; retried: number; deadLettered: number } => {
    const now = Date.now();
    let processed = 0;
    let retried = 0;
    let deadLettered = 0;
    for (let i = webhookRetryQueue.length - 1; i >= 0; i--) {
      const job = webhookRetryQueue[i];
      if (job.status !== 'queued') continue;
      if (!forceAll && job.nextRetryAt > now) continue;
      const result = processWebhookEvent(job.event, 'retry_worker', job.attempt + 1);
      if (result.httpStatus === 200) {
        webhookRetryQueue.splice(i, 1);
        processed += 1;
      } else if (result.shouldRetry && job.attempt + 1 < WEBHOOK_MAX_RETRY_ATTEMPTS) {
        enqueueWebhookRetry(job.event, String(result.body.error || 'retry_error'), job.attempt + 1);
        retried += 1;
      } else {
        enqueueWebhookRetry(job.event, String(result.body.error || 'max_retries'), job.attempt + 1);
        deadLettered += 1;
      }
    }
    return { processed, retried, deadLettered };
  };

  const webhookRetryTimer = setInterval(() => {
    try {
      flushWebhookRetryQueue(false);
    } catch (err) {
      console.warn('Webhook retry worker error:', err instanceof Error ? err.message : err);
    }
  }, 5000);
  if (typeof webhookRetryTimer.unref === 'function') {
    webhookRetryTimer.unref();
  }

  // Automated Server-to-Server Razorpay Webhook Endpoint (zero manual UTRs)
  app.post('/api/razorpay/webhook', (req, res) => {
    const { webhookSecret } = getRazorpayCredentials();
    if (!webhookSecret) {
      res.status(503).json({
        ok: false,
        error: 'RAZORPAY_WEBHOOK_SECRET is not configured on the server.',
      });
      return;
    }

    const expressReq = req as express.Request & { rawBody?: Buffer };
    const rawBody = expressReq.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const signatureHeader = req.header('x-razorpay-signature');

    const sigCheck = verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader,
      webhookSecret,
    });

    const parsedEvent = extractRazorpayWebhookEvent(req.body, req.header('x-razorpay-event-id'));
    if (!sigCheck.valid) {
      recordWebhookAudit({
        eventId: parsedEvent.eventId || `evt_invalid_${Date.now()}`,
        eventType: parsedEvent.eventType,
        orderId: parsedEvent.orderId,
        paymentId: parsedEvent.paymentId,
        amountPaise: parsedEvent.amountPaise,
        currency: parsedEvent.currency,
        outcome: 'invalid_signature',
        source: 'webhook',
        note: `Rejected webhook (${sigCheck.reason || 'invalid_signature'}).`,
        attempt: 1,
      });
      persistWalletLedger();
      res.status(401).json({
        ok: false,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        error: 'Webhook HMAC-SHA256 signature verification failed.',
      });
      return;
    }

    try {
      const outcome = processWebhookEvent(parsedEvent, 'webhook', 1);
      if (outcome.shouldRetry) {
        enqueueWebhookRetry(parsedEvent, String(outcome.body.error || 'transient_error'), 1);
      }
      res.status(outcome.httpStatus).json({
        ...outcome.body,
        ...(outcome.shouldRetry ? { queuedForRetry: true } : {}),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unexpected webhook error';
      enqueueWebhookRetry(parsedEvent, errMsg, 1);
      res.status(500).json({
        ok: false,
        queuedForRetry: true,
        error: 'Webhook processing deferred to retry queue.',
      });
    }
  });

  app.get('/api/admin/webhooks', requireAdmin, (_req, res) => {
    const queuedCount = webhookRetryQueue.filter((j) => j.status === 'queued').length;
    const deadLetterCount = webhookRetryQueue.filter((j) => j.status === 'dead_letter').length;
    res.json({
      ok: true,
      webhookConfigured: Boolean(getRazorpayCredentials().webhookSecret),
      processedEventCount: processedWebhookEventIds.size,
      creditedPaymentCount: creditedPaymentIds.size,
      queuedCount,
      deadLetterCount,
      retryQueue: webhookRetryQueue.slice(0, 50),
      auditLogs: webhookAuditLogs.slice(0, 100),
    });
  });

  app.post('/api/admin/webhooks/retry', requireAdmin, (_req, res) => {
    const stats = flushWebhookRetryQueue(true);
    res.json({ ok: true, ...stats });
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
    const idempotencyKey = normalizeIdempotencyKey(
      req.header('Idempotency-Key') || req.body?.idempotencyKey
    );
    const scopedIdempotencyKey = idempotencyKey ? `${acc.key}::${idempotencyKey}` : null;

    if (scopedIdempotencyKey) {
      const existingOrderId = idempotencyKeyToOrderId.get(scopedIdempotencyKey);
      const existingOrder = existingOrderId ? razorpayOrders.get(existingOrderId) : null;
      if (existingOrder && Date.now() - existingOrder.createdAt < 15 * 60 * 1000) {
        if (
          existingOrder.amountPaise !== validation.amountPaise ||
          existingOrder.currency.toUpperCase() !== validation.currency.toUpperCase()
        ) {
          res.status(409).json({
            code: 'IDEMPOTENCY_MISMATCH',
            error: 'This idempotency key was already used with a different amount or currency.',
          });
          return;
        }
        res.status(200).json({
          order_id: existingOrder.orderId,
          amount: existingOrder.amountPaise,
          currency: existingOrder.currency,
          key_id: keyId,
          mode: keyId.startsWith('rzp_live_') ? 'live' : 'test',
          idempotentReplay: true,
        });
        return;
      }
    }

    try {
      const order = await client.orders.create({
        amount: validation.amountPaise,
        currency: validation.currency,
        receipt,
        notes: {
          accountKey: acc.key,
          ...(idempotencyKey ? { idempotencyKey } : {}),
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
      if (scopedIdempotencyKey) {
        idempotencyKeyToOrderId.set(scopedIdempotencyKey, orderId);
        if (idempotencyKeyToOrderId.size > 2000) {
          const oldestKey = idempotencyKeyToOrderId.keys().next().value;
          if (oldestKey) idempotencyKeyToOrderId.delete(oldestKey);
        }
      }
      persistWalletLedger();

      res.status(201).json({
        order_id: orderId,
        amount: orderAmount,
        currency: orderCurrency,
        key_id: keyId,
        mode: keyId.startsWith('rzp_live_') ? 'live' : 'test',
        idempotentReplay: false,
      });
    } catch (err) {
      const classified = classifyRazorpayErrorStatus(err);
      res.status(classified.status).json({ error: classified.message });
    }
  });

  const RAZORPAY_ORDER_TTL_MS = 15 * 60 * 1000;

  app.post('/api/verify-payment', async (req, res) => {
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
        credited: false,
        error: 'Missing required fields: razorpay_order_id, razorpay_payment_id, razorpay_signature.',
      });
      return;
    }

    const { keyId, keySecret } = getRazorpayCredentials();
    if (!keyId || !keySecret) {
      res.status(503).json({
        verified: false,
        credited: false,
        error: 'Razorpay credentials are not configured on the server.',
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
        credited: false,
        code: 'INVALID_SIGNATURE',
        error:
          verification.reason === 'missing_fields'
            ? 'Missing payment verification fields.'
            : 'Invalid payment signature. Fake or tampered payment rejected.',
      });
      return;
    }

    const storedOrder = razorpayOrders.get(orderId);
    if (!storedOrder) {
      res.status(404).json({
        verified: false,
        credited: false,
        code: 'ORDER_NOT_FOUND',
        error: 'Order was not created by this server. Unverified payment rejected.',
      });
      return;
    }

    if (storedOrder.accountKey !== acc.key) {
      res.status(403).json({
        verified: false,
        credited: false,
        code: 'ACCOUNT_MISMATCH',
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

    if (Date.now() - storedOrder.createdAt > RAZORPAY_ORDER_TTL_MS) {
      res.status(410).json({
        verified: false,
        credited: false,
        code: 'ORDER_EXPIRED',
        error: 'This payment order expired. Please start a new deposit.',
      });
      return;
    }

    // Persistent cross-account replay check prevents reusing any previously credited payment ID
    if (walletTransactions.some((tx) => tx.referenceId === paymentId)) {
      res.status(409).json({
        verified: false,
        credited: false,
        code: 'PAYMENT_ALREADY_USED',
        error: 'This payment ID has already been credited to a wallet.',
      });
      return;
    }

    // Server-to-server Razorpay API verification: confirm payment actually exists,
    // belongs to this exact order/amount/currency, and is genuinely captured.
    const client = createRazorpayClient();
    if (!client) {
      res.status(503).json({
        verified: false,
        credited: false,
        error: 'Razorpay client could not be initialized for live verification.',
      });
      return;
    }

    let gatewayPayment: {
      id?: string;
      order_id?: string;
      amount?: number;
      currency?: string;
      status?: string;
      method?: string;
    };
    try {
      gatewayPayment = (await client.payments.fetch(paymentId)) as typeof gatewayPayment;
    } catch {
      res.status(502).json({
        verified: false,
        credited: false,
        code: 'GATEWAY_LOOKUP_FAILED',
        error: 'Could not confirm this payment with Razorpay servers. No balance was credited.',
      });
      return;
    }

    const fetchedOrderId = String(gatewayPayment?.order_id || '');
    const fetchedAmount = Number(gatewayPayment?.amount);
    const fetchedCurrency = String(gatewayPayment?.currency || '').toUpperCase();
    let fetchedStatus = String(gatewayPayment?.status || '').toLowerCase();

    if (
      fetchedOrderId !== orderId ||
      fetchedAmount !== storedOrder.amountPaise ||
      fetchedCurrency !== storedOrder.currency.toUpperCase()
    ) {
      res.status(400).json({
        verified: false,
        credited: false,
        code: 'PAYMENT_MISMATCH',
        error: 'Payment order, amount, or currency does not match server records. Rejected.',
      });
      return;
    }

    if (fetchedStatus === 'authorized') {
      try {
        const captured = (await client.payments.capture(
          paymentId,
          storedOrder.amountPaise,
          storedOrder.currency
        )) as typeof gatewayPayment;
        fetchedStatus = String(captured?.status || '').toLowerCase();
      } catch {
        res.status(402).json({
          verified: false,
          credited: false,
          code: 'CAPTURE_FAILED',
          error: 'Payment was authorized but could not be captured. No balance was credited.',
        });
        return;
      }
    }

    if (fetchedStatus !== 'captured') {
      res.status(402).json({
        verified: false,
        credited: false,
        code: 'PAYMENT_NOT_CAPTURED',
        error: `Payment status is "${fetchedStatus || 'unknown'}". Only captured real payments are accepted.`,
      });
      return;
    }

    const creditResult = creditOrderAtomically({
      storedOrder,
      paymentId,
      source: 'checkout_verify',
      eventId: `verify_${orderId}_${paymentId}`,
      eventType: 'payment.captured',
      attempt: 1,
    });

    if (!creditResult.credited || !creditResult.wallet) {
      res.status(409).json({
        verified: true,
        credited: false,
        code: creditResult.reason === 'payment_already_used' ? 'PAYMENT_ALREADY_USED' : 'ALREADY_VERIFIED',
        error: 'This payment has already been verified and credited.',
        wallet: acc.wallet,
      });
      return;
    }

    const gatewayMode = keyId.startsWith('rzp_live_') ? 'live' : 'test';
    res.json({
      ok: true,
      verified: true,
      credited: true,
      mode: gatewayMode,
      order_id: orderId,
      payment_id: paymentId,
      amount: storedOrder.amountPaise,
      currency: storedOrder.currency,
      status: fetchedStatus,
      wallet: creditResult.wallet,
    });
  });

  // Authoritative server-side payment status endpoint (never trusts URL/client flags).
  // Re-queries Razorpay API directly when order is still pending and credits atomically if captured.
  app.get('/api/payments/:orderId/status', async (req, res) => {
    const acc = getSessionFromReq(req);
    const rawOrderId = typeof req.params.orderId === 'string' ? req.params.orderId.trim() : '';
    const orderId = rawOrderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
    if (!orderId) {
      res.status(400).json({ status: 'failed', verified: false, error: 'Invalid order ID.' });
      return;
    }

    const storedOrder = razorpayOrders.get(orderId);
    if (!storedOrder) {
      res.status(404).json({
        status: 'failed',
        verified: false,
        code: 'ORDER_NOT_FOUND',
        error: 'Payment order not found on server.',
      });
      return;
    }

    if (storedOrder.accountKey !== acc.key) {
      res.status(403).json({
        status: 'pending',
        verified: false,
        code: 'ACCOUNT_MISMATCH',
        error: 'This payment order belongs to a different account session.',
      });
      return;
    }

    if (storedOrder.status === 'paid') {
      res.json({
        status: 'succeeded',
        verified: true,
        credited: false,
        orderId: storedOrder.orderId,
        paymentId: storedOrder.paymentId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        wallet: acc.wallet,
      });
      return;
    }

    if (Date.now() - storedOrder.createdAt > RAZORPAY_ORDER_TTL_MS) {
      res.json({
        status: 'cancelled',
        verified: false,
        code: 'ORDER_EXPIRED',
        orderId: storedOrder.orderId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        message: 'Payment session expired. Start a new deposit when ready.',
      });
      return;
    }

    const client = createRazorpayClient();
    if (!client) {
      res.json({
        status: 'pending',
        verified: false,
        retryable: true,
        orderId: storedOrder.orderId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        message: 'Waiting for payment gateway confirmation.',
      });
      return;
    }

    try {
      const listing = (await client.orders.fetchPayments(orderId)) as {
        items?: Array<{
          id?: string;
          order_id?: string;
          amount?: number;
          currency?: string;
          status?: string;
        }>;
      };
      const items = Array.isArray(listing?.items) ? listing.items : [];
      const matching = items.filter(
        (p) =>
          p &&
          String(p.order_id || '') === orderId &&
          Number(p.amount) === storedOrder.amountPaise &&
          String(p.currency || '').toUpperCase() === storedOrder.currency.toUpperCase()
      );

      let capturedPayment = matching.find(
        (p) => String(p.status || '').toLowerCase() === 'captured' && p.id
      );

      if (!capturedPayment) {
        const authorized = matching.find(
          (p) => String(p.status || '').toLowerCase() === 'authorized' && p.id
        );
        if (authorized?.id) {
          try {
            const cap = (await client.payments.capture(
              String(authorized.id),
              storedOrder.amountPaise,
              storedOrder.currency
            )) as { id?: string; status?: string };
            if (String(cap?.status || '').toLowerCase() === 'captured') {
              capturedPayment = { ...authorized, status: 'captured' };
            }
          } catch {
            // Keep pending; webhook or next poll will confirm final settlement
          }
        }
      }

      if (capturedPayment?.id) {
        const creditResult = creditOrderAtomically({
          storedOrder,
          paymentId: String(capturedPayment.id),
          source: 'checkout_verify',
          eventId: `status_poll_${orderId}_${capturedPayment.id}`,
          eventType: 'payment.captured',
          attempt: 1,
        });
        res.json({
          status: 'succeeded',
          verified: true,
          credited: creditResult.credited,
          orderId: storedOrder.orderId,
          paymentId: String(capturedPayment.id),
          amountPaise: storedOrder.amountPaise,
          currency: storedOrder.currency,
          wallet: creditResult.wallet ?? acc.wallet,
        });
        return;
      }

      const hasInFlight = matching.some((p) => {
        const st = String(p.status || '').toLowerCase();
        return st === 'created' || st === 'authorized' || st === 'pending';
      });
      if (matching.length > 0 && !hasInFlight && matching.every((p) => String(p.status || '').toLowerCase() === 'failed')) {
        res.json({
          status: 'failed',
          verified: false,
          orderId: storedOrder.orderId,
          amountPaise: storedOrder.amountPaise,
          currency: storedOrder.currency,
          message: 'Payment attempt failed. No amount was credited.',
        });
        return;
      }

      res.json({
        status: 'pending',
        verified: false,
        retryable: true,
        orderId: storedOrder.orderId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        message: 'Waiting for gateway confirmation…',
      });
    } catch {
      res.json({
        status: 'pending',
        verified: false,
        retryable: true,
        orderId: storedOrder.orderId,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        message: 'Temporarily unable to reach gateway. Will re-check automatically.',
      });
    }
  });

  app.post('/api/cashier/deposit/qr-request', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.post('/api/cashier/deposit/bank-request', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;

    const rawAmount = Number(req.body?.amount);
    const amountCheck = validateDepositAmount(rawAmount);
    if (!amountCheck.valid) {
      res.status(400).json({ error: amountCheck.error });
      return;
    }

    const rawRef = typeof req.body?.utr === 'string' ? req.body.utr.trim().replace(/[^a-zA-Z0-9]/g, '').toUpperCase() : '';
    if (rawRef.length < 8 || rawRef.length > 22) {
      res.status(400).json({ error: 'Enter a valid IMPS/NEFT reference number (8 to 22 letters/digits).' });
      return;
    }

    const bankName = typeof req.body?.bankName === 'string' ? req.body.bankName.trim().slice(0, 60) : 'Bank Transfer';
    const holderName = typeof req.body?.holderName === 'string' ? req.body.holderName.trim().slice(0, 60) : acc.displayName;
    const ifscCode = typeof req.body?.ifscCode === 'string' ? req.body.ifscCode.trim().toUpperCase().slice(0, 11) : '';
    if (ifscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)) {
      res.status(400).json({ error: 'Enter a valid 11-character IFSC code (e.g. HDFC0001234).' });
      return;
    }

    for (const otherAcc of accounts.values()) {
      const existingDep = otherAcc.depositRequests.find((r) => r.utr.toUpperCase() === rawRef);
      if (existingDep) {
        res.status(409).json({
          error: `Reference ${rawRef} has already been submitted and is ${existingDep.status.toUpperCase()}.`,
        });
        return;
      }
    }

    const now = Date.now();
    const record: QrDepositRequestRecord = {
      id: `bd_${crypto.randomBytes(6).toString('hex')}`,
      referenceCode: `BD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      utr: rawRef,
      upiId: `${bankName} · IMPS/NEFT`.slice(0, 80),
      amount: amountCheck.amount,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      verifiedViaSms: false,
      mismatchCode: null,
      rejectionReason: null,
      smsAmount: null,
      methodKind: 'bank',
      bankName,
      ifscCode: ifscCode || undefined,
      holderName,
    };
    acc.depositRequests.unshift(record);
    if (acc.depositRequests.length > 50) {
      acc.depositRequests.length = 50;
    }
    persistWalletLedger();

    pushAccountMessage(acc, {
      category: 'deposit',
      title: `Bank Deposit Submitted · ₹${amountCheck.amount.toFixed(2)}`,
      body: `IMPS/NEFT deposit ${record.referenceCode} via ${bankName} (Ref ${record.utr}) is pending verification. You will be notified immediately once approved.`,
      referenceId: record.referenceCode,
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

  app.post('/api/cashier/payment-methods', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.post('/api/cashier/withdraw', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.post('/api/cashier/withdraw/direct', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.post('/api/cashier/withdrawals/:id/cancel', async (req, res) => {
    const acc = await resolveRequestAccount(req, res);
    if (!acc) return;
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

  app.get('/api/rounds/:roundId/verify', (req, res) => {
    const requestedId = String(req.params.roundId || '').trim();
    if (!requestedId || requestedId.length > 64) {
      res.status(400).json({ error: 'Invalid round ID.' });
      return;
    }

    if (currentRound.roundId === requestedId && currentRound.phase !== 'crashed') {
      res.status(409).json({
        error: 'Round is still in progress. Server seed and crash multiplier remain sealed until crash.',
        roundId: currentRound.roundId,
        phase: currentRound.phase,
        serverSeedHash: currentRound.serverSeedHash,
        clientSeed: currentRound.clientSeed,
        nonce: currentRound.nonce,
        revealed: false,
      });
      return;
    }

    const found =
      currentRound.roundId === requestedId && currentRound.phase === 'crashed'
        ? {
            roundId: currentRound.roundId,
            crashMultiplier: currentRound.crashMultiplier,
            serverSeedHash: currentRound.serverSeedHash,
            serverSeed: currentRound.serverSeed,
            clientSeed: currentRound.clientSeed,
            nonce: currentRound.nonce,
          }
        : roundHistory.find((r) => r.roundId === requestedId);

    if (!found) {
      res.status(404).json({ error: 'Completed round not found in server history.' });
      return;
    }

    const computedHash = sha256(found.serverSeed);
    const hmacHex = hmacSha256(found.serverSeed, `${found.clientSeed}:${found.nonce}`);
    const computedCrash = computeCrashMultiplierFromHex(hmacHex);
    const hashBufA = Buffer.from(computedHash, 'utf8');
    const hashBufB = Buffer.from(found.serverSeedHash, 'utf8');
    const commitmentMatched =
      hashBufA.length === hashBufB.length && crypto.timingSafeEqual(hashBufA, hashBufB);

    res.json({
      roundId: found.roundId,
      revealed: true,
      serverSeed: found.serverSeed,
      serverSeedHash: computedHash,
      committedServerSeedHash: found.serverSeedHash,
      clientSeed: found.clientSeed,
      nonce: found.nonce,
      hmacHex,
      crashMultiplier: computedCrash,
      recordedCrashMultiplier: found.crashMultiplier,
      commitmentMatched,
      multiplierMatched: computedCrash === found.crashMultiplier,
      algorithm: 'HMAC-SHA256(serverSeed, clientSeed:nonce)',
    });
  });

  app.post('/api/verify-fair', (req, res) => {
    const serverSeed = typeof req.body?.serverSeed === 'string' ? req.body.serverSeed.trim() : '';
    const clientSeed = typeof req.body?.clientSeed === 'string' ? req.body.clientSeed.trim() : '';
    const expectedHashRaw =
      typeof req.body?.expectedServerSeedHash === 'string'
        ? req.body.expectedServerSeedHash.trim().toLowerCase()
        : '';
    const nonce = Number(req.body?.nonce);
    if (
      !serverSeed ||
      serverSeed.length > 256 ||
      !clientSeed ||
      clientSeed.length > 256 ||
      !Number.isSafeInteger(nonce) ||
      nonce < 0
    ) {
      res.status(400).json({ error: 'Provide valid serverSeed, clientSeed, and non-negative integer nonce.' });
      return;
    }
    const serverSeedHash = sha256(serverSeed);
    const hmacHex = hmacSha256(serverSeed, `${clientSeed}:${nonce}`);
    const crashMultiplier = computeCrashMultiplierFromHex(hmacHex);

    let commitmentMatched: boolean | null = null;
    if (expectedHashRaw) {
      const a = Buffer.from(serverSeedHash.toLowerCase(), 'utf8');
      const b = Buffer.from(expectedHashRaw, 'utf8');
      commitmentMatched = a.length === b.length && crypto.timingSafeEqual(a, b);
    }

    res.json({
      serverSeedHash,
      hmacHex,
      crashMultiplier,
      commitmentMatched,
      algorithm: 'HMAC-SHA256(serverSeed, clientSeed:nonce)',
      verifiedOnServer: true,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const wsHeartbeatTimer = setInterval(() => {
    for (const conn of connections) {
      if (conn.ws.readyState !== WebSocket.OPEN) continue;
      if (aliveSockets.get(conn.ws) === false) {
        try {
          conn.ws.terminate();
        } catch {
          // Ignore terminate errors
        }
        continue;
      }
      aliveSockets.set(conn.ws, false);
      try {
        conn.ws.ping();
      } catch {
        // Ignore ping errors on closing sockets
      }
    }
  }, 25000);
  wss.on('close', () => {
    clearInterval(wsHeartbeatTimer);
  });

  wss.on('connection', (ws, req) => {
    aliveSockets.set(ws, true);
    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });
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

    const streamToken = issueCrashStreamToken(sessionId);
    const initMsg: ServerWsMessage = {
      type: 'init',
      sessionId,
      streamToken,
      round: toPublicRound(currentRound),
      history: roundHistory.slice(0, 24),
      liveBets: Array.from(roundBets.values()),
      previousBets: previousRoundBets,
      stats: { ...lobbyStats },
      wallet: acc.wallet,
      serverTime: Date.now(),
    };
    ws.send(JSON.stringify(initMsg));

    ws.on('message', (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString());
        if (!msg || typeof msg.type !== 'string') return;
        aliveSockets.set(ws, true);

        if (msg.type === 'session:ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'session:pong', serverTime: Date.now() }));
          }
          return;
        }

        if (msg.type === 'session:identify') {
          void (async () => {
            const rawToken = typeof msg.idToken === 'string' ? msg.idToken.trim() : '';
            const rawGuestId =
              typeof msg.guestSessionId === 'string'
                ? msg.guestSessionId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128)
                : '';
            const requestedKey =
              typeof msg.accountKey === 'string'
                ? msg.accountKey.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128)
                : '';
            const displayName =
              typeof msg.displayName === 'string'
                ? msg.displayName.trim().slice(0, 40) || 'Pilot'
                : 'Pilot';

            let authCtx: { token: string; decoded: VerifiedFirebaseToken } | null = null;
            if (rawToken) {
              authCtx = await tryVerifyBearerToken(`Bearer ${rawToken}`);
            }

            const nextKey = authCtx ? authCtx.decoded.uid : requestedKey;
            if (!nextKey) return;

            const previousKey = client.accountKey;
            client.accountKey = nextKey;
            const targetAcc = getOrCreateAccount(nextKey, displayName);
            targetAcc.displayName = displayName;

            // Additively merge prior guest/starting session wallet funds instead of overwriting.
            if (previousKey && previousKey !== nextKey) {
              mergeGuestWalletIntoAccount(targetAcc, previousKey);
            }
            if (rawGuestId && rawGuestId !== nextKey) {
              mergeGuestWalletIntoAccount(targetAcc, rawGuestId);
            }

            if (!targetAcc.pinHash && typeof msg.pinHash === 'string' && /^[a-f0-9]{64}$/.test(msg.pinHash)) {
              targetAcc.pinHash = msg.pinHash;
              targetAcc.wallet.hasPin = true;
              persistWalletLedger();
            }

            // Sync balance from Firestore users/{uid} using the verified user ID.
            if (authCtx) {
              await syncAccountFromFirestoreByUid(targetAcc, authCtx.token, authCtx.decoded);
            }

            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'wallet:update',
                  wallet: targetAcc.wallet,
                  sessionId: targetAcc.key,
                  source: 'identify',
                })
              );
            }
          })();
          return;
        }

        if (msg.type === 'session:logout') {
          // Persist the signed-out account balance intact, then detach this socket back to its guest view
          persistWalletLedger();
          const rawGuestId =
            typeof msg.guestSessionId === 'string'
              ? msg.guestSessionId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128)
              : '';
          const nextGuestKey = rawGuestId || client.sessionId || `guest_${crypto.randomBytes(6).toString('hex')}`;
          client.accountKey = nextGuestKey;
          const guestAcc = getOrCreateAccount(nextGuestKey);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'wallet:update',
                wallet: guestAcc.wallet,
                sessionId: nextGuestKey,
                source: 'logout',
              })
            );
          }
          return;
        }

        const activeAcc = getOrCreateAccount(client.accountKey);

        if (msg.type === 'bet:place') {
          void (async () => {
            const sendWsError = (payload: {
              code: string;
              message: string;
              accountKey?: string;
              serverBalance?: number;
              betAmount?: number;
              authoritative?: boolean;
              wallet?: WalletSummary;
            }) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'error', ...payload }));
              }
            };

            const rawToken = typeof msg.idToken === 'string' ? msg.idToken.trim() : '';
            const rawGuestId =
              typeof msg.guestSessionId === 'string'
                ? msg.guestSessionId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128)
                : '';
            const requestedRoundId = typeof msg.roundId === 'string' ? msg.roundId.trim() : '';
            const panelIndex = msg.panelIndex === 1 ? 1 : 0;
            const amount = Math.round(Number(msg.amount) * 100) / 100;
            const rawAuto = msg.autoCashout === null || msg.autoCashout === undefined ? null : Number(msg.autoCashout);
            const autoCashout =
              rawAuto !== null && Number.isFinite(rawAuto) && rawAuto >= 1.01 && rawAuto <= 10000
                ? Math.round(rawAuto * 100) / 100
                : null;

            // Verify optional Firebase ID token if socket is not yet bound to that UID or funds look short.
            let authCtx: { token: string; decoded: VerifiedFirebaseToken } | null = null;
            let currentAcc = getOrCreateAccount(client.accountKey);
            const requestedAccountKey =
              typeof msg.accountKey === 'string'
                ? msg.accountKey.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128)
                : '';
            const needsAuthBinding =
              Boolean(rawToken) &&
              ((requestedAccountKey && client.accountKey !== requestedAccountKey) ||
                !Number.isFinite(amount) ||
                currentAcc.wallet.balance < amount);

            let syncedFromDb = false;
            const syncMeta = { reachedDb: false, status: undefined as number | undefined };

            if (needsAuthBinding) {
              authCtx = await tryVerifyBearerToken(`Bearer ${rawToken}`);
              if (authCtx) {
                const previousKey = client.accountKey;
                client.accountKey = authCtx.decoded.uid;
                const displayNameHint =
                  typeof msg.playerName === 'string' && msg.playerName.trim()
                    ? msg.playerName.trim().slice(0, 40)
                    : 'Pilot';
                currentAcc = getOrCreateAccount(client.accountKey, displayNameHint);
                let accountChanged = previousKey !== client.accountKey;
                if (previousKey && previousKey !== client.accountKey) {
                  if (mergeGuestWalletIntoAccount(currentAcc, previousKey)) {
                    accountChanged = true;
                  }
                }
                if (rawGuestId && rawGuestId !== client.accountKey) {
                  if (mergeGuestWalletIntoAccount(currentAcc, rawGuestId)) {
                    accountChanged = true;
                  }
                }
                if (currentAcc.wallet.balance < amount) {
                  syncedFromDb = await syncAccountFromFirestoreByUid(
                    currentAcc,
                    authCtx.token,
                    authCtx.decoded,
                    syncMeta
                  );
                }
                if ((accountChanged || syncedFromDb) && ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: 'wallet:update',
                      wallet: currentAcc.wallet,
                      sessionId: currentAcc.key,
                      source: 'identify',
                    })
                  );
                }
              }
            }

            // Re-read authoritative state synchronously after any async verification/sync.
            const betAcc = getOrCreateAccount(client.accountKey);
            const playerName =
              typeof msg.playerName === 'string' && msg.playerName.trim()
                ? msg.playerName.trim().slice(0, 28)
                : betAcc.displayName;

            if (requestedRoundId && requestedRoundId !== currentRound.roundId) {
              sendWsError({
                code: 'STALE_ROUND',
                message: 'Round expired. Synced to the latest active flight.',
              });
              return;
            }
            if (currentRound.phase !== 'betting') {
              sendWsError({
                code: 'BET_WINDOW_CLOSED',
                message: 'Flight already departed. Wait for the next boarding window.',
              });
              return;
            }

            if (gameConfig.maintenanceMode) {
              sendWsError({
                code: 'MAINTENANCE_MODE',
                message: 'Betting is temporarily paused for maintenance.',
              });
              return;
            }

            if (!Number.isFinite(amount) || amount < gameConfig.minBet || amount > gameConfig.maxBet) {
              sendWsError({
                code: 'INVALID_STAKE',
                message: `Bet stake must be between ₹${gameConfig.minBet.toFixed(2)} and ₹${gameConfig.maxBet.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`,
              });
              return;
            }

            const existingForPanel = Array.from(roundBets.values()).find(
              (b) => b.sessionId === client.accountKey && b.panelIndex === panelIndex && b.roundId === currentRound.roundId
            );
            if (existingForPanel) {
              sendWsError({
                code: 'DUPLICATE_PANEL_BET',
                message: 'A bet is already active on this slot for the current flight.',
              });
              return;
            }

            if (betAcc.wallet.balance < amount) {
              const authoritative = Boolean(authCtx && syncMeta.reachedDb);
              sendWsError({
                code: 'INSUFFICIENT_FUNDS',
                message: authoritative
                  ? `Insufficient server balance (₹${betAcc.wallet.balance.toFixed(2)} available, ₹${amount.toFixed(2)} requested). Deposit funds in the Cashier.`
                  : 'Insufficient available balance. Deposit funds in the Cashier or wait for account sync.',
                accountKey: betAcc.key,
                serverBalance: betAcc.wallet.balance,
                betAmount: amount,
                authoritative,
                wallet: betAcc.wallet,
              });
              return;
            }

            const balanceBefore = betAcc.wallet.balance;
            betAcc.wallet.balance = Math.round((betAcc.wallet.balance - amount) * 100) / 100;
            recordWalletTransaction({
              acc: betAcc,
              kind: 'bet_placed',
              amount: -amount,
              balanceBefore,
              balanceAfter: betAcc.wallet.balance,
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
            sendToAccount(client.accountKey, { type: 'wallet:update', wallet: betAcc.wallet });
            broadcast({ type: 'bet:placed', bet, stats: { ...lobbyStats } });
          })();
          return;
        }

        if (msg.type === 'bet:cancel') {
          if (typeof msg.roundId === 'string' && msg.roundId.trim() && msg.roundId.trim() !== currentRound.roundId) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'STALE_ROUND',
                message: 'Round expired. Cannot cancel a bet from a previous round.',
              })
            );
            return;
          }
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
          if (typeof msg.roundId === 'string' && msg.roundId.trim() && msg.roundId.trim() !== currentRound.roundId) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'STALE_ROUND',
                message: 'Too late — that flight round already ended.',
              })
            );
            return;
          }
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
          if (liveMult >= currentRound.crashMultiplier) {
            ws.send(
              JSON.stringify({
                type: 'error',
                code: 'FLEW_AWAY',
                message: 'Too late — the aircraft already flew away.',
              })
            );
            return;
          }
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

  app.get('/sw.js', (_req, res) => {
    const swPath =
      process.env.NODE_ENV === 'production'
        ? path.resolve(__dirname, 'dist', 'sw.js')
        : path.resolve(__dirname, 'public', 'sw.js');
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (fs.existsSync(swPath)) {
      res.sendFile(swPath);
    } else {
      res.status(404).end();
    }
  });

  app.get('/manifest.json', (_req, res) => {
    const manifestPath =
      process.env.NODE_ENV === 'production'
        ? path.resolve(__dirname, 'dist', 'manifest.json')
        : path.resolve(__dirname, 'public', 'manifest.json');
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (fs.existsSync(manifestPath)) {
      res.sendFile(manifestPath);
    } else {
      res.status(404).end();
    }
  });

  const pwaAssetFiles = [
    'favicon-32x32.png',
    'pwa-96x96.png',
    'pwa-144x144.png',
    'pwa-192x192.png',
    'pwa-256x256.png',
    'pwa-384x384.png',
    'pwa-512x512.png',
    'pwa-maskable-192x192.png',
    'pwa-maskable-512x512.png',
    'apple-touch-icon.png',
    'icon.svg',
  ];
  for (const filename of pwaAssetFiles) {
    app.get(`/${filename}`, (_req, res) => {
      const assetPath =
        process.env.NODE_ENV === 'production'
          ? path.resolve(__dirname, 'dist', filename)
          : path.resolve(__dirname, 'public', filename);
      if (!fs.existsSync(assetPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader(
        'Content-Type',
        filename.endsWith('.svg') ? 'image/svg+xml; charset=utf-8' : 'image/png'
      );
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(assetPath);
    });
  }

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
