import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampMultiplierAtCrash,
  computeClockOffsetUpdate,
  normalizeRoundPhase,
  parseRoundSequence,
  shouldAcceptRoundEvent,
} from './crashSyncLogic.ts';

test('parseRoundSequence extracts numeric sequence from canonical round IDs', () => {
  assert.equal(parseRoundSequence('R-1045'), 1045);
  assert.equal(parseRoundSequence('round_42'), 42);
  assert.equal(parseRoundSequence(''), null);
  assert.equal(parseRoundSequence('abc'), null);
});

test('normalizeRoundPhase maps waiting/flying/crashed cleanly', () => {
  assert.equal(normalizeRoundPhase('waiting'), 'betting');
  assert.equal(normalizeRoundPhase('betting'), 'betting');
  assert.equal(normalizeRoundPhase('flying'), 'flying');
  assert.equal(normalizeRoundPhase('started'), 'flying');
  assert.equal(normalizeRoundPhase('crashed'), 'crashed');
});

test('shouldAcceptRoundEvent rejects stale roundIds and regressive phase transitions', () => {
  // Stale lower roundId must be rejected
  assert.equal(shouldAcceptRoundEvent('R-1050', 'flying', 'R-1049', 'crashed'), false);
  assert.equal(shouldAcceptRoundEvent('R-1050', 'betting', 'R-1048', 'flying'), false);

  // Newer roundId must be accepted
  assert.equal(shouldAcceptRoundEvent('R-1050', 'crashed', 'R-1051', 'betting'), true);
  assert.equal(shouldAcceptRoundEvent('R-1050', 'flying', 'R-1052', 'flying'), true);

  // Same roundId: forward or equal allowed, backward rejected
  assert.equal(shouldAcceptRoundEvent('R-1050', 'betting', 'R-1050', 'flying'), true);
  assert.equal(shouldAcceptRoundEvent('R-1050', 'flying', 'R-1050', 'flying'), true);
  assert.equal(shouldAcceptRoundEvent('R-1050', 'flying', 'R-1050', 'crashed'), true);
  assert.equal(shouldAcceptRoundEvent('R-1050', 'crashed', 'R-1050', 'flying'), false);
  assert.equal(shouldAcceptRoundEvent('R-1050', 'flying', 'R-1050', 'betting'), false);

  // Missing roundId rejected
  assert.equal(shouldAcceptRoundEvent('R-1050', 'flying', '', 'flying'), false);
});

test('computeClockOffsetUpdate snaps on first sample or large drift and smooths small jitter', () => {
  const first = computeClockOffsetUpdate(0, false, 10050, 10000);
  assert.equal(first.synced, true);
  assert.equal(first.offsetMs, 50);

  const smooth = computeClockOffsetUpdate(50, true, 10100, 10000);
  assert.equal(smooth.synced, true);
  assert.equal(smooth.offsetMs, 60); // 50 + (100 - 50) * 0.2

  const snap = computeClockOffsetUpdate(60, true, 12000, 10000);
  assert.equal(snap.synced, true);
  assert.equal(snap.offsetMs, 2000);
});

test('clampMultiplierAtCrash never exceeds authoritative crashPoint', () => {
  assert.equal(clampMultiplierAtCrash(3.45, 2.71), 2.71);
  assert.equal(clampMultiplierAtCrash(1.85, 2.71), 1.85);
  assert.equal(clampMultiplierAtCrash(0.5, 2.0), 1.0);
});
