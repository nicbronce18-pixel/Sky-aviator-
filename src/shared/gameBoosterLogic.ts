export type BoosterProfile = 'turbo' | 'balanced' | 'eco';
export type PingHealth = 'optimal' | 'moderate' | 'high_jitter';
export type ThermalState = 'cool' | 'warm' | 'throttled';
export type PlatformBridgeKind = 'android_game_mode' | 'ios_game_mode' | 'web_fallback';
export type MemoryStatus = 'optimal' | 'reclaimed' | 'pressure' | 'restricted';
export type WsTrafficHealth = 'realtime' | 'buffered' | 'reconnecting';

export interface DeviceCapabilities {
  cpuCores: number;
  deviceMemoryGb: number | null;
  rawDpr: number;
  supportsOffscreenCanvas: boolean;
}

export interface PingSampleState {
  ewmaRttMs: number;
  ewmaJitterMs: number;
  lastRttMs: number;
  sampleCount: number;
  health: PingHealth;
}

export interface BatterySnapshot {
  level: number; // 0..1
  charging: boolean;
}

export interface EffectsBudget {
  particleDensity: number; // 0..1
  sunburstRayCount: number;
  enableGlow: boolean;
  enableBlur: boolean;
}

export interface MemoryHealthSnapshot {
  status: MemoryStatus;
  usedHeapMb: number | null;
  heapLimitMb: number | null;
  utilization: number | null; // 0..1
}

export interface WsTrafficSnapshot {
  health: WsTrafficHealth;
  bufferedBytes: number;
  reconnecting: boolean;
  reconnectCount: number;
}

export interface RenderAllocation {
  profile: BoosterProfile;
  thermalState: ThermalState;
  targetDpr: number;
  targetFps: 30 | 60 | 90 | 120;
  frameIntervalMs: number;
  sunburstRayCount: number;
  workerThreads: number;
  clockDriftFactor: number;
  hardSnapThresholdMs: number;
  effects: EffectsBudget;
}

export function createInitialPingState(): PingSampleState {
  return {
    ewmaRttMs: 45,
    ewmaJitterMs: 6,
    lastRttMs: 45,
    sampleCount: 0,
    health: 'optimal',
  };
}

export function classifyPingHealth(avgRttMs: number, jitterMs: number): PingHealth {
  if (avgRttMs >= 220 || jitterMs >= 65) return 'high_jitter';
  if (avgRttMs >= 110 || jitterMs >= 28) return 'moderate';
  return 'optimal';
}

export function updatePingStats(
  prev: PingSampleState,
  rttMs: number,
  alpha = 0.25
): PingSampleState {
  const clampedRtt = Math.max(1, Math.min(5000, rttMs));
  const clampedAlpha = Math.max(0.05, Math.min(0.8, alpha));

  if (prev.sampleCount === 0) {
    return {
      ewmaRttMs: Math.round(clampedRtt * 10) / 10,
      ewmaJitterMs: 0,
      lastRttMs: Math.round(clampedRtt * 10) / 10,
      sampleCount: 1,
      health: classifyPingHealth(clampedRtt, 0),
    };
  }

  const ewmaRttMs = prev.ewmaRttMs * (1 - clampedAlpha) + clampedRtt * clampedAlpha;
  const instantJitter = Math.abs(clampedRtt - prev.lastRttMs);
  const ewmaJitterMs = prev.ewmaJitterMs * (1 - clampedAlpha) + instantJitter * clampedAlpha;
  const roundedRtt = Math.round(ewmaRttMs * 10) / 10;
  const roundedJitter = Math.round(ewmaJitterMs * 10) / 10;

  return {
    ewmaRttMs: roundedRtt,
    ewmaJitterMs: roundedJitter,
    lastRttMs: Math.round(clampedRtt * 10) / 10,
    sampleCount: prev.sampleCount + 1,
    health: classifyPingHealth(roundedRtt, roundedJitter),
  };
}

export function computeClockDriftFactor(ping: PingSampleState): number {
  if (ping.health === 'high_jitter') return 0.04;
  if (ping.health === 'moderate') return 0.06;
  return 0.09;
}

export function classifyThermalState(
  avgFrameMs: number,
  battery?: BatterySnapshot | null
): ThermalState {
  const lowBatteryUnplugged =
    Boolean(battery) && !battery!.charging && battery!.level <= 0.2;
  const criticalBatteryUnplugged =
    Boolean(battery) && !battery!.charging && battery!.level <= 0.1;

  if (criticalBatteryUnplugged || avgFrameMs >= 32) {
    return 'throttled';
  }
  if (lowBatteryUnplugged || avgFrameMs >= 22) {
    return 'warm';
  }
  return 'cool';
}

export function computeEffectsBudget(
  thermalState: ThermalState,
  profile: BoosterProfile
): EffectsBudget {
  if (thermalState === 'throttled') {
    return {
      particleDensity: 0.35,
      sunburstRayCount: 10,
      enableGlow: false,
      enableBlur: false,
    };
  }
  if (thermalState === 'warm' || profile === 'eco') {
    return {
      particleDensity: 0.65,
      sunburstRayCount: 12,
      enableGlow: false,
      enableBlur: false,
    };
  }
  if (profile === 'turbo') {
    return {
      particleDensity: 1,
      sunburstRayCount: 24,
      enableGlow: true,
      enableBlur: true,
    };
  }
  return {
    particleDensity: 0.85,
    sunburstRayCount: 20,
    enableGlow: true,
    enableBlur: true,
  };
}

export function resolveFrameIntervalMs(targetFps: 30 | 60 | 90 | 120): number {
  // Only enforce explicit frame pacing when throttling to 30fps to conserve battery/heat;
  // higher targets ride the display's native vsync refresh cadence without software stalls.
  if (targetFps <= 30) {
    return Math.round((1000 / 30) * 10) / 10;
  }
  return 0;
}

export function computeMemoryHealth(
  usedHeapBytes: number | null,
  heapLimitBytes: number | null,
  justReclaimed = false
): MemoryHealthSnapshot {
  if (
    typeof usedHeapBytes !== 'number' ||
    typeof heapLimitBytes !== 'number' ||
    !Number.isFinite(usedHeapBytes) ||
    !Number.isFinite(heapLimitBytes) ||
    heapLimitBytes <= 0
  ) {
    return {
      status: justReclaimed ? 'reclaimed' : 'restricted',
      usedHeapMb: null,
      heapLimitMb: null,
      utilization: null,
    };
  }

  const usedMb = Math.round((usedHeapBytes / (1024 * 1024)) * 10) / 10;
  const limitMb = Math.round((heapLimitBytes / (1024 * 1024)) * 10) / 10;
  const utilization = Math.min(1, Math.max(0, Math.round((usedHeapBytes / heapLimitBytes) * 1000) / 1000));

  let status: MemoryStatus = justReclaimed ? 'reclaimed' : 'optimal';
  if (utilization >= 0.82) {
    status = 'pressure';
  }

  return {
    status,
    usedHeapMb: usedMb,
    heapLimitMb: limitMb,
    utilization,
  };
}

export function classifyWsTraffic(
  bufferedBytes: number,
  reconnecting: boolean,
  reconnectCount: number
): WsTrafficSnapshot {
  const safeBytes = Math.max(0, Math.floor(bufferedBytes || 0));
  const safeReconnects = Math.max(0, Math.floor(reconnectCount || 0));
  let health: WsTrafficHealth = 'realtime';
  if (reconnecting) {
    health = 'reconnecting';
  } else if (safeBytes > 4096) {
    health = 'buffered';
  }
  return {
    health,
    bufferedBytes: safeBytes,
    reconnecting,
    reconnectCount: safeReconnects,
  };
}

export function allocateRenderProfile(
  caps: DeviceCapabilities,
  thermalState: ThermalState,
  ping: PingSampleState,
  manualProfile?: BoosterProfile | null
): RenderAllocation {
  const cores = Math.max(1, Math.floor(caps.cpuCores || 2));
  const mem = caps.deviceMemoryGb ?? 4;
  const rawDpr = Math.max(1, Math.min(3, caps.rawDpr || 1));

  let autoProfile: BoosterProfile = 'balanced';
  if (thermalState === 'throttled' || cores <= 2 || mem <= 2) {
    autoProfile = 'eco';
  } else if (thermalState === 'cool' && cores >= 6 && mem >= 6) {
    autoProfile = 'turbo';
  }

  // Respect user override unless device is actively throttling
  const profile: BoosterProfile =
    thermalState === 'throttled' ? 'eco' : manualProfile ?? autoProfile;

  let targetDpr = Math.min(rawDpr, 1.5);
  let targetFps: 30 | 60 | 90 | 120 = 60;
  let workerThreads = Math.max(1, Math.min(4, Math.floor(cores / 2)));

  if (profile === 'turbo') {
    targetDpr = Math.min(rawDpr, 2);
    targetFps = cores >= 8 ? 120 : 90;
    workerThreads = Math.max(2, Math.min(6, cores - 2));
  } else if (profile === 'eco') {
    targetDpr = 1;
    targetFps = thermalState === 'throttled' ? 30 : 60;
    workerThreads = 1;
  }

  const effects = computeEffectsBudget(thermalState, profile);
  const hardSnapThresholdMs =
    ping.health === 'high_jitter' ? 620 : ping.health === 'moderate' ? 480 : 380;

  return {
    profile,
    thermalState,
    targetDpr: Math.round(targetDpr * 100) / 100,
    targetFps,
    frameIntervalMs: resolveFrameIntervalMs(targetFps),
    sunburstRayCount: effects.sunburstRayCount,
    workerThreads,
    clockDriftFactor: computeClockDriftFactor(ping),
    hardSnapThresholdMs,
    effects,
  };
}
