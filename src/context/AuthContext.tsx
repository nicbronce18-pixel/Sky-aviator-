import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  STORAGE_KEYS,
  type AuthSession,
  type PublicUser,
} from '../shared/localPersistenceTypes';
import {
  issueExternalSessionToken,
  loginLocalUser,
  logoutLocalSession,
  refreshLocalSession,
  registerLocalUser,
  restoreAuthSession,
  type AuthActionResult,
} from '../lib/auth';

export interface AuthContextValue {
  session: AuthSession | null;
  user: PublicUser | null;
  token: string | null;
  isAuthenticated: boolean;
  authInitialized: boolean;
  authExpiredNotice: string | null;
  register: (input: {
    username: string;
    password: string;
    displayName?: string;
  }) => Promise<AuthActionResult>;
  login: (input: { username: string; password: string }) => Promise<AuthActionResult>;
  logout: () => void;
  refreshSession: () => AuthActionResult;
  syncExternalIdentity: (user: {
    id: string;
    username: string;
    displayName: string;
  }) => AuthSession;
  clearAuthExpiredNotice: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [authInitialized, setAuthInitialized] = useState(false);
  const [authExpiredNotice, setAuthExpiredNotice] = useState<string | null>(null);

  // Restore and validate `aviator_auth_token_v1` immediately on app initialization
  useEffect(() => {
    const restored = restoreAuthSession();
    setSession(restored.session);
    if (restored.reason === 'expired') {
      setAuthExpiredNotice('Your session expired. Please sign in again.');
    } else if (restored.reason === 'malformed') {
      setAuthExpiredNotice('Your saved session was invalid and has been cleared.');
    }
    setAuthInitialized(true);
  }, []);

  // Cross-tab sync: reflect login, token refresh, or logout occurring in other tabs
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEYS.AUTH_TOKEN && event.key !== null) return;
      const restored = restoreAuthSession();
      setSession(restored.session);
      if (!restored.session) {
        if (restored.reason === 'expired') {
          setAuthExpiredNotice('Your session expired. Please sign in again.');
        } else {
          setAuthExpiredNotice(null);
        }
      } else {
        setAuthExpiredNotice(null);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const register = useCallback(
    async (input: { username: string; password: string; displayName?: string }) => {
      const result = await registerLocalUser(input);
      if (result.ok && result.session) {
        setSession(result.session);
        setAuthExpiredNotice(null);
      }
      return result;
    },
    []
  );

  const login = useCallback(async (input: { username: string; password: string }) => {
    const result = await loginLocalUser(input);
    if (result.ok && result.session) {
      setSession(result.session);
      setAuthExpiredNotice(null);
    }
    return result;
  }, []);

  const logout = useCallback(() => {
    logoutLocalSession();
    setSession(null);
    setAuthExpiredNotice(null);
  }, []);

  const refreshSession = useCallback(() => {
    const result = refreshLocalSession();
    if (result.ok && result.session) {
      setSession(result.session);
      setAuthExpiredNotice(null);
    } else {
      setSession(null);
      setAuthExpiredNotice(result.error || 'Your session expired. Please sign in again.');
    }
    return result;
  }, []);

  const syncExternalIdentity = useCallback(
    (identity: { id: string; username: string; displayName: string }) => {
      const nextSession = issueExternalSessionToken(identity);
      setSession(nextSession);
      setAuthExpiredNotice(null);
      return nextSession;
    },
    []
  );

  const clearAuthExpiredNotice = useCallback(() => {
    setAuthExpiredNotice(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      token: session?.token ?? null,
      isAuthenticated: Boolean(session?.isAuthenticated),
      authInitialized,
      authExpiredNotice,
      register,
      login,
      logout,
      refreshSession,
      syncExternalIdentity,
      clearAuthExpiredNotice,
    }),
    [
      session,
      authInitialized,
      authExpiredNotice,
      register,
      login,
      logout,
      refreshSession,
      syncExternalIdentity,
      clearAuthExpiredNotice,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an <AuthProvider>.');
  }
  return ctx;
}
