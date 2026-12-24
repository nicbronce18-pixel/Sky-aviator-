import { useCallback, useEffect, useRef, useState } from 'react';
import { authFetch } from '../lib/authApi';
import {
  MAX_PAYMENT_POLL_ATTEMPTS,
  PAYMENT_BROADCAST_CHANNEL,
  PAYMENT_DRAFT_STORAGE_KEY,
  PAYMENT_SYNC_STORAGE_KEY,
  buildCleanedReturnUrl,
  computePollBackoffDelayMs,
  extractPaymentCallbackParams,
  generateIdempotencyKey,
  isFreshPaymentDraft,
  normalizeServerPaymentStatus,
  shouldAutoPollPaymentState,
  transitionPaymentState,
  type PaymentDraftRecord,
  type PaymentFlowState,
} from '../shared/paymentFlowLogic';
import type { WalletSummary } from '../shared/types';

export interface VerifiedPaymentResult {
  orderId: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  wallet?: WalletSummary;
}

interface PaymentSyncBroadcastMessage {
  type: 'payment_updated';
  orderId: string;
  state: PaymentFlowState;
  paymentId?: string | null;
  amountPaise?: number;
  currency?: string;
  wallet?: WalletSummary;
  ts: number;
}

function saveDraft(draft: PaymentDraftRecord | null): void {
  try {
    if (!draft) {
      window.sessionStorage.removeItem(PAYMENT_DRAFT_STORAGE_KEY);
      window.localStorage.removeItem(PAYMENT_DRAFT_STORAGE_KEY);
      return;
    }
    const serialized = JSON.stringify(draft);
    window.sessionStorage.setItem(PAYMENT_DRAFT_STORAGE_KEY, serialized);
    window.localStorage.setItem(PAYMENT_DRAFT_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function loadDraft(): PaymentDraftRecord | null {
  try {
    const raw =
      window.sessionStorage.getItem(PAYMENT_DRAFT_STORAGE_KEY) ||
      window.localStorage.getItem(PAYMENT_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isFreshPaymentDraft(parsed)) {
      saveDraft(null);
      return null;
    }
    return parsed;
  } catch {
    saveDraft(null);
    return null;
  }
}

function broadcastPaymentUpdate(message: PaymentSyncBroadcastMessage): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(PAYMENT_BROADCAST_CHANNEL);
      ch.postMessage(message);
      ch.close();
    }
  } catch {
    // Fallback to storage event below
  }
  try {
    window.localStorage.setItem(PAYMENT_SYNC_STORAGE_KEY, JSON.stringify(message));
  } catch {
    // Ignore storage errors
  }
}

export interface UsePaymentFlowOptions {
  sessionKey?: string;
  autoResumeOnMount?: boolean;
  onPaymentVerified?: (payload: VerifiedPaymentResult) => void;
}

export interface UsePaymentFlowReturn {
  state: PaymentFlowState;
  draft: PaymentDraftRecord | null;
  statusText: string | null;
  pollAttempt: number;
  isBusy: boolean;
  isChecking: boolean;
  createOrder: (input: {
    amountPaise: number;
    currency?: string;
    receipt?: string;
  }) => Promise<PaymentDraftRecord | null>;
  verifySignedPayment: (input: {
    orderId: string;
    paymentId: string;
    signature: string;
  }) => Promise<boolean>;
  checkStatusNow: (overrideOrderId?: string) => Promise<PaymentFlowState>;
  markAwaitingPayment: () => void;
  markCancelled: (message?: string) => void;
  markFailed: (message?: string) => void;
  resetFlow: () => void;
}

export function usePaymentFlow(options: UsePaymentFlowOptions = {}): UsePaymentFlowReturn {
  const { sessionKey, autoResumeOnMount = false, onPaymentVerified } = options;

  const [state, setState] = useState<PaymentFlowState>('idle');
  const [draft, setDraft] = useState<PaymentDraftRecord | null>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [pollAttempt, setPollAttempt] = useState(0);
  const [isChecking, setIsChecking] = useState(false);

  const stateRef = useRef<PaymentFlowState>(state);
  const draftRef = useRef<PaymentDraftRecord | null>(draft);
  const sessionKeyRef = useRef(sessionKey);
  const onVerifiedRef = useRef(onPaymentVerified);
  const inFlightCreateRef = useRef(false);
  const inFlightVerifyRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pollAttemptRef = useRef(0);
  const mountedRef = useRef(true);
  const idempotencyKeyRef = useRef<string | null>(null);
  const notifiedOrderIdsRef = useRef<Set<string>>(new Set());

  stateRef.current = state;
  draftRef.current = draft;
  sessionKeyRef.current = sessionKey;
  onVerifiedRef.current = onPaymentVerified;

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const updateState = useCallback((next: PaymentFlowState) => {
    if (!mountedRef.current) return;
    setState((prev) => {
      const resolved = transitionPaymentState(prev, next);
      stateRef.current = resolved;
      return resolved;
    });
  }, []);

  const updateDraft = useCallback((next: PaymentDraftRecord | null) => {
    draftRef.current = next;
    saveDraft(next);
    if (mountedRef.current) {
      setDraft(next);
    }
  }, []);

  const finalizeSucceeded = useCallback(
    (payload: {
      orderId: string;
      paymentId: string;
      amountPaise: number;
      currency: string;
      wallet?: WalletSummary;
      message?: string;
    }) => {
      clearPollTimer();
      saveDraft(null);
      idempotencyKeyRef.current = null;
      pollAttemptRef.current = 0;
      if (mountedRef.current) {
        setPollAttempt(0);
        setDraft(null);
        stateRef.current = 'succeeded';
        setState('succeeded');
        setStatusText(
          payload.message ||
            `Payment verified (${payload.paymentId}). Wallet balance updated.`
        );
      }

      if (!notifiedOrderIdsRef.current.has(payload.orderId)) {
        notifiedOrderIdsRef.current.add(payload.orderId);
        onVerifiedRef.current?.({
          orderId: payload.orderId,
          paymentId: payload.paymentId,
          amountPaise: payload.amountPaise,
          currency: payload.currency,
          wallet: payload.wallet,
        });
      }

      broadcastPaymentUpdate({
        type: 'payment_updated',
        orderId: payload.orderId,
        state: 'succeeded',
        paymentId: payload.paymentId,
        amountPaise: payload.amountPaise,
        currency: payload.currency,
        wallet: payload.wallet,
        ts: Date.now(),
      });
    },
    [clearPollTimer]
  );

  const checkStatusNow = useCallback(
    async (overrideOrderId?: string): Promise<PaymentFlowState> => {
      const targetOrderId = overrideOrderId || draftRef.current?.orderId;
      if (!targetOrderId || inFlightVerifyRef.current) {
        return stateRef.current;
      }

      inFlightVerifyRef.current = true;
      if (mountedRef.current) {
        setIsChecking(true);
      }

      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;

      try {
        const res = await authFetch(
          `/api/payments/${encodeURIComponent(targetOrderId)}/status`,
          {
            method: 'GET',
            sessionKey: sessionKeyRef.current,
            signal: controller.signal,
          }
        );

        const data = (await res.json().catch(() => ({}))) as {
          status?: string;
          verified?: boolean;
          orderId?: string;
          paymentId?: string | null;
          amountPaise?: number;
          currency?: string;
          wallet?: WalletSummary;
          error?: string;
          message?: string;
        };

        if (!res.ok) {
          if (res.status === 404) {
            saveDraft(null);
            updateDraft(null);
            updateState('failed');
            if (mountedRef.current) {
              setStatusText(data.error || 'Payment order was not found on the server.');
            }
            return 'failed';
          }
          if (res.status === 401 || res.status === 403) {
            updateState('pending');
            if (mountedRef.current) {
              setStatusText('Session check needed. Please sign in and tap Check Status.');
            }
            return 'pending';
          }
          updateState('pending');
          if (mountedRef.current) {
            setStatusText(
              data.error || 'Temporarily unable to confirm payment. Will retry automatically.'
            );
          }
          return 'pending';
        }

        const nextStatus = normalizeServerPaymentStatus(data.status);
        if (nextStatus === 'succeeded' && data.verified) {
          finalizeSucceeded({
            orderId: data.orderId || targetOrderId,
            paymentId: data.paymentId || 'verified',
            amountPaise: Number(data.amountPaise || draftRef.current?.amountPaise || 0),
            currency: String(data.currency || draftRef.current?.currency || 'INR'),
            wallet: data.wallet,
          });
          return 'succeeded';
        }

        if (nextStatus === 'failed') {
          clearPollTimer();
          saveDraft(null);
          idempotencyKeyRef.current = null;
          updateState('failed');
          if (mountedRef.current) {
            setStatusText(data.message || data.error || 'Payment failed. No balance was credited.');
          }
          broadcastPaymentUpdate({
            type: 'payment_updated',
            orderId: targetOrderId,
            state: 'failed',
            ts: Date.now(),
          });
          return 'failed';
        }

        if (nextStatus === 'cancelled') {
          clearPollTimer();
          saveDraft(null);
          idempotencyKeyRef.current = null;
          updateState('cancelled');
          if (mountedRef.current) {
            setStatusText(data.message || 'Payment expired or was cancelled.');
          }
          broadcastPaymentUpdate({
            type: 'payment_updated',
            orderId: targetOrderId,
            state: 'cancelled',
            ts: Date.now(),
          });
          return 'cancelled';
        }

        updateState('pending');
        if (draftRef.current) {
          updateDraft({
            ...draftRef.current,
            state: 'pending',
            updatedAt: Date.now(),
          });
        }
        if (mountedRef.current) {
          setStatusText(
            data.message ||
              'Waiting for gateway confirmation. You can keep using the app or tap Check Status.'
          );
        }
        return 'pending';
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          return stateRef.current;
        }
        updateState('pending');
        if (mountedRef.current) {
          setStatusText('Connection interrupted while checking payment status. Tap Check Status to retry.');
        }
        return 'pending';
      } finally {
        inFlightVerifyRef.current = false;
        if (mountedRef.current) {
          setIsChecking(false);
        }
      }
    },
    [clearPollTimer, finalizeSucceeded, updateDraft, updateState]
  );

  const verifySignedPayment = useCallback(
    async (input: {
      orderId: string;
      paymentId: string;
      signature: string;
    }): Promise<boolean> => {
      if (inFlightVerifyRef.current) return false;
      inFlightVerifyRef.current = true;
      clearPollTimer();
      updateState('verifying');
      if (mountedRef.current) {
        setIsChecking(true);
        setStatusText('Verifying payment with server…');
      }

      try {
        const res = await authFetch('/api/verify-payment', {
          method: 'POST',
          sessionKey: sessionKeyRef.current,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            razorpay_order_id: input.orderId,
            razorpay_payment_id: input.paymentId,
            razorpay_signature: input.signature,
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          verified?: boolean;
          code?: string;
          error?: string;
          wallet?: WalletSummary;
        };

        // Handle webhook race / already-verified idempotently as success
        if ((res.ok && data.verified) || (res.status === 409 && data.code === 'ALREADY_VERIFIED')) {
          finalizeSucceeded({
            orderId: input.orderId,
            paymentId: input.paymentId,
            amountPaise: Number(draftRef.current?.amountPaise || 0),
            currency: String(draftRef.current?.currency || 'INR'),
            wallet: data.wallet,
          });
          return true;
        }

        if (res.status >= 500 || res.status === 408) {
          updateState('pending');
          if (mountedRef.current) {
            setStatusText(
              'Gateway verification is taking longer than expected. We will keep checking automatically.'
            );
          }
          return false;
        }

        updateState('failed');
        saveDraft(null);
        idempotencyKeyRef.current = null;
        if (mountedRef.current) {
          setStatusText(
            data.error || 'Payment verification could not be completed. No balance was credited.'
          );
        }
        return false;
      } catch {
        updateState('pending');
        if (mountedRef.current) {
          setStatusText(
            'Network interrupted while verifying payment. Returning to check status automatically…'
          );
        }
        return false;
      } finally {
        inFlightVerifyRef.current = false;
        if (mountedRef.current) {
          setIsChecking(false);
        }
      }
    },
    [clearPollTimer, finalizeSucceeded, updateState]
  );

  const createOrder = useCallback(
    async (input: {
      amountPaise: number;
      currency?: string;
      receipt?: string;
    }): Promise<PaymentDraftRecord | null> => {
      if (inFlightCreateRef.current) return null;
      inFlightCreateRef.current = true;
      clearPollTimer();

      const currency = (input.currency || 'INR').toUpperCase();
      const idempotencyKey = idempotencyKeyRef.current || generateIdempotencyKey('rzp');
      idempotencyKeyRef.current = idempotencyKey;

      stateRef.current = 'creating_order';
      if (mountedRef.current) {
        setState('creating_order');
        setStatusText(null);
        setPollAttempt(0);
      }
      pollAttemptRef.current = 0;

      try {
        const res = await authFetch('/api/create-order', {
          method: 'POST',
          sessionKey: sessionKeyRef.current,
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            amount: input.amountPaise,
            currency,
            receipt: input.receipt,
            idempotencyKey,
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          order_id?: string;
          amount?: number;
          currency?: string;
          key_id?: string;
          mode?: 'live' | 'test';
          error?: string;
        };

        if (!res.ok || !data.order_id) {
          updateState('failed');
          if (mountedRef.current) {
            setStatusText(data.error || 'Could not create payment order. Please try again.');
          }
          return null;
        }

        const envKeyId =
          typeof import.meta.env.VITE_RAZORPAY_KEY_ID === 'string'
            ? import.meta.env.VITE_RAZORPAY_KEY_ID.trim()
            : '';
        const keyId = (typeof data.key_id === 'string' && data.key_id.trim()) || envKeyId;

        if (!keyId) {
          updateState('failed');
          if (mountedRef.current) {
            setStatusText('Razorpay Key ID is not configured on the server yet.');
          }
          return null;
        }

        const now = Date.now();
        const nextDraft: PaymentDraftRecord = {
          orderId: String(data.order_id),
          idempotencyKey,
          amountPaise: Number(data.amount || input.amountPaise),
          currency: String(data.currency || currency),
          receipt: input.receipt,
          keyId,
          mode: data.mode === 'live' || keyId.startsWith('rzp_live_') ? 'live' : 'test',
          state: 'awaiting_payment',
          createdAt: now,
          updatedAt: now,
        };

        updateDraft(nextDraft);
        updateState('awaiting_payment');
        return nextDraft;
      } catch {
        updateState('failed');
        if (mountedRef.current) {
          setStatusText('Network error while starting checkout. Please retry.');
        }
        return null;
      } finally {
        inFlightCreateRef.current = false;
      }
    },
    [clearPollTimer, updateDraft, updateState]
  );

  // Auto-detect redirect callbacks & reload mid-verification safely (URL cleanup without reload)
  useEffect(() => {
    if (!autoResumeOnMount || typeof window === 'undefined') return;

    const callback = extractPaymentCallbackParams(window.location.search, window.location.hash);
    if (callback.hasCallback) {
      const cleaned = buildCleanedReturnUrl(window.location.href);
      window.history.replaceState({}, '', cleaned);
    }

    const savedDraft = loadDraft();
    if (callback.orderId && callback.paymentId && callback.signature) {
      const mergedDraft: PaymentDraftRecord = savedDraft || {
        orderId: callback.orderId,
        idempotencyKey: generateIdempotencyKey('cb'),
        amountPaise: 0,
        currency: 'INR',
        state: 'verifying',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      updateDraft({ ...mergedDraft, orderId: callback.orderId, state: 'verifying' });
      void verifySignedPayment({
        orderId: callback.orderId,
        paymentId: callback.paymentId,
        signature: callback.signature,
      });
      return;
    }

    const targetOrderId = callback.orderId || savedDraft?.orderId;
    if (targetOrderId && (callback.hasCallback || (savedDraft && shouldAutoPollPaymentState(savedDraft.state)))) {
      if (savedDraft) {
        updateDraft({ ...savedDraft, state: 'pending' });
      }
      updateState('verifying');
      setStatusText('Checking payment status with server…');
      void checkStatusNow(targetOrderId);
    }
  }, [autoResumeOnMount, checkStatusNow, updateDraft, updateState, verifySignedPayment]);

  // Exponential-backoff polling while awaiting payment or verifying delayed webhooks
  useEffect(() => {
    clearPollTimer();
    if (!draft?.orderId || !shouldAutoPollPaymentState(state)) return;
    if (pollAttemptRef.current >= MAX_PAYMENT_POLL_ATTEMPTS) return;

    const delay = computePollBackoffDelayMs(pollAttemptRef.current);
    pollTimerRef.current = setTimeout(() => {
      pollAttemptRef.current += 1;
      if (mountedRef.current) {
        setPollAttempt(pollAttemptRef.current);
      }
      void checkStatusNow(draft.orderId);
    }, delay);

    return clearPollTimer;
  }, [state, draft?.orderId, pollAttempt, clearPollTimer, checkStatusNow]);

  // Visibility & focus listeners: re-verify immediately when user returns from UPI app / external tab
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return;
      if (draftRef.current?.orderId && shouldAutoPollPaymentState(stateRef.current)) {
        void checkStatusNow(draftRef.current.orderId);
      }
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [checkStatusNow]);

  // Cross-tab BroadcastChannel + localStorage event synchronization
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const applyRemote = (msg: PaymentSyncBroadcastMessage) => {
      if (!msg || msg.type !== 'payment_updated') return;
      if (draftRef.current && msg.orderId !== draftRef.current.orderId) return;
      if (msg.state === 'succeeded') {
        finalizeSucceeded({
          orderId: msg.orderId,
          paymentId: msg.paymentId || 'verified',
          amountPaise: Number(msg.amountPaise || draftRef.current?.amountPaise || 0),
          currency: String(msg.currency || draftRef.current?.currency || 'INR'),
          wallet: msg.wallet,
          message: 'Payment confirmed in another tab. Wallet balance updated.',
        });
      }
    };

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(PAYMENT_BROADCAST_CHANNEL);
        channel.onmessage = (ev) => applyRemote(ev.data as PaymentSyncBroadcastMessage);
      }
    } catch {
      channel = null;
    }

    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== PAYMENT_SYNC_STORAGE_KEY || !ev.newValue) return;
      try {
        applyRemote(JSON.parse(ev.newValue) as PaymentSyncBroadcastMessage);
      } catch {
        // Ignore malformed event payloads
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      channel?.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [finalizeSucceeded]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPollTimer();
      abortRef.current?.abort();
    };
  }, [clearPollTimer]);

  const markAwaitingPayment = useCallback(() => {
    updateState('awaiting_payment');
    if (draftRef.current) {
      updateDraft({ ...draftRef.current, state: 'awaiting_payment', updatedAt: Date.now() });
    }
  }, [updateDraft, updateState]);

  const markCancelled = useCallback(
    (message = 'Payment cancelled. No amount was charged.') => {
      clearPollTimer();
      updateState('pending');
      if (mountedRef.current) {
        setStatusText(message);
      }
      // Run one safe server verification check in case user paid via UPI right before closing
      if (draftRef.current?.orderId) {
        void checkStatusNow(draftRef.current.orderId);
      } else {
        updateState('cancelled');
      }
    },
    [checkStatusNow, clearPollTimer, updateState]
  );

  const markFailed = useCallback(
    (message = 'Payment failed. Please try another method.') => {
      clearPollTimer();
      idempotencyKeyRef.current = null;
      saveDraft(null);
      updateDraft(null);
      updateState('failed');
      if (mountedRef.current) {
        setStatusText(message);
      }
    },
    [clearPollTimer, updateDraft, updateState]
  );

  const resetFlow = useCallback(() => {
    clearPollTimer();
    abortRef.current?.abort();
    idempotencyKeyRef.current = null;
    pollAttemptRef.current = 0;
    saveDraft(null);
    updateDraft(null);
    stateRef.current = 'idle';
    if (mountedRef.current) {
      setPollAttempt(0);
      setState('idle');
      setStatusText(null);
    }
  }, [clearPollTimer, updateDraft]);

  return {
    state,
    draft,
    statusText,
    pollAttempt,
    isBusy: state === 'creating_order' || state === 'verifying',
    isChecking,
    createOrder,
    verifySignedPayment,
    checkStatusNow,
    markAwaitingPayment,
    markCancelled,
    markFailed,
    resetFlow,
  };
}
