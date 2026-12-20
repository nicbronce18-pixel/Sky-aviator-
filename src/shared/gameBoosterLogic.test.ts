import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateRenderProfile,
  classifyPingHealth,
  classifyThermalState,
  classifyWsTraffic,
  computeClockDriftFactor,
  computeEffectsBudget,
  computeMemoryHealth,
  createInitialPingState,
  resolveFrameIntervalMs,
  updatePingStats,
} from './gameBoosterLogic.ts';

test('updatePingStats computes EWMA RTT, jitter, and classifies health tiers', () => {
  let state = createInitialPingState();
  state = updatePingStats(state, 40);
  assert.equal(state.sampleCount, 1);
  assert.equal(state.ewmaRttMs, 40);
  assert.equal(state.health, 'optimal');

  // Spike triggers moderate or high jitter smoothing
  state = updatePingStats(state, 280);
  assert.ok(state.ewmaRttMs > 40 && state.ewmaRttMs < 280);
  assert.ok(state.ewmaJitterMs > 0);
  assert.equal(classifyPingHealth(45, 5), 'optimal');
  assert.equal(classifyPingHealth(150, 20), 'moderate');
  assert.equal(classifyPingHealth(250, 80), 'high_jitter');
});

test('computeClockDriftFactor softens damping under jittery networks', () => {
  const optimal = { ...createInitialPingState(), health: 'optimal' as const };
  const moderate = { ...createInitialPingState(), health: 'moderate' as const };
  const highJitter = { ...createInitialPingState(), health: 'high_jitter' as const };
  assert.ok(computeClockDriftFactor(optimal) > computeClockDriftFactor(moderate));
  assert.ok(computeClockDriftFactor(moderate) > computeClockDriftFactor(highJitter));
});

test('classifyThermalState reacts to sustained frame overrun and unplugged low battery', () => {
  assert.equal(classifyThermalState(16.6, { level: 0.85, charging: false }), 'cool');
  assert.equal(classifyThermalState(24, { level: 0.8, charging: true }), 'warm');
  assert.equal(classifyThermalState(16, { level: 0.15, charging: false }), 'warm');
  assert.equal(classifyThermalState(36, { level: 0.9, charging: true }), 'throttled');
  assert.equal(classifyThermalState(16, { level: 0.08, charging: false }), 'throttled');
  assert.equal(classifyThermalState(16, { level: 0.08, charging: true }), 'cool');
});

test('allocateRenderProfile scales DPR, rays, effects, workers, and enforces eco fallback when throttled', () => {
  const highEnd = {
    cpuCores: 8,
    deviceMemoryGb: 8,
    rawDpr: 2.5,
    supportsOffscreenCanvas: true,
  };
  const lowEnd = {
    cpuCores: 2,
    deviceMemoryGb: 2,
    rawDpr: 2,
    supportsOffscreenCanvas: false,
  };

  const turbo = allocateRenderProfile(highEnd, 'cool', createInitialPingState());
  assert.equal(turbo.profile, 'turbo');
  assert.equal(turbo.targetDpr, 2);
  assert.equal(turbo.targetFps, 120);
  assert.equal(turbo.frameIntervalMs, 0);
  assert.equal(turbo.effects.enableGlow, true);
  assert.equal(turbo.effects.enableBlur, true);
  assert.ok(turbo.workerThreads >= 2);

  const throttled = allocateRenderProfile(highEnd, 'throttled', createInitialPingState(), 'turbo');
  assert.equal(throttled.profile, 'eco');
  assert.equal(throttled.targetDpr, 1);
  assert.equal(throttled.targetFps, 30);
  assert.ok(throttled.frameIntervalMs >= 33);
  assert.equal(throttled.effects.enableGlow, false);
  assert.equal(throttled.effects.enableBlur, false);
  assert.equal(throttled.effects.sunburstRayCount, 10);

  const eco = allocateRenderProfile(lowEnd, 'cool', createInitialPingState());
  assert.equal(eco.profile, 'eco');
  assert.equal(eco.targetDpr, 1);
  assert.equal(eco.effects.enableBlur, false);
});

test('computeEffectsBudget and resolveFrameIntervalMs gate heavy effects cleanly', () => {
  const coolTurbo = computeEffectsBudget('cool', 'turbo');
  const warmBalanced = computeEffectsBudget('warm', 'balanced');
  const throttled = computeEffectsBudget('throttled', 'turbo');

  assert.equal(coolTurbo.particleDensity, 1);
  assert.equal(warmBalanced.enableGlow, false);
  assert.ok(throttled.particleDensity < warmBalanced.particleDensity);
  assert.equal(resolveFrameIntervalMs(60), 0);
  assert.equal(resolveFrameIntervalMs(120), 0);
  assert.ok(resolveFrameIntervalMs(30) > 30);
});

test('computeMemoryHealth handles restricted browsers, reclaimed hints, and pressure alerts', () => {
  const restricted = computeMemoryHealth(null, null, false);
  assert.equal(restricted.status, 'restricted');
  assert.equal(restricted.usedHeapMb, null);

  const reclaimedWeb = computeMemoryHealth(null, null, true);
  assert.equal(reclaimedWeb.status, 'reclaimed');

  const okHeap = computeMemoryHealth(50 * 1024 * 1024, 200 * 1024 * 1024, false);
  assert.equal(okHeap.status, 'optimal');
  assert.equal(okHeap.usedHeapMb, 50);
  assert.equal(okHeap.utilization, 0.25);

  const pressured = computeMemoryHealth(180 * 1024 * 1024, 200 * 1024 * 1024, true);
  assert.equal(pressured.status, 'pressure');
});

test('classifyWsTraffic reports realtime, buffered, and reconnecting states', () => {
  assert.equal(classifyWsTraffic(0, false, 0).health, 'realtime');
  assert.equal(classifyWsTraffic(8192, false, 0).health, 'buffered');
  assert.equal(classifyWsTraffic(0, true, 2).health, 'reconnecting');
  assert.equal(classifyWsTraffic(0, true, 2).reconnectCount, 2);
});
