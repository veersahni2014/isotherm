import { useEffect, useState, type Ref } from 'react';
import type { GuessResult } from '../game/types';
import { formatTemperature, formatKm } from '../weather/grid';
import { ratingForScore } from '../game/rating';
import { ArrowRightIcon } from './Icons';

function useCountUp(target: number, duration = 900): number {
  const [value, setValue] = useState(0);

  useEffect(() => {
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      setValue(target);
      return undefined;
    }

    let frame = 0;
    const start = performance.now();
    const tick = (now: number): void => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      setValue(Math.round(target * eased));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);

  return value;
}

interface ResultSheetProps {
  result: GuessResult;
  round: number;
  totalRounds: number;
  onNext: () => void;
  /** Lets the app measure the sheet so the map camera can frame the reveal around it. */
  ref?: Ref<HTMLElement>;
}

export function ResultSheet({
  result,
  round,
  totalRounds,
  onNext,
  ref,
}: ResultSheetProps) {
  const shownScore = useCountUp(result.total);
  const rating = ratingForScore(result.total);
  const isFinalRound = round >= totalRounds;
  const targetValue = result.target < 0 ? `−${Math.abs(result.target)}` : String(result.target);
  const targetPercent = Math.max(0, Math.min(100, ((result.target + 50) / 100) * 100));
  const tempPercent = (result.temperaturePoints / 700) * 100;
  const distancePercent = (result.distancePoints / 300) * 100;

  let tempNote: string;
  if (result.noPin || result.pinReading === null || result.temperatureGap === null) {
    tempNote = 'No pin was placed before the timer ran out.';
  } else if (result.temperatureGap === 0) {
    tempNote = `Your pin read ${formatTemperature(result.pinReading)} — an exact match.`;
  } else {
    tempNote = `Your pin read ${formatTemperature(result.pinReading)} — ${result.temperatureGap}°C away from the target.`;
  }

  let distanceNote: string;
  if (result.noPin || !result.nearestMatch) {
    distanceNote = 'Place a pin to measure the distance to matching ground.';
  } else if (result.distanceKm < 1) {
    distanceNote = `You pinned right on a sampled place reporting ${formatTemperature(result.target)}.`;
  } else {
    distanceNote = `${formatKm(result.distanceKm)} from the nearest sampled place reporting ${formatTemperature(result.target)}.`;
  }

  return (
    <section ref={ref} className="result-sheet" role="region" aria-label={`Round ${round} result`}>
      <div className="result-sheet__grabber" aria-hidden="true" />
      <header className="result-head">
        <div className="result-head__main">
          <span className="eyebrow">
            Round {round} of {totalRounds} <span aria-hidden="true">·</span> {rating.label}
          </span>
          <div
            className="result-total"
            aria-label={`${result.total} out of 1000 points`}
          >
            <span className="result-total__num" aria-hidden="true">
              {shownScore}
            </span>
            <span className="result-total__den" aria-hidden="true">
              / 1000
            </span>
          </div>
          <p className="result-head__note">{rating.note}</p>
        </div>
        <div className="result-target" aria-label={`Target ${formatTemperature(result.target)}`}>
          <span>Target</span>
          <strong aria-hidden="true">
            {targetValue}
            <small>°C</small>
          </strong>
        </div>
      </header>

      <div className="breakdown">
        <div className="breakdown__row">
          <div className="breakdown__head">
            <span className="breakdown__label">Temperature accuracy</span>
            <strong className="breakdown__points">
              {result.temperaturePoints}
              <small> / 700</small>
            </strong>
          </div>
          <div className="meter" aria-hidden="true">
            <span
              className="meter__fill meter__fill--temp"
              style={{ width: `${tempPercent}%` }}
            />
          </div>
          <p className="breakdown__note">{tempNote}</p>
        </div>

        <div className="breakdown__row">
          <div className="breakdown__head">
            <span className="breakdown__label">Proximity to matching ground</span>
            <strong className="breakdown__points">
              {result.distancePoints}
              <small> / 300</small>
            </strong>
          </div>
          <div className="meter" aria-hidden="true">
            <span
              className="meter__fill meter__fill--dist"
              style={{ width: `${distancePercent}%` }}
            />
          </div>
          <p className="breakdown__note">{distanceNote}</p>
        </div>
      </div>

      <div
        className="legend"
        aria-label={`Heatmap colour scale from minus 50 to 50 degrees Celsius. The target ${formatTemperature(result.target)} is marked in white.`}
      >
        <div className="legend__bar" aria-hidden="true">
          <span className="legend__target" style={{ left: `${targetPercent}%` }} />
        </div>
        <div className="legend__ends" aria-hidden="true">
          <span>−50°C</span>
          <span>Live heatmap</span>
          <span>50°C</span>
        </div>
      </div>

      <div className="result-actions">
        <button type="button" className="btn btn-primary next-button" onClick={onNext}>
          <span>{isFinalRound ? 'See summary' : 'Next round'}</span>
          <ArrowRightIcon size={19} />
        </button>
      </div>
    </section>
  );
}
