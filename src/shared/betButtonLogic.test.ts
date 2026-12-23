import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBetButtonPresentation } from './betButtonLogic.ts';

test('resolveBetButtonPresentation returns classic Aviator grass green BET (#28A909) when idle', () => {
  const res = resolveBetButtonPresentation({
    isLockedInRound: false,
    phase: 'betting',
    hasQueuedBet: false,
  });
  assert.equal(res.state, 'bet');
  assert.equal(res.label, 'BET');
  assert.ok(res.classes.includes('bg-[#28A909]'));
  assert.ok(res.classes.includes('text-white'));
});

test('resolveBetButtonPresentation returns deep red CANCEL before takeoff and when queued', () => {
  const activeBeforeTakeoff = resolveBetButtonPresentation({
    isLockedInRound: true,
    phase: 'betting',
    hasQueuedBet: false,
  });
  assert.equal(activeBeforeTakeoff.state, 'cancel_active');
  assert.equal(activeBeforeTakeoff.label, 'CANCEL');
  assert.ok(activeBeforeTakeoff.classes.includes('bg-[#B71C1C]'));
  assert.ok(activeBeforeTakeoff.classes.includes('text-white'));

  const queued = resolveBetButtonPresentation({
    isLockedInRound: false,
    phase: 'flying',
    hasQueuedBet: true,
  });
  assert.equal(queued.state, 'cancel_queued');
  assert.equal(queued.label, 'CANCEL');
  assert.ok(queued.classes.includes('bg-[#B71C1C]'));
  assert.ok(queued.classes.includes('text-white'));
});

test('resolveBetButtonPresentation transitions to prominent yellow/amber CASH OUT with dark text during flight', () => {
  const res = resolveBetButtonPresentation({
    isLockedInRound: true,
    phase: 'flying',
    hasQueuedBet: false,
  });
  assert.equal(res.state, 'cashout');
  assert.equal(res.label, 'CASH OUT');
  assert.ok(res.classes.includes('bg-[#FFB300]'));
  assert.ok(res.classes.includes('text-[#111215]'));
});
