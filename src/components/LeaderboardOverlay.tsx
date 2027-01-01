import { useEffect, useRef, useState } from 'react';
import { formatPoints } from '../game/grade';
import { normalizePlayerName } from '../game/player';
import { useNow } from '../hooks/useNow';
import { PERIOD_LABELS } from '../leaderboard/periods';
import { LEADERBOARD_PAGE_SIZE, nameKeyFor } from '../leaderboard/protocol';
import { findRanked, rankEntries, type RankedEntry } from '../leaderboard/ranking';
import type { LeaderboardState, PeriodKind } from '../leaderboard/types';
import { CloseIcon, TrophyIcon } from './Icons';
import {
  emptyBoardCopy,
  LeaderboardStatusPill,
  PeriodTabs,
  playersLabel,
  resetSummary,
} from './LeaderboardTabs';
import { SoundToggle } from './SoundToggle';

interface LeaderboardOverlayProps {
  leaderboard: LeaderboardState;
  playerName: string;
  soundEnabled: boolean;
  onClose: () => void;
  onRetry: () => void;
  onToggleSound: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function YouTag() {
  return <span className="lb-you">You</span>;
}

function Podium({ entries, playerKey }: { entries: RankedEntry[]; playerKey: string }) {
  return (
    <ol className="lb-podium" aria-label="Top three players">
      {entries.map((entry, index) => {
        const isYou = playerKey.length > 0 && entry.key === playerKey;
        return (
          <li
            key={`${entry.key}-${entry.score}`}
            className={`lb-podium__item${isYou ? ' is-you' : ''}`}
            data-slot={index + 1}
            data-medal={entry.rank}
          >
            <span className="lb-podium__rank">
              #{entry.rank}
              {isYou ? <YouTag /> : null}
            </span>
            <span className="lb-podium__name" title={entry.name}>
              {entry.name}
            </span>
            <span className="lb-podium__score">{formatPoints(entry.score)}</span>
            <span className="lb-podium__pts">pts</span>
          </li>
        );
      })}
    </ol>
  );
}

function RankedRows({ entries, playerKey }: { entries: RankedEntry[]; playerKey: string }) {
  return (
    <ol className="lb-rows" aria-label="Ranked players">
      {entries.map((entry) => {
        const isYou = playerKey.length > 0 && entry.key === playerKey;
        return (
          <li
            key={`${entry.key}-${entry.score}`}
            className={`lb-row${isYou ? ' is-you' : ''}`}
            data-you={isYou ? 'true' : undefined}
          >
            <span className="lb-row__rank">{entry.rank}</span>
            <span className="lb-row__name" title={entry.name}>
              {entry.name}
              {isYou ? <YouTag /> : null}
            </span>
            <span className="lb-row__score">{formatPoints(entry.score)}</span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Full-screen / centred leaderboard dialog with tabs, a top-three podium and
 * the rest of the top 50. The player's own row is pinned when it falls outside
 * the visible list. While open it traps focus; Escape or a backdrop click closes it.
 */
export function LeaderboardOverlay({
  leaderboard,
  playerName,
  soundEnabled,
  onClose,
  onRetry,
  onToggleSound,
}: LeaderboardOverlayProps) {
  const [period, setPeriod] = useState<PeriodKind>('today');
  const now = useNow();
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    panel?.querySelector<HTMLElement>('.lb-overlay__close')?.focus();

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.getClientRects().length > 0,
      );
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      previous?.focus();
    };
  }, [onClose]);

  const ranked = rankEntries(leaderboard[period]);
  const top = ranked.slice(0, 3);
  const rest = ranked.slice(3, LEADERBOARD_PAGE_SIZE);
  const playerKey = nameKeyFor(playerName);
  const displayName = normalizePlayerName(playerName);
  const mine = findRanked(ranked, playerKey);
  const minePosition = mine ? ranked.indexOf(mine) : -1;
  const mineInVisibleList = mine !== null && minePosition < LEADERBOARD_PAGE_SIZE;

  const state =
    ranked.length > 0
      ? leaderboard.status === 'offline'
        ? 'offline-cached'
        : 'ranked'
      : leaderboard.status === 'offline'
        ? 'offline-empty'
        : leaderboard.status === 'connecting'
          ? 'loading'
          : 'empty';

  const retry = (
    <button type="button" className="btn btn-ghost lb-overlay__retry" onClick={onRetry}>
      Try again
    </button>
  );

  return (
    <div
      className="lb-overlay"
      data-state={state}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="lb-overlay__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lb-overlay-title"
        aria-describedby="lb-overlay-subtitle"
        ref={panelRef}
        tabIndex={-1}
      >
        <header className="lb-overlay__head">
          <div className="lb-overlay__heading">
            <span className="eyebrow">Live standings</span>
            <h2 className="lb-overlay__title" id="lb-overlay-title">
              Leaderboard
            </h2>
            <p className="lb-overlay__subtitle" id="lb-overlay-subtitle">
              Best 5-round run · one row per player name
            </p>
          </div>
          <div className="lb-overlay__tools">
            <LeaderboardStatusPill status={leaderboard.status} />
            <SoundToggle
              enabled={soundEnabled}
              onToggle={onToggleSound}
              className="sound-toggle--overlay"
            />
            <button
              type="button"
              className="lb-overlay__close"
              onClick={onClose}
              aria-label="Close leaderboard"
              title="Close leaderboard"
            >
              <CloseIcon size={20} />
            </button>
          </div>
        </header>

        <div className="lb-overlay__controls">
          <PeriodTabs value={period} onChange={setPeriod} idPrefix="lb-overlay" />
          <p className="lb-overlay__reset">{resetSummary(period, now)}</p>
        </div>

        {leaderboard.status !== 'live' && ranked.length > 0 ? (
          <div className="lb-overlay__banner" role="status">
            <span>
              {leaderboard.status === 'offline'
                ? 'Reconnecting — showing last seen standings.'
                : 'Connecting — showing last seen standings.'}
            </span>
            <button type="button" className="lb-overlay__banner-retry" onClick={onRetry}>
              Retry now
            </button>
          </div>
        ) : null}

        <div
          className="lb-overlay__scroll"
          id="lb-overlay-panel"
          role="tabpanel"
          aria-labelledby={`lb-overlay-tab-${period}`}
          aria-busy={state === 'loading' ? 'true' : undefined}
        >
          {state === 'loading' ? (
            <div className="lb-overlay__state lb-overlay__state--loading" role="status">
              <div className="lb-skeleton lb-skeleton--podium" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <p>Connecting to the live board…</p>
            </div>
          ) : null}

          {state === 'offline-empty' ? (
            <div className="lb-overlay__state lb-overlay__state--offline">
              <span className="lb-state-icon" aria-hidden="true">
                <TrophyIcon size={26} />
              </span>
              <strong>Leaderboard unavailable</strong>
              <p>Could not reach the live broker. Check your connection and try again.</p>
              {retry}
            </div>
          ) : null}

          {state === 'empty' ? (
            <div className="lb-overlay__state lb-overlay__state--empty">
              <span className="lb-state-icon" aria-hidden="true">
                <TrophyIcon size={26} />
              </span>
              <strong>No scores on this board yet</strong>
              <p>{emptyBoardCopy(period)}</p>
            </div>
          ) : null}

          {state === 'ranked' || state === 'offline-cached' ? (
            <>
              <div className="lb-overlay__summary">
                <span>{playersLabel(ranked.length)}</span>
                <span>{PERIOD_LABELS[period]}</span>
              </div>
              <Podium entries={top} playerKey={playerKey} />
              {rest.length > 0 ? (
                <>
                  <p className="lb-rank-heading" aria-hidden="true">
                    <span>Rank</span>
                    <span>Player</span>
                    <span>Score</span>
                  </p>
                  <RankedRows entries={rest} playerKey={playerKey} />
                </>
              ) : null}
            </>
          ) : null}
        </div>

        {(state === 'ranked' || state === 'offline-cached') && !mineInVisibleList ? (
          <footer className="lb-overlay__foot" aria-live="polite">
            {mine ? (
              <div className="lb-row lb-row--pinned is-you" data-you="true">
                <span className="lb-row__rank">{mine.rank}</span>
                <span className="lb-row__name" title={mine.name}>
                  {mine.name}
                  <YouTag />
                </span>
                <span className="lb-row__score">{formatPoints(mine.score)}</span>
              </div>
            ) : (
              <p className="lb-overlay__unranked">
                {playerKey ? (
                  <>
                    <strong>{displayName}</strong> · Unranked{' '}
                    {period === 'allTime' ? 'all-time' : period === 'today' ? 'today' : 'this week'} —
                    finish all 5 rounds to enter.
                  </>
                ) : (
                  'Enter a name and finish a 5-round run to appear here.'
                )}
              </p>
            )}
          </footer>
        ) : null}
      </section>
    </div>
  );
}
