import {
  allocateRenderProfile,
  classifyThermalState,
  classifyWsTraffic,
  computeMemoryHealth,
  createInitialPingState,
  updatePingStats,
  type BatterySnapshot,
  type BoosterProfile,
  type DeviceCapabilities,
  type MemoryHealthSnapshot,
  type PingSampleState,
  type PlatformBridgeKind,
  type RenderAllocation,
  type WsTrafficSnapshot,
} from '../shared/gameBoosterLogic';
import type { RoundPhase } from '../shared/types';

/**
 * Optional native bridge hooks injected by Android (GameManager / Game Mode API)
 * or iOS (WKWebView message handler) shell wrappers. When absent in standard web
 * browsers, the booster cleanly operates in `web_fallback` mode.
 */
interface AndroidGameModeBridge {
  setGameState?: (state: 'GAME_STATE_CONTENT' | 'GAME_STATE_GAMEPLAY_INTERRUPTIBLE' | 'GAME_STATE_GAMEPLAY_UNINTERRUPTIBLE', isLoading?: boolean) => void;
  requestPerformanceMode?: (targetFps: number) => void;
  trimMemory?: () => void;
}

interface IosWebKitBridge {
  messageHandlers?: {
    gameMode?: {
      postMessage: (payload: {
        action: 'setState' | 'setTargetFps' | 'reclaimMemory';
        state?: string;
        targetFps?: number;
      }) => void;
    };
  };
}

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize?: number;
    jsHeapSizeLimit?: number;
  };
}

interface NavigatorWithHints extends Navigator {
  deviceMemory?: number;
  getBattery?: () => Promise<{
    level: number;
    charging: boolean;
    addEventListener?: (event: string, handler: () => void) => void;
    removeEventListener?: (event: string, handler: () => void) => void;
  }>;
}

interface WindowWithNativeBridges extends Window {
  AndroidGameMode?: AndroidGameModeBridge;
  GameManagerBridge?: AndroidGameModeBridge;
  webkit?: IosWebKitBridge;
}

export interface GameBoosterSnapshot {
  allocation: RenderAllocation;
  ping: PingSampleState;
  avgFrameMs: number;
  battery: BatterySnapshot | null;
  memory: MemoryHealthSnapshot;
  ws: WsTrafficSnapshot;
  platformBridge: PlatformBridgeKind;
  pausedForBackground: boolean;
  calibrated: boolean;
  lastBoostAt: number | null;
  roundPhase: RoundPhase;
}

class AviatorGameBooster {
  private caps: DeviceCapabilities;
  private platformBridge: PlatformBridgeKind = 'web_fallback';
  private ping: PingSampleState = createInitialPingState();
  private avgFrameMs = 16.6;
  private battery: BatterySnapshot | null = null;
  private manualProfile: BoosterProfile | null = null;
  private pausedForBackground = false;
  private calibrated = false;
  private started = false;
  private pingTimer: number | null = null;
  private pingFailureStreak = 0;
  private lastBoostAt: number | null = null;
  private justReclaimedMemory = false;
  private memoryReclaimTimer: number | null = null;
  private roundPhase: RoundPhase = 'betting';
  private wsBufferedBytes = 0;
  private wsReconnecting = false;
  private wsReconnectCount = 0;
  private lastNativeState = '';
  private frameSampleBuffer: number[] = [];
  private listeners = new Set<(snap: GameBoosterSnapshot) => void>();
  private cleanupFns: Array<() => void> = [];

  constructor() {
    this.caps = this.detectCapabilities();
    this.platformBridge = this.detectPlatformBridge();
  }

  private detectCapabilities(): DeviceCapabilities {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return { cpuCores: 4, deviceMemoryGb: 4, rawDpr: 1, supportsOffscreenCanvas: false };
    }
    const nav = navigator as NavigatorWithHints;
    return {
      cpuCores: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 4,
      deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
      rawDpr: window.devicePixelRatio || 1,
      supportsOffscreenCanvas: typeof window.OffscreenCanvas !== 'undefined',
    };
  }

  private detectPlatformBridge(): PlatformBridgeKind {
    if (typeof window === 'undefined') return 'web_fallback';
    const win = window as WindowWithNativeBridges;
    if (win.AndroidGameMode?.setGameState || win.GameManagerBridge?.setGameState) {
      return 'android_game_mode';
    }
    if (win.webkit?.messageHandlers?.gameMode?.postMessage) {
      return 'ios_game_mode';
    }
    return 'web_fallback';
  }

  private getAndroidBridge(): AndroidGameModeBridge | null {
    if (typeof window === 'undefined') return null;
    const win = window as WindowWithNativeBridges;
    return win.AndroidGameMode ?? win.GameManagerBridge ?? null;
  }

  private getIosBridge() {
    if (typeof window === 'undefined') return null;
    const win = window as WindowWithNativeBridges;
    return win.webkit?.messageHandlers?.gameMode ?? null;
  }

  private readMemoryHealth(): MemoryHealthSnapshot {
    if (typeof performance === 'undefined') {
      return computeMemoryHealth(null, null, this.justReclaimedMemory);
    }
    const mem = (performance as PerformanceWithMemory).memory;
    return computeMemoryHealth(
      mem?.usedJSHeapSize ?? null,
      mem?.jsHeapSizeLimit ?? null,
      this.justReclaimedMemory
    );
  }

  public getSnapshot(): GameBoosterSnapshot {
    const thermal = classifyThermalState(this.avgFrameMs, this.battery);
    const allocation = allocateRenderProfile(this.caps, thermal, this.ping, this.manualProfile);
    return {
      allocation,
      ping: this.ping,
      avgFrameMs: Math.round(this.avgFrameMs * 10) / 10,
      battery: this.battery,
      memory: this.readMemoryHealth(),
      ws: classifyWsTraffic(this.wsBufferedBytes, this.wsReconnecting, this.wsReconnectCount),
      platformBridge: this.platformBridge,
      pausedForBackground: this.pausedForBackground,
      calibrated: this.calibrated,
      lastBoostAt: this.lastBoostAt,
      roundPhase: this.roundPhase,
    };
  }

  public subscribe(listener: (snap: GameBoosterSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public setManualProfile(profile: BoosterProfile | null): void {
    this.manualProfile = profile;
    const snap = this.getSnapshot();
    this.notifyNativeTargetFps(snap.allocation.targetFps);
    this.emit();
  }

  private notifyNativeGameState(
    state: 'GAME_STATE_CONTENT' | 'GAME_STATE_GAMEPLAY_INTERRUPTIBLE' | 'GAME_STATE_GAMEPLAY_UNINTERRUPTIBLE',
    isLoading = false
  ): void {
    const sig = `${state}:${isLoading}`;
    if (sig === this.lastNativeState) return;
    this.lastNativeState = sig;

    const android = this.getAndroidBridge();
    if (android?.setGameState) {
      try {
        android.setGameState(state, isLoading);
      } catch {
        // Ignore bridge invocation errors in restricted wrappers
      }
      return;
    }

    const ios = this.getIosBridge();
    if (ios?.postMessage) {
      try {
        ios.postMessage({ action: 'setState', state });
      } catch {
        // Ignore WKWebView bridge errors
      }
    }
  }

  private notifyNativeTargetFps(targetFps: number): void {
    const android = this.getAndroidBridge();
    if (android?.requestPerformanceMode) {
      try {
        android.requestPerformanceMode(targetFps);
      } catch {
        // Safe fallback
      }
      return;
    }

    const ios = this.getIosBridge();
    if (ios?.postMessage) {
      try {
        ios.postMessage({ action: 'setTargetFps', targetFps });
      } catch {
        // Safe fallback
      }
    }
  }

  private reclaimIdleBuffers(): void {
    // Release transient sample arrays during pre-round idle window to avoid GC pauses mid-flight
    if (this.frameSampleBuffer.length > 0) {
      this.frameSampleBuffer.length = 0;
    }

    const android = this.getAndroidBridge();
    if (android?.trimMemory) {
      try {
        android.trimMemory();
      } catch {
        // Safe fallback
      }
    } else {
      const ios = this.getIosBridge();
      if (ios?.postMessage) {
        try {
          ios.postMessage({ action: 'reclaimMemory' });
        } catch {
          // Safe fallback
        }
      }
    }

    this.justReclaimedMemory = true;
    if (typeof window !== 'undefined') {
      if (this.memoryReclaimTimer !== null) {
        window.clearTimeout(this.memoryReclaimTimer);
      }
      this.memoryReclaimTimer = window.setTimeout(() => {
        this.justReclaimedMemory = false;
      }, 4500);
    }
  }

  public onRoundPhaseChange(phase: RoundPhase): void {
    const changed = this.roundPhase !== phase;
    this.roundPhase = phase;

    if (phase === 'betting') {
      this.notifyNativeGameState('GAME_STATE_GAMEPLAY_INTERRUPTIBLE', true);
      if (changed) {
        this.preparePreRoundBoost();
      }
    } else if (phase === 'flying') {
      this.notifyNativeGameState('GAME_STATE_GAMEPLAY_UNINTERRUPTIBLE', false);
      if (changed) {
        this.emit();
      }
    } else {
      this.notifyNativeGameState('GAME_STATE_CONTENT', false);
      if (changed) {
        this.emit();
      }
    }
  }

  public preparePreRoundBoost(): void {
    this.platformBridge = this.detectPlatformBridge();
    this.reclaimIdleBuffers();
    this.lastBoostAt = Date.now();
    const snap = this.getSnapshot();
    this.notifyNativeTargetFps(snap.allocation.targetFps);
    this.emit();
    if (!this.pausedForBackground) {
      void this.probePingOnce();
    }
  }

  public reportWsState(state: {
    bufferedBytes?: number;
    reconnecting?: boolean;
    incrementReconnect?: boolean;
  }): void {
    const prevHealth = classifyWsTraffic(
      this.wsBufferedBytes,
      this.wsReconnecting,
      this.wsReconnectCount
    ).health;

    if (typeof state.bufferedBytes === 'number') {
      this.wsBufferedBytes = Math.max(0, state.bufferedBytes);
    }
    if (typeof state.reconnecting === 'boolean') {
      this.wsReconnecting = state.reconnecting;
    }
    if (state.incrementReconnect) {
      this.wsReconnectCount += 1;
    }

    const nextHealth = classifyWsTraffic(
      this.wsBufferedBytes,
      this.wsReconnecting,
      this.wsReconnectCount
    ).health;

    if (prevHealth !== nextHealth) {
      this.emit();
    }
  }

  public recordFrameTime(dtMs: number): void {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 250) return;
    const prevThermal = classifyThermalState(this.avgFrameMs, this.battery);
    this.avgFrameMs = this.avgFrameMs * 0.92 + dtMs * 0.08;
    // Keep ring buffer tiny to avoid per-frame allocations during active flight
    if (this.frameSampleBuffer.length < 30) {
      this.frameSampleBuffer.push(dtMs);
    }
    const nextThermal = classifyThermalState(this.avgFrameMs, this.battery);
    if (prevThermal !== nextThermal) {
      const snap = this.getSnapshot();
      this.notifyNativeTargetFps(snap.allocation.targetFps);
      this.emit();
    }
  }

  public async probePingOnce(): Promise<PingSampleState> {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return this.ping;
    const startedAt = performance.now();
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 3500);
      const res = await fetch('/api/ping', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      window.clearTimeout(timeoutId);
      if (res.ok) {
        const rtt = performance.now() - startedAt;
        this.ping = updatePingStats(this.ping, rtt);
        this.pingFailureStreak = 0;
        this.emit();
      } else {
        this.pingFailureStreak = Math.min(5, this.pingFailureStreak + 1);
      }
    } catch {
      this.pingFailureStreak = Math.min(5, this.pingFailureStreak + 1);
    }
    return this.ping;
  }

  private scheduleNextPing(): void {
    if (!this.started || typeof window === 'undefined') return;
    if (this.pingTimer !== null) {
      window.clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
    const baseMs = this.pausedForBackground ? 20000 : 8000;
    const delayMs = baseMs * Math.pow(1.4, this.pingFailureStreak);
    this.pingTimer = window.setTimeout(() => {
      if (!this.pausedForBackground) {
        void this.probePingOnce().finally(() => this.scheduleNextPing());
      } else {
        this.scheduleNextPing();
      }
    }, Math.min(35000, delayMs));
  }

  public async calibrate(): Promise<GameBoosterSnapshot> {
    this.platformBridge = this.detectPlatformBridge();
    this.reclaimIdleBuffers();
    this.lastBoostAt = Date.now();
    await this.probePingOnce();
    this.calibrated = true;
    const snap = this.getSnapshot();
    this.notifyNativeTargetFps(snap.allocation.targetFps);
    this.emit();
    return snap;
  }

  public start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    const onVisibility = () => {
      this.pausedForBackground = document.visibilityState === 'hidden';
      if (this.pausedForBackground) {
        this.notifyNativeGameState('GAME_STATE_CONTENT', false);
      } else {
        this.onRoundPhaseChange(this.roundPhase);
      }
      this.emit();
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanupFns.push(() => document.removeEventListener('visibilitychange', onVisibility));

    const nav = navigator as NavigatorWithHints;
    if (typeof nav.getBattery === 'function') {
      void nav
        .getBattery()
        .then((bat) => {
          const syncBattery = () => {
            this.battery = { level: bat.level, charging: bat.charging };
            this.emit();
          };
          syncBattery();
          bat.addEventListener?.('levelchange', syncBattery);
          bat.addEventListener?.('chargingchange', syncBattery);
          this.cleanupFns.push(() => {
            bat.removeEventListener?.('levelchange', syncBattery);
            bat.removeEventListener?.('chargingchange', syncBattery);
          });
        })
        .catch(() => {
          // Battery API unavailable or denied in this browser
        });
    }

    void this.calibrate().finally(() => this.scheduleNextPing());
  }

  public stop(): void {
    this.started = false;
    if (this.pingTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.memoryReclaimTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.memoryReclaimTimer);
      this.memoryReclaimTimer = null;
    }
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
  }
}

export const gameBooster = new AviatorGameBooster();
