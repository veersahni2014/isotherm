import type { PeriodKeys, PeriodKind } from './types';

export const PERIOD_LABELS: Record<PeriodKind, string> = {
  today: 'Today',
  week: 'This week',
  allTime: 'All-time',
};

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/** UTC calendar day as YYYY-MM-DD. */
export function formatDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * The UTC date of the Monday that starts this week. Using the Monday's date
 * instead of an ISO week number keeps year boundaries unambiguous.
 */
export function formatWeekKey(timestamp: number): string {
  const date = new Date(timestamp);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return formatDayKey(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday));
}

export function periodKeysAt(timestamp: number): PeriodKeys {
  return { day: formatDayKey(timestamp), week: formatWeekKey(timestamp) };
}

export function periodIdFor(period: PeriodKind, keys: PeriodKeys): string {
  if (period === 'today') return keys.day;
  if (period === 'week') return keys.week;
  return 'all';
}

/** The next UTC midnight for Today, the next Monday 00:00 UTC for This week. */
export function nextResetAt(timestamp: number, period: PeriodKind): number | null {
  if (period === 'allTime') return null;
  const date = new Date(timestamp);
  if (period === 'today') {
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  }
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  const nextMondayDate = date.getUTCDate() - daysSinceMonday + 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), nextMondayDate);
}

/** "2d 6h", "6h 14m", "14m", "<1m" — for reset countdowns. */
export function formatCountdown(remainingMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, remainingMs) / 60_000);
  if (totalMinutes < 1) return '<1m';
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}
