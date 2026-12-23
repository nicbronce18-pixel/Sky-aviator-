import { auth } from './firebase';

export class AuthRequestError extends Error {
  status: number;
  userMessage: string;

  constructor(status: number, userMessage: string, technicalMessage?: string) {
    super(technicalMessage || userMessage);
    this.name = 'AuthRequestError';
    this.status = status;
    this.userMessage = userMessage;
  }
}

export function toFriendlyPermissionMessage(status: number, fallback?: string): string {
  if (status === 401) {
    return 'Your session expired. Please sign in again to continue.';
  }
  if (status === 403) {
    return 'We could not verify access to your wallet right now. Please sign in again and retry.';
  }
  if (fallback && !/missing or insufficient permissions|permission-denied|jwt|bearer/i.test(fallback)) {
    return fallback;
  }
  return 'Unable to complete this wallet request right now. Please try again.';
}

async function resolveIdToken(forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) return '';
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return '';
  }
}

export interface AuthFetchOptions extends RequestInit {
  sessionKey?: string;
}

/**
 * Attaches a valid Firebase ID token (JWT) to wallet, history, deposit, withdrawal,
 * and notification requests. On HTTP 401 or 403, silently forces a token refresh
 * and retries exactly once before surfacing a clean, non-technical error message.
 */
export async function authFetch(
  input: string,
  options: AuthFetchOptions = {}
): Promise<Response> {
  const { sessionKey, headers: rawHeaders, ...rest } = options;

  const buildHeaders = (token: string): Headers => {
    const headers = new Headers(rawHeaders);
    const activeUid = auth.currentUser?.uid || sessionKey || '';
    if (activeUid && !headers.has('x-session-id')) {
      headers.set('x-session-id', activeUid);
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return headers;
  };

  let token = await resolveIdToken(false);
  let res = await fetch(input, {
    ...rest,
    headers: buildHeaders(token),
  });

  if ((res.status === 401 || res.status === 403) && auth.currentUser) {
    const refreshedToken = await resolveIdToken(true);
    if (refreshedToken && refreshedToken !== token) {
      token = refreshedToken;
      res = await fetch(input, {
        ...rest,
        headers: buildHeaders(token),
      });
    } else if (refreshedToken) {
      res = await fetch(input, {
        ...rest,
        headers: buildHeaders(refreshedToken),
      });
    }
  }

  return res;
}

/**
 * Helper for JSON wallet API requests that also translates raw 401/403 permission
 * failures into safe, user-friendly messages.
 */
export async function authFetchJson<T = Record<string, unknown>>(
  input: string,
  options: AuthFetchOptions = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await authFetch(input, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const serverMsg = typeof data.error === 'string' ? data.error : undefined;
    const message =
      res.status === 401 || res.status === 403
        ? toFriendlyPermissionMessage(res.status, serverMsg)
        : toFriendlyPermissionMessage(res.status, serverMsg);
    throw new AuthRequestError(res.status, message, serverMsg || message);
  }
  return data as T;
}
