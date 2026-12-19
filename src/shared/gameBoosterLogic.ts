export type BoosterProfile = 'turbo' | 'balanced' | 'eco';
export type PingHealth = 'optimal' | 'moderate' | 'high_jitter';
export type ThermalState = 'cool' | 'warm' | 'throttled';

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

export interface RenderAllocation {
  profile: BoosterProfile;
  thermalState: ThermalState;
  targetDpr: number;
  targetFps: 30 | 60 | 90 | 120;
  sunburstRayCount: number;
  workerThreads: number;
  clockDriftFactor: number;
  hardSnapThresholdMs: number;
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
  let sunburstRayCount = 20;
  let workerThreads = Math.max(1, Math.min(4, Math.floor(cores / 2)));

  if (profile === 'turbo') {
    targetDpr = Math.min(rawDpr, 2);
    targetFps = cores >= 8 ? 120 : 90;
    sunburstRayCount = 24;
    workerThreads = Math.max(2, Math.min(6, cores - 2));
  } else if (profile === 'eco') {
    targetDpr = 1;
    targetFps = thermalState === 'throttled' ? 30 : 60;
    sunburstRayCount = 12;
    workerThreads = 1;
  }

  const hardSnapThresholdMs =
    ping.health === 'high_jitter' ? 620 : ping.health === 'moderate' ? 480 : 380;

  return {
    profile,
    thermalState,
    targetDpr: Math.round(targetDpr * 100) / 100,
    targetFps,
    sunburstRayCount,
    workerThreads,
    clockDriftFactor: computeClockDriftFactor(ping),
    hardSnapThresholdMs,
  };
}
