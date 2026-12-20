import { onAuthStateChanged, type User } from 'firebase/auth';
import { HelpCircle, History, Menu, Volume2, VolumeX, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccountInfoModal } from './components/AccountInfoModal';
import { AccountMenuDrawer, type AccountSection } from './components/AccountMenuDrawer';
import { AviatorCanvas } from './components/AviatorCanvas';
import { AviatorLoadingPage } from './components/AviatorLoadingPage';
import { BettingPanel } from './components/BettingPanel';
import { CashierModal, type DepositRecord } from './components/CashierModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveBetsFeed } from './components/LiveBetsFeed';
import { ProvablyFairModal } from './components/ProvablyFairModal';
import {
  WithdrawalHub,
  type DirectWithdrawalPayload,
  type WithdrawalHubPage,
} from './components/WithdrawalHub';
import { AnimatedInrBalance } from './components/withdrawal/AnimatedInrBalance';
import {
  auth,
  initGoogleOneTap,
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
import { getMultiplierTier } from './shared/aviatorMath';
import { extractReferralCodeFromSearch } from './shared/referralLogic';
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
  totalBetsCount: 284,
  cashedOutCount: 0,
  totalWinUsd: 0,
};

function getHistoryTextClass(mult: number): string {
  const tier = getMultiplierTier(mult);
  if (tier === 'epic' || tier === 'high') {
    return 'text-[#EC4899]';
  }
  if (tier === 'medium') {
    return 'text-[#A855F7]';
  }
  return 'text-[#38BDF8]';
}

function AviatorDeckApp() {
  const [guestSessionId] = useState<string>(() => getOrCreateGuestSessionId());
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [round, setRound] = useState<PublicRoundState>(DEFAULT_ROUND);
  const [history, setHistory] = useState<RoundHistoryItem[]>([]);
  const [liveBets, setLiveBets] = useState<LiveBetEntry[]>([]);
  const [previousRoundBets, setPreviousRoundBets] = useState<LiveBetEntry[]>([]);
  const [myBets, setMyBets] = useState<SettledBetRecord[]>([]);
  const [lobbyStats, setLobbyStats] = useState<RoundLobbyStats>(DEFAULT_LOBBY_STATS);
  const [wallet, setWallet] = useState<WalletSummary>(DEFAULT_WALLET);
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

  const [muted, setMuted] = useState(false);
  const [musicEnabled, setMusicEnabled] = useState(true);
  const [sfxEnabled, setSfxEnabled] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);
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
  }>({
    referredBy: null,
    referredCount: 0,
    recentReferrals: [],
  });
  const [showSplash, setShowSplash] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('autostart') !== '1';
    } catch {
      return true;
    }
  });
  const handleSplashComplete = useCallback(() => {
    setShowSplash(false);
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
  const wsRef = useRef<WebSocket | null>(null);
  const queuedBetsRef = useRef(queuedBets);
  const prevPhaseRef = useRef(round.phase);
  const currentSeedHashRef = useRef(round.serverSeedHash);

  useEffect(() => {
    activeAccountKeyRef.current = activeAccountKey;
  }, [activeAccountKey]);

  useEffect(() => {
    firebaseUserRef.current = firebaseUser;
  }, [firebaseUser]);

  useEffect(() => {
    queuedBetsRef.current = queuedBets;
  }, [queuedBets]);

  useEffect(() => {
    currentSeedHashRef.current = round.serverSeedHash;
  }, [round.serverSeedHash]);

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
      const res = await fetch('/api/cashier/state', {
        headers: { 'x-session-id': accountKey },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.wallet) setWallet(data.wallet);
      if (Array.isArray(data.paymentMethods)) setPaymentMethods(data.paymentMethods);
      if (Array.isArray(data.withdrawals)) setWithdrawals(data.withdrawals);
      if (Array.isArray(data.depositRequests) && data.depositRequests.length > 0) {
        setDepositRequests(data.depositRequests);
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  const refreshMessages = useCallback(async (accountKey: string) => {
    try {
      const res = await fetch('/api/messages', {
        headers: { 'x-session-id': accountKey },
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
      const res = await fetch('/api/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-session-id': activeAccountKeyRef.current,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Could not send message');
      }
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
    void fetch('/api/messages/mark-read', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKeyRef.current,
      },
      body: JSON.stringify({}),
    }).catch(() => {
      // Ignore transient network errors
    });
  }, []);

  const refreshReferralStats = useCallback(async (accountKey: string) => {
    try {
      const res = await fetch('/api/referrals/me', {
        headers: { 'x-session-id': accountKey },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok) {
        setReferralStats({
          referredBy: typeof data.referredBy === 'string' ? data.referredBy : null,
          referredCount: typeof data.referredCount === 'number' ? data.referredCount : 0,
          recentReferrals: Array.isArray(data.recentReferrals) ? data.recentReferrals : [],
        });
      }
    } catch {
      // Ignore transient network errors
    }
  }, []);

  useEffect(() => {
    try {
      const code = extractReferralCodeFromSearch(window.location.search);
      if (code) {
        window.localStorage.setItem('aerovault_ref_code_v1', code);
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
          const displayName =
            firebaseUserRef.current?.displayName ||
            firebaseUserRef.current?.email?.split('@')[0] ||
            'Pilot Guest';
          const res = await fetch('/api/referrals/apply', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-session-id': activeAccountKey,
            },
            body: JSON.stringify({ code: pendingCode, displayName }),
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
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        const [{ wallet: fsWallet, pinHash }, bundle] = await Promise.all([
          ensureUserWalletDocs(user),
          fetchUserAccountBundle(user.uid),
        ]);
        setWallet(fsWallet);
        if (bundle.paymentMethods.length > 0) {
          setPaymentMethods(bundle.paymentMethods);
        }
        setWithdrawals(bundle.withdrawals);
        if (bundle.bets.length > 0) {
          setMyBets(bundle.bets);
        }
        if (bundle.depositRequests.length > 0) {
          setDepositRequests(bundle.depositRequests);
        }

        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'session:identify',
              accountKey: user.uid,
              displayName: user.displayName || user.email?.split('@')[0] || 'Pilot',
              pinHash,
            })
          );
        }
      } else {
        void refreshServerCashier(guestSessionId);
      }
    });
    return unsub;
  }, [guestSessionId, refreshServerCashier]);

  useEffect(() => {
    gameBooster.start();
    return () => {
      gameBooster.stop();
    };
  }, []);

  useEffect(() => {
    if (!authReady || firebaseUser) return;
    return initGoogleOneTap({
      onError: () => {
        // Fallback Google sign-in button remains available
      },
    });
  }, [authReady, firebaseUser]);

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

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws?sessionId=${encodeURIComponent(
        activeAccountKeyRef.current
      )}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        gameBooster.reportWsState({ bufferedBytes: ws.bufferedAmount, reconnecting: false });
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as ServerWsMessage;
          if (msg.type === 'init') {
            setRound(msg.round);
            setHistory(msg.history);
            setLiveBets(msg.liveBets);
            setPreviousRoundBets(msg.previousBets);
            setLobbyStats(msg.stats);
            setWallet(msg.wallet);
            void refreshServerCashier(activeAccountKeyRef.current);
            void refreshMessages(activeAccountKeyRef.current);
          } else if (msg.type === 'round:state') {
            setRound(msg.round);
            if (msg.history) {
              setHistory(msg.history);
            }
            if (msg.stats) {
              setLobbyStats(msg.stats);
            }
            if (msg.previousBets) {
              setPreviousRoundBets(msg.previousBets);
            }
            if (prevPhaseRef.current !== msg.round.phase) {
              if (msg.round.phase === 'flying') {
                soundFx.playTakeoff();
              } else if (msg.round.phase === 'crashed') {
                soundFx.playCrash();
              }
              prevPhaseRef.current = msg.round.phase;
            }
          } else if (msg.type === 'round:tick') {
            setRound((prev) =>
              prev.roundId === msg.roundId
                ? { ...prev, multiplier: msg.multiplier, elapsedMs: msg.elapsedMs }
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
                return [...nextAdd, ...prev].slice(0, 40);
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
              setMyBets((prev) =>
                prev.some((p) => p.id === wonRec.id) ? prev : [wonRec, ...prev].slice(0, 40)
              );
              const user = firebaseUserRef.current;
              if (user) {
                void saveBetRecordToFirestore(user.uid, wonRec);
              }
            }
          } else if (msg.type === 'wallet:update') {
            setWallet(msg.wallet);
            const user = firebaseUserRef.current;
            if (user) {
              void syncWalletBalanceToFirestore(user.uid, msg.wallet);
            }
          } else if (msg.type === 'deposit:verified') {
            setWallet(msg.wallet);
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
          } else if (msg.type === 'messages:sync') {
            setInboxMessages(msg.messages);
            try {
              window.localStorage.setItem('aerovault_messages_v1', JSON.stringify(msg.messages));
            } catch {
              // Ignore storage errors
            }
          } else if (msg.type === 'error') {
            setToastError(msg.message);
            setTimeout(() => setToastError(null), 4000);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (!closed) {
          gameBooster.reportWsState({ reconnecting: true, incrementReconnect: true });
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [refreshServerCashier]);

  const sendWs = useCallback((payload: unknown) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
      gameBooster.reportWsState({
        bufferedBytes: wsRef.current.bufferedAmount,
        reconnecting: false,
      });
    } else {
      gameBooster.reportWsState({ reconnecting: true });
      setToastError('Reconnecting to live flight server...');
    }
  }, []);

  const handlePlaceBet = useCallback(
    (panelIndex: 0 | 1, amount: number, autoCashout: number | null) => {
      soundFx.playBetLock();
      const playerName =
        firebaseUser?.displayName || firebaseUser?.email?.split('@')[0] || 'Pilot Guest';
      sendWs({
        type: 'bet:place',
        panelIndex,
        amount,
        autoCashout,
        playerName,
      });
    },
    [firebaseUser, sendWs]
  );

  useEffect(() => {
    if (round.phase !== 'betting') return;
    const q = queuedBetsRef.current;
    if (q[0] || q[1]) {
      if (q[0]) handlePlaceBet(0, q[0].amount, q[0].autoCashout);
      if (q[1]) handlePlaceBet(1, q[1].amount, q[1].autoCashout);
      setQueuedBets({ 0: null, 1: null });
    }
  }, [round.phase, round.roundId, handlePlaceBet]);

  const handleCancelBet = useCallback(
    (panelIndex: 0 | 1) => {
      sendWs({ type: 'bet:cancel', panelIndex });
    },
    [sendWs]
  );

  const handleCashout = useCallback(
    (panelIndex: 0 | 1) => {
      sendWs({ type: 'bet:cashout', panelIndex });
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
    const res = await fetch('/api/cashier/deposit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKey,
      },
      body: JSON.stringify({ amount }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Deposit failed');
    setWallet(data.wallet);
    if (firebaseUser) {
      await syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet);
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
    const res = await fetch('/api/cashier/payment-methods', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not save destination');
    setPaymentMethods(data.paymentMethods);
    if (firebaseUser) {
      await savePaymentMethodToFirestore(firebaseUser.uid, data.paymentMethod);
    }
    return data.paymentMethod;
  };

  const handleDeletePaymentMethod = async (methodId: string) => {
    setPaymentMethods((prev) => prev.filter((m) => m.id !== methodId));
    if (firebaseUser) {
      await deletePaymentMethodFromFirestore(firebaseUser.uid, methodId);
    }
  };

  const handleSubmitWithdrawal = async (payload: {
    methodId: string;
    amount: number;
    pin?: string;
  }): Promise<WithdrawalRecord> => {
    const res = await fetch('/api/cashier/withdraw', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Withdrawal request failed');
    setWallet(data.wallet);
    setWithdrawals(data.withdrawals);
    if (firebaseUser) {
      await Promise.all([
        syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet),
        saveWithdrawalToFirestore(firebaseUser.uid, data.withdrawal),
      ]);
    }
    return data.withdrawal;
  };

  const handleSubmitDirectWithdrawal = async (
    payload: DirectWithdrawalPayload
  ): Promise<WithdrawalRecord> => {
    const res = await fetch('/api/cashier/withdraw/direct', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Withdrawal request failed');
    setWallet(data.wallet);
    if (Array.isArray(data.paymentMethods)) setPaymentMethods(data.paymentMethods);
    if (Array.isArray(data.withdrawals)) setWithdrawals(data.withdrawals);
    if (firebaseUser) {
      await savePaymentMethodToFirestore(firebaseUser.uid, data.paymentMethod).catch(() => {
        // Method may already exist in Firestore
      });
      await Promise.all([
        syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet),
        saveWithdrawalToFirestore(firebaseUser.uid, data.withdrawal),
      ]);
    }
    return data.withdrawal;
  };

  const handleSubmitQrDepositRequest = async (payload: {
    amount: number;
    utr: string;
  }): Promise<QrDepositRequestRecord> => {
    const res = await fetch('/api/cashier/deposit/qr-request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not submit UTR request');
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
      setWallet(data.wallet);
      if (firebaseUser) {
        await syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet);
      }
    }
    if (firebaseUser) {
      await saveDepositRequestToFirestore(firebaseUser.uid, data.depositRequest).catch(() => {
        // Non-fatal if doc already mirrored
      });
    }
    return data.depositRequest;
  };

  const handleValidateDepositRequest = async (depositId: string): Promise<QrDepositRequestRecord> => {
    const res = await fetch(`/api/cashier/deposit/${encodeURIComponent(depositId)}/validate`, {
      method: 'POST',
      headers: {
        'x-session-id': activeAccountKey,
      },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not validate deposit request');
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
      setWallet(data.wallet);
      if (firebaseUser) {
        await syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet);
      }
    }
    if (firebaseUser) {
      await updateDepositRequestStatusInFirestore(firebaseUser.uid, data.depositRequest).catch(() => {
        void saveDepositRequestToFirestore(firebaseUser.uid, data.depositRequest);
      });
    }
    return data.depositRequest;
  };

  const handleCancelWithdrawal = async (withdrawalId: string) => {
    const res = await fetch(`/api/cashier/withdrawals/${encodeURIComponent(withdrawalId)}/cancel`, {
      method: 'POST',
      headers: { 'x-session-id': activeAccountKey },
    });
    const data = await res.json();
    if (!res.ok) return;
    setWallet(data.wallet);
    setWithdrawals((prev) => prev.map((w) => (w.id === withdrawalId ? data.withdrawal : w)));
    if (firebaseUser) {
      await Promise.all([
        syncWalletBalanceToFirestore(firebaseUser.uid, data.wallet),
        updateWithdrawalStatusInFirestore(firebaseUser.uid, withdrawalId, 'cancelled'),
      ]);
    }
  };

  const handleUpdatePin = async (pin: string) => {
    const res = await fetch('/api/cashier/pin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-session-id': activeAccountKey,
      },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update PIN');
    setWallet(data.wallet);
    if (firebaseUser && data.pinHash) {
      await syncPinHashToFirestore(firebaseUser.uid, data.pinHash);
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundFx.setMuted(next);
    if (!next) {
      soundFx.unlock();
    }
  };

  const handleToggleMusic = () => {
    const next = !musicEnabled;
    setMusicEnabled(next);
    soundFx.setMusicEnabled(next);
  };

  const handleToggleSfx = () => {
    const next = !sfxEnabled;
    setSfxEnabled(next);
    soundFx.setSfxEnabled(next);
  };

  return (
    <div className="min-h-screen bg-[#0E0F12] text-zinc-100 flex flex-col">
      {showSplash && (
        <AviatorLoadingPage
          onComplete={handleSplashComplete}
          authReady={authReady}
          isSignedIn={Boolean(firebaseUser)}
          onGoogleSignIn={() => signInWithGoogle().then(() => undefined)}
        />
      )}
      {/* Classic Aviator Top Bar */}
      <header className="bg-[#141519] border-b border-[#23252C] px-3 sm:px-5 h-13 flex items-center justify-between gap-4 relative z-30">
        {/* Left: Italic Red Aviator Wordmark + Amber How to play? */}
        <div className="flex items-center gap-3 shrink-0">
          <a
            href="/"
            className="font-aviator-script text-[28px] leading-none font-bold italic tracking-tight text-[#E51937] drop-shadow-[0_1px_6px_rgba(229,25,55,0.28)] whitespace-nowrap shrink-0 select-none"
          >
            Aviator
          </a>
          <button
            type="button"
            onClick={() => {
              setSelectedFairRound(null);
              setFairOpen(true);
            }}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#D9820B] hover:bg-[#E59315] text-[#111215] text-xs font-bold whitespace-nowrap transition-colors"
          >
            <HelpCircle className="w-3.5 h-3.5" />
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
              onClick={() => (firebaseUser ? void signOutAccount() : void signInWithGoogle())}
              className="hover:text-white transition-colors whitespace-nowrap"
            >
              {firebaseUser ? 'Sign Out' : 'Google Sign In'}
            </button>
          )}
        </nav>

        {/* Right: Animated Balance INR + Audio + Hamburger Menu */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            data-testid="open-cashier-btn"
            onClick={() => {
              setWithdrawalHubPage('hub');
              setWithdrawalHubOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1B1C20] hover:bg-[#251A1D] border border-[#2B2D34] hover:border-[#E51937]/45 transition-colors whitespace-nowrap"
          >
            <AnimatedInrBalance
              value={wallet.balance}
              showSymbol={false}
              flashOnChange
              className="font-mono-tabular text-xs sm:text-sm font-bold text-[#22C55E]"
            />
            <span className="text-[11px] font-semibold text-zinc-400">INR</span>
          </button>

          <button
            type="button"
            aria-label={muted ? 'Unmute game audio' : 'Mute game audio'}
            title={muted ? 'Unmute Audio & Music' : 'Mute Audio & Music'}
            onClick={handleToggleMute}
            className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors ${
              muted
                ? 'bg-[#1B1C20] border-[#2B2D34] text-zinc-500 hover:text-zinc-300'
                : 'bg-[#1B1C20] border-[#2B2D34] text-emerald-400 hover:bg-[#25272E]'
            }`}
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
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

        {/* Recent Multiplier Strip + History Toggle matching Reference 1 */}
        <div className="flex items-center justify-between gap-2">
          <div
            aria-label="Recent Round Multipliers"
            className={`flex items-center gap-3 flex-1 px-1 ${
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
                className={`font-mono-tabular text-xs font-bold whitespace-nowrap shrink-0 hover:brightness-125 transition-all ${getHistoryTextClass(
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
        onValidateDepositRequest={handleValidateDepositRequest}
        sessionKey={activeAccountKey}
        userName={firebaseUser?.displayName ?? undefined}
        userEmail={firebaseUser?.email ?? undefined}
        onWalletUpdated={(nextWallet) => setWallet(nextWallet)}
      />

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
            void signOutAccount();
          } else {
            setAccountSection('profile');
          }
        }}
        onToggleMusic={handleToggleMusic}
        onToggleSfx={handleToggleSfx}
        onOpenFair={() => {
          setSelectedFairRound(null);
          setFairOpen(true);
        }}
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
        messages={inboxMessages}
        onSendMessage={handleSendMessage}
        onMarkMessagesRead={handleMarkMessagesRead}
        onClose={() => setAccountSection(null)}
        onSignIn={() => void signInWithGoogle()}
        onSignOut={() => void signOutAccount()}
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
