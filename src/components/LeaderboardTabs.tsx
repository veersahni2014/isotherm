import type { KeyboardEvent } from 'react';
import { formatCountdown, nextResetAt, PERIOD_LABELS } from '../leaderboard/periods';
import { PERIODS, type LeaderboardStatus, type PeriodKind } from '../leaderboard/types';

interface PeriodTabsProps {
  value: PeriodKind;
  onChange: (period: PeriodKind) => void;
  idPrefix: string;
  compact?: boolean;
}

/** Accessible tab strip: arrow keys move selection, only the active tab is in tab order. */
export function PeriodTabs({ value, onChange, idPrefix, compact = false }: PeriodTabsProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % PERIODS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + PERIODS.length) % PERIODS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = PERIODS.length - 1;
    if (nextIndex < 0) return;

    event.preventDefault();
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[nextIndex]?.focus();
    onChange(PERIODS[nextIndex]);
  };

  return (
    <div
      className={`lb-tabs${compact ? ' lb-tabs--compact' : ''}`}
      role="tablist"
      aria-label="Leaderboard timeframe"
    >
      {PERIODS.map((period, index) => {
        const selected = value === period;
        return (
          <button
            key={period}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${period}`}
            className={`lb-tab${selected ? ' is-active' : ''}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={selected ? 0 : -1}
            data-period={period}
            onClick={() => onChange(period)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {PERIOD_LABELS[period]}
          </button>
        );
      })}
    </div>
  );
}

interface LeaderboardStatusPillProps {
  status: LeaderboardStatus;
}

export function LeaderboardStatusPill({ status }: LeaderboardStatusPillProps) {
  const label = status === 'live' ? 'Live' : status === 'connecting' ? 'Connecting' : 'Reconnecting';
  return (
    <span className={`lb-status lb-status--${status}`} role="status">
      <span className="lb-status__dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export function resetSummary(period: PeriodKind, now: number): string {
  if (period === 'allTime') return 'No reset · best retained full run since launch';
  const target = nextResetAt(now, period);
  if (target === null) return '';
  const countdown = formatCountdown(target - now);
  return period === 'today'
    ? `Resets in ${countdown} · 00:00 UTC`
    : `Resets Monday 00:00 UTC · in ${countdown}`;
}

export function emptyBoardCopy(period: PeriodKind): string {
  if (period === 'today') return 'No full runs yet today. Finish all 5 rounds to claim #1.';
  if (period === 'week') return 'No full runs yet this week. Finish all 5 rounds to claim #1.';
  return 'No full runs yet. Finish all 5 rounds to claim #1.';
}

export function playersLabel(count: number): string {
  return count === 1 ? '1 player' : `${count} players`;
}
