export type BootPhase = 'auth' | 'loading' | 'game';

export type BootEvent =
  | 'AUTHENTICATED'
  | 'SESSION_RESTORED'
  | 'LOADING_COMPLETE'
  | 'SIGNED_OUT';

export function getInitialBootPhase(search: string): BootPhase {
  try {
    const params = new URLSearchParams(search);
    if (params.get('autostart') === '1') {
      return 'game';
    }
  } catch {
    // Default to showing the Login screen first on malformed query strings
  }
  return 'auth';
}

export function transitionBootPhase(current: BootPhase, event: BootEvent): BootPhase {
  switch (event) {
    case 'AUTHENTICATED':
      return current === 'auth' ? 'loading' : current;
    case 'SESSION_RESTORED':
      return current === 'auth' ? 'game' : current;
    case 'LOADING_COMPLETE':
      return current === 'loading' ? 'game' : current;
    case 'SIGNED_OUT':
      return 'auth';
    default:
      return current;
  }
}

export function shouldAutoEnterGame(params: {
  hasUser: boolean;
  explicitlySignedOut: boolean;
  bootPhase: BootPhase;
}): boolean {
  return params.hasUser && !params.explicitlySignedOut && params.bootPhase === 'auth';
}

export function shouldMountGameSurface(phase: BootPhase): boolean {
  return phase === 'loading' || phase === 'game';
}

export function shouldAllowFirestoreBalanceWrite(params: {
  emailVerified: boolean;
  firestoreLoaded: boolean;
  incomingBalance: number;
  knownBalance: number;
  source?: 'identify' | 'mutation' | 'sync' | 'logout';
}): boolean {
  if (params.source === 'identify' || params.source === 'logout' || params.source === 'sync') {
    return false;
  }
  if (!params.firestoreLoaded) return false;
  // Never overwrite a positive known balance with zero during a non-mutation sync
  if (params.incomingBalance <= 0 && params.knownBalance > 0 && params.source !== 'mutation') {
    return false;
  }
  return true;
}
