import { onAuthStateChanged, type User } from 'firebase/auth';
import { HelpCircle, History, Menu, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccountInfoModal } from './components/AccountInfoModal';
import { AccountMenuDrawer, type AccountSection } from './components/AccountMenuDrawer';
import { AdminPanelModal } from './components/AdminPanelModal';
import { AviatorAuthScreen } from './components/AviatorAuthScreen';
import { AviatorCanvas } from './components/AviatorCanvas';
import { AviatorLoadingPage } from './components/AviatorLoadingPage';
import { BettingPanel } from './components/BettingPanel';
import { CashierModal, type DepositRecord } from './components/CashierModal';
import { DirectShareModal } from './components/DirectShareModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveBetsFeed } from './components/LiveBetsFeed';
import { OfflineIndicator } from './components/PWAControls';
import { PaymentCallbackBanner } from './components/PaymentCallbackBanner';
import { ProvablyFairModal } from './components/ProvablyFairModal';
import { SkyAviatorLandingPage } from './components/SkyAviatorLandingPage';
import {
  WithdrawalHub,
  type DirectWithdrawalPayload,
  type WithdrawalHubPage,
} from './components/WithdrawalHub';
import { AnimatedInrBalance } from './components/withdrawal/AnimatedInrBalance';
import {
  WalletToastStack,
  type WalletToastItem,
} from './components/withdrawal/PaymentBadges';
import { useAuth } from './context/AuthContext';
import { authFetch, authFetchJson } from './lib/authApi';
import {
  loadAppSettings,
  loadBalanceSnapshot,
  loadBetHistory,
  roundCurrency,
  saveAppSettings,
  saveBalanceSnapshot,
  saveBetHistory,
} from './lib/storage';
import {
  MAX_BET_HISTORY_ENTRIES,
  STORAGE_KEYS,
  getUserBalanceKey,
  getUserHistoryKey,
  type BetRecord,
} from './shared/localPersistenceTypes';
import {
  auth,
  signInWithGoogle,
  signOutAccount,
} from './lib/firebase';
import {
  deletePaymentMethodFromFirestore,
  ensureUserWalletDocs,
  fetchUserAccountBundle,
  saveBetRecordToFirestore,
  saveDepositRequestToFirestore,
  savePaymentMethodToFirestore,
  saveWithdrawalToFirestore,
  syncPinHashToFirestore,
  syncWalletBalanceToFirestore,
  updateDepositRequestStatusInFirestore,
  updateWithdrawalStatusInFirestore,
} from './lib/firestoreStore';
import { gameBooster } from './lib/gameBooster';
import { soundFx } from './lib/soundFx';
import {
  clampMultiplierAtCrash,
  computeClockOffsetUpdate,
  normalizeRoundPhase,
  shouldAcceptRoundEvent,
} from './shared/crashSyncLogic';
import {
  computeReconnectDelayMs,
  readCachedWallet,
  resolveLockedWalletUpdate,
  writeCachedWallet,
  type WalletUpdateSource,
} from './shared/balanceLock';
import { formatBetErrorNotice } from './shared/betFailureLogic';
import { isAdminRouteRequested } from './shared/adminPanelLogic';
import {
  getInitialBootPhase,
  shouldAllowFirestoreBalanceWrite,
  shouldAutoEnterGame,
  shouldMountGameSurface,
  transitionBootPhase,
  type BootPhase,
} from './shared/bootFlowLogic';
import {
  DEFAULT_REFERRAL_LINK_CONFIG,
  extractReferralFromLocation,
  normalizeReferralLinkConfig,
  type ReferralLinkConfig,
  type ReferralUtmConfig,
} from './shared/referralLogic';
import { getMultiplierPillClasses } from './shared/transactionFormat';
import type {
  InboxMessage,
  InboxMessageCategory,
  LiveBetEntry,
  PayoutRail,
  PublicRoundState,
  QrDepositRequestRecord,
  RoundHistoryItem,
  RoundLobbyStats,
  SavedPaymentMethod,
  ServerWsMessage,
  SettledBetRecord,
  WalletSummary,
  WithdrawalRecord,
} from './shared/types';

function getOrCreateGuestSessionId(): string {
  try {
    const key = 'aerovault_guest_sid';
    const existing = window.localStorage.getItem(key);
    if (existing && /^[a-zA-Z0-9_\-]{6,64}$/.test(existing)) {
      return existing;
    }
    const generated = `guest_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    window.localStorage.setItem(key, generated);
    return generated;
  } catch {
    return `guest_${Date.now().toString(36)}`;
  }
}

const DEFAULT_ROUND: PublicRoundState = {
  roundId: 'R-1040',
  phase: 'betting',
  multiplier: 1.0,
  elapsedMs: 0,
  bettingEndsAt: Date.now() + 5000,
  phaseStartedAt: Date.now(),
  serverSeedHash: '0'.repeat(64),
  clientSeed: 'aerovault-global-flight-deck-v1',
  nonce: 1040,
  revealedServerSeed: null,
  crashMultiplier: null,
};

const DEFAULT_WALLET: WalletSummary = {
  balance: 0,
  lockedBalance: 0,
  totalDeposited: 0,
  totalWithdrawn: 0,
  hasPin: false,
  kycTier: 'standard',
};

const DEFAULT_LOBBY_STATS: RoundLobbyStats = {
  totalBetsCount: 0,
  cashedOutCount: 0,
  totalWinUsd: 0,
};

function toLocalBetRecord(rec: SettledBetRecord): BetRecord {
  return {
    id: rec.id,
    roundId: rec.roundId,
    panelIndex: rec.panelIndex,
    betAmount: roundCurrency(rec.amount),
    multiplier: roundCurrency(rec.cashoutMultiplier || 0),
    payout: roundCurrency(rec.payout || 0),
    status: rec.status === 'won' ? 'won' : 'lost',
    timestamp: rec.createdAt || Date.now(),
  };
}

function fromLocalBetRecord(rec: BetRecord, userId: string): SettledBetRecord {
  return {
    id: rec.id,
    userId,
    roundId: rec.roundId,
    panelIndex: rec.panelIndex,
    amount: roundCurrency(rec.betAmount),
    autoCashout: 0,
    cashoutMultiplier: roundCurrency(rec.multiplier),
    payout: roundCurrency(rec.payout),
    profit: roundCurrency(rec.payout - rec.betAmount),
    status: rec.status === 'won' ? 'won' : 'lost',
    serverSeedHash: '',
    createdAt: rec.timestamp,
  };
}

function AviatorDeckApp() {
  const { logout: logoutLocalAuth, syncExternalIdentity } = useAuth();
  const [guestSessionId] = useState<string>(() => getOrCreateGuestSessionId());
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [round, setRound] = useState<PublicRoundState>(DEFAULT_ROUND);
  const [history, setHistory] = useState<RoundHistoryItem[]>([]);
  const [liveBets, setLiveBets] = useState<LiveBetEntry[]>([]);
  const [previousRoundBets, setPreviousRoundBets] = useState<LiveBetEntry[]>([]);
  const [myBets, setMyBets] = useState<SettledBetRecord[]>(() =>
    loadBetHistory(guestSessionId).map((rec) => fromLocalBetRecord(rec, guestSessionId))
  );
  const [lobbyStats, setLobbyStats] = useState<RoundLobbyStats>(DEFAULT_LOBBY_STATS);
  const [wallet, setWallet] = useState<WalletSummary>(() => {
    const cached = readCachedWallet(guestSessionId);
    if (cached) return cached;
    const snap = loadBalanceSnapshot(guestSessionId, undefined, 0);
    return snap.balance > 0 ? { ...DEFAULT_WALLET, balance: snap.balance } : DEFAULT_WALLET;
  });
  const [paymentMethods, setPaymentMethods] = useState<SavedPaymentMethod[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [depositHistory, setDepositHistory] = useState<DepositRecord[]>(() => {
    try {
      const raw = window.localStorage.getItem('aerovault_deposits_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as DepositRecord[];
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });
  const [depositRequests, setDepositRequests] = useState<QrDepositRequestRecord[]>(() => {
    try {
      const raw = window.localStorage.getItem('aerovault_qr_requests_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as QrDepositRequestRecord[];
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });

  const [queuedBets, setQueuedBets] = useState<{
    0: { amount: number; autoCashout: number | null } | null;
    1: { amount: number; autoCashout: number | null } | null;
  }>({ 0: null, 1: null });

  const [muted, setMuted] = useState<boolean>(() => loadAppSettings().muted);
  const [musicEnabled, setMusicEnabled] = useState<boolean>(() => loadAppSettings().musicEnabled);
  const [sfxEnabled, setSfxEnabled] = useState<boolean>(() => loadAppSettings().soundEnabled);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);
  const [walletToasts, setWalletToasts] = useState<WalletToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissWalletToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
    setWalletToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushWalletToast = useCallback(
    (toast: Omit<WalletToastItem, 'id'>) => {
      const id = `wt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setWalletToasts((prev) => [{ id, ...toast }, ...prev].slice(0, 4));
      const timer = setTimeout(() => {
        toastTimersRef.current.delete(id);
        setWalletToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const [lastWinBanner, setLastWinBanner] = useState<{
    multiplier: number;
    payout: number;
    timestamp: number;
  } | null>(null);

  const [cashierOpen, setCashierOpen] = useState(false);
  const [cashierTab] = useState<'withdraw' | 'deposit' | 'history'>('withdraw');
  const [withdrawalHubOpen, setWithdrawalHubOpen] = useState(false);
  const [withdrawalHubPage, setWithdrawalHubPage] = useState<WithdrawalHubPage>('hub');
  const [fairOpen, setFairOpen] = useState(false);
  const [selectedFairRound, setSelectedFairRound] = useState<RoundHistoryItem | null>(null);
  const [accountSection, setAccountSection] = useState<AccountSection | null>(null);
  const [referralStats, setReferralStats] = useState<{
    referredBy: string | null;
    referredCount: number;
    recentReferrals: Array<{ id: string; maskedHandle: string; joinedAt: number }>;
    referralConfig: ReferralLinkConfig;
    clickCount: number;
  }>({
    referredBy: null,
    referredCount: 0,
    recentReferrals: [],
    referralConfig: DEFAULT_REFERRAL_LINK_CONFIG,
    clickCount: 0,
  });
  const [landingRoute, setLandingRoute] = useState<{
    open: boolean;
    code: string | null;
    slug: string | null;
    utm: Partial<ReferralUtmConfig>;
    deepLinkRequested: boolean;
  }>(() => {
    try {
      const parsed = extractReferralFromLocation(window.location.pathname, window.location.search);
      return {
        open: parsed.isLandingRoute,
        code: parsed.code,
        slug: parsed.slug,
        utm: parsed.utm,
        deepLinkRequested: parsed.deepLinkRequested,
      };
    } catch {
      return {
        open: false,
        code: null,
        slug: null,
        utm: {},
        deepLinkRequested: false,
      };
    }
  });
  const [shareOpen, setShareOpen] = useState(false);
  const [shareMode, setShareMode] = useState<'app' | 'invite'>('app');
  const [adminOpen, setAdminOpen] = useState<boolean>(() => {
    try {
      return isAdminRouteRequested(window.location.pathname, window.location.search);
    } catch {
      return false;
    }
  });
  const [isVerifiedAdmin, setIsVerifiedAdmin] = useState(false);
  const [bootPhase, setBootPhase] = useState<BootPhase>(() => {
    try {
      return getInitialBootPhase(window.location.search);
    } catch {
      return 'auth';
    }
  });
  const handleAuthenticated = useCallback(() => {
    explicitlySignedOutRef.current = false;
    try {
      window.sessionStorage.removeItem('aerovault_explicit_logout');
    } catch {
      // Ignore storage errors
    }
    setBootPhase((prev) => transitionBootPhase(prev, 'AUTHENTICATED'));
  }, []);
  const handleSplashComplete = useCallback(() => {
    setBootPhase((prev) => transitionBootPhase(prev, 'LOADING_COMPLETE'));
  }, []);
  const [inboxMessages, setInboxMessages] = useState<InboxMessage[]>(() => {
    try {
      const saved = window.localStorage.getItem('aerovault_messages_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });
  const unreadMessages = useMemo(
    () => inboxMessages.filter((m) => !m.read).length,
    [inboxMessages]
  );

  const activeAccountKey = firebaseUser ? firebaseUser.uid : guestSessionId;
  const activeAccountKeyRef = useRef(activeAccountKey);
  const firebaseUserRef = useRef<User | null>(firebaseUser);
  const walletRef = useRef<WalletSummary>(wallet);
  const firestoreLoadedUidRef = useRef<string | null>(null);
  const explicitlySignedOutRef = useRef<boolean>((() => {
    try {
      return window.sessionStorage.getItem('aerovault_explicit_logout') === '1';
    } catch {
      return false;
    }
  })());
  const wsRef = useRef<WebSocket | null>(null);
  const queuedBetsRef = useRef(queuedBets);
  const prevPhaseRef = useRef(round.phase);
  const currentRoundStateRef = useRef({ roundId: round.roundId, phase: round.phase });
  const currentSeedHashRef = useRef(round.serverSeedHash);
  const clockOffsetMsRef = useRef<number>(0);
  const clockSyncedRef = useRef<boolean>(false);
  const streamTokenRef = useRef<string>('');
  const hasConnectedOnceRef = useRef<boolean>(false);
  const idTokenRef = useRef<string>('');
  const [wsQueueEpoch, setWsQueueEpoch] = useState(0);

  const applyWalletUpdate = useCallback(
    (
      incoming: unknown,
      source: WalletUpdateSource = 'sync',
      targetSessionId?: string,
      skipLocalSnapshot = false
    ) => {
      const activeKey = activeAccountKeyRef.current;
      const isSameAccount = !targetSessionId || targetSessionId === activeKey;
      const result = resolveLockedWalletUpdate({
        current: walletRef.current,
        incoming,
        source,
        isSameAccount,
      });
      if (!isSameAccount) return result;
      walletRef.current = result.next;
      setWallet(result.next);
      if (source !== 'logout' && !skipLocalSnapshot) {
        writeCachedWallet(activeKey, result.next);
        saveBalanceSnapshot(activeKey, result.next.balance);
      }
      return result;
    },
    []
  );

  const handleSignOut = useCallback(async () => {
    const currentUser = firebaseUserRef.current;
    const currentWallet = walletRef.current;
    explicitlySignedOutRef.current = true;
    try {
      window.sessionStorage.setItem('aerovault_explicit_logout', '1');
    } catch {
      // Ignore storage errors
    }

    if (currentUser) {
      // Flush authoritative server wallet ledger before terminating the auth session
      try {
        await authFetch('/api/cashier/flush', {
          method: 'POST',
          sessionKey: currentUser.uid,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
      } catch {
        // Non-fatal; ledger also persists automatically on every transaction
      }

      if (
        shouldAllowFirestoreBalanceWrite({
          emailVerified: currentUser.emailVerified,
          firestoreLoaded: firestoreLoadedUidRef.current === currentUser.uid,
          incomingBalance: currentWallet.balance,
          knownBalance: currentWallet.balance,
          source: 'mutation',
        })
      ) {
        await syncWalletBalanceToFirestore(currentUser.uid, currentWallet).catch(() => {
          // Non-fatal if rules deny direct client balance writes
        });
      }
    }

    // Detach open WebSocket back to guest view without modifying the saved account wallet
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'session:logout',
            guestSessionId,
          })
        );
      } catch {
        // Ignore transient send errors during sign-out
      }
    }

    firestoreLoadedUidRef.current = null;
    idTokenRef.current = '';
    setIsVerifiedAdmin(false);
    logoutLocalAuth();
    await signOutAccount();
    setAccountSection(null);
    setMenuOpen(false);
    setQueuedBets({ 0: null, 1: null });
    setPaymentMethods([]);
    setWithdrawals([]);
    setMyBets(
      loadBetHistory(guestSessionId).map((rec) => fromLocalBetRecord(rec, guestSessionId))
    );
    const detachedWallet = readCachedWallet(guestSessionId) ?? DEFAULT_WALLET;
    walletRef.current = detachedWallet;
    setWallet(detachedWallet);
    setBootPhase((prev) => transitionBootPhase(prev, 'SIGNED_OUT'));
  }, [guestSessionId, logoutLocalAuth]);

  // Apply persisted audio preferences on initial load
  useEffect(() => {
    soundFx.setMuted(muted);
    soundFx.setMusicEnabled(musicEnabled);
    soundFx.setSfxEnabled(sfxEnabled);
    // Run once on mount to sync sound engine with aviator_settings_v1
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cross-tab synchronization for JWT logout, balance, bet history, and UI settings
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      const currentKey = activeAccountKeyRef.current;
      if (event.key === STORAGE_KEYS.AUTH_TOKEN && event.newValue === null) {
        setQueuedBets({ 0: null, 1: null });
        if (firebaseUserRef.current) {
          setBootPhase((prev) => transitionBootPhase(prev, 'SIGNED_OUT'));
        }
        return;
      }
      if (event.key === getUserBalanceKey(currentKey)) {
        const snap = loadBalanceSnapshot(currentKey, undefined, 0);
        applyWalletUpdate(
          { ...walletRef.current, balance: snap.balance },
          'sync',
          currentKey,
          true
        );
        return;
      }
      if (event.key === getUserHistoryKey(currentKey)) {
        const restored = loadBetHistory(currentKey).map((rec) =>
          fromLocalBetRecord(rec, currentKey)
        );
        setMyBets(restored);
        return;
      }
      if (event.key === STORAGE_KEYS.SETTINGS) {
        const nextSettings = loadAppSettings();
        setMuted(nextSettings.muted);
        setMusicEnabled(nextSettings.musicEnabled);
        setSfxEnabled(nextSettings.soundEnabled);
        soundFx.setMuted(nextSettings.muted);
        soundFx.setMusicEnabled(nextSettings.musicEnabled);
        soundFx.setSfxEnabled(nextSettings.soundEnabled);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [applyWalletUpdate]);

  useEffect(() => {
    activeAccountKeyRef.current = activeAccountKey;
  }, [activeAccountKey]);

  useEffect(() => {
    walletRef.current = wallet;
  }, [wallet]);

  useEffect(() => {
    firebaseUserRef.current = firebaseUser;
  }, [firebaseUser]);

  useEffect(() => {
    queuedBetsRef.current = queuedBets;
  }, [queuedBets]);

  useEffect(() => {
    currentSeedHashRef.current = round.serverSeedHash;
    currentRoundStateRef.current = { roundId: round.roundId, phase: round.phase };
  }, [round.serverSeedHash, round.roundId, round.phase]);

  useEffect(() => {
    document.body.dataset.state = 'playing';
    document.body.dataset.phase = round.phase;
    soundFx.setFlying(round.phase === 'flying');
    gameBooster.onRoundPhaseChange(round.phase);
  }, [round.phase]);

  useEffect(() => {
    const unlockAudio = () => {
      soundFx.unlock();
      if (soundFx.isReady()) {
        window.removeEventListener('pointerdown', unlockAudio);
        window.removeEventListener('click', unlockAudio);
        window.removeEventListener('touchend', unlockAudio);
        window.removeEventListener('keydown', unlockAudio);
      }
    };
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('click', unlockAudio);
    window.addEventListener('touchend', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('click', unlockAudio);
      window.removeEventListener('touchend', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  const refreshServerCashier = useCallback(async (accountKey: string) => {
    try {
      const res = await authFetch('/api/cashier/state', {
        sessionKey: accountKey,
        headers: { 'x-guest-session-id': guestSessionId },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      // Ignore stale responses if the active account switched while this request was in flight
      if (accountKey !== activeAccountKeyRef.current) return;
      if (data.wallet) applyWalletUpdate(data.wallet, 'sync', accountKey);
      if (Array.isArray(data.paymentMethods)) setPaymentMethods(data.paymentMethods);
      if (Array.isArray(data.withdrawals)) setWithdrawals(data.withdrawals);
      if (Array.isArray(data.depositRequests) && data.depositRequests.length > 0) {
        setDepositRequests(data.depositRequests);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [guestSessionId, applyWalletUpdate]);

  const sendSessionIdentify = useCallback(
    async (user: User, pinHash = '') => {
      const idToken = await user.getIdToken().catch(() => '');
      if (idToken) {
        idTokenRef.current = idToken;
      }
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'session:identify',
          accountKey: user.uid,
          guestSessionId,
          idToken,
          displayName: user.displayName || user.email?.split('@')[0] || 'Pilot',
          pinHash,
        })
      );
    },
    [guestSessionId]
  );

  const refreshMessages = useCallback(async (accountKey: string) => {
    try {
      const res = await authFetch('/api/messages', {
        sessionKey: accountKey,
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.messages)) {
        setInboxMessages(data.messages);
        try {
          window.localStorage.setItem('aerovault_messages_v1', JSON.stringify(data.messages));
        } catch {
          // Ignore storage errors
        }
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  const handleSendMessage = useCallback(
    async (payload: {
      category: InboxMessageCategory;
      body: string;
      referenceId?: string;
    }) => {
      const data = await authFetchJson<{ messages?: InboxMessage[] }>('/api/messages', {
        method: 'POST',
        sessionKey: activeAccountKeyRef.current,
        body: JSON.stringify(payload),
      });
      if (Array.isArray(data.messages)) {
        setInboxMessages(data.messages);
        try {
          window.localStorage.setItem('aerovault_messages_v1', JSON.stringify(data.messages));
        } catch {
          // Ignore storage errors
        }
      }
    },
    []
  );

  const handleMarkMessagesRead = useCallback(() => {
    setInboxMessages((prev) => {
      const next = prev.map((m) => (m.read ? m : { ...m, read: true }));
      try {
        window.localStorage.setItem('aerovault_messages_v1', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
    void authFetch('/api/messages/mark-read', {
      method: 'POST',
      sessionKey: activeAccountKeyRef.current,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).catch(() => {
      // Ignore transient network errors
    });
  }, []);

  const refreshReferralStats = useCallback(async (accountKey: string) => {
    try {
      const res = await authFetch('/api/referrals/me', {
        sessionKey: accountKey,
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok) {
        setReferralStats({
          referredBy: typeof data.referredBy === 'string' ? data.referredBy : null,
          referredCount: typeof data.referredCount === 'number' ? data.referredCount : 0,
          recentReferrals: Array.isArray(data.recentReferrals) ? data.recentReferrals : [],
          referralConfig: data.referralConfig
            ? normalizeReferralLinkConfig(data.referralConfig)
            : DEFAULT_REFERRAL_LINK_CONFIG,
          clickCount: typeof data.clickCount === 'number' ? data.clickCount : 0,
        });
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  const handleSaveReferralConfig = useCallback(
    async (nextConfig: ReferralLinkConfig) => {
      const data = await authFetchJson<{
        ok: boolean;
        referralConfig: ReferralLinkConfig;
      }>('/api/referrals/config', {
        method: 'POST',
        sessionKey: activeAccountKeyRef.current,
        body: JSON.stringify(nextConfig),
      });
      setReferralStats((prev) => ({
        ...prev,
        referralConfig: normalizeReferralLinkConfig(data.referralConfig),
      }));
    },
    []
  );

  useEffect(() => {
    try {
      const parsed = extractReferralFromLocation(window.location.pathname, window.location.search);
      if (parsed.code) {
        window.localStorage.setItem('aerovault_ref_code_v1', parsed.code);
      }
      if (parsed.utm && Object.keys(parsed.utm).length > 0) {
        window.localStorage.setItem(
          'aerovault_ref_utm_v1',
          JSON.stringify({ ...parsed.utm, slug: parsed.slug || 'invite' })
        );
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    const applyPendingAndFetch = async () => {
      try {
        const pendingCode = window.localStorage.getItem('aerovault_ref_code_v1');
        if (pendingCode) {
          let storedUtm: Record<string, string> = {};
          try {
            const rawUtm = window.localStorage.getItem('aerovault_ref_utm_v1');
            if (rawUtm) {
              const parsed = JSON.parse(rawUtm);
              if (parsed && typeof parsed === 'object') storedUtm = parsed as Record<string, string>;
            }
          } catch {
            // Ignore storage errors
          }
          const displayName =
            firebaseUserRef.current?.displayName ||
            firebaseUserRef.current?.email?.split('@')[0] ||
            'Pilot Guest';
          const res = await authFetch('/api/referrals/apply', {
            method: 'POST',
            sessionKey: activeAccountKey,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: pendingCode,
              displayName,
              slug: storedUtm.slug || 'invite',
              utm: {
                source: storedUtm.source || '',
                medium: storedUtm.medium || '',
                campaign: storedUtm.campaign || '',
                content: storedUtm.content || '',
              },
            }),
          });
          if (res.ok || res.status === 400 || res.status === 409) {
            window.localStorage.removeItem('aerovault_ref_code_v1');
          }
        }
      } catch {
        // Retry on next session refresh
      }
      await refreshReferralStats(activeAccountKey);
    };
    void applyPendingAndFetch();
  }, [authReady, activeAccountKey, refreshReferralStats]);

  useEffect(() => {
    if (accountSection === 'referrals') {
      void refreshReferralStats(activeAccountKey);
    }
  }, [accountSection, activeAccountKey, refreshReferralStats]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      firebaseUserRef.current = user;
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        activeAccountKeyRef.current = user.uid;
        // Immediately bind the active WebSocket and cache a fresh JWT before waiting on Firestore docs.
        void sendSessionIdentify(user, '');
        void authFetch('/api/admin/me', { cache: 'no-store' })
          .then((res) => {
            if (firebaseUserRef.current?.uid === user.uid) {
              setIsVerifiedAdmin(res.ok);
            }
          })
          .catch(() => {
            if (firebaseUserRef.current?.uid === user.uid) {
              setIsVerifiedAdmin(false);
            }
          });
        syncExternalIdentity({
          id: user.uid,
          username: user.email || user.uid,
          displayName: user.displayName || user.email?.split('@')[0] || 'Pilot',
        });
        // Immediately hydrate the last locked wallet snapshot & bounded bet history before network sync
        const cachedUserWallet = readCachedWallet(user.uid);
        if (cachedUserWallet) {
          applyWalletUpdate(cachedUserWallet, 'cache', user.uid);
        } else {
          const snap = loadBalanceSnapshot(user.uid, undefined, 0);
          if (snap.balance > 0) {
            applyWalletUpdate({ ...DEFAULT_WALLET, balance: snap.balance }, 'cache', user.uid);
          }
        }
        const savedHistory = loadBetHistory(user.uid).map((rec) =>
          fromLocalBetRecord(rec, user.uid)
        );
        if (savedHistory.length > 0) {
          setMyBets(savedHistory);
        }
        // Keep active persisted session logged in when reloading or navigating back
        setBootPhase((prev) =>
          shouldAutoEnterGame({
            hasUser: true,
            explicitlySignedOut: explicitlySignedOutRef.current,
            bootPhase: prev,
          })
            ? transitionBootPhase(prev, 'SESSION_RESTORED')
            : prev
        );

        try {
          const [{ wallet: fsWallet, pinHash }, bundle] = await Promise.all([
            ensureUserWalletDocs(user),
            fetchUserAccountBundle(user.uid),
          ]);
          firestoreLoadedUidRef.current = user.uid;
          // Keep the higher merged balance if server sync already loaded additional session funds
          const prevW = walletRef.current;
          applyWalletUpdate(
            {
              ...fsWallet,
              balance: Math.max(prevW.balance, fsWallet.balance),
              lockedBalance: Math.max(prevW.lockedBalance, fsWallet.lockedBalance),
              totalDeposited: Math.max(prevW.totalDeposited, fsWallet.totalDeposited),
              totalWithdrawn: Math.max(prevW.totalWithdrawn, fsWallet.totalWithdrawn),
            },
            'sync',
            user.uid
          );
          if (bundle.paymentMethods.length > 0) {
            setPaymentMethods(bundle.paymentMethods);
          }
          setWithdrawals(bundle.withdrawals);
          if (bundle.bets.length > 0) {
            const capped = bundle.bets.slice(0, MAX_BET_HISTORY_ENTRIES);
            setMyBets(capped);
            saveBetHistory(user.uid, capped.map(toLocalBetRecord));
          }
          if (bundle.depositRequests.length > 0) {
            setDepositRequests(bundle.depositRequests);
          }

          await sendSessionIdentify(user, pinHash);
          void refreshServerCashier(user.uid);
        } catch {
          firestoreLoadedUidRef.current = null;
          await sendSessionIdentify(user, '');
          void refreshServerCashier(user.uid);
        }
      } else {
        firestoreLoadedUidRef.current = null;
        setIsVerifiedAdmin(false);
        explicitlySignedOutRef.current = false;
        try {
          window.sessionStorage.removeItem('aerovault_explicit_logout');
        } catch {
          // Ignore storage errors
        }
        activeAccountKeyRef.current = guestSessionId;
        const cachedGuestWallet = readCachedWallet(guestSessionId);
        if (cachedGuestWallet) {
          applyWalletUpdate(cachedGuestWallet, 'cache', guestSessionId);
        }
        void refreshServerCashier(guestSessionId);
      }
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestSessionId, refreshServerCashier, sendSessionIdentify, applyWalletUpdate]);

  useEffect(() => {
    const onPageShow = () => {
      const currentUser = auth.currentUser;
      if (currentUser && !explicitlySignedOutRef.current) {
        firebaseUserRef.current = currentUser;
        setFirebaseUser(currentUser);
        setAuthReady(true);
        setBootPhase((prev) =>
          shouldAutoEnterGame({
            hasUser: true,
            explicitlySignedOut: explicitlySignedOutRef.current,
            bootPhase: prev,
          })
            ? transitionBootPhase(prev, 'SESSION_RESTORED')
            : prev
        );
        void refreshServerCashier(currentUser.uid);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [refreshServerCashier]);

  useEffect(() => {
    gameBooster.start();
    return () => {
      gameBooster.stop();
    };
  }, []);

  useEffect(() => {
    const hasProcessing = withdrawals.some((w) => w.status === 'processing');
    if (!hasProcessing) return;
    const timer = setInterval(() => {
      void refreshServerCashier(activeAccountKeyRef.current);
    }, 3000);
    return () => clearInterval(timer);
  }, [withdrawals, refreshServerCashier]);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectAttempt = 0;

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const syncClockOffset = (serverTime: unknown) => {
      if (typeof serverTime !== 'number' || !Number.isFinite(serverTime)) return;
      const updated = computeClockOffsetUpdate(
        clockOffsetMsRef.current,
        clockSyncedRef.current,
        serverTime,
        Date.now()
      );
      clockOffsetMsRef.current = updated.offsetMs;
      clockSyncedRef.current = updated.synced;
    };

    const resyncCrashStateFromRest = async () => {
      try {
        const headers: Record<string, string> = {
          'x-session-id': activeAccountKeyRef.current,
        };
        if (streamTokenRef.current) {
          headers['x-crash-token'] = streamTokenRef.current;
        }
        const [curRes, histRes] = await Promise.all([
          fetch('/api/v1/crash/current', { headers, cache: 'no-store' }),
          fetch('/api/v1/crash/history?limit=24', { headers, cache: 'no-store' }),
        ]);
        if (curRes.ok) {
          const data = await curRes.json();
          syncClockOffset(data.serverTime);
          const nextRound = (data.current ?? data) as PublicRoundState;
          const nextPhase = normalizeRoundPhase(nextRound.roundState ?? nextRound.phase);
          if (
            shouldAcceptRoundEvent(
              currentRoundStateRef.current.roundId,
              currentRoundStateRef.current.phase,
              nextRound.roundId,
              nextPhase
            )
          ) {
            const clampedRound: PublicRoundState = {
              ...nextRound,
              phase: nextPhase,
              multiplier:
                nextPhase === 'crashed'
                  ? clampMultiplierAtCrash(nextRound.multiplier, nextRound.crashPoint ?? nextRound.crashMultiplier)
                  : nextRound.multiplier,
            };
            currentRoundStateRef.current = { roundId: clampedRound.roundId, phase: nextPhase };
            prevPhaseRef.current = nextPhase;
            setRound(clampedRound);
          }
        }
        if (histRes.ok) {
          const histData = await histRes.json();
          syncClockOffset(histData.serverTime);
          if (Array.isArray(histData.history)) {
            setHistory(histData.history);
          }
        }
      } catch {
        // Ignore transient REST fallback errors during reconnect
      }
    };

    const ensureConnected = () => {
      if (closed) return;
      const ws = wsRef.current;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      connect();
    };

    const onVisibilitySync = () => {
      if (document.visibilityState === 'visible') {
        ensureConnected();
        void resyncCrashStateFromRest();
      }
    };
    const onOnlineOrFocus = () => {
      ensureConnected();
    };
    document.addEventListener('visibilitychange', onVisibilitySync);
    window.addEventListener('online', onOnlineOrFocus);
    window.addEventListener('focus', onOnlineOrFocus);

    const connect = () => {
      if (closed) return;
      if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws?sessionId=${encodeURIComponent(
        activeAccountKeyRef.current
      )}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttempt = 0;
        gameBooster.reportWsState({ bufferedBytes: ws.bufferedAmount, reconnecting: false });
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'session:ping', clientTime: Date.now() }));
            } catch {
              // Socket close handler will reconnect
            }
          }
        }, 20000);
        if (hasConnectedOnceRef.current) {
          void resyncCrashStateFromRest();
        }
        hasConnectedOnceRef.current = true;
        if (firebaseUserRef.current) {
          void sendSessionIdentify(firebaseUserRef.current, '');
        }
        if (queuedBetsRef.current[0] || queuedBetsRef.current[1]) {
          setWsQueueEpoch((n) => n + 1);
        }
      };

      const applyIncomingRound = (incomingRound: PublicRoundState) => {
        const nextPhase = normalizeRoundPhase(incomingRound.roundState ?? incomingRound.phase);
        if (
          !shouldAcceptRoundEvent(
            currentRoundStateRef.current.roundId,
            currentRoundStateRef.current.phase,
            incomingRound.roundId,
            nextPhase
          )
        ) {
          return false;
        }
        const safeRound: PublicRoundState = {
          ...incomingRound,
          phase: nextPhase,
          multiplier:
            nextPhase === 'crashed'
              ? clampMultiplierAtCrash(
                  incomingRound.multiplier,
                  incomingRound.crashPoint ?? incomingRound.crashMultiplier
                )
              : incomingRound.multiplier,
        };
        currentRoundStateRef.current = { roundId: safeRound.roundId, phase: nextPhase };
        setRound(safeRound);
        if (prevPhaseRef.current !== nextPhase) {
          if (nextPhase === 'flying') {
            soundFx.playTakeoff();
          } else if (nextPhase === 'crashed') {
            soundFx.playCrash();
          }
          prevPhaseRef.current = nextPhase;
        }
        return true;
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as ServerWsMessage;
          syncClockOffset((msg as { serverTime?: number }).serverTime);

          if (msg.type === 'init') {
            if (msg.streamToken) {
              streamTokenRef.current = msg.streamToken;
            }
            applyIncomingRound(msg.round);
            setHistory(msg.history);
            setLiveBets(msg.liveBets);
            setPreviousRoundBets(msg.previousBets);
            setLobbyStats(msg.stats);
            // Do not overwrite an authenticated user's wallet with a stale guest init frame
            if (!firebaseUserRef.current || msg.sessionId === firebaseUserRef.current.uid) {
              applyWalletUpdate(msg.wallet, 'identify', msg.sessionId);
            } else {
              void sendSessionIdentify(firebaseUserRef.current, '');
            }
            void refreshServerCashier(activeAccountKeyRef.current);
            void refreshMessages(activeAccountKeyRef.current);
          } else if (msg.type === 'round_waiting') {
            if (applyIncomingRound(msg.round) && msg.stats) {
              setLobbyStats(msg.stats);
            }
          } else if (msg.type === 'round_started') {
            applyIncomingRound(msg.round);
          } else if (msg.type === 'round_crashed') {
            const crashedRound: PublicRoundState = {
              ...msg.round,
              roundId: msg.roundId,
              phase: 'crashed',
              roundState: 'crashed',
              crashPoint: msg.crashPoint,
              crashMultiplier: msg.crashMultiplier,
              multiplier: msg.crashPoint,
              revealedServerSeed: msg.revealedServerSeed,
              hmacHex: msg.hmacHex,
              serverSeedHash: msg.serverSeedHash,
              elapsedMs: msg.elapsedMs,
              serverTime: msg.serverTime,
            };
            if (applyIncomingRound(crashedRound)) {
              if (msg.history) setHistory(msg.history);
              if (msg.stats) setLobbyStats(msg.stats);
              if (msg.previousBets) setPreviousRoundBets(msg.previousBets);
              // Immediately settle still-active rows in-place with zero flicker
              setLiveBets((prev) =>
                prev.map((b) =>
                  b.roundId === msg.roundId && b.status === 'active'
                    ? { ...b, status: 'lost', cashoutMultiplier: msg.crashPoint, payout: 0 }
                    : b
                )
              );
            }
          } else if (msg.type === 'round_tick') {
            if (
              !shouldAcceptRoundEvent(
                currentRoundStateRef.current.roundId,
                currentRoundStateRef.current.phase,
                msg.roundId,
                'flying'
              )
            ) {
              return;
            }
            currentRoundStateRef.current = { roundId: msg.roundId, phase: 'flying' };
            setRound((prev) =>
              prev.roundId === msg.roundId && prev.phase !== 'crashed'
                ? {
                    ...prev,
                    phase: 'flying',
                    roundState: 'flying',
                    multiplier: msg.multiplier,
                    elapsedMs: msg.elapsedMs,
                    startTimestamp: msg.startTimestamp,
                    roundStartTime: msg.roundStartTime,
                    serverTime: msg.serverTime,
                  }
                : prev
            );
          } else if (msg.type === 'round:state') {
            if (applyIncomingRound(msg.round)) {
              if (msg.history) setHistory(msg.history);
              if (msg.stats) setLobbyStats(msg.stats);
              if (msg.previousBets) setPreviousRoundBets(msg.previousBets);
            }
          } else if (msg.type === 'round:tick') {
            if (
              !shouldAcceptRoundEvent(
                currentRoundStateRef.current.roundId,
                currentRoundStateRef.current.phase,
                msg.roundId,
                'flying'
              )
            ) {
              return;
            }
            setRound((prev) =>
              prev.roundId === msg.roundId && prev.phase !== 'crashed'
                ? {
                    ...prev,
                    multiplier: msg.multiplier,
                    elapsedMs: msg.elapsedMs,
                    roundStartTime: msg.roundStartTime ?? prev.roundStartTime,
                    startTimestamp: msg.roundStartTime ?? prev.startTimestamp,
                    serverTime: msg.serverTime ?? prev.serverTime,
                  }
                : prev
            );
          } else if (msg.type === 'bets:snapshot') {
            setLiveBets(msg.liveBets);
            if (msg.stats) {
              setLobbyStats(msg.stats);
            }

            const lostMine = msg.liveBets.filter(
              (b) => b.sessionId === activeAccountKeyRef.current && b.status === 'lost'
            );
            if (lostMine.length > 0) {
              const settled: SettledBetRecord[] = lostMine.map((b) => ({
                id: b.betId,
                userId: b.sessionId,
                roundId: b.roundId,
                panelIndex: b.panelIndex,
                amount: b.amount,
                autoCashout: b.autoCashout ?? 0,
                cashoutMultiplier: b.cashoutMultiplier ?? 1,
                payout: 0,
                profit: -b.amount,
                status: 'lost',
                serverSeedHash: currentSeedHashRef.current,
                createdAt: b.createdAt,
              }));
              setMyBets((prev) => {
                const seen = new Set(prev.map((p) => p.id));
                const nextAdd = settled.filter((s) => !seen.has(s.id));
                const merged = [...nextAdd, ...prev].slice(0, MAX_BET_HISTORY_ENTRIES);
                saveBetHistory(activeAccountKeyRef.current, merged.map(toLocalBetRecord));
                return merged;
              });
              const user = firebaseUserRef.current;
              if (user) {
                settled.forEach((rec) => {
                  void saveBetRecordToFirestore(user.uid, rec);
                });
              }
            }
          } else if (msg.type === 'bet:placed') {
            setLiveBets((prev) =>
              prev.some((b) => b.betId === msg.bet.betId) ? prev : [msg.bet, ...prev]
            );
            if (msg.stats) {
              setLobbyStats(msg.stats);
            }
            if (msg.bet.sessionId === activeAccountKeyRef.current) {
              soundFx.playBetLock();
            }
          } else if (msg.type === 'bet:cancelled') {
            setLiveBets((prev) => prev.filter((b) => b.betId !== msg.betId));
            if (msg.stats) {
              setLobbyStats(msg.stats);
            }
          } else if (msg.type === 'bet:cashed_out') {
            setLiveBets((prev) => prev.map((b) => (b.betId === msg.bet.betId ? msg.bet : b)));
            if (msg.stats) {
              setLobbyStats(msg.stats);
            }
            if (msg.bet.sessionId === activeAccountKeyRef.current) {
              soundFx.playCashout();
              const mult = msg.bet.cashoutMultiplier ?? 1;
              const payout = msg.bet.payout ?? 0;
              setLastWinBanner({ multiplier: mult, payout, timestamp: Date.now() });

              const wonRec: SettledBetRecord = {
                id: msg.bet.betId,
                userId: msg.bet.sessionId,
                roundId: msg.bet.roundId,
                panelIndex: msg.bet.panelIndex,
                amount: msg.bet.amount,
                autoCashout: msg.bet.autoCashout ?? 0,
                cashoutMultiplier: mult,
                payout,
                profit: Math.round((payout - msg.bet.amount) * 100) / 100,
                status: 'won',
                serverSeedHash: currentSeedHashRef.current,
                createdAt: msg.bet.createdAt,
              };
              setMyBets((prev) => {
                if (prev.some((p) => p.id === wonRec.id)) return prev;
                const merged = [wonRec, ...prev].slice(0, MAX_BET_HISTORY_ENTRIES);
                saveBetHistory(activeAccountKeyRef.current, merged.map(toLocalBetRecord));
                return merged;
              });
              const user = firebaseUserRef.current;
              if (user) {
                void saveBetRecordToFirestore(user.uid, wonRec);
              }
            }
          } else if (msg.type === 'wallet:update') {
            // Ignore stale frames belonging to a previously signed-in or guest session
            if (msg.sessionId && msg.sessionId !== activeAccountKeyRef.current) {
              return;
            }
            const knownBalance = walletRef.current.balance;
            const { next: nextWallet } = applyWalletUpdate(
              msg.wallet,
              msg.source ?? 'sync',
              msg.sessionId
            );
            const user = firebaseUserRef.current;
            if (
              user &&
              shouldAllowFirestoreBalanceWrite({
                emailVerified: user.emailVerified,
                firestoreLoaded: firestoreLoadedUidRef.current === user.uid,
                incomingBalance: nextWallet.balance,
                knownBalance,
                source: msg.source,
              })
            ) {
              void syncWalletBalanceToFirestore(user.uid, nextWallet);
            }
          } else if (msg.type === 'deposit:verified') {
            applyWalletUpdate(msg.wallet, 'mutation');
            setDepositRequests((prev) => {
              const exists = prev.some((d) => d.id === msg.depositRequest.id || d.utr === msg.depositRequest.utr);
              const next = exists
                ? prev.map((d) =>
                    d.id === msg.depositRequest.id || d.utr === msg.depositRequest.utr
                      ? msg.depositRequest
                      : d
                  )
                : [msg.depositRequest, ...prev].slice(0, 50);
              try {
                window.localStorage.setItem('aerovault_qr_requests_v1', JSON.stringify(next));
              } catch {
                // Ignore storage errors
              }
              return next;
            });
            const user = firebaseUserRef.current;
            if (user) {
              void syncWalletBalanceToFirestore(user.uid, msg.wallet);
              void updateDepositRequestStatusInFirestore(user.uid, msg.depositRequest).catch(() => {
                void saveDepositRequestToFirestore(user.uid, msg.depositRequest);
              });
            }
            pushWalletToast({
              tone: 'success',
              title: 'Deposit Approved',
              message: `${msg.depositRequest.referenceCode} verified — ₹${msg.depositRequest.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} credited.`,
            });
          } else if (msg.type === 'deposit:rejected') {
            setDepositRequests((prev) => {
              const exists = prev.some((d) => d.id === msg.depositRequest.id || d.utr === msg.depositRequest.utr);
              const next = exists
                ? prev.map((d) =>
                    d.id === msg.depositRequest.id || d.utr === msg.depositRequest.utr
                      ? msg.depositRequest
                      : d
                  )
                : [msg.depositRequest, ...prev].slice(0, 50);
              try {
                window.localStorage.setItem('aerovault_qr_requests_v1', JSON.stringify(next));
              } catch {
                // Ignore storage errors
              }
              return next;
            });
            const user = firebaseUserRef.current;
            if (user) {
              void updateDepositRequestStatusInFirestore(user.uid, msg.depositRequest).catch(() => {
                void saveDepositRequestToFirestore(user.uid, msg.depositRequest);
              });
            }
            pushWalletToast({
              tone: 'failed',
              title: 'Deposit Rejected',
              message: msg.depositRequest.rejectionReason || `${msg.depositRequest.referenceCode} could not be verified.`,
            });
          } else if (msg.type === 'message:new') {
            setInboxMessages((prev) => {
              if (prev.some((m) => m.id === msg.message.id)) return prev;
              const next = [msg.message, ...prev].slice(0, 100);
              try {
                window.localStorage.setItem('aerovault_messages_v1', JSON.stringify(next));
              } catch {
                // Ignore storage errors
              }
              return next;
            });
            if (msg.message.category === 'withdrawal' || msg.message.category === 'deposit') {
              const isSuccess = /approved|verified|credited|completed/i.test(msg.message.body);
              const isFailed = /rejected|failed|cancelled/i.test(msg.message.body);
              pushWalletToast({
                tone: isSuccess ? 'success' : isFailed ? 'failed' : 'pending',
                title: msg.message.category === 'withdrawal' ? 'Withdrawal Update' : 'Deposit Update',
                message: msg.message.body,
              });
            }
          } else if (msg.type === 'messages:sync') {
            setInboxMessages(msg.messages);
            try {
              window.localStorage.setItem('aerovault_messages_v1', JSON.stringify(msg.messages));
            } catch {
              // Ignore storage errors
            }
          } else if (msg.type === 'error') {
            const notice = formatBetErrorNotice({
              code: msg.code,
              message: msg.message,
              displayedBalance: walletRef.current.balance,
              serverBalance: msg.serverBalance,
              betAmount: msg.betAmount,
              serverAccountKey: msg.accountKey,
              activeAccountKey: activeAccountKeyRef.current,
              authoritative: msg.authoritative,
              serverWallet: msg.wallet,
            });
            pushWalletToast({
              tone: notice.tone,
              title: notice.title,
              message: notice.message,
            });
            if (
              notice.shouldReconcileWallet &&
              msg.wallet &&
              msg.accountKey === activeAccountKeyRef.current
            ) {
              applyWalletUpdate(msg.wallet, 'mutation', msg.accountKey);
            }
            if (notice.shouldReidentify && firebaseUserRef.current) {
              void sendSessionIdentify(firebaseUserRef.current, '');
            }
            if (notice.shouldResyncRound) {
              void resyncCrashStateFromRest();
            }
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (!closed) {
          gameBooster.reportWsState({ reconnecting: true, incrementReconnect: true });
          const delay = computeReconnectDelayMs(reconnectAttempt);
          reconnectAttempt += 1;
          reconnectTimer = setTimeout(connect, delay);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onVisibilitySync);
      window.removeEventListener('online', onOnlineOrFocus);
      window.removeEventListener('focus', onOnlineOrFocus);
      clearTimers();
      wsRef.current?.close();
    };
  }, [refreshServerCashier, sendSessionIdentify, pushWalletToast, applyWalletUpdate]);

  const sendWs = useCallback((payload: unknown): boolean => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
      gameBooster.reportWsState({
        bufferedBytes: wsRef.current.bufferedAmount,
        reconnecting: false,
      });
      return true;
    }
    gameBooster.reportWsState({ reconnecting: true });
    return false;
  }, []);

  const handlePlaceBet = useCallback(
    (panelIndex: 0 | 1, amount: number, autoCashout: number | null) => {
      const user = firebaseUserRef.current;
      const playerName =
        user?.displayName || user?.email?.split('@')[0] || 'Pilot Guest';
      const sent = sendWs({
        type: 'bet:place',
        roundId: currentRoundStateRef.current.roundId,
        panelIndex,
        amount,
        autoCashout,
        playerName,
        accountKey: activeAccountKeyRef.current,
        guestSessionId,
        idToken: idTokenRef.current || undefined,
      });
      if (!sent) {
        setQueuedBets((prev) => ({
          ...prev,
          [panelIndex]: { amount, autoCashout },
        }));
        pushWalletToast({
          tone: 'pending',
          title: 'Reconnecting',
          message: `Connection interrupted — ₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} bet queued for auto-send.`,
        });
      } else if (user && !idTokenRef.current) {
        void sendSessionIdentify(user, '');
      }
    },
    [guestSessionId, sendWs, pushWalletToast, sendSessionIdentify]
  );

  useEffect(() => {
    if (round.phase !== 'betting') return;
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const q = queuedBetsRef.current;
    if (q[0] || q[1]) {
      setQueuedBets({ 0: null, 1: null });
      if (q[0]) handlePlaceBet(0, q[0].amount, q[0].autoCashout);
      if (q[1]) handlePlaceBet(1, q[1].amount, q[1].autoCashout);
    }
  }, [round.phase, round.roundId, wsQueueEpoch, handlePlaceBet]);

  const handleCancelBet = useCallback(
    (panelIndex: 0 | 1) => {
      sendWs({ type: 'bet:cancel', roundId: currentRoundStateRef.current.roundId, panelIndex });
    },
    [sendWs]
  );

  const handleCashout = useCallback(
    (panelIndex: 0 | 1) => {
      sendWs({ type: 'bet:cashout', roundId: currentRoundStateRef.current.roundId, panelIndex });
    },
    [sendWs]
  );

  const activeBetsByPanel = useMemo(() => {
    const slot0 =
      liveBets.find(
        (b) => b.sessionId === activeAccountKey && b.panelIndex === 0 && b.status === 'active'
      ) || null;
    const slot1 =
      liveBets.find(
        (b) => b.sessionId === activeAccountKey && b.panelIndex === 1 && b.status === 'active'
      ) || null;
    return { 0: slot0, 1: slot1 };
  }, [liveBets, activeAccountKey]);

  const handleDeposit = async (
    amount: number,
    method?: { id: 'upi' | 'imps' | 'card' | 'crypto'; label: string }
  ): Promise<DepositRecord> => {
    const data = await authFetchJson<{ wallet: WalletSummary }>('/api/cashier/deposit', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify({ amount }),
    });
    applyWalletUpdate(data.wallet, 'mutation');
    if (firebaseUser) {
      await syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet).catch(() => {});
    }
    const rec: DepositRecord = {
      id: `dep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      referenceCode: `DP-${Date.now().toString(36).toUpperCase().slice(-6)}${Math.random()
        .toString(36)
        .toUpperCase()
        .slice(2, 4)}`,
      amount,
      methodId: method?.id ?? 'upi',
      methodLabel: method?.label ?? 'UPI Instant',
      status: 'success',
      createdAt: Date.now(),
    };
    setDepositHistory((prev) => {
      const next = [rec, ...prev].slice(0, 50);
      try {
        window.localStorage.setItem('aerovault_deposits_v1', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
    return rec;
  };

  const handleAddPaymentMethod = async (payload: {
    rail: PayoutRail;
    label: string;
    destination: string;
    networkOrRouting: string;
  }): Promise<SavedPaymentMethod> => {
    const data = await authFetchJson<{
      paymentMethod: SavedPaymentMethod;
      paymentMethods: SavedPaymentMethod[];
    }>('/api/cashier/payment-methods', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify(payload),
    });
    setPaymentMethods(data.paymentMethods);
    if (firebaseUser) {
      await savePaymentMethodToFirestore(firebaseUser.uid, data.paymentMethod).catch(() => {});
    }
    return data.paymentMethod;
  };

  const handleDeletePaymentMethod = async (methodId: string) => {
    setPaymentMethods((prev) => prev.filter((m) => m.id !== methodId));
    if (firebaseUser) {
      await deletePaymentMethodFromFirestore(firebaseUser.uid, methodId).catch(() => {});
    }
  };

  const handleSubmitWithdrawal = async (payload: {
    methodId: string;
    amount: number;
    pin?: string;
  }): Promise<WithdrawalRecord> => {
    const data = await authFetchJson<{
      wallet: WalletSummary;
      withdrawals: WithdrawalRecord[];
      withdrawal: WithdrawalRecord;
    }>('/api/cashier/withdraw', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify(payload),
    });
    applyWalletUpdate(data.wallet, 'mutation');
    setWithdrawals(data.withdrawals);
    if (firebaseUser) {
      await Promise.all([
        syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet).catch(() => {}),
        saveWithdrawalToFirestore(firebaseUser.uid, data.withdrawal).catch(() => {}),
      ]);
    }
    pushWalletToast({
      tone: 'pending',
      title: 'Withdrawal Submitted',
      message: `${data.withdrawal.referenceCode} for ₹${data.withdrawal.netAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} is pending verification.`,
    });
    return data.withdrawal;
  };

  const handleSubmitDirectWithdrawal = async (
    payload: DirectWithdrawalPayload
  ): Promise<WithdrawalRecord> => {
    const data = await authFetchJson<{
      wallet: WalletSummary;
      paymentMethod: SavedPaymentMethod;
      paymentMethods?: SavedPaymentMethod[];
      withdrawals?: WithdrawalRecord[];
      withdrawal: WithdrawalRecord;
    }>('/api/cashier/withdraw/direct', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify(payload),
    });
    applyWalletUpdate(data.wallet, 'mutation');
    if (Array.isArray(data.paymentMethods)) setPaymentMethods(data.paymentMethods);
    if (Array.isArray(data.withdrawals)) setWithdrawals(data.withdrawals);
    if (firebaseUser) {
      await savePaymentMethodToFirestore(firebaseUser.uid, data.paymentMethod).catch(() => {});
      await Promise.all([
        syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet).catch(() => {}),
        saveWithdrawalToFirestore(firebaseUser.uid, data.withdrawal).catch(() => {}),
      ]);
    }
    pushWalletToast({
      tone: 'pending',
      title: payload.kind === 'bank' ? 'Bank Withdrawal Logged' : 'UPI Withdrawal Logged',
      message: `${data.withdrawal.referenceCode} for ₹${data.withdrawal.netAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} is awaiting review.`,
    });
    return data.withdrawal;
  };

  const handleSubmitQrDepositRequest = async (payload: {
    amount: number;
    utr: string;
  }): Promise<QrDepositRequestRecord> => {
    const data = await authFetchJson<{
      depositRequest: QrDepositRequestRecord;
      depositRequests?: QrDepositRequestRecord[];
      autoCredited?: boolean;
      wallet?: WalletSummary;
    }>('/api/cashier/deposit/qr-request', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify(payload),
    });
    const nextList: QrDepositRequestRecord[] = Array.isArray(data.depositRequests)
      ? data.depositRequests
      : [data.depositRequest, ...depositRequests];
    setDepositRequests(nextList);
    try {
      window.localStorage.setItem('aerovault_qr_requests_v1', JSON.stringify(nextList));
    } catch {
      // Ignore storage errors
    }
    if (data.autoCredited && data.wallet) {
      applyWalletUpdate(data.wallet, 'mutation');
      if (firebaseUser) {
        await syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet).catch(() => {});
      }
      pushWalletToast({
        tone: 'success',
        title: 'UPI Deposit Verified',
        message: `${data.depositRequest.referenceCode} — ₹${data.depositRequest.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} credited.`,
      });
    } else if (data.depositRequest.status === 'rejected') {
      pushWalletToast({
        tone: 'failed',
        title: 'UPI Deposit Rejected',
        message: data.depositRequest.rejectionReason || `${data.depositRequest.referenceCode} rejected.`,
      });
    } else {
      pushWalletToast({
        tone: 'pending',
        title: 'UPI Deposit Submitted',
        message: `${data.depositRequest.referenceCode} logged as PENDING.`,
      });
    }
    if (firebaseUser) {
      await saveDepositRequestToFirestore(firebaseUser.uid, data.depositRequest).catch(() => {});
    }
    return data.depositRequest;
  };

  const handleSubmitBankDepositRequest = async (payload: {
    amount: number;
    utr: string;
    bankName: string;
    holderName: string;
    ifscCode?: string;
  }): Promise<QrDepositRequestRecord> => {
    const data = await authFetchJson<{
      depositRequest: QrDepositRequestRecord;
      depositRequests?: QrDepositRequestRecord[];
    }>('/api/cashier/deposit/bank-request', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify(payload),
    });
    const nextList: QrDepositRequestRecord[] = Array.isArray(data.depositRequests)
      ? data.depositRequests
      : [data.depositRequest, ...depositRequests];
    setDepositRequests(nextList);
    try {
      window.localStorage.setItem('aerovault_qr_requests_v1', JSON.stringify(nextList));
    } catch {
      // Ignore storage errors
    }
    if (firebaseUser) {
      await saveDepositRequestToFirestore(firebaseUser.uid, data.depositRequest).catch(() => {});
    }
    pushWalletToast({
      tone: 'pending',
      title: 'Bank Deposit Submitted',
      message: `${data.depositRequest.referenceCode} for ₹${data.depositRequest.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} is awaiting verification.`,
    });
    return data.depositRequest;
  };

  const handleValidateDepositRequest = async (depositId: string): Promise<QrDepositRequestRecord> => {
    const data = await authFetchJson<{
      depositRequest: QrDepositRequestRecord;
      depositRequests?: QrDepositRequestRecord[];
      autoCredited?: boolean;
      wallet?: WalletSummary;
    }>(`/api/cashier/deposit/${encodeURIComponent(depositId)}/validate`, {
      method: 'POST',
      sessionKey: activeAccountKey,
    });
    const nextList: QrDepositRequestRecord[] = Array.isArray(data.depositRequests)
      ? data.depositRequests
      : depositRequests.map((d) => (d.id === depositId ? data.depositRequest : d));
    setDepositRequests(nextList);
    try {
      window.localStorage.setItem('aerovault_qr_requests_v1', JSON.stringify(nextList));
    } catch {
      // Ignore storage errors
    }
    if (data.autoCredited && data.wallet) {
      applyWalletUpdate(data.wallet, 'mutation');
      if (firebaseUser) {
        await syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet).catch(() => {});
      }
      pushWalletToast({
        tone: 'success',
        title: 'Deposit Approved',
        message: `${data.depositRequest.referenceCode} verified and credited.`,
      });
    } else if (data.depositRequest.status === 'rejected') {
      pushWalletToast({
        tone: 'failed',
        title: 'Deposit Rejected',
        message: data.depositRequest.rejectionReason || `${data.depositRequest.referenceCode} did not match.`,
      });
    }
    if (firebaseUser) {
      await updateDepositRequestStatusInFirestore(firebaseUser.uid, data.depositRequest).catch(() => {
        void saveDepositRequestToFirestore(firebaseUser.uid, data.depositRequest).catch(() => {});
      });
    }
    return data.depositRequest;
  };

  const handleCancelWithdrawal = async (withdrawalId: string) => {
    try {
      const data = await authFetchJson<{
        wallet: WalletSummary;
        withdrawal: WithdrawalRecord;
      }>(`/api/cashier/withdrawals/${encodeURIComponent(withdrawalId)}/cancel`, {
        method: 'POST',
        sessionKey: activeAccountKey,
      });
      applyWalletUpdate(data.wallet, 'mutation');
      setWithdrawals((prev) => prev.map((w) => (w.id === withdrawalId ? data.withdrawal : w)));
      if (firebaseUser) {
        await Promise.all([
          syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet).catch(() => {}),
          updateWithdrawalStatusInFirestore(firebaseUser.uid, withdrawalId, 'cancelled').catch(() => {}),
        ]);
      }
      pushWalletToast({
        tone: 'failed',
        title: 'Withdrawal Cancelled',
        message: `${data.withdrawal.referenceCode} cancelled and refunded to your available balance.`,
      });
    } catch (err) {
      pushWalletToast({
        tone: 'failed',
        title: 'Could Not Cancel',
        message: err instanceof Error ? err.message : 'Unable to cancel withdrawal right now.',
      });
    }
  };

  const handleUpdatePin = async (pin: string) => {
    const data = await authFetchJson<{ wallet: WalletSummary; pinHash?: string }>('/api/cashier/pin', {
      method: 'POST',
      sessionKey: activeAccountKey,
      body: JSON.stringify({ pin }),
    });
    applyWalletUpdate(data.wallet, 'mutation');
    if (firebaseUser && data.pinHash) {
      await syncPinHashToFirestore(firebaseUser.uid, data.pinHash).catch(() => {});
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundFx.setMuted(next);
    saveAppSettings({ muted: next });
    if (!next) {
      soundFx.unlock();
    }
  };

  const handleToggleMusic = () => {
    const next = !musicEnabled;
    setMusicEnabled(next);
    soundFx.setMusicEnabled(next);
    saveAppSettings({ musicEnabled: next });
  };

  const handleToggleSfx = () => {
    const next = !sfxEnabled;
    setSfxEnabled(next);
    soundFx.setSfxEnabled(next);
    saveAppSettings({ soundEnabled: next });
  };

  if (landingRoute.open) {
    return (
      <SkyAviatorLandingPage
        referralCode={landingRoute.code}
        slug={landingRoute.slug}
        utm={landingRoute.utm}
        deepLinkRequested={landingRoute.deepLinkRequested}
        onContinueInBrowser={() => {
          setLandingRoute((prev) => ({ ...prev, open: false }));
          if (window.history && typeof window.history.replaceState === 'function') {
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete('landing');
              url.searchParams.delete('deeplink');
              window.history.replaceState({}, '', url.pathname === '/' ? `/${url.search}` : '/');
            } catch {
              // Ignore history errors
            }
          }
        }}
      />
    );
  }

  if (!authReady && bootPhase === 'auth') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label="Restoring session"
        className="min-h-screen bg-[#07080A] flex flex-col items-center justify-center gap-3 px-6"
      >
        <div className="font-aviator-script text-[44px] leading-none font-bold italic tracking-tight text-[#E31E24] select-none">
          Aviator
        </div>
        <div className="w-6 h-6 rounded-full border-2 border-white/15 border-t-[#E31E24] animate-spin" />
      </div>
    );
  }

  if (!shouldMountGameSurface(bootPhase)) {
    return <AviatorAuthScreen onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="min-h-screen bg-[#0B0C10] text-zinc-100 flex flex-col">
      {bootPhase === 'loading' && (
        <AviatorLoadingPage onComplete={handleSplashComplete} />
      )}
      {/* Classic Aviator Top Bar */}
      <header className="bg-[#121318]/95 backdrop-blur-md border-b border-[#2B2E38] shadow-[0_6px_22px_rgba(0,0,0,0.35),inset_0_-1px_0_rgba(255,255,255,0.03)] px-3 sm:px-5 h-13 flex items-center justify-between gap-4 relative z-30">
        {/* Left: Italic Red Aviator Wordmark + How to play? Pill */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            aria-label="Aviator home"
            onClick={() => {
              setMenuOpen(false);
              setWithdrawalHubOpen(false);
              setCashierOpen(false);
              setFairOpen(false);
              setAccountSection(null);
            }}
            className="font-aviator-script text-[28px] leading-none font-bold italic tracking-tight text-[#E31E24] whitespace-nowrap shrink-0 select-none cursor-pointer"
          >
            Aviator
          </button>
          <button
            type="button"
            data-testid="how-to-play-btn"
            aria-label="How to play?"
            onClick={() => {
              setSelectedFairRound(null);
              setFairOpen(true);
            }}
            className="inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1 rounded-full bg-[#E5A321] hover:bg-[#EEB132] text-[#1A1405] text-[11px] sm:text-[12px] font-bold leading-none whitespace-nowrap transition-colors shrink-0"
          >
            <HelpCircle className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2] shrink-0" />
            <span>How to play?</span>
          </button>
        </div>

        {/* Center/Right Nav Links on Desktop */}
        <nav className="hidden md:flex items-center gap-5 text-xs font-semibold text-zinc-400">
          <button
            type="button"
            onClick={() => {
              setSelectedFairRound(null);
              setFairOpen(true);
            }}
            className="hover:text-white transition-colors whitespace-nowrap"
          >
            Provably Fair
          </button>
          <button
            type="button"
            onClick={() => {
              setWithdrawalHubPage('hub');
              setWithdrawalHubOpen(true);
            }}
            className="hover:text-white transition-colors whitespace-nowrap"
          >
            Withdrawals
          </button>
          <button
            type="button"
            onClick={() => {
              setWithdrawalHubPage('scanner');
              setWithdrawalHubOpen(true);
            }}
            className="hover:text-white transition-colors whitespace-nowrap"
          >
            Deposit
          </button>
          {authReady && (
            <button
              type="button"
              onClick={() => (firebaseUser ? void handleSignOut() : setBootPhase('auth'))}
              className="hover:text-white transition-colors whitespace-nowrap"
            >
              {firebaseUser ? 'Sign Out' : 'Sign In'}
            </button>
          )}
        </nav>

        {/* Right: Animated Balance INR + Hamburger Menu */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="open-cashier-btn"
            onClick={() => {
              setWithdrawalHubPage('hub');
              setWithdrawalHubOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1B1C20] hover:bg-[#25272E] border border-[#2B2D34] transition-colors whitespace-nowrap"
          >
            <AnimatedInrBalance
              value={wallet.balance}
              showSymbol={false}
              flashOnChange
              className="font-mono-tabular text-xs sm:text-sm font-bold text-[#28A745]"
            />
            <span className="text-[11px] font-semibold text-zinc-400">INR</span>
          </button>

          <button
            type="button"
            data-testid="open-menu-btn"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setMenuOpen((v) => !v)}
            className="w-8 h-8 rounded-full bg-[#1B1C20] hover:bg-[#25272E] border border-[#2B2D34] flex items-center justify-center text-zinc-300"
          >
            {menuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-2.5 sm:px-5 py-2.5 space-y-2.5">
        {toastError && (
          <div
            role="alert"
            className="bg-rose-500/15 border border-rose-500/40 text-rose-200 px-4 py-2 rounded-xl text-xs font-medium"
          >
            {toastError}
          </div>
        )}

        {/* Recent Crash Multiplier Pills Strip (<2x blue, 2x-10x purple, >10x pink) */}
        <div className="flex items-center justify-between gap-2">
          <div
            aria-label="Recent Round Multipliers"
            data-testid="crash-history-strip"
            className={`flex items-center gap-1.5 flex-1 px-0.5 ${
              historyExpanded ? 'flex-wrap' : 'overflow-x-auto pb-0.5'
            }`}
          >
            {history.slice(0, historyExpanded ? 24 : 16).map((item) => (
              <button
                key={item.roundId}
                type="button"
                title={`Verify ${item.roundId}`}
                onClick={() => {
                  setSelectedFairRound(item);
                  setFairOpen(true);
                }}
                className={`px-2.5 py-0.5 rounded-full border font-mono-tabular tabular-nums text-[11px] font-bold whitespace-nowrap shrink-0 hover:scale-[1.04] hover:opacity-95 active:scale-95 transition-[transform,opacity] duration-150 ease-out will-change-transform ${getMultiplierPillClasses(
                  item.crashMultiplier
                )}`}
              >
                {item.crashMultiplier.toFixed(2)}x
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-label="Toggle round history list"
            onClick={() => setHistoryExpanded((v) => !v)}
            className="px-2.5 py-1 rounded-full bg-[#1B1C20] border border-[#2B2D34] text-zinc-300 hover:text-white inline-flex items-center gap-1 shrink-0 text-xs"
          >
            <History className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Classic Aviator Grid: Flight Stage + Dual Bet Cards & Live Bets Board */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
          <div className="lg:col-span-4 order-2 lg:order-1">
            <LiveBetsFeed
              liveBets={liveBets}
              previousRoundBets={previousRoundBets}
              myHistory={myBets}
              activeSessionId={activeAccountKey}
              userPhotoUrl={firebaseUser?.photoURL ?? null}
              stats={lobbyStats}
              onOpenFairModal={() => {
                setSelectedFairRound(null);
                setFairOpen(true);
              }}
            />
          </div>

          <div className="lg:col-span-8 order-1 lg:order-2 flex flex-col gap-3">
            <AviatorCanvas
              round={round}
              lastWinBanner={lastWinBanner}
              totalBetsCount={lobbyStats.totalBetsCount}
              clockOffsetMsRef={clockOffsetMsRef}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <BettingPanel
                panelIndex={0}
                phase={round.phase}
                currentMultiplier={round.multiplier}
                balance={wallet.balance}
                activeBet={activeBetsByPanel[0]}
                queuedBet={queuedBets[0]}
                onPlaceBet={handlePlaceBet}
                onCancelBet={handleCancelBet}
                onCashout={handleCashout}
                onQueueBet={(idx, amount, autoCashout) =>
                  setQueuedBets((prev) => ({ ...prev, [idx]: { amount, autoCashout } }))
                }
                onCancelQueue={(idx) => setQueuedBets((prev) => ({ ...prev, [idx]: null }))}
              />
              <BettingPanel
                panelIndex={1}
                phase={round.phase}
                currentMultiplier={round.multiplier}
                balance={wallet.balance}
                activeBet={activeBetsByPanel[1]}
                queuedBet={queuedBets[1]}
                collapsible
                onPlaceBet={handlePlaceBet}
                onCancelBet={handleCancelBet}
                onCashout={handleCashout}
                onQueueBet={(idx, amount, autoCashout) =>
                  setQueuedBets((prev) => ({ ...prev, [idx]: { amount, autoCashout } }))
                }
                onCancelQueue={(idx) => setQueuedBets((prev) => ({ ...prev, [idx]: null }))}
              />
            </div>
          </div>
        </div>
      </main>

      <CashierModal
        open={cashierOpen}
        initialTab={cashierTab}
        wallet={wallet}
        paymentMethods={paymentMethods}
        withdrawals={withdrawals}
        depositHistory={depositHistory}
        isSignedIn={Boolean(firebaseUser)}
        onClose={() => setCashierOpen(false)}
        onDeposit={handleDeposit}
        onAddPaymentMethod={handleAddPaymentMethod}
        onDeletePaymentMethod={handleDeletePaymentMethod}
        onSubmitWithdrawal={handleSubmitWithdrawal}
        onCancelWithdrawal={handleCancelWithdrawal}
        onUpdatePin={handleUpdatePin}
        onSignIn={async () => {
          await signInWithGoogle();
        }}
      />

      <WithdrawalHub
        open={withdrawalHubOpen}
        initialPage={withdrawalHubPage}
        wallet={wallet}
        withdrawals={withdrawals}
        depositRequests={depositRequests}
        isSignedIn={Boolean(firebaseUser)}
        onClose={() => setWithdrawalHubOpen(false)}
        onSignIn={async () => {
          await signInWithGoogle();
        }}
        onSubmitDirectWithdrawal={handleSubmitDirectWithdrawal}
        onCancelWithdrawal={handleCancelWithdrawal}
        onSubmitQrDepositRequest={handleSubmitQrDepositRequest}
        onSubmitBankDepositRequest={handleSubmitBankDepositRequest}
        onValidateDepositRequest={handleValidateDepositRequest}
        sessionKey={activeAccountKey}
        userName={firebaseUser?.displayName ?? undefined}
        userEmail={firebaseUser?.email ?? undefined}
        onWalletUpdated={(nextWallet) => applyWalletUpdate(nextWallet, 'mutation')}
      />

      <WalletToastStack toasts={walletToasts} onDismiss={dismissWalletToast} />
      <PaymentCallbackBanner
        sessionKey={activeAccountKey}
        onPaymentVerified={(payload) => {
          if (payload.wallet) {
            applyWalletUpdate(payload.wallet, 'mutation');
          }
          pushWalletToast({
            tone: 'success',
            title: 'Payment Verified',
            message: `₹${(payload.amountPaise / 100).toLocaleString('en-IN')} confirmed (${payload.paymentId}).`,
          });
        }}
      />
      <OfflineIndicator />

      <ProvablyFairModal
        open={fairOpen}
        initialRound={selectedFairRound}
        currentServerSeedHash={round.serverSeedHash}
        currentClientSeed={round.clientSeed}
        currentNonce={round.nonce}
        onClose={() => setFairOpen(false)}
      />

      <AccountMenuDrawer
        open={menuOpen}
        unreadMessages={unreadMessages}
        isSignedIn={Boolean(firebaseUser)}
        musicEnabled={musicEnabled}
        sfxEnabled={sfxEnabled}
        onClose={() => setMenuOpen(false)}
        onSelectSection={(section) => {
          if (section === 'transactions') {
            setWithdrawalHubPage('history');
            setWithdrawalHubOpen(true);
            return;
          }
          if (section === 'messages') {
            void refreshMessages(activeAccountKeyRef.current);
            if (unreadMessages > 0) {
              handleMarkMessagesRead();
            }
          }
          setAccountSection(section);
        }}
        onWithdraw={() => {
          setWithdrawalHubPage('hub');
          setWithdrawalHubOpen(true);
        }}
        onDeposit={() => {
          setWithdrawalHubPage('scanner');
          setWithdrawalHubOpen(true);
        }}
        onLogout={() => {
          if (firebaseUser) {
            void handleSignOut();
          } else {
            setBootPhase('auth');
          }
        }}
        onToggleMusic={handleToggleMusic}
        onToggleSfx={handleToggleSfx}
        onOpenFair={() => {
          setSelectedFairRound(null);
          setFairOpen(true);
        }}
        onShare={() => {
          setShareMode('app');
          setShareOpen(true);
          void refreshReferralStats(activeAccountKey);
        }}
        isAdmin={isVerifiedAdmin}
        onOpenAdmin={() => setAdminOpen(true)}
      />

      <AdminPanelModal
        open={adminOpen}
        isSignedIn={Boolean(firebaseUser)}
        userEmail={firebaseUser?.email ?? null}
        onClose={() => setAdminOpen(false)}
        onSignIn={async () => {
          await signInWithGoogle();
        }}
        onNotify={pushWalletToast}
      />

      <DirectShareModal
        open={shareOpen}
        initialMode={shareMode}
        accountKey={activeAccountKey}
        referralConfig={referralStats.referralConfig}
        referralClickCount={referralStats.clickCount}
        referredCount={referralStats.referredCount}
        onClose={() => setShareOpen(false)}
        onNotify={pushWalletToast}
      />

      <AccountInfoModal
        section={accountSection}
        firebaseUser={firebaseUser}
        accountKey={activeAccountKey}
        wallet={wallet}
        myBets={myBets}
        referredBy={referralStats.referredBy}
        referredCount={referralStats.referredCount}
        recentReferrals={referralStats.recentReferrals}
        referralConfig={referralStats.referralConfig}
        referralClickCount={referralStats.clickCount}
        onSaveReferralConfig={handleSaveReferralConfig}
        messages={inboxMessages}
        onSendMessage={handleSendMessage}
        onMarkMessagesRead={handleMarkMessagesRead}
        onClose={() => setAccountSection(null)}
        onSignIn={() => void signInWithGoogle()}
        onSignOut={() => void handleSignOut()}
        onOpenDeposit={() => {
          setWithdrawalHubPage('scanner');
          setWithdrawalHubOpen(true);
        }}
        onOpenWithdraw={() => {
          setWithdrawalHubPage('hub');
          setWithdrawalHubOpen(true);
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AviatorDeckApp />
    </ErrorBoundary>
  );
}
