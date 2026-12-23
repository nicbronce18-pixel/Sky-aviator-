import assert from 'node:assert/strict';
import test from 'node:test';
import type { LiveBetEntry } from './types.ts';
import {
  computeRoundBetSummary,
  formatBetTime,
  formatInrExact,
  getMultiplierPillBucket,
} from './transactionFormat.ts';

test('formatInrExact uses Indian grouping and two decimal places', () => {
  assert.equal(formatInrExact(500), '₹500.00');
  assert.equal(formatInrExact(1170), '₹1,170.00');
  assert.equal(formatInrExact(45000), '₹45,000.00');
  assert.equal(formatInrExact(50000), '₹50,000.00');
  assert.equal(formatInrExact(0), '₹0.00');
  assert.equal(formatInrExact(Number.NaN), '₹0.00');
  assert.equal(formatInrExact(-250.5), '-₹250.50');
});

test('getMultiplierPillBucket maps <2x blue, 2x-10x purple, >10x pink', () => {
  assert.equal(getMultiplierPillBucket(1.0), 'blue');
  assert.equal(getMultiplierPillBucket(1.99), 'blue');
  assert.equal(getMultiplierPillBucket(2.0), 'purple');
  assert.equal(getMultiplierPillBucket(5.42), 'purple');
  assert.equal(getMultiplierPillBucket(10.0), 'purple');
  assert.equal(getMultiplierPillBucket(10.01), 'pink');
  assert.equal(getMultiplierPillBucket(125.5), 'pink');
});

test('formatBetTime returns HH:MM:SS or fallback for invalid timestamps', () => {
  assert.equal(formatBetTime(0), '--:--:--');
  assert.equal(formatBetTime(Number.NaN), '--:--:--');
  const formatted = formatBetTime(new Date(2026, 0, 1, 9, 5, 7).getTime());
  assert.equal(formatted, '09:05:07');
});

test('computeRoundBetSummary computes exact active, cashed out, and payout totals', () => {
  const sample: LiveBetEntry[] = [
    {
      betId: 'b1',
      sessionId: 'u1',
      playerName: 'Pilot',
      roundId: 'R-10',
      panelIndex: 0,
      amount: 500,
      autoCashout: null,
      status: 'cashed_out',
      cashoutMultiplier: 2.34,
      payout: 1170,
      createdAt: 1000,
    },
    {
      betId: 'b2',
      sessionId: 'u2',
      playerName: 'Ace',
      roundId: 'R-10',
      panelIndex: 0,
      amount: 1000,
      autoCashout: null,
      status: 'active',
      cashoutMultiplier: null,
      payout: null,
      createdAt: 1001,
    },
    {
      betId: 'b3',
      sessionId: 'u3',
      playerName: 'Sky',
      roundId: 'R-10',
      panelIndex: 0,
      amount: 200,
      autoCashout: null,
      status: 'lost',
      cashoutMultiplier: null,
      payout: 0,
      createdAt: 1002,
    },
  ];
  assert.deepEqual(computeRoundBetSummary(sample), {
    totalBetsCount: 3,
    activeBetsCount: 1,
    cashedOutCount: 1,
    totalPayoutInr: 1170,
  });
});
