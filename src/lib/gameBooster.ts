import {
  allocateRenderProfile,
  classifyThermalState,
  createInitialPingState,
  updatePingStats,
  type BatterySnapshot,
  type BoosterProfile,
  type DeviceCapabilities,
  type PingSampleState,
  type RenderAllocation,
} from '../shared/gameBoosterLogic';

interface NavigatorWithHints extends Navigator {
  deviceMemory?: number;
  getBattery?: () => Promise<{
    level: number;
    charging: boolean;
    addEventListener?: (event: string, handler: () => void) => void;
    removeEventListener?: (event: string, handler: () => void) => void;
  }>;
}

export interface GameBoosterSnapshot {
  allocation: RenderAllocation;
  ping: PingSampleState;
  avgFrameMs: number;
  battery: BatterySnapshot | null;
  pausedForBackground: boolean;
  calibrated: boolean;
}

class AviatorGameBooster {
  private caps: DeviceCapabilities;
  private ping: PingSampleState = createInitialPingState();
  private avgFrameMs = 16.6;
  private battery: BatterySnapshot | null = null;
  private manualProfile: BoosterProfile | null = null;
  private pausedForBackground = false;
  private calibrated = false;
  private started = false;
  private pingTimer: number | null = null;
  private pingFailureStreak = 0;
  private listeners = new Set<(snap: GameBoosterSnapshot) => void>();
  private cleanupFns: Array<() => void> = [];

  constructor() {
    this.caps = this.detectCapabilities();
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

  public getSnapshot(): GameBoosterSnapshot {
    const thermal = classifyThermalState(this.avgFrameMs, this.battery);
    const allocation = allocateRenderProfile(this.caps, thermal, this.ping, this.manualProfile);
    return {
      allocation,
      ping: this.ping,
      avgFrameMs: Math.round(this.avgFrameMs * 10) / 10,
      battery: this.battery,
      pausedForBackground: this.pausedForBackground,
      calibrated: this.calibrated,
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
    this.emit();
  }

  public recordFrameTime(dtMs: number): void {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 250) return;
    const prevThermal = classifyThermalState(this.avgFrameMs, this.battery);
    this.avgFrameMs = this.avgFrameMs * 0.92 + dtMs * 0.08;
    const nextThermal = classifyThermalState(this.avgFrameMs, this.battery);
    if (prevThermal !== nextThermal) {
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
    await this.probePingOnce();
    this.calibrated = true;
    const snap = this.getSnapshot();
    this.emit();
    return snap;
  }

  public start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    const onVisibility = () => {
      this.pausedForBackground = document.visibilityState === 'hidden';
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
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
  }
}

export const gameBooster = new AviatorGameBooster();
