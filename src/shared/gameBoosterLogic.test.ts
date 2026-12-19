import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateRenderProfile,
  classifyPingHealth,
  classifyThermalState,
  computeClockDriftFactor,
  createInitialPingState,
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

test('allocateRenderProfile scales DPR, rays, workers, and enforces eco fallback when throttled', () => {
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
  assert.ok(turbo.workerThreads >= 2);

  const throttled = allocateRenderProfile(highEnd, 'throttled', createInitialPingState(), 'turbo');
  assert.equal(throttled.profile, 'eco');
  assert.equal(throttled.targetDpr, 1);
  assert.equal(throttled.targetFps, 30);

  const eco = allocateRenderProfile(lowEnd, 'cool', createInitialPingState());
  assert.equal(eco.profile, 'eco');
  assert.equal(eco.targetDpr, 1);
});
