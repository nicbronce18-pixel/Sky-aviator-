import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  SavedPaymentMethod,
  SettledBetRecord,
  WalletSummary,
  WithdrawalRecord,
  WithdrawalStatus,
} from '../shared/types';

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  return Date.now();
}

export async function ensureUserWalletDocs(user: User): Promise<{
  wallet: WalletSummary;
  pinHash: string;
}> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/profile`;

  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      const data = snap.data();
      return {
        wallet: {
          balance: Number(data.balance ?? 0),
          lockedBalance: Number(data.lockedBalance ?? 0),
          totalDeposited: Number(data.totalDeposited ?? 0),
          totalWithdrawn: Number(data.totalWithdrawn ?? 0),
          hasPin: Boolean(data.pinHash && String(data.pinHash).length > 0),
          kycTier: data.kycTier === 'verified' ? 'verified' : 'standard',
        },
        pinHash: String(data.pinHash ?? ''),
      };
    }

    const displayName = (user.displayName || user.email?.split('@')[0] || 'Aviator Pilot').slice(0, 80);
    const initialWallet = {
      uid,
      displayName,
      balance: 3000,
      lockedBalance: 0,
      totalDeposited: 3000,
      totalWithdrawn: 0,
      kycTier: 'standard',
      pinHash: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'users', uid), initialWallet);

    if (user.email) {
      await setDoc(doc(db, 'users', uid, 'private', 'profile'), {
        uid,
        email: user.email.slice(0, 160),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      wallet: {
        balance: 3000,
        lockedBalance: 0,
        totalDeposited: 3000,
        totalWithdrawn: 0,
        hasPin: false,
        kycTier: 'standard',
      },
      pinHash: '',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${userPath} (${privatePath})`);
  }
}

export async function syncWalletBalanceToFirestore(
  uid: string,
  wallet: WalletSummary
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      balance: Math.max(0, Math.round(wallet.balance * 100) / 100),
      lockedBalance: Math.max(0, Math.round(wallet.lockedBalance * 100) / 100),
      totalDeposited: Math.max(0, Math.round(wallet.totalDeposited * 100) / 100),
      totalWithdrawn: Math.max(0, Math.round(wallet.totalWithdrawn * 100) / 100),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncPinHashToFirestore(
  uid: string,
  pinHash: string
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      pinHash: pinHash.slice(0, 128),
      kycTier: 'verified',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchUserAccountBundle(uid: string): Promise<{
  paymentMethods: SavedPaymentMethod[];
  withdrawals: WithdrawalRecord[];
  bets: SettledBetRecord[];
}> {
  const methodsPath = `users/${uid}/paymentMethods`;
  const withdrawalsPath = `users/${uid}/withdrawals`;
  const betsPath = `users/${uid}/bets`;

  try {
    const [methodsSnap, withdrawalsSnap, betsSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, methodsPath),
          where('userId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(20)
        )
      ),
      getDocs(
        query(
          collection(db, withdrawalsPath),
          where('userId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30)
        )
      ),
      getDocs(
        query(
          collection(db, betsPath),
          where('userId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(40)
        )
      ),
    ]);

    const paymentMethods: SavedPaymentMethod[] = methodsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        userId: String(data.userId),
        rail: data.rail,
        label: String(data.label),
        destinationMasked: String(data.destinationMasked),
        networkOrRouting: String(data.networkOrRouting),
        isVerified: Boolean(data.isVerified),
        createdAt: toMillis(data.createdAt),
      };
    });

    const withdrawals: WithdrawalRecord[] = withdrawalsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        userId: String(data.userId),
        methodId: String(data.methodId),
        rail: data.rail,
        destinationMasked: String(data.destinationMasked),
        amount: Number(data.amount),
        fee: Number(data.fee),
        netAmount: Number(data.netAmount),
        referenceCode: String(data.referenceCode),
        status: data.status as WithdrawalStatus,
        securityVerified: Boolean(data.securityVerified),
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      };
    });

    const bets: SettledBetRecord[] = betsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        userId: String(data.userId),
        roundId: String(data.roundId),
        panelIndex: data.panelIndex === 1 ? 1 : 0,
        amount: Number(data.amount),
        autoCashout: Number(data.autoCashout),
        cashoutMultiplier: Number(data.cashoutMultiplier),
        payout: Number(data.payout),
        profit: Number(data.profit),
        status: data.status === 'won' ? 'won' : 'lost',
        serverSeedHash: String(data.serverSeedHash),
        createdAt: toMillis(data.createdAt),
      };
    });

    return { paymentMethods, withdrawals, bets };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `${methodsPath} / ${withdrawalsPath} / ${betsPath}`);
  }
}

export async function savePaymentMethodToFirestore(
  uid: string,
  method: SavedPaymentMethod
): Promise<void> {
  const path = `users/${uid}/paymentMethods/${method.id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'paymentMethods', method.id), {
      userId: uid,
      rail: method.rail,
      label: method.label.slice(0, 64),
      destinationMasked: method.destinationMasked.slice(0, 80),
      networkOrRouting: method.networkOrRouting.slice(0, 64),
      isVerified: Boolean(method.isVerified),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deletePaymentMethodFromFirestore(
  uid: string,
  methodId: string
): Promise<void> {
  const path = `users/${uid}/paymentMethods/${methodId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'paymentMethods', methodId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveWithdrawalToFirestore(
  uid: string,
  withdrawal: WithdrawalRecord
): Promise<void> {
  const path = `users/${uid}/withdrawals/${withdrawal.id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'withdrawals', withdrawal.id), {
      userId: uid,
      methodId: withdrawal.methodId,
      rail: withdrawal.rail,
      destinationMasked: withdrawal.destinationMasked.slice(0, 80),
      amount: withdrawal.amount,
      fee: withdrawal.fee,
      netAmount: withdrawal.netAmount,
      referenceCode: withdrawal.referenceCode,
      status: withdrawal.status,
      securityVerified: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateWithdrawalStatusInFirestore(
  uid: string,
  withdrawalId: string,
  status: 'completed' | 'cancelled'
): Promise<void> {
  const path = `users/${uid}/withdrawals/${withdrawalId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'withdrawals', withdrawalId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveBetRecordToFirestore(
  uid: string,
  bet: SettledBetRecord
): Promise<void> {
  const path = `users/${uid}/bets/${bet.id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'bets', bet.id), {
      userId: uid,
      roundId: bet.roundId,
      panelIndex: bet.panelIndex,
      amount: bet.amount,
      autoCashout: bet.autoCashout,
      cashoutMultiplier: bet.cashoutMultiplier,
      payout: bet.payout,
      profit: bet.profit,
      status: bet.status,
      serverSeedHash: bet.serverSeedHash,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
