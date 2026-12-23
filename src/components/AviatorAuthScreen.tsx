import { ArrowRight, ChevronLeft, Eye, EyeOff, Loader2, Lock, Mail, User } from 'lucide-react';
import React, { useState } from 'react';
import {
  loginWithEmail,
  registerWithEmail,
  requestPasswordReset,
} from '../lib/firebase';
import {
  mapFirebaseAuthError,
  normalizeEmail,
  validateEmailLoginRequest,
  validateEmailRegisterRequest,
} from '../shared/authLogic';

interface AviatorAuthScreenProps {
  initialMode?: 'login' | 'register';
  onAuthenticated: () => void;
}

export const AviatorAuthScreen: React.FC<AviatorAuthScreenProps> = ({
  initialMode = 'login',
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setError(null);
    setNotice(null);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);

    const check = validateEmailLoginRequest({ email, password });
    if (!check.valid || !check.email || !check.password) {
      setError(check.error || 'Enter a valid email and password.');
      return;
    }

    setBusy(true);
    try {
      await loginWithEmail(check.email, check.password);
      onAuthenticated();
    } catch (err) {
      setError(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);

    const check = validateEmailRegisterRequest({
      name: fullName,
      email,
      password,
      confirmPassword,
    });
    if (!check.valid || !check.name || !check.email || !check.password) {
      setError(check.error || 'Complete all fields with valid details.');
      return;
    }

    setBusy(true);
    try {
      await registerWithEmail(check.name, check.email, check.password);
      onAuthenticated();
    } catch (err) {
      setError(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    if (busy || resetBusy) return;
    setError(null);
    setNotice(null);

    const parsed = normalizeEmail(email);
    if (!parsed.valid) {
      setError(parsed.error || 'Enter your email address first to reset your password.');
      return;
    }

    setResetBusy(true);
    try {
      await requestPasswordReset(parsed.email);
      setNotice(`Password reset link sent to ${parsed.email}. Check your inbox.`);
    } catch (err) {
      setError(mapFirebaseAuthError(err));
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div
      data-testid="aviator-auth-screen"
      className="fixed inset-0 z-[100] bg-[#050507] flex items-stretch justify-center overflow-y-auto overscroll-y-contain"
    >
      {/* Subtle Desktop Full-Screen Blurred Backdrop matching the Login Poster */}
      <div aria-hidden="true" className="hidden sm:block pointer-events-none fixed inset-0 overflow-hidden">
        <img
          src="/assets/aistudio/Aviator_slot___Casino_games_73fd911b.jpeg"
          alt=""
          className="w-full h-full object-cover object-center scale-110 blur-2xl opacity-35"
        />
        <div className="absolute inset-0 bg-black/55" />
      </div>

      <div className="relative w-full max-w-[430px] min-h-full bg-[#050507] flex flex-col justify-between overflow-hidden sm:border-x sm:border-white/10 sm:shadow-[0_0_80px_rgba(229,25,55,0.28)]">
        {/* Attached Full-Bleed Login Background Poster */}
        <div aria-hidden="true" className="pointer-events-none select-none absolute inset-0 overflow-hidden bg-[#050507]">
          <img
            src="/assets/aistudio/Aviator_slot___Casino_games_73fd911b.jpeg"
            alt=""
            className="w-full h-full object-contain object-top"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(5,5,7,0.04) 0%, rgba(5,5,7,0.10) 40%, rgba(5,5,7,0.62) 66%, rgba(5,5,7,0.88) 86%, rgba(5,5,7,0.94) 100%)',
            }}
          />
        </div>

        {/* Top Back Button (Register Screen) */}
        <div className="relative z-10 h-11 px-4 pt-3 flex items-center shrink-0">
          {mode === 'register' && (
            <button
              type="button"
              data-testid="auth-back-btn"
              aria-label="Back to Login"
              onClick={() => switchMode('login')}
              className="w-9 h-9 rounded-full bg-black/45 backdrop-blur-md flex items-center justify-center text-white hover:bg-black/65 transition-colors"
            >
              <ChevronLeft className="w-6 h-6 stroke-[2.2]" />
            </button>
          )}
        </div>

        {/* Main Content Stack anchored neatly in the lower half so top artwork shines clearly */}
        <div
          className={`relative z-10 flex-1 flex flex-col justify-end px-6 pb-8 ${
            mode === 'login' ? 'pt-[260px] sm:pt-[270px]' : 'pt-[190px] sm:pt-[205px]'
          }`}
        >
          {mode === 'login' ? (
            <form
              onSubmit={(e) => void handleLogin(e)}
              noValidate
              data-testid="auth-login-form"
              className="flex flex-col rounded-3xl bg-black/40 backdrop-blur-md border border-white/12 px-5 pt-5 pb-5 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
            >
              <div className="mb-5 text-left">
                <h2 className="font-display text-[34px] leading-tight font-extrabold text-white tracking-tight">
                  Login
                </h2>
                <p className="mt-1 text-[14px] text-zinc-200/90">
                  Don&apos;t have an account?{' '}
                  <button
                    type="button"
                    data-testid="auth-switch-to-register"
                    onClick={() => switchMode('register')}
                    className="font-bold text-[#F01536] hover:text-[#FF4D67] transition-colors"
                  >
                    Sign up
                  </button>
                </p>
              </div>

              <div className="space-y-3.5">
                <div className="flex items-center gap-3.5 h-[56px] rounded-full bg-[#111114]/82 border border-white/18 focus-within:border-[#F01536]/80 px-5 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors">
                  <Mail className="w-5 h-5 text-white shrink-0" />
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    data-testid="login-email-input"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError(null);
                      if (notice) setNotice(null);
                    }}
                    placeholder="Enter email address"
                    className="w-full min-w-0 bg-transparent text-[15px] text-white placeholder:text-zinc-400 focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-3.5 h-[56px] rounded-full bg-[#111114]/82 border border-white/18 focus-within:border-[#F01536]/80 px-5 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors">
                  <Lock className="w-5 h-5 text-white shrink-0" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    autoComplete="current-password"
                    data-testid="login-password-input"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Enter password"
                    className="w-full min-w-0 bg-transparent text-[15px] text-white placeholder:text-zinc-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((s) => !s)}
                    className="text-zinc-400 hover:text-white transition-colors shrink-0"
                  >
                    {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                  </button>
                </div>
              </div>

              <div className="mt-2.5 flex justify-end">
                <button
                  type="button"
                  data-testid="auth-forgot-password-btn"
                  disabled={busy || resetBusy}
                  onClick={() => void handleForgotPassword()}
                  className="text-xs font-semibold text-zinc-300 hover:text-white disabled:opacity-60 transition-colors"
                >
                  {resetBusy ? 'Sending reset link…' : 'Forgot password?'}
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  data-testid="auth-error-msg"
                  className="mt-3.5 rounded-2xl bg-[#E51937]/20 border border-[#F01536]/55 px-4 py-2.5 text-xs font-semibold text-[#FFB3BF] text-center"
                >
                  {error}
                </div>
              )}

              {notice && (
                <div
                  role="status"
                  data-testid="auth-notice-msg"
                  className="mt-3.5 rounded-2xl bg-emerald-500/18 border border-emerald-400/50 px-4 py-2.5 text-xs font-semibold text-emerald-200 text-center"
                >
                  {notice}
                </div>
              )}

              <button
                type="submit"
                data-testid="login-submit-btn"
                disabled={busy}
                className="mt-5 relative h-[56px] w-full rounded-full text-white font-display text-[19px] font-bold tracking-wide flex items-center justify-center gap-3 transition-all active:scale-[0.985] disabled:opacity-70"
                style={{
                  background:
                    'radial-gradient(ellipse at 50% 25%, #FF2442 0%, #D90B27 54%, #7D0313 100%)',
                  boxShadow:
                    '0 10px 30px rgba(229, 25, 55, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.28)',
                }}
              >
                {busy ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>Logging in…</span>
                  </>
                ) : (
                  <>
                    <span>Login</span>
                    <span className="w-7 h-7 rounded-full bg-black/28 border border-white/15 inline-flex items-center justify-center">
                      <ArrowRight className="w-4 h-4" />
                    </span>
                  </>
                )}
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => void handleRegister(e)}
              noValidate
              data-testid="auth-register-form"
              className="flex flex-col rounded-3xl bg-black/45 backdrop-blur-md border border-white/12 px-5 pt-5 pb-5 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
            >
              <div className="mb-4 text-center">
                <h2 className="font-display text-[30px] leading-tight font-extrabold text-white tracking-tight">
                  Create account
                </h2>
                <p className="mt-1 text-[13.5px] text-zinc-200/90">
                  Already have an account?{' '}
                  <button
                    type="button"
                    data-testid="auth-switch-to-login"
                    onClick={() => switchMode('login')}
                    className="font-bold text-[#F01536] hover:text-[#FF4D67] transition-colors"
                  >
                    Login
                  </button>
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex items-center gap-3.5 h-[54px] rounded-full bg-[#111114]/82 border border-white/18 focus-within:border-[#F01536]/80 px-5 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors">
                  <User className="w-5 h-5 text-white fill-white shrink-0" />
                  <input
                    type="text"
                    name="name"
                    autoComplete="name"
                    data-testid="register-name-input"
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Enter your name"
                    className="w-full min-w-0 bg-transparent text-[15px] text-white placeholder:text-zinc-400 focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-3.5 h-[54px] rounded-full bg-[#111114]/82 border border-white/18 focus-within:border-[#F01536]/80 px-5 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors">
                  <Mail className="w-5 h-5 text-white shrink-0" />
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    data-testid="register-email-input"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Enter email address"
                    className="w-full min-w-0 bg-transparent text-[15px] text-white placeholder:text-zinc-400 focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-3.5 h-[52px] rounded-full bg-[#111114]/82 border border-white/18 focus-within:border-[#F01536]/80 px-5 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors">
                  <Lock className="w-5 h-5 text-white shrink-0" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    autoComplete="new-password"
                    data-testid="register-password-input"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Create password (6+ chars)"
                    className="w-full min-w-0 bg-transparent text-[15px] text-white placeholder:text-zinc-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((s) => !s)}
                    className="text-zinc-400 hover:text-white transition-colors shrink-0"
                  >
                    {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                  </button>
                </div>

                <div
                  className={`flex items-center gap-3.5 h-[52px] rounded-full bg-[#111114]/82 border px-5 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors ${
                    confirmPassword.length > 0 && confirmPassword !== password
                      ? 'border-[#F01536]/90'
                      : 'border-white/18 focus-within:border-[#F01536]/80'
                  }`}
                >
                  <Lock className="w-5 h-5 text-white shrink-0" />
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    name="confirmPassword"
                    autoComplete="new-password"
                    data-testid="register-confirm-password-input"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Confirm password"
                    className="w-full min-w-0 bg-transparent text-[15px] text-white placeholder:text-zinc-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    onClick={() => setShowConfirmPassword((s) => !s)}
                    className="text-zinc-400 hover:text-white transition-colors shrink-0"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4.5 h-4.5" />
                    ) : (
                      <Eye className="w-4.5 h-4.5" />
                    )}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  data-testid="auth-error-msg"
                  className="mt-3.5 rounded-2xl bg-[#E51937]/20 border border-[#F01536]/55 px-4 py-2.5 text-xs font-semibold text-[#FFB3BF] text-center"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                data-testid="register-submit-btn"
                disabled={busy}
                className="mt-5 relative h-[54px] w-full rounded-full text-white font-display text-[18px] font-bold tracking-wide flex items-center justify-center gap-3 transition-all active:scale-[0.985] disabled:opacity-70"
                style={{
                  background:
                    'radial-gradient(ellipse at 50% 25%, #FF2442 0%, #D90B27 54%, #7D0313 100%)',
                  boxShadow:
                    '0 10px 30px rgba(229, 25, 55, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.28)',
                }}
              >
                {busy ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>Creating account…</span>
                  </>
                ) : (
                  <>
                    <span>Sign up</span>
                    <span className="w-7 h-7 rounded-full bg-black/28 border border-white/15 inline-flex items-center justify-center">
                      <ArrowRight className="w-4 h-4" />
                    </span>
                  </>
                )}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
