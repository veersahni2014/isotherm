import { useState } from 'react';
import { formatPoints } from '../game/grade';
import { nameKeyFor } from '../leaderboard/protocol';
import { rankEntries } from '../leaderboard/ranking';
import type { LeaderboardState, PeriodKind } from '../leaderboard/types';
import { useNow } from '../hooks/useNow';
import { ArrowRightIcon, TrophyIcon } from './Icons';
import {
  emptyBoardCopy,
  LeaderboardStatusPill,
  PeriodTabs,
  resetSummary,
} from './LeaderboardTabs';

interface LeaderboardPreviewProps {
  leaderboard: LeaderboardState;
  playerName: string;
  onOpen: () => void;
}

/**
 * Compact landing-screen card: top three for one timeframe, with a door into
 * the full overlay. Hidden until there is live data or a last-seen cache.
 */
export function LeaderboardPreview({ leaderboard, playerName, onOpen }: LeaderboardPreviewProps) {
  const [period, setPeriod] = useState<PeriodKind>('today');
  const now = useNow();
  const ranked = rankEntries(leaderboard[period]);
  const top = ranked.slice(0, 3);
  const playerKey = nameKeyFor(playerName);
  const hasAnyEntries =
    Object.keys(leaderboard.today).length > 0 ||
    Object.keys(leaderboard.week).length > 0 ||
    Object.keys(leaderboard.allTime).length > 0;

  if (leaderboard.status !== 'live' && !hasAnyEntries) return null;

  return (
    <section
      className="lb-preview"
      aria-labelledby="lb-preview-title"
      data-status={leaderboard.status}
      data-period={period}
    >
      <div className="lb-preview__head">
        <div className="lb-preview__heading">
          <span className="eyebrow">Live standings</span>
          <h2 className="lb-preview__title" id="lb-preview-title">
            Leaderboard
          </h2>
        </div>
        <LeaderboardStatusPill status={leaderboard.status} />
      </div>

      <div className="lb-preview__controls">
        <PeriodTabs value={period} onChange={setPeriod} idPrefix="lb-preview" compact />
        <span className="lb-preview__reset">{resetSummary(period, now).split(' · ')[0]}</span>
      </div>

      <div
        className="lb-preview__body"
        id="lb-preview-panel"
        role="tabpanel"
        aria-labelledby={`lb-preview-tab-${period}`}
      >
        {top.length > 0 ? (
          <ol className="lb-mini-list" aria-label="Top three players">
            {top.map((entry) => {
              const isYou = playerKey.length > 0 && entry.key === playerKey;
              return (
                <li
                  key={`${entry.key}-${entry.score}`}
                  className={`lb-mini-row${isYou ? ' is-you' : ''}`}
                  data-you={isYou ? 'true' : undefined}
                >
                  <span className="lb-mini-row__rank">{entry.rank}</span>
                  <span className="lb-mini-row__name" title={entry.name}>
                    {entry.name}
                    {isYou ? <span className="lb-you">You</span> : null}
                  </span>
                  <span className="lb-mini-row__score">{formatPoints(entry.score)}</span>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="lb-preview__empty">{emptyBoardCopy(period)}</p>
        )}

        {leaderboard.status !== 'live' && hasAnyEntries ? (
          <p className="lb-preview__note">Showing last seen standings.</p>
        ) : null}
      </div>

      <button
        type="button"
        className="lb-preview__all"
        onClick={onOpen}
        aria-haspopup="dialog"
      >
        <TrophyIcon size={15} />
        <span>View full leaderboard</span>
        <ArrowRightIcon size={15} />
      </button>
    </section>
  );
}
