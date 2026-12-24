import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_DEMO_BALANCE,
  STORAGE_KEYS,
  getUserBalanceKey,
  getUserHistoryKey,
  type AppSettings,
  type BetRecord,
  type WalletActionResult,
  type WalletState,
} from '../shared/localPersistenceTypes';
import {
  loadAppSettings,
  loadBalanceSnapshot,
  loadBetHistory,
  saveAppSettings,
  saveBalanceSnapshot,
} from '../lib/storage';
import {
  cancelBetAction,
  cashOutAction,
  depositDemoCreditsAction,
  hydrateWalletState,
  placeBetAction,
  resetBalanceAction,
  settleLostBetAction,
} from '../lib/localWalletEngine';
import { useAuth } from './AuthContext';

export interface WalletContextValue {
  walletState: WalletState;
  balance: number;
  history: BetRecord[];
  settings: AppSettings;
  placeBet: (input: { roundId: string; panelIndex: 0 | 1; amount: number }) => WalletActionResult;
  cashOut: (input: { roundId: string; panelIndex: 0 | 1; multiplier: number }) => WalletActionResult;
  cancelBet: (input: { roundId: string; panelIndex: 0 | 1 }) => WalletActionResult;
  settleLostBet: (input: {
    roundId: string;
    panelIndex: 0 | 1;
    crashMultiplier?: number;
  }) => WalletActionResult;
  depositDemoCredits: (amount: number) => WalletActionResult;
  resetBalance: (nextAmount?: number) => WalletActionResult;
  updateSettings: (partial: Partial<AppSettings>) => AppSettings;
  syncExternalBalance: (balance: number) => void;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({
  children,
  fallbackUserId = 'guest',
  initialBalance = DEFAULT_DEMO_BALANCE,
}: {
  children: ReactNode;
  fallbackUserId?: string;
  initialBalance?: number;
}) {
  const { user } = useAuth();
  const activeUserId = user?.id || fallbackUserId;

  const [walletState, setWalletState] = useState<WalletState>(() =>
    hydrateWalletState(activeUserId, undefined, initialBalance)
  );
  const walletStateRef = useRef(walletState);
  walletStateRef.current = walletState;

  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());

  // Re-hydrate cleanly on account change (resets interrupted activeRoundBets safely)
  useEffect(() => {
    const next = hydrateWalletState(activeUserId, undefined, initialBalance);
    walletStateRef.current = next;
    setWalletState(next);
  }, [activeUserId, initialBalance]);

  // Cross-tab sync for balance, bet history, and UI preferences
  useEffect(() => {
    const balanceKey = getUserBalanceKey(activeUserId);
    const historyKey = getUserHistoryKey(activeUserId);

    const handleStorage = (event: StorageEvent) => {
      if (event.key === balanceKey || event.key === null) {
        const snap = loadBalanceSnapshot(activeUserId, undefined, initialBalance);
        setWalletState((prev) => ({
          ...prev,
          balance: snap.balance,
          updatedAt: snap.updatedAt,
        }));
      }
      if (event.key === historyKey || event.key === null) {
        const nextHistory = loadBetHistory(activeUserId);
        setWalletState((prev) => ({
          ...prev,
          history: nextHistory,
        }));
      }
      if (event.key === STORAGE_KEYS.SETTINGS || event.key === null) {
        setSettings(loadAppSettings());
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [activeUserId, initialBalance]);

  const placeBet = useCallback(
    (input: { roundId: string; panelIndex: 0 | 1; amount: number }) => {
      const result = placeBetAction(walletStateRef.current, input);
      walletStateRef.current = result.state;
      setWalletState(result.state);
      return result;
    },
    []
  );

  const cashOut = useCallback(
    (input: { roundId: string; panelIndex: 0 | 1; multiplier: number }) => {
      const result = cashOutAction(walletStateRef.current, input);
      walletStateRef.current = result.state;
      setWalletState(result.state);
      return result;
    },
    []
  );

  const cancelBet = useCallback((input: { roundId: string; panelIndex: 0 | 1 }) => {
    const result = cancelBetAction(walletStateRef.current, input);
    walletStateRef.current = result.state;
    setWalletState(result.state);
    return result;
  }, []);

  const settleLostBet = useCallback(
    (input: { roundId: string; panelIndex: 0 | 1; crashMultiplier?: number }) => {
      const result = settleLostBetAction(walletStateRef.current, input);
      walletStateRef.current = result.state;
      setWalletState(result.state);
      return result;
    },
    []
  );

  const depositDemoCredits = useCallback((amount: number) => {
    const result = depositDemoCreditsAction(walletStateRef.current, amount);
    walletStateRef.current = result.state;
    setWalletState(result.state);
    return result;
  }, []);

  const resetBalance = useCallback((nextAmount = DEFAULT_DEMO_BALANCE) => {
    const result = resetBalanceAction(walletStateRef.current, nextAmount);
    walletStateRef.current = result.state;
    setWalletState(result.state);
    return result;
  }, []);

  const updateSettings = useCallback((partial: Partial<AppSettings>) => {
    const next = saveAppSettings(partial);
    setSettings(next);
    return next;
  }, []);

  const syncExternalBalance = useCallback(
    (nextBalance: number) => {
      const snap = saveBalanceSnapshot(activeUserId, nextBalance);
      setWalletState((prev) => {
        const updated: WalletState = {
          ...prev,
          balance: snap.balance,
          updatedAt: snap.updatedAt,
        };
        walletStateRef.current = updated;
        return updated;
      });
    },
    [activeUserId]
  );

  const value = useMemo<WalletContextValue>(
    () => ({
      walletState,
      balance: walletState.balance,
      history: walletState.history,
      settings,
      placeBet,
      cashOut,
      cancelBet,
      settleLostBet,
      depositDemoCredits,
      resetBalance,
      updateSettings,
      syncExternalBalance,
    }),
    [
      walletState,
      settings,
      placeBet,
      cashOut,
      cancelBet,
      settleLostBet,
      depositDemoCredits,
      resetBalance,
      updateSettings,
      syncExternalBalance,
    ]
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error('useWallet must be used within a <WalletProvider>.');
  }
  return ctx;
}
