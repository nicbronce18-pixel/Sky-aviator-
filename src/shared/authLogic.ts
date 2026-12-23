export interface ParsedEmail {
  valid: boolean;
  email: string;
  error?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: string): ParsedEmail {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) {
    return {
      valid: false,
      email: '',
      error: 'Enter your email address.',
    };
  }

  // Reject pure phone numbers / digits-only inputs explicitly
  if (!cleaned.includes('@') && /^\+?[\d\s\-()]{6,}$/.test(cleaned)) {
    return {
      valid: false,
      email: '',
      error: 'Use your email address only (not a phone number).',
    };
  }

  if (cleaned.length > 160 || !EMAIL_PATTERN.test(cleaned)) {
    return {
      valid: false,
      email: '',
      error: 'Enter a valid email address (e.g. name@example.com).',
    };
  }

  return { valid: true, email: cleaned };
}

export function validatePassword(
  raw: string,
  mode: 'login' | 'register'
): { valid: boolean; password: string; error?: string } {
  const password = raw;
  if (!password) {
    return {
      valid: false,
      password: '',
      error: 'Enter your password.',
    };
  }
  if (mode === 'register' && password.length < 6) {
    return {
      valid: false,
      password: '',
      error: 'Password must be at least 6 characters.',
    };
  }
  if (password.length > 128) {
    return {
      valid: false,
      password: '',
      error: 'Password must be 128 characters or fewer.',
    };
  }
  return { valid: true, password };
}

export function validateEmailLoginRequest(input: {
  email: string;
  password: string;
}): {
  valid: boolean;
  email?: string;
  password?: string;
  error?: string;
} {
  const parsedEmail = normalizeEmail(input.email);
  if (!parsedEmail.valid) {
    return { valid: false, error: parsedEmail.error };
  }
  const parsedPassword = validatePassword(input.password, 'login');
  if (!parsedPassword.valid) {
    return { valid: false, error: parsedPassword.error };
  }
  return {
    valid: true,
    email: parsedEmail.email,
    password: parsedPassword.password,
  };
}

export function validateEmailRegisterRequest(input: {
  name: string;
  email: string;
  password: string;
  confirmPassword?: string;
}): {
  valid: boolean;
  name?: string;
  email?: string;
  password?: string;
  error?: string;
} {
  const cleanName = input.name.trim().replace(/\s+/g, ' ');
  if (cleanName.length < 2) {
    return { valid: false, error: 'Enter your full name (at least 2 characters).' };
  }
  if (cleanName.length > 60) {
    return { valid: false, error: 'Name must be 60 characters or fewer.' };
  }

  const parsedEmail = normalizeEmail(input.email);
  if (!parsedEmail.valid) {
    return { valid: false, error: parsedEmail.error };
  }

  const parsedPassword = validatePassword(input.password, 'register');
  if (!parsedPassword.valid) {
    return { valid: false, error: parsedPassword.error };
  }

  if (typeof input.confirmPassword === 'string' || input.confirmPassword === undefined) {
    if (!input.confirmPassword) {
      return { valid: false, error: 'Please confirm your password.' };
    }
    if (input.confirmPassword !== parsedPassword.password) {
      return { valid: false, error: 'Passwords do not match.' };
    }
  }

  return {
    valid: true,
    name: cleanName,
    email: parsedEmail.email,
    password: parsedPassword.password,
  };
}

export function mapFirebaseAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled in Firebase Authentication yet. Enable Email/Password in Firebase Console.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your details and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Login instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 6 characters.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact support.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/network-request-failed':
      return 'Network error. Check your internet connection and retry.';
    default:
      return err instanceof Error && err.message
        ? err.message.replace(/^Firebase:\s*/i, '')
        : 'Email authentication failed. Please try again.';
  }
}
