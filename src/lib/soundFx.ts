// Audio engine for uploaded Aviator background music, cashout chime, and flight FX
import {
  isAudioEnvironmentActive,
  shouldPlayBackgroundMusic,
  shouldPlaySoundEffect,
} from '../shared/audioFocusLogic';

const BGM_TRACK_URL =
  '/assets/aistudio/I_won_10_000.00_on_aviator_game._My_big_aviator_win__shorts__shortsfeed__aviatorshorts__bigwin_a8f175b2.wav';
const CASHOUT_SFX_URL = '/assets/aistudio/sound_f8e0fd9e.mp3';
const CRASH_SFX_URL = '/assets/aistudio/crash_4b976ef3.mp3';

// Measured from the uploaded WAV: 0.00-0.30s is silence, 7.75-11.71s fades out to silence.
// 0.88s to 5.45s is an exact 8-beat (2 full 4/4 bars at ~105.3 BPM) high-energy groove.
const LOOP_START_SEC = 0.88;
const LOOP_END_SEC = 5.45;
const LOOP_CROSSFADE_SEC = 0.08;
const BGM_VOLUME = 0.65;
const CASHOUT_SFX_GAIN = 1.0;
const CRASH_SFX_GAIN = 1.0;

class SoundFxEngine {
  private ctx: AudioContext | null = null;
  private sfxMasterGain: GainNode | null = null;
  private bgmMasterGain: GainNode | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private bgmLoopBuffer: AudioBuffer | null = null;
  private bgmRawBytes: ArrayBuffer | null = null;
  private bgmFetchPromise: Promise<ArrayBuffer | null> | null = null;
  private bgmDecodePromise: Promise<AudioBuffer | null> | null = null;
  private bgmStopTimer: ReturnType<typeof setTimeout> | null = null;
  private bgmWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lifecycleBound = false;

  private noiseBuffer: AudioBuffer | null = null;
  private bgmAudioFallback: HTMLAudioElement | null = null;
  private bgmFallbackPrimed = false;

  private cashoutBuffer: AudioBuffer | null = null;
  private cashoutRawBytes: ArrayBuffer | null = null;
  private cashoutFetchPromise: Promise<ArrayBuffer | null> | null = null;
  private cashoutDecodePromise: Promise<AudioBuffer | null> | null = null;
  private cashoutAudioFallback: HTMLAudioElement | null = null;

  private crashBuffer: AudioBuffer | null = null;
  private crashRawBytes: ArrayBuffer | null = null;
  private crashFetchPromise: Promise<ArrayBuffer | null> | null = null;
  private crashDecodePromise: Promise<AudioBuffer | null> | null = null;
  private crashAudioFallback: HTMLAudioElement | null = null;

  private muted = false;
  private musicEnabled = true;
  private sfxEnabled = true;
  private unlocked = false;
  private isFlyingPhase = false;
  private pageVisible = true;
  private windowFocused = true;
  private activeSfxNodes = new Set<HTMLAudioElement>();

  constructor() {
    if (typeof window !== 'undefined') {
      this.pageVisible = typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
      this.windowFocused =
        typeof document !== 'undefined' && typeof document.hasFocus === 'function'
          ? document.hasFocus()
          : true;
      this.bindLifecycleListeners();
      // Eagerly prefetch BGM WAV, cashout MP3, and crash MP3 bytes for instant playback
      void this.prefetchBgmBytes();
      void this.prefetchCashoutBytes();
      void this.prefetchCrashBytes();
    }
  }

  private bindLifecycleListeners(): void {
    if (this.lifecycleBound || typeof window === 'undefined') return;
    this.lifecycleBound = true;

    const resumeIfActive = () => {
      if (!this.isEnvironmentActive()) return;
      if (this.ctx && this.unlocked && !this.muted && (this.musicEnabled || this.sfxEnabled)) {
        if (this.ctx.state !== 'running') {
          void this.ctx.resume().catch(() => {});
        }
      }
      this.syncGains();
      this.syncBgmPlayback();
    };

    const pauseAllForInactive = (immediate = true) => {
      this.stopWatchdog();
      this.cancelPendingStop();
      this.stopWebAudioLoop(immediate);
      this.stopFallbackAudio(false);
      this.stopAllActiveSfx();

      if (this.ctx) {
        const now = this.ctx.currentTime;
        if (this.sfxMasterGain) {
          this.sfxMasterGain.gain.cancelScheduledValues(now);
          this.sfxMasterGain.gain.setValueAtTime(0, now);
        }
        if (this.bgmMasterGain) {
          this.bgmMasterGain.gain.cancelScheduledValues(now);
          this.bgmMasterGain.gain.setValueAtTime(0, now);
        }
        if (this.ctx.state === 'running') {
          void this.ctx.suspend().catch(() => {});
        }
      }
    };

    document.addEventListener('visibilitychange', () => {
      this.pageVisible = document.visibilityState === 'visible';
      if (this.pageVisible) {
        this.windowFocused =
          typeof document.hasFocus === 'function' ? document.hasFocus() : this.windowFocused;
        resumeIfActive();
      } else {
        pauseAllForInactive(true);
      }
    });

    window.addEventListener('blur', () => {
      this.windowFocused = false;
      pauseAllForInactive(true);
    });

    window.addEventListener('focus', () => {
      this.windowFocused = true;
      this.pageVisible = typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
      resumeIfActive();
    });

    window.addEventListener('pagehide', () => {
      this.pageVisible = false;
      this.windowFocused = false;
      pauseAllForInactive(true);
    });

    window.addEventListener('beforeunload', () => {
      this.pageVisible = false;
      this.windowFocused = false;
      pauseAllForInactive(true);
    });

    window.addEventListener('pageshow', () => {
      this.pageVisible = typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
      this.windowFocused =
        typeof document !== 'undefined' && typeof document.hasFocus === 'function'
          ? document.hasFocus()
          : true;
      resumeIfActive();
    });
  }

  private isEnvironmentActive(): boolean {
    return isAudioEnvironmentActive({
      pageVisible: this.pageVisible,
      windowFocused: this.windowFocused,
    });
  }

  private shouldPlayMusic(): boolean {
    return shouldPlayBackgroundMusic({
      pageVisible: this.pageVisible,
      windowFocused: this.windowFocused,
      muted: this.muted,
      musicEnabled: this.musicEnabled,
      sfxEnabled: this.sfxEnabled,
      isFlyingPhase: this.isFlyingPhase,
    });
  }

  private canPlaySfx(): boolean {
    return shouldPlaySoundEffect({
      pageVisible: this.pageVisible,
      windowFocused: this.windowFocused,
      muted: this.muted,
      sfxEnabled: this.sfxEnabled,
    });
  }

  private stopAllActiveSfx(): void {
    for (const node of this.activeSfxNodes) {
      node.muted = true;
      try {
        node.pause();
        node.currentTime = 0;
      } catch {
        // Ignore teardown errors
      }
    }
    this.activeSfxNodes.clear();

    if (this.cashoutAudioFallback) {
      this.cashoutAudioFallback.muted = true;
      try {
        this.cashoutAudioFallback.pause();
        this.cashoutAudioFallback.currentTime = 0;
      } catch {
        // Ignore teardown errors
      }
    }
    if (this.crashAudioFallback) {
      this.crashAudioFallback.muted = true;
      try {
        this.crashAudioFallback.pause();
        this.crashAudioFallback.currentTime = 0;
      } catch {
        // Ignore teardown errors
      }
    }
  }

  private prefetchBgmBytes(): Promise<ArrayBuffer | null> {
    if (this.bgmRawBytes) return Promise.resolve(this.bgmRawBytes);
    if (this.bgmFetchPromise) return this.bgmFetchPromise;
    if (typeof fetch === 'undefined') return Promise.resolve(null);

    this.bgmFetchPromise = fetch(BGM_TRACK_URL, { cache: 'force-cache' })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((bytes) => {
        if (bytes) {
          this.bgmRawBytes = bytes;
        }
        return bytes;
      })
      .catch(() => {
        this.bgmFetchPromise = null;
        return null;
      });
    return this.bgmFetchPromise;
  }

  private prefetchCashoutBytes(): Promise<ArrayBuffer | null> {
    if (this.cashoutRawBytes) return Promise.resolve(this.cashoutRawBytes);
    if (this.cashoutFetchPromise) return this.cashoutFetchPromise;
    if (typeof fetch === 'undefined') return Promise.resolve(null);

    this.cashoutFetchPromise = fetch(CASHOUT_SFX_URL, { cache: 'force-cache' })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((bytes) => {
        if (bytes) {
          this.cashoutRawBytes = bytes;
        }
        return bytes;
      })
      .catch(() => {
        this.cashoutFetchPromise = null;
        return null;
      });
    return this.cashoutFetchPromise;
  }

  private ensureCashoutBufferDecoded(): Promise<AudioBuffer | null> {
    if (this.cashoutBuffer) return Promise.resolve(this.cashoutBuffer);
    if (this.cashoutDecodePromise) return this.cashoutDecodePromise;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(null);

    this.cashoutDecodePromise = this.prefetchCashoutBytes()
      .then((bytes) => {
        if (!bytes) return null;
        return ctx.decodeAudioData(bytes.slice(0));
      })
      .then((decoded) => {
        if (decoded) {
          this.cashoutBuffer = decoded;
        }
        return decoded;
      })
      .catch(() => {
        this.cashoutDecodePromise = null;
        return null;
      });
    return this.cashoutDecodePromise;
  }

  private ensureCashoutFallback(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.cashoutAudioFallback) {
      const audio = new Audio(CASHOUT_SFX_URL);
      audio.preload = 'auto';
      audio.volume = 0.95;
      this.cashoutAudioFallback = audio;
    }
    return this.cashoutAudioFallback;
  }

  private prefetchCrashBytes(): Promise<ArrayBuffer | null> {
    if (this.crashRawBytes) return Promise.resolve(this.crashRawBytes);
    if (this.crashFetchPromise) return this.crashFetchPromise;
    if (typeof fetch === 'undefined') return Promise.resolve(null);

    this.crashFetchPromise = fetch(CRASH_SFX_URL, { cache: 'force-cache' })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((bytes) => {
        if (bytes) {
          this.crashRawBytes = bytes;
        }
        return bytes;
      })
      .catch(() => {
        this.crashFetchPromise = null;
        return null;
      });
    return this.crashFetchPromise;
  }

  private ensureCrashBufferDecoded(): Promise<AudioBuffer | null> {
    if (this.crashBuffer) return Promise.resolve(this.crashBuffer);
    if (this.crashDecodePromise) return this.crashDecodePromise;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(null);

    this.crashDecodePromise = this.prefetchCrashBytes()
      .then((bytes) => {
        if (!bytes) return null;
        return ctx.decodeAudioData(bytes.slice(0));
      })
      .then((decoded) => {
        if (decoded) {
          this.crashBuffer = decoded;
        }
        return decoded;
      })
      .catch(() => {
        this.crashDecodePromise = null;
        return null;
      });
    return this.crashDecodePromise;
  }

  private ensureCrashFallback(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.crashAudioFallback) {
      const audio = new Audio(CRASH_SFX_URL);
      audio.preload = 'auto';
      audio.volume = 0.95;
      this.crashAudioFallback = audio;
    }
    return this.crashAudioFallback;
  }

  private buildSeamlessLoopBuffer(ctx: AudioContext, decoded: AudioBuffer): AudioBuffer {
    const sr = decoded.sampleRate;
    const totalFrames = decoded.length;
    const startIdx = Math.min(Math.max(0, Math.floor(LOOP_START_SEC * sr)), totalFrames - 1);
    const endIdx = Math.min(Math.max(startIdx + 1, Math.floor(LOOP_END_SEC * sr)), totalFrames);
    const loopLen = endIdx - startIdx;
    const availableTail = totalFrames - endIdx;
    const fadeLen = Math.min(
      Math.floor(LOOP_CROSSFADE_SEC * sr),
      Math.floor(loopLen * 0.2),
      availableTail
    );

    const out = ctx.createBuffer(decoded.numberOfChannels, loopLen, sr);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const src = decoded.getChannelData(ch);
      const dst = out.getChannelData(ch);
      for (let i = 0; i < loopLen; i++) {
        dst[i] = src[startIdx + i];
      }
      // Equal-power crossfade the natural audio after LOOP_END into the start of the loop
      // so the wrap-around is completely gapless, click-free, and constant loudness.
      for (let i = 0; i < fadeLen; i++) {
        const t = i / fadeLen;
        const fadeIn = Math.sin(t * Math.PI * 0.5);
        const fadeOut = Math.cos(t * Math.PI * 0.5);
        dst[i] = src[startIdx + i] * fadeIn + src[endIdx + i] * fadeOut;
      }
    }
    return out;
  }

  private ensureBgmBufferDecoded(): Promise<AudioBuffer | null> {
    if (this.bgmLoopBuffer) return Promise.resolve(this.bgmLoopBuffer);
    if (this.bgmDecodePromise) return this.bgmDecodePromise;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(null);

    this.bgmDecodePromise = this.prefetchBgmBytes()
      .then((bytes) => {
        if (!bytes) return null;
        return ctx.decodeAudioData(bytes.slice(0));
      })
      .then((decoded) => {
        if (!decoded) return null;
        this.bgmLoopBuffer = this.buildSeamlessLoopBuffer(ctx, decoded);
        if (this.shouldPlayMusic()) {
          this.syncBgmPlayback();
        }
        return this.bgmLoopBuffer;
      })
      .catch(() => {
        this.bgmDecodePromise = null;
        return null;
      });
    return this.bgmDecodePromise;
  }

  private ensureBgmFallback(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.bgmAudioFallback) {
      const audio = new Audio(BGM_TRACK_URL);
      audio.loop = true;
      audio.preload = 'auto';
      audio.volume = BGM_VOLUME;
      audio.muted = true;

      // Keep fallback clamped inside the high-energy section so it never fades out
      audio.addEventListener('timeupdate', () => {
        if (!this.shouldPlayMusic() || this.bgmSource) return;
        if (audio.currentTime >= LOOP_END_SEC - 0.08 || audio.currentTime < LOOP_START_SEC - 0.08) {
          try {
            audio.currentTime = LOOP_START_SEC;
          } catch {
            // Ignore seek errors before metadata is ready
          }
        }
      });
      audio.addEventListener('ended', () => {
        if (!this.shouldPlayMusic() || this.bgmSource) return;
        try {
          audio.currentTime = LOOP_START_SEC;
        } catch {
          // Ignore seek errors
        }
        void audio.play().catch(() => {});
      });
      this.bgmAudioFallback = audio;
    }
    return this.bgmAudioFallback;
  }

  private ensureContext(allowWhenMuted = false): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!allowWhenMuted && this.muted) return null;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      const ctx = new AudioCtx();
      this.ctx = ctx;

      ctx.onstatechange = () => {
        if (ctx.state === 'running' && this.shouldPlayMusic()) {
          this.syncBgmPlayback();
        } else if (
          (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') &&
          this.unlocked &&
          this.shouldPlayMusic()
        ) {
          void ctx.resume().catch(() => {});
        }
      };

      const sfxGain = ctx.createGain();
      sfxGain.gain.value = !this.muted && this.sfxEnabled ? 0.85 : 0;
      sfxGain.connect(ctx.destination);
      this.sfxMasterGain = sfxGain;

      const bgmGain = ctx.createGain();
      bgmGain.gain.value = 0;
      bgmGain.connect(ctx.destination);
      this.bgmMasterGain = bgmGain;

      // Pre-build reusable 1.2s white-noise buffer for takeoff/crash whoosh FX
      const len = Math.floor(ctx.sampleRate * 1.2);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;

      void this.ensureBgmBufferDecoded();
      void this.ensureCashoutBufferDecoded();
      void this.ensureCrashBufferDecoded();
    }

    if (this.isEnvironmentActive() && this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private syncWatchdog(): void {
    if (this.shouldPlayMusic()) {
      if (!this.bgmWatchdogTimer) {
        this.bgmWatchdogTimer = setInterval(() => {
          if (!this.shouldPlayMusic()) {
            this.stopWatchdog();
            return;
          }
          if (this.ctx && this.unlocked && this.ctx.state !== 'running') {
            void this.ctx.resume().catch(() => {});
          }
          const webPlaying = Boolean(this.bgmSource && this.ctx?.state === 'running');
          const fbPlaying = Boolean(
            this.bgmAudioFallback &&
              !this.bgmAudioFallback.paused &&
              !this.bgmAudioFallback.muted
          );
          if (!webPlaying && !fbPlaying) {
            this.syncBgmPlayback();
          }
        }, 900);
      }
    } else {
      this.stopWatchdog();
    }
  }

  private stopWatchdog(): void {
    if (this.bgmWatchdogTimer) {
      clearInterval(this.bgmWatchdogTimer);
      this.bgmWatchdogTimer = null;
    }
  }

  private cancelPendingStop(): void {
    if (this.bgmStopTimer) {
      clearTimeout(this.bgmStopTimer);
      this.bgmStopTimer = null;
    }
  }

  private stopWebAudioLoop(immediate = false): void {
    const src = this.bgmSource;
    const ctx = this.ctx;
    const gain = this.bgmMasterGain;

    if (gain && ctx) {
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      if (immediate) {
        gain.gain.setValueAtTime(0, now);
      } else {
        gain.gain.setTargetAtTime(0, now, 0.035);
      }
    }

    if (!src) return;
    this.cancelPendingStop();

    const cleanup = () => {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
      try {
        src.disconnect();
      } catch {
        // Already disconnected
      }
      if (this.bgmSource === src) {
        this.bgmSource = null;
      }
    };

    if (immediate) {
      cleanup();
    } else {
      this.bgmStopTimer = setTimeout(() => {
        this.bgmStopTimer = null;
        if (!this.shouldPlayMusic()) {
          cleanup();
        }
      }, 150);
    }
  }

  private stopFallbackAudio(resetPosition = true): void {
    const fb = this.bgmAudioFallback;
    if (!fb) return;
    fb.muted = true;
    if (!fb.paused) {
      fb.pause();
    }
    if (resetPosition) {
      try {
        fb.currentTime = LOOP_START_SEC;
      } catch {
        // Ignore seek errors before metadata loads
      }
    }
  }

  private syncGains(): void {
    const ctx = this.ctx;
    const now = ctx?.currentTime ?? 0;
    if (ctx && this.sfxMasterGain) {
      const target = this.canPlaySfx() ? 0.85 : 0;
      this.sfxMasterGain.gain.setTargetAtTime(target, now, target > 0 ? 0.02 : 0.01);
    }
    if (ctx && this.bgmMasterGain) {
      const target = this.shouldPlayMusic() ? BGM_VOLUME : 0;
      this.bgmMasterGain.gain.cancelScheduledValues(now);
      this.bgmMasterGain.gain.setTargetAtTime(target, now, target > 0 ? 0.025 : 0.04);
    }
    if (this.bgmAudioFallback) {
      const useFallback = this.shouldPlayMusic() && !this.bgmSource;
      this.bgmAudioFallback.muted = !useFallback;
      this.bgmAudioFallback.volume = useFallback ? BGM_VOLUME : 0;
    }
  }

  private syncBgmPlayback(): void {
    this.syncWatchdog();

    if (!this.shouldPlayMusic()) {
      this.stopWebAudioLoop(false);
      this.stopFallbackAudio();
      return;
    }

    this.cancelPendingStop();

    const ctx = this.ctx;
    const gain = this.bgmMasterGain;
    if (ctx && gain && this.bgmLoopBuffer) {
      if (ctx.state !== 'running' && this.unlocked) {
        void ctx.resume().catch(() => {});
      }

      // If Web Audio loop is already actively playing, never interrupt or restart it!
      if (this.bgmSource && ctx.state === 'running') {
        this.stopFallbackAudio();
        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setTargetAtTime(BGM_VOLUME, ctx.currentTime, 0.025);
        return;
      }

      if (ctx.state === 'running') {
        this.stopFallbackAudio();
        this.stopWebAudioLoop(true);

        const src = ctx.createBufferSource();
        src.buffer = this.bgmLoopBuffer;
        src.loop = true;
        src.loopStart = 0;
        src.loopEnd = this.bgmLoopBuffer.duration;
        src.connect(gain);
        src.onended = () => {
          if (this.bgmSource === src) {
            this.bgmSource = null;
          }
        };

        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(BGM_VOLUME, ctx.currentTime + 0.035);
        src.start(0, 0);
        this.bgmSource = src;
        return;
      }
    } else if (ctx && !this.bgmLoopBuffer) {
      void this.ensureBgmBufferDecoded();
    }

    // Fallback while Web Audio buffer is still decoding
    const fb = this.ensureBgmFallback();
    if (!fb) return;
    fb.muted = false;
    fb.volume = BGM_VOLUME;
    if (fb.paused) {
      try {
        if (fb.currentTime < LOOP_START_SEC || fb.currentTime >= LOOP_END_SEC) {
          fb.currentTime = LOOP_START_SEC;
        }
      } catch {
        // Ignore seek errors before metadata loads
      }
      void fb.play().catch(() => {});
    }
  }

  public unlock(): void {
    // A real user interaction inside the window implies it is visible/active right now
    if (typeof document !== 'undefined') {
      this.pageVisible = document.visibilityState === 'visible';
      this.windowFocused = true;
    }
    this.unlocked = true;
    const ctx = this.ensureContext(true);
    if (ctx) {
      void this.ensureBgmBufferDecoded();
      void this.ensureCashoutBufferDecoded();
      void this.ensureCrashBufferDecoded();
    }
    this.syncGains();

    // Prime fallback audio element silently once during a real gesture
    const fb = this.ensureBgmFallback();
    if (fb && !this.bgmFallbackPrimed && !this.shouldPlayMusic()) {
      this.bgmFallbackPrimed = true;
      fb.muted = true;
      void fb
        .play()
        .then(() => {
          if (!this.shouldPlayMusic()) {
            fb.pause();
            try {
              fb.currentTime = LOOP_START_SEC;
            } catch {
              // Ignore seek errors
            }
          } else {
            this.syncBgmPlayback();
          }
        })
        .catch(() => {
          this.bgmFallbackPrimed = false;
        });
    }

    this.syncBgmPlayback();
  }

  public setFlying(flying: boolean): void {
    if (this.isFlyingPhase === flying) {
      if (flying) {
        this.syncBgmPlayback();
      }
      return;
    }
    this.isFlyingPhase = flying;
    this.syncGains();
    this.syncBgmPlayback();
  }

  public isReady(): boolean {
    return this.unlocked && Boolean(this.ctx && this.ctx.state === 'running');
  }

  public isUnlocked(): boolean {
    return this.unlocked;
  }

  public isEnvironmentFocusedAndVisible(): boolean {
    return this.isEnvironmentActive();
  }

  public isAudioContextRunning(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  public isMusicPlaying(): boolean {
    if (this.bgmSource && this.ctx?.state === 'running' && this.shouldPlayMusic()) {
      return true;
    }
    return Boolean(
      this.bgmAudioFallback &&
        !this.bgmAudioFallback.paused &&
        !this.bgmAudioFallback.muted &&
        this.shouldPlayMusic()
    );
  }

  public setMuted(next: boolean): void {
    this.muted = next;
    if (!next) {
      this.unlocked = true;
      this.ensureContext(true);
    }
    this.syncGains();
    this.syncBgmPlayback();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMusicEnabled(next: boolean): void {
    this.musicEnabled = next;
    if (next && !this.muted) {
      this.unlocked = true;
      this.ensureContext(true);
    }
    this.syncGains();
    this.syncBgmPlayback();
  }

  public isMusicEnabled(): boolean {
    return this.musicEnabled;
  }

  public setSfxEnabled(next: boolean): void {
    this.sfxEnabled = next;
    this.syncGains();
  }

  public isSfxEnabled(): boolean {
    return this.sfxEnabled;
  }

  public playBetLock(): void {
    if (!this.canPlaySfx()) return;
    this.unlock();
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxMasterGain || !this.canPlaySfx()) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(540, now);
    osc.frequency.exponentialRampToValueAtTime(860, now + 0.065);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(gain);
    gain.connect(this.sfxMasterGain);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playTakeoff(): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxMasterGain || !this.canPlaySfx()) return;
    const now = ctx.currentTime;

    // Rising aircraft propeller/turbine hum
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(255, now + 0.48);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(420, now);
    lowpass.frequency.exponentialRampToValueAtTime(1400, now + 0.45);

    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.06, now + 0.08);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);

    osc.connect(lowpass);
    lowpass.connect(oscGain);
    oscGain.connect(this.sfxMasterGain);
    osc.start(now);
    osc.stop(now + 0.54);

    // Takeoff air rush sweep
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.4;
      bp.frequency.setValueAtTime(260, now);
      bp.frequency.exponentialRampToValueAtTime(1500, now + 0.45);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.09, now + 0.1);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.sfxMasterGain);
      noise.start(now);
      noise.stop(now + 0.52);
    }
  }

  public playCashout(): void {
    if (!this.canPlaySfx()) return;
    this.unlock();
    if (!this.canPlaySfx()) return;

    const ctx = this.ensureContext();
    if (ctx && this.sfxMasterGain && this.cashoutBuffer) {
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = this.cashoutBuffer;
      gain.gain.value = CASHOUT_SFX_GAIN;
      src.connect(gain);
      gain.connect(this.sfxMasterGain);
      src.start(0);
      return;
    }

    if (ctx && !this.cashoutBuffer) {
      void this.ensureCashoutBufferDecoded();
    }

    // Immediate HTMLAudioElement fallback while Web Audio buffer finishes decoding
    const fb = this.ensureCashoutFallback();
    if (!fb) return;
    try {
      const node = fb.paused ? fb : (fb.cloneNode(true) as HTMLAudioElement);
      node.volume = 0.95;
      node.muted = false;
      node.currentTime = 0;
      this.activeSfxNodes.add(node);
      const cleanup = () => this.activeSfxNodes.delete(node);
      node.addEventListener('ended', cleanup, { once: true });
      node.addEventListener('error', cleanup, { once: true });
      void node.play().catch(cleanup);
    } catch {
      // Ignore playback errors before user interaction
    }
  }

  public playCrash(): void {
    if (!this.canPlaySfx()) return;

    const ctx = this.ensureContext();
    if (ctx && this.sfxMasterGain && this.crashBuffer) {
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = this.crashBuffer;
      gain.gain.value = CRASH_SFX_GAIN;
      src.connect(gain);
      gain.connect(this.sfxMasterGain);
      src.start(0);
      return;
    }

    if (ctx && !this.crashBuffer) {
      void this.ensureCrashBufferDecoded();
    }

    // Immediate HTMLAudioElement fallback while Web Audio buffer finishes decoding
    const fb = this.ensureCrashFallback();
    if (!fb) return;
    try {
      fb.volume = 0.95;
      fb.muted = false;
      fb.currentTime = 0;
      this.activeSfxNodes.add(fb);
      const cleanup = () => this.activeSfxNodes.delete(fb);
      fb.addEventListener('ended', cleanup, { once: true });
      fb.addEventListener('error', cleanup, { once: true });
      void fb.play().catch(cleanup);
    } catch {
      // Ignore playback errors before user interaction
    }
  }
}

export const soundFx = new SoundFxEngine();
