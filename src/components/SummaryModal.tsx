import type { Stats } from '../game/types';
import { formatPoints } from '../game/rating';
import { MAX_ROUNDS } from '../game/run';
import { ArrowRightIcon, TrophyIcon } from './Icons';

export interface SummaryData {
  totalScore: number;
  roundsPlayed: number;
  bestRound: number;
  bestStreak: number;
  startBestScore: number;
}

interface SummaryModalProps {
  playerName: string;
  summary: SummaryData;
  stats: Stats;
  isStarting: boolean;
  onPlayAgain: () => void;
  onMenu: () => void;
}

export function SummaryModal({
  playerName,
  summary,
  stats,
  isStarting,
  onPlayAgain,
  onMenu,
}: SummaryModalProps) {
  const { totalScore, roundsPlayed, bestRound, bestStreak, startBestScore } = summary;
  const newBest = roundsPlayed > 0 && totalScore > startBestScore;
  const average = roundsPlayed > 0 ? Math.round(totalScore / roundsPlayed) : 0;
  const heading =
    roundsPlayed === 0
      ? `Nothing pinned yet, ${playerName}.`
      : roundsPlayed === 1
        ? `${playerName}, one temperature down.`
        : `${playerName}, ${roundsPlayed} temperatures down.`;

  return (
    <div className="summary" role="dialog" aria-modal="true" aria-labelledby="summary-title">
      <div className="summary__backdrop" aria-hidden="true" />
      <div className="summary__scroll">
        <div className="summary__card">
          <div className="summary__top">
            <span className="eyebrow">Run complete</span>
            {newBest ? (
              <span className="best-badge">
                <TrophyIcon size={14} />
                New personal best
              </span>
            ) : null}
          </div>

          <h2 className="summary__title" id="summary-title">
            {heading}
          </h2>

          <div className="summary__total">
            <span className="summary__total-num">{formatPoints(totalScore)}</span>
            <span className="summary__total-label">total points</span>
          </div>

          <div className="summary__grid">
            <div className="summary__cell">
              <span>Rounds</span>
              <strong>
                {roundsPlayed} <small>/ {MAX_ROUNDS}</small>
              </strong>
            </div>
            <div className="summary__cell">
              <span>Avg / round</span>
              <strong>{average}</strong>
            </div>
            <div className="summary__cell">
              <span>Best round</span>
              <strong>{bestRound}</strong>
            </div>
            <div className="summary__cell">
              <span>Strong streak</span>
              <strong>{bestStreak}</strong>
            </div>
          </div>

          <p className="summary__best">
            <TrophyIcon size={16} />
            <span>
              Personal best: <strong>{formatPoints(stats.bestScore)}</strong> points
              {stats.bestStreak > 0 ? ` · ${stats.bestStreak}-round streak` : ''}
            </span>
          </p>

          <div className="summary__actions">
            <button
              type="button"
              className="btn btn-primary btn-xl"
              onClick={onPlayAgain}
              disabled={isStarting}
              autoFocus
            >
              <span>{isStarting ? 'Updating weather…' : 'Play again'}</span>
              {!isStarting ? <ArrowRightIcon size={20} /> : null}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onMenu}
              disabled={isStarting}
            >
              Back to menu
            </button>
          </div>

          <p className="summary__foot">
            ISOTHERM by Veer Sahni · Weather data by{' '}
            <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
              Open-Meteo
            </a>{' '}
            · Map data Natural Earth
          </p>
        </div>
      </div>
    </div>
  );
}
