import crypto from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { defineSecret, defineString } from 'firebase-functions/params';

initializeApp();

const FIRESTORE_DATABASE_ID = 'ai-studio-36bfe87a-0547-42c6-a14e-98e423933c12';
const db = getFirestore(FIRESTORE_DATABASE_ID);

const SMS_WEBHOOK_SECRET = defineSecret('SMS_WEBHOOK_SECRET');
const RECEIVING_ACCOUNT_NUMBER = defineString('RECEIVING_ACCOUNT_NUMBER', { default: '028301000031860' });
const SMS_FORWARDER_PHONE = defineString('SMS_FORWARDER_PHONE', { default: '8328994428' });
const ADMIN_EMAILS = defineString('ADMIN_EMAILS', {
  default: 'nicbronce18@gmail.com,brojakumar67@gmail.com',
});
const ADMIN_UIDS = defineString('ADMIN_UIDS', {
  default: 'KFkqZ6Kfmteus8kCBAqIVPFikjB3',
});
const OFFICIAL_UPI_ID = defineString('OFFICIAL_UPI_ID', { default: 'ranjan.kalapa@ptyes' });
const OFFICIAL_PAYEE_NAME = defineString('OFFICIAL_PAYEE_NAME', { default: 'AeroVault Aviator' });

const MIN_DEPOSIT_INR = 100;
const MAX_DEPOSIT_INR = 25000;
const WITHDRAWAL_FEE_PERCENT = 5;
const REGION = 'asia-south1';

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key: string, message: string): string {
  return crypto.createHmac('sha256', key).update(message).digest('hex');
}

/**
 * Single authoritative provably-fair crash multiplier formula shared identically
 * by every user (zero deceptive or differential odds between users).
 */
function computeCrashMultiplierFromHex(hmacHex: string, houseEdge = 0.03): number {
  const slice = hmacHex.slice(0, 13);
  const intVal = Number.parseInt(slice, 16);
  const maxVal = 0x10000000000000; // 2^52
  const r = intVal / maxVal;
  if (r < houseEdge) return 1.0;
  const raw = (1 - houseEdge) / (1 - r);
  return Math.max(1.0, Math.min(1000.0, Math.floor(raw * 100) / 100));
}

function generateOrderRef(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `AV-${suffix}`;
}

function buildUpiLinks(amount: number, orderRef: string) {
  const upiId = OFFICIAL_UPI_ID.value().trim().toLowerCase();
  const payeeName = OFFICIAL_PAYEE_NAME.value().trim();
  const query = new URLSearchParams({
    pa: upiId,
    pn: payeeName,
    am: amount.toFixed(2),
    cu: 'INR',
    tr: orderRef,
    tn: `AeroVault Deposit ${orderRef}`,
  }).toString();

  return {
    upiId,
    payeeName,
    upiUri: `upi://pay?${query}`,
    phonePeUri: `phonepe://pay?${query}`,
    paytmUri: `paytmmp://pay?${query}`,
    gpayUri: `tez://upi/pay?${query}`,
  };
}

function requireVerifiedAuth(request: { auth?: { uid: string; token: Record<string, unknown> } }) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Please sign in with Google to continue.');
  }
  if (request.auth.token.email_verified !== true) {
    throw new HttpsError('permission-denied', 'A verified Google email is required.');
  }
  return {
    uid: request.auth.uid,
    email: typeof request.auth.token.email === 'string' ? request.auth.token.email.toLowerCase() : '',
  };
}

async function requireAdminAuth(request: { auth?: { uid: string; token: Record<string, unknown> } }) {
  const user = requireVerifiedAuth(request);
  const allowedUids = new Set(
    ADMIN_UIDS.value()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (allowedUids.has(user.uid)) {
    return user;
  }
  const allowedEmails = new Set(
    ADMIN_EMAILS.value()
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  if (user.email && allowedEmails.has(user.email)) {
    return user;
  }
  const adminDoc = await db.doc(`admins/${user.uid}`).get();
  if (adminDoc.exists) {
    return user;
  }
  throw new HttpsError('permission-denied', 'Administrator privileges required.');
}

function timingSafeSecretEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function parseBankCreditSms(rawMessage: string, senderPhone: string) {
  const msg = rawMessage.trim();
  const expectedPhone = SMS_FORWARDER_PHONE.value().replace(/\D/g, '');
  const actualPhone = senderPhone.replace(/\D/g, '');
  if (expectedPhone && actualPhone && !actualPhone.endsWith(expectedPhone.slice(-10))) {
    return { valid: false as const, reason: 'Unauthorized forwarder phone number.' };
  }

  const lower = msg.toLowerCase();
  if (/\b(otp|one time password|verification code|debited|spent|withdrawn)\b/.test(lower)) {
    return { valid: false as const, reason: 'SMS is not an incoming credit alert.' };
  }
  if (!/\b(credited|received|deposited)\b/.test(lower)) {
    return { valid: false as const, reason: 'Missing incoming credit confirmation wording.' };
  }

  const expectedAcct = RECEIVING_ACCOUNT_NUMBER.value().replace(/\D/g, '');
  const acctTail = expectedAcct.slice(-4);
  if (acctTail && !msg.includes(acctTail)) {
    return { valid: false as const, reason: 'Credit alert does not match receiving account.' };
  }

  const amountMatch = msg.match(/(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);
  const utrMatch = msg.match(/(?:utr|ref(?:\s*no)?|upi\s*ref|rrn)[:\s#-]*([0-9]{12})\b/i) ?? msg.match(/\b([0-9]{12})\b/);
  if (!amountMatch || !utrMatch) {
    return { valid: false as const, reason: 'Could not extract INR amount and 12-digit UTR.' };
  }

  const amount = Math.round(Number.parseFloat(amountMatch[1].replace(/,/g, '')) * 100) / 100;
  const utr = utrMatch[1];
  if (!Number.isFinite(amount) || amount <= 0) {
    return { valid: false as const, reason: 'Invalid parsed INR amount.' };
  }
  return { valid: true as const, amount, utr };
}

/**
 * 1. Create dynamic UPI deposit order with PhonePe / Paytm / GPay deep links (Min ₹100).
 */
export const createDepositOrder = onCall({ region: REGION }, async (request) => {
  const user = requireVerifiedAuth(request);
  const rawAmount = Number(request.data?.amount);
  const amount = Math.round(rawAmount * 100) / 100;
  if (!Number.isFinite(amount) || amount < MIN_DEPOSIT_INR || amount > MAX_DEPOSIT_INR) {
    throw new HttpsError(
      'invalid-argument',
      `Deposit amount must be between ₹${MIN_DEPOSIT_INR} and ₹${MAX_DEPOSIT_INR.toLocaleString('en-IN')}.`
    );
  }

  const orderRef = generateOrderRef();
  const links = buildUpiLinks(amount, orderRef);
  const expiresAt = Date.now() + 15 * 60 * 1000;

  await db.doc(`depositOrders/${orderRef}`).set({
    orderRef,
    userId: user.uid,
    amount,
    upiId: links.upiId,
    status: 'pending',
    expiresAt,
    createdAt: FieldValue.serverTimestamp(),
  });

  return {
    ok: true,
    orderRef,
    amount,
    expiresAt,
    ...links,
  };
});

/**
 * 2. Submit a 12-digit UTR for server-side verification (never auto-credits from client alone).
 */
export const submitDepositUtr = onCall({ region: REGION }, async (request) => {
  const user = requireVerifiedAuth(request);
  const rawAmount = Number(request.data?.amount);
  const amount = Math.round(rawAmount * 100) / 100;
  const utr = String(request.data?.utr ?? '').replace(/\D/g, '');
  const orderRef = String(request.data?.orderRef ?? `QR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`);

  if (!Number.isFinite(amount) || amount < MIN_DEPOSIT_INR || amount > MAX_DEPOSIT_INR) {
    throw new HttpsError('invalid-argument', `Minimum deposit is ₹${MIN_DEPOSIT_INR.toFixed(2)}.`);
  }
  if (!/^\d{12}$/.test(utr)) {
    throw new HttpsError('invalid-argument', 'Enter a valid 12-digit UPI UTR / reference number.');
  }

  const utrLockRef = db.doc(`usedUtrs/${utr}`);
  const depositId = `qr_${crypto.randomBytes(6).toString('hex')}`;
  const depositRef = db.doc(`users/${user.uid}/depositRequests/${depositId}`);
  const smsRef = db.doc(`smsCredits/${utr}`);
  const userRef = db.doc(`users/${user.uid}`);

  const result = await db.runTransaction(async (tx) => {
    const existingLock = await tx.get(utrLockRef);
    if (existingLock.exists) {
      throw new HttpsError('already-exists', `UTR ${utr} has already been submitted.`);
    }

    const smsSnap = await tx.get(smsRef);
    const hasExactSmsMatch =
      smsSnap.exists &&
      smsSnap.data()?.status === 'unmatched' &&
      Math.abs(Number(smsSnap.data()?.amount ?? 0) - amount) < 0.01;

    tx.set(utrLockRef, {
      utr,
      userId: user.uid,
      depositId,
      createdAt: FieldValue.serverTimestamp(),
    });

    if (hasExactSmsMatch) {
      const userSnap = await tx.get(userRef);
      const prevBal = Number(userSnap.data()?.balance ?? 0);
      const prevDep = Number(userSnap.data()?.totalDeposited ?? 0);
      const nextBal = Math.round((prevBal + amount) * 100) / 100;
      const nextDep = Math.round((prevDep + amount) * 100) / 100;

      tx.update(userRef, {
        balance: nextBal,
        totalDeposited: nextDep,
        walletMode: 'live',
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(smsRef, {
        status: 'matched',
        matchedUserId: user.uid,
        matchedDepositId: depositId,
        matchedAt: FieldValue.serverTimestamp(),
      });
      tx.set(depositRef, {
        userId: user.uid,
        referenceCode: orderRef.slice(0, 32),
        utr,
        upiId: OFFICIAL_UPI_ID.value(),
        amount,
        status: 'approved',
        verifiedViaSms: true,
        mismatchCode: '',
        rejectionReason: '',
        smsAmount: Number(smsSnap.data()?.amount ?? amount),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('walletTransactions').doc(), {
        userId: user.uid,
        kind: 'deposit_verified',
        amount,
        balanceBefore: prevBal,
        balanceAfter: nextBal,
        referenceId: utr,
        actor: 'sms_webhook',
        createdAt: FieldValue.serverTimestamp(),
      });

      return { depositId, status: 'approved', verifiedViaSms: true, balance: nextBal };
    }

    tx.set(depositRef, {
      userId: user.uid,
      referenceCode: orderRef.slice(0, 32),
      utr,
      upiId: OFFICIAL_UPI_ID.value(),
      amount,
      status: 'pending',
      verifiedViaSms: false,
      mismatchCode: '',
      rejectionReason: '',
      smsAmount: 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { depositId, status: 'pending', verifiedViaSms: false };
  });

  return { ok: true, ...result };
});

/**
 * 3. Authorized Android SMS Companion webhook (verifies secret, parses UTR/amount, atomically credits).
 */
export const smsVerificationWebhook = onRequest(
  { region: REGION, secrets: [SMS_WEBHOOK_SECRET] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    const expectedSecret = SMS_WEBHOOK_SECRET.value().trim();
    const authHeader = req.header('authorization') || '';
    const provided = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : (req.header('x-sms-webhook-secret') || '').trim();

    if (!timingSafeSecretEquals(provided, expectedSecret)) {
      res.status(401).json({ error: 'Unauthorized SMS webhook request.' });
      return;
    }

    const message = typeof req.body?.message === 'string' ? req.body.message : '';
    const senderPhone = typeof req.body?.senderPhone === 'string' ? req.body.senderPhone : '';
    const parsed = parseBankCreditSms(message, senderPhone);
    if (!parsed.valid) {
      res.status(422).json({ ok: false, reason: parsed.reason });
      return;
    }

    const smsRef = db.doc(`smsCredits/${parsed.utr}`);
    const utrLockRef = db.doc(`usedUtrs/${parsed.utr}`);

    const outcome = await db.runTransaction(async (tx) => {
      const existingSms = await tx.get(smsRef);
      if (existingSms.exists) {
        return { duplicate: true, utr: parsed.utr, status: existingSms.data()?.status };
      }

      const lockSnap = await tx.get(utrLockRef);
      if (!lockSnap.exists) {
        tx.set(smsRef, {
          utr: parsed.utr,
          amount: parsed.amount,
          status: 'unmatched',
          receivedAt: FieldValue.serverTimestamp(),
        });
        return { matched: false, status: 'awaiting_user_utr', utr: parsed.utr, amount: parsed.amount };
      }

      const { userId, depositId } = lockSnap.data() as { userId: string; depositId: string };
      const depositRef = db.doc(`users/${userId}/depositRequests/${depositId}`);
      const depSnap = await tx.get(depositRef);
      if (!depSnap.exists || depSnap.data()?.status !== 'pending') {
        tx.set(smsRef, {
          utr: parsed.utr,
          amount: parsed.amount,
          status: 'unmatched',
          receivedAt: FieldValue.serverTimestamp(),
        });
        return { matched: false, status: 'no_pending_deposit' };
      }

      const expectedAmt = Number(depSnap.data()?.amount ?? 0);
      if (Math.abs(expectedAmt - parsed.amount) >= 0.01) {
        tx.set(smsRef, {
          utr: parsed.utr,
          amount: parsed.amount,
          status: 'mismatch',
          receivedAt: FieldValue.serverTimestamp(),
        });
        tx.update(depositRef, {
          status: 'rejected',
          verifiedViaSms: false,
          mismatchCode: 'AMOUNT_MISMATCH',
          rejectionReason: `Submitted ₹${expectedAmt.toFixed(2)} does not match bank SMS ₹${parsed.amount.toFixed(2)}.`,
          smsAmount: parsed.amount,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { matched: false, status: 'rejected', mismatchCode: 'AMOUNT_MISMATCH' };
      }

      const userRef = db.doc(`users/${userId}`);
      const userSnap = await tx.get(userRef);
      const prevBal = Number(userSnap.data()?.balance ?? 0);
      const prevDep = Number(userSnap.data()?.totalDeposited ?? 0);
      const nextBal = Math.round((prevBal + expectedAmt) * 100) / 100;
      const nextDep = Math.round((prevDep + expectedAmt) * 100) / 100;

      tx.update(userRef, {
        balance: nextBal,
        totalDeposited: nextDep,
        walletMode: 'live',
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(depositRef, {
        status: 'approved',
        verifiedViaSms: true,
        mismatchCode: '',
        rejectionReason: '',
        smsAmount: parsed.amount,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(smsRef, {
        utr: parsed.utr,
        amount: parsed.amount,
        status: 'matched',
        matchedUserId: userId,
        matchedDepositId: depositId,
        matchedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('walletTransactions').doc(), {
        userId,
        kind: 'deposit_verified',
        amount: expectedAmt,
        balanceBefore: prevBal,
        balanceAfter: nextBal,
        referenceId: parsed.utr,
        actor: 'sms_webhook',
        createdAt: FieldValue.serverTimestamp(),
      });

      return { matched: true, status: 'approved', utr: parsed.utr, amount: expectedAmt };
    });

    res.status(200).json({ ok: true, ...outcome });
  }
);

/**
 * 4. Provably fair round commit generator (same odds for ALL players).
 */
export const createFairRound = onCall({ region: REGION }, async (request) => {
  await requireAdminAuth(request);
  const serverSeed = crypto.randomBytes(32).toString('hex');
  const serverSeedHash = sha256(serverSeed);
  const clientSeed = String(request.data?.clientSeed ?? 'aerovault-global-flight-deck-v1').slice(0, 80);
  const nonce = Math.max(0, Math.floor(Number(request.data?.nonce ?? Date.now())));
  const crashMultiplier = computeCrashMultiplierFromHex(hmacSha256(serverSeed, `${clientSeed}:${nonce}`));
  const roundId = `R-${nonce}`;

  await db.doc(`rounds/${roundId}`).set({
    roundId,
    serverSeedHash,
    clientSeed,
    nonce,
    status: 'betting',
    createdAt: FieldValue.serverTimestamp(),
  });
  // Store plaintext seed strictly in restricted private sub-document until CRASHED
  await db.doc(`roundSecrets/${roundId}`).set({
    roundId,
    serverSeed,
    crashMultiplier,
    createdAt: FieldValue.serverTimestamp(),
  });

  return { ok: true, roundId, serverSeedHash, clientSeed, nonce };
});

/**
 * 5. Atomic withdrawal request with 5% fee escrow hold.
 */
export const requestWithdrawal = onCall({ region: REGION }, async (request) => {
  const user = requireVerifiedAuth(request);
  const amount = Math.round(Number(request.data?.amount) * 100) / 100;
  const methodId = String(request.data?.methodId ?? '').trim();
  const destinationMasked = String(request.data?.destinationMasked ?? '').trim().slice(0, 80);
  const rail = String(request.data?.rail ?? 'paypal').trim();

  if (!Number.isFinite(amount) || amount < 10 || amount > 50000) {
    throw new HttpsError('invalid-argument', 'Withdrawal amount must be between ₹10 and ₹50,000.');
  }
  if (!methodId || !destinationMasked) {
    throw new HttpsError('invalid-argument', 'Valid payout destination is required.');
  }

  const fee = Math.round(((amount * WITHDRAWAL_FEE_PERCENT) / 100) * 100) / 100;
  const netAmount = Math.round((amount - fee) * 100) / 100;
  const referenceCode = `WD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const withdrawalId = `wd_${crypto.randomBytes(6).toString('hex')}`;
  const userRef = db.doc(`users/${user.uid}`);
  const wdRef = db.doc(`users/${user.uid}/withdrawals/${withdrawalId}`);

  await db.runTransaction(async (tx) => {
    const userSnap = await tx.get(userRef);
    const bal = Number(userSnap.data()?.balance ?? 0);
    const locked = Number(userSnap.data()?.lockedBalance ?? 0);
    if (bal < amount) {
      throw new HttpsError('failed-precondition', 'Insufficient available balance.');
    }
    const nextBal = Math.round((bal - amount) * 100) / 100;
    const nextLocked = Math.round((locked + amount) * 100) / 100;

    tx.update(userRef, {
      balance: nextBal,
      lockedBalance: nextLocked,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(wdRef, {
      userId: user.uid,
      methodId,
      rail,
      destinationMasked,
      amount,
      fee,
      netAmount,
      referenceCode,
      status: 'pending_review',
      securityVerified: true,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.collection('walletTransactions').doc(), {
      userId: user.uid,
      kind: 'withdrawal_request',
      amount: -amount,
      balanceBefore: bal,
      balanceAfter: nextBal,
      referenceId: referenceCode,
      actor: 'user',
      createdAt: FieldValue.serverTimestamp(),
    });
  });

  return { ok: true, withdrawalId, referenceCode, amount, fee, netAmount, status: 'pending_review' };
});

/**
 * 6. Admin-only withdrawal approve / reject with atomic escrow settlement or refund.
 */
export const processWithdrawal = onCall({ region: REGION }, async (request) => {
  const admin = await requireAdminAuth(request);
  const targetUserId = String(request.data?.userId ?? '').trim();
  const withdrawalId = String(request.data?.withdrawalId ?? '').trim();
  const action = request.data?.action === 'approve' ? 'approve' : request.data?.action === 'reject' ? 'reject' : '';

  if (!targetUserId || !withdrawalId || !action) {
    throw new HttpsError('invalid-argument', 'Provide userId, withdrawalId, and action (approve|reject).');
  }

  const userRef = db.doc(`users/${targetUserId}`);
  const wdRef = db.doc(`users/${targetUserId}/withdrawals/${withdrawalId}`);

  await db.runTransaction(async (tx) => {
    const wdSnap = await tx.get(wdRef);
    if (!wdSnap.exists) {
      throw new HttpsError('not-found', 'Withdrawal request not found.');
    }
    const wd = wdSnap.data()!;
    if (wd.status !== 'pending_review' && wd.status !== 'processing') {
      throw new HttpsError('failed-precondition', 'Withdrawal already finalized.');
    }
    const userSnap = await tx.get(userRef);
    const bal = Number(userSnap.data()?.balance ?? 0);
    const locked = Number(userSnap.data()?.lockedBalance ?? 0);
    const withdrawn = Number(userSnap.data()?.totalWithdrawn ?? 0);
    const amount = Number(wd.amount);

    if (action === 'approve') {
      tx.update(userRef, {
        lockedBalance: Math.max(0, Math.round((locked - amount) * 100) / 100),
        totalWithdrawn: Math.round((withdrawn + amount) * 100) / 100,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(wdRef, { status: 'completed', updatedAt: FieldValue.serverTimestamp() });
      tx.set(db.collection('walletTransactions').doc(), {
        userId: targetUserId,
        kind: 'withdrawal_approved',
        amount: -amount,
        balanceBefore: bal,
        balanceAfter: bal,
        referenceId: wd.referenceCode,
        actor: `admin:${admin.email || admin.uid}`,
        createdAt: FieldValue.serverTimestamp(),
      });
    } else {
      const nextBal = Math.round((bal + amount) * 100) / 100;
      tx.update(userRef, {
        balance: nextBal,
        lockedBalance: Math.max(0, Math.round((locked - amount) * 100) / 100),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(wdRef, { status: 'cancelled', updatedAt: FieldValue.serverTimestamp() });
      tx.set(db.collection('walletTransactions').doc(), {
        userId: targetUserId,
        kind: 'withdrawal_rejected',
        amount,
        balanceBefore: bal,
        balanceAfter: nextBal,
        referenceId: wd.referenceCode,
        actor: `admin:${admin.email || admin.uid}`,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  });

  return { ok: true, status: action === 'approve' ? 'completed' : 'cancelled' };
});

/**
 * 7. FCM push notification when a deposit transitions to approved / rejected.
 */
export const onDepositStatusUpdated = onDocumentUpdated(
  {
    region: REGION,
    database: FIRESTORE_DATABASE_ID,
    document: 'users/{userId}/depositRequests/{depositId}',
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after || before.status === after.status) return;
    if (after.status !== 'approved' && after.status !== 'rejected') return;

    const userId = event.params.userId;
    const fcmSnap = await db.doc(`users/${userId}/private/fcm`).get();
    const token = fcmSnap.data()?.token;
    if (!token || typeof token !== 'string') return;

    const title =
      after.status === 'approved'
        ? `Deposit Credited · ₹${Number(after.amount).toFixed(2)}`
        : `Deposit Rejected · ₹${Number(after.amount).toFixed(2)}`;
    const body =
      after.status === 'approved'
        ? `UTR ${after.utr} verified automatically. Your live wallet balance is updated.`
        : String(after.rejectionReason || `UTR ${after.utr} could not be verified.`);

    await getMessaging().send({ token, notification: { title, body } });
  }
);
