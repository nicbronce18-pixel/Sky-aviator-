import type { LiveBetEntry } from './types.ts';

export type MultiplierPillBucket = 'blue' | 'purple' | 'pink';

/**
 * Formats an amount in Indian Rupees with standard en-IN grouping and 2 decimals.
 * Examples: 500 -> "₹500.00", 1170 -> "₹1,170.00", 45000 -> "₹45,000.00".
 */
export function formatInrExact(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const absFormatted = Math.abs(safe).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return safe < 0 ? `-₹${absFormatted}` : `₹${absFormatted}`;
}

/**
 * Formats a unix millisecond timestamp into compact 24-hour HH:MM:SS.
 */
export function formatBetTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '--:--:--';
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Classifies crash/cashout multipliers into the requested 3-color pill scale:
 * - blue: < 2.00x
 * - purple: 2.00x to 10.00x (inclusive of 2.00x and 10.00x)
 * - pink: > 10.00x
 */
export function getMultiplierPillBucket(multiplier: number): MultiplierPillBucket {
  if (!Number.isFinite(multiplier) || multiplier < 2) return 'blue';
  if (multiplier <= 10) return 'purple';
  return 'pink';
}

export function getMultiplierPillClasses(multiplier: number): string {
  const bucket = getMultiplierPillBucket(multiplier);
  if (bucket === 'pink') {
    return 'bg-[#EC4899]/20 border-[#F472B6]/50 text-[#F472B6]';
  }
  if (bucket === 'purple') {
    return 'bg-[#9333EA]/20 border-[#C084FC]/45 text-[#C084FC]';
  }
  return 'bg-[#0EA5E9]/15 border-[#38BDF8]/40 text-[#38BDF8]';
}

/**
 * Computes exact live active/settled bet counts and total payout from round entries.
 */
export function computeRoundBetSummary(bets: LiveBetEntry[]): {
  totalBetsCount: number;
  activeBetsCount: number;
  cashedOutCount: number;
  totalPayoutInr: number;
} {
  let activeBetsCount = 0;
  let cashedOutCount = 0;
  let totalPayoutInr = 0;

  for (const bet of bets) {
    if (bet.status === 'active') {
      activeBetsCount += 1;
    } else if (bet.status === 'cashed_out') {
      cashedOutCount += 1;
      totalPayoutInr += Number.isFinite(bet.payout ?? 0) ? (bet.payout ?? 0) : 0;
    }
  }

  return {
    totalBetsCount: bets.length,
    activeBetsCount,
    cashedOutCount,
    totalPayoutInr: Math.round(totalPayoutInr * 100) / 100,
  };
}
