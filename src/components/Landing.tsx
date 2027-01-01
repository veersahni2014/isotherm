import type { Stats } from '../game/types';
import { formatPoints } from '../game/rating';
import { SAMPLE_COUNT } from '../weather/grid';
import {
  ArrowRightIcon,
  BrandMark,
  HeatmapIcon,
  PinIcon,
  TimerIcon,
} from './Icons';

export type WeatherStatus = 'loading' | 'refreshing' | 'ready' | 'error';

export interface WeatherUiState {
  status: WeatherStatus;
  progress: number;
  completed: number;
  total: number;
  error: string | null;
  usingStale: boolean;
}

interface LandingProps {
  weather: WeatherUiState;
  mapReady: boolean;
  mapError: string | null;
  stats: Stats;
  isStarting: boolean;
  lastUpdatedLabel: string | null;
  onStart: () => void;
  onRetry: () => void;
}

const STEPS = [
  {
    number: '01',
    title: 'Read the target',
    copy: 'A real temperature, pulled from live readings around the world.',
    Icon: PinIcon,
  },
  {
    number: '02',
    title: 'Pin your place',
    copy: 'You have 45 seconds. Tap the map, drag to fine-tune, then lock it in.',
    Icon: TimerIcon,
  },
  {
    number: '03',
    title: 'Watch the heatmap',
    copy: 'Closer temperature and nearer matching ground mean more points.',
    Icon: HeatmapIcon,
  },
];

export function Landing({
  weather,
  mapReady,
  mapError,
  stats,
  isStarting,
  lastUpdatedLabel,
  onStart,
  onRetry,
}: LandingProps) {
  const isBusy =
    isStarting ||
    weather.status === 'loading' ||
    weather.status === 'refreshing' ||
    !mapReady;
  const canStart =
    weather.status === 'ready' && mapReady && !mapError && !isBusy;
  const progressPercent = Math.round(Math.max(0, Math.min(1, weather.progress)) * 100);

  let ctaLabel = 'Start a run';
  if (mapError) ctaLabel = 'Map unavailable';
  else if (weather.status === 'error') ctaLabel = 'Weather unavailable';
  else if (weather.status === 'loading') ctaLabel = `Gathering live weather… ${progressPercent}%`;
  else if (weather.status === 'refreshing') ctaLabel = `Updating live weather… ${progressPercent}%`;
  else if (isStarting) ctaLabel = 'Preparing your run…';
  else if (!mapReady) ctaLabel = 'Charting the world…';

  return (
    <div className="landing" role="dialog" aria-modal="true" aria-labelledby="landing-title">
      <div className="landing__veil" aria-hidden="true" />
      <div className="landing__scroll">
        <div className="landing__content">
          <header className="hero">
            <div className="hero__brand">
              <BrandMark size={58} className="hero__mark" />
              <span className="eyebrow">A live world-weather game</span>
            </div>
            <h1 className="hero__title" id="landing-title">
              ISOTHERM
            </h1>
            <p className="hero__byline">BY VEER SAHNI</p>
            <p className="hero__tagline">
              The world is full of temperatures.
              <br />
              <strong>Find the one you&apos;re looking for.</strong>
            </p>
          </header>

          <ol className="howto" aria-label="How to play">
            {STEPS.map(({ number, title, copy, Icon }) => (
              <li className="howto__card" key={number}>
                <div className="howto__top">
                  <span className="howto__icon">
                    <Icon size={21} />
                  </span>
                  <span className="howto__num">{number}</span>
                </div>
                <strong className="howto__title">{title}</strong>
                <span className="howto__copy">{copy}</span>
              </li>
            ))}
          </ol>

          <section className="landing__stats" aria-label="Your records">
            <div className="stat">
              <span className="stat__label">Best run</span>
              <strong className="stat__value">
                {stats.bestScore > 0 ? formatPoints(stats.bestScore) : '—'}
              </strong>
            </div>
            <div className="stat">
              <span className="stat__label">Best round</span>
              <strong className="stat__value">
                {stats.bestRound > 0 ? formatPoints(stats.bestRound) : '—'}
              </strong>
            </div>
            <div className="stat">
              <span className="stat__label">Longest streak</span>
              <strong className="stat__value">
                {stats.bestStreak > 0 ? `${stats.bestStreak}×` : '—'}
              </strong>
            </div>
          </section>

          <div className="landing__cta">
            <button
              type="button"
              className="btn btn-primary btn-xl landing__start"
              onClick={onStart}
              disabled={!canStart}
            >
              <span>{ctaLabel}</span>
              {canStart ? <ArrowRightIcon size={20} /> : null}
            </button>

            {weather.status === 'loading' || weather.status === 'refreshing' ? (
              <div className="weather-progress" role="status" aria-live="polite">
                <div className="weather-progress__bar" aria-hidden="true">
                  <span style={{ width: `${progressPercent}%` }} />
                </div>
                <span>
                  {weather.completed} of {weather.total} live readings batches ·{' '}
                  {SAMPLE_COUNT.toLocaleString('en-US')} places
                </span>
              </div>
            ) : null}

            {weather.status === 'error' ? (
              <div className="weather-note weather-note--error" role="alert">
                <span>{weather.error ?? 'The live weather service could not be reached.'}</span>
                <button type="button" className="text-button" onClick={onRetry}>
                  Try again
                </button>
              </div>
            ) : null}

            {weather.status === 'ready' && weather.usingStale ? (
              <div className="weather-note weather-note--stale" role="status">
                <span>
                  {weather.error ?? 'Live weather could not be refreshed.'} Playing with the snapshot
                  from {lastUpdatedLabel ?? 'earlier'}.
                </span>
                <button type="button" className="text-button" onClick={onRetry}>
                  Retry
                </button>
              </div>
            ) : null}

            {mapError ? (
              <div className="weather-note weather-note--error" role="alert">
                <span>The map could not be initialised. {mapError}</span>
              </div>
            ) : null}

            {weather.status === 'ready' && !weather.usingStale && !mapError ? (
              <p className="landing__live">
                <span className="live-dot" aria-hidden="true" />
                Live snapshot {lastUpdatedLabel ? `at ${lastUpdatedLabel}` : 'ready'} · refreshed
                every 30 minutes
              </p>
            ) : null}
          </div>

          <footer className="landing__footer">
            <span>ISOTHERM by Veer Sahni</span>
            <span aria-hidden="true">·</span>
            <span>
              Weather data by{' '}
              <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
                Open-Meteo
              </a>
            </span>
            <span aria-hidden="true">·</span>
            <span>Map data Natural Earth</span>
            <span aria-hidden="true">·</span>
            <span>Endless rounds</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
