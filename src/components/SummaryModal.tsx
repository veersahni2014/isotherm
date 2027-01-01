import type { Stats } from '../game/types';
import { formatMultiplier, formatPoints, type RunSettlement } from '../game/grade';
import { MAX_ROUNDS } from '../game/run';
import { ArrowRightIcon, TrophyIcon } from './Icons';

export interface SummaryData extends RunSettlement {
  bestRound: number;
  /** Personal best before this run began, used for the summary badge. */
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
  const {
    baseTotal,
    finalTotal,
    roundsPlayed,
    bestRound,
    averageBase,
    tier,
    multiplier,
    completed,
    startBestScore,
  } = summary;
  const newBest = roundsPlayed > 0 && finalTotal > startBestScore;
  // Only completed five-round runs earn a letter grade. Every run still gets
  // its grade's multiplier applied to the base total (E and F are penalised).
  const graded = completed && tier !== null;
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
            <span className="summary__total-num">{formatPoints(finalTotal)}</span>
            <span className="summary__total-label">
              total points <small>/ 10,000</small>
            </span>
          </div>

          {roundsPlayed > 0 ? (
            <p className="summary__equation">
              {formatPoints(baseTotal)} base {formatMultiplier(multiplier)}
              {graded && tier ? ` (${tier})` : ''} = <strong>{formatPoints(finalTotal)}</strong>
            </p>
          ) : null}

          {!graded ? (
            <p className="summary__incomplete">
              {roundsPlayed === 0
                ? 'No rounds played — no letter grade awarded.'
                : `Incomplete run — finish all ${MAX_ROUNDS} rounds to earn a letter grade.`}
            </p>
          ) : null}

          <div className="summary__grid">
            <div className="summary__cell">
              <span>Rounds</span>
              <strong>
                {roundsPlayed} <small>/ {MAX_ROUNDS}</small>
              </strong>
            </div>
            <div className="summary__cell">
              <span>Avg / round</span>
              <strong>{averageBase}</strong>
            </div>
            <div className="summary__cell">
              <span>Best round</span>
              <strong>{bestRound}</strong>
            </div>
            <div
              className="summary__cell summary__cell--grade"
              data-grade={graded && tier ? tier : undefined}
            >
              <span>Run grade</span>
              <strong className="summary__grade">
                {graded && tier ? (
                  <>
                    {tier} <small>{formatMultiplier(multiplier)}</small>
                  </>
                ) : (
                  '—'
                )}
              </strong>
            </div>
          </div>

          <p className="summary__best">
            <TrophyIcon size={16} />
            <span>
              Personal best: <strong>{formatPoints(stats.bestScore)}</strong> points
              {stats.bestGrade ? (
                <>
                  {' '}
                  · best grade{' '}
                  <strong className="summary__best-grade" data-grade={stats.bestGrade}>
                    {stats.bestGrade}
                  </strong>
                </>
              ) : null}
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
