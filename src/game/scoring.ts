import type { GeoPoint, GuessResult, WeatherSnapshot } from './types';
import {
  clamp,
  interpolateRawTemp,
  nearestMatchingCell,
  roundTemp,
} from '../weather/grid';

export const SCORING = {
  temperatureMax: 1000,
  /** Temperature accuracy reaches zero at this gap (in whole °C). */
  temperatureZeroGap: 25,
  /** A round at or above this score extends the strong-round streak. */
  strongRoundScore: 700,
} as const;

export interface ScoreComponents {
  temperaturePoints: number;
  total: number;
}

/** The scoring curve on its own, separated so it is easy to tune and test. */
export function scoreComponents(temperatureGap: number): ScoreComponents {
  const temperatureFactor = clamp(1 - temperatureGap / SCORING.temperatureZeroGap, 0, 1);
  const temperaturePoints = Math.round(SCORING.temperatureMax * temperatureFactor);
  return {
    temperaturePoints,
    total: temperaturePoints,
  };
}

/**
 * Score a guess out of 1,000 from temperature alone:
 *   up to 1,000 for how closely the pin's interpolated, rounded reading
 *   matches the target. The nearest matching place is still returned for the
 *   reveal map, but how far away it is never changes the score.
 * Passing `guess = null` produces a zero-point no-pin result.
 */
export function scoreGuess(
  snapshot: WeatherSnapshot,
  target: number,
  guess: GeoPoint | null,
): GuessResult {
  if (!guess) {
    return {
      target,
      guess: null,
      pinRawTemp: null,
      pinReading: null,
      temperatureGap: null,
      nearestMatch: null,
      distanceKm: 0,
      temperaturePoints: 0,
      total: 0,
      noPin: true,
    };
  }

  const pinRawTemp = interpolateRawTemp(snapshot, guess);
  const pinReading = pinRawTemp === null ? null : roundTemp(pinRawTemp);
  const temperatureGap = pinReading === null ? null : Math.abs(pinReading - target);
  const nearestMatch = nearestMatchingCell(snapshot, target, guess);

  if (temperatureGap === null) {
    // This should only be reachable with a corrupt snapshot; degrade safely.
    return {
      target,
      guess,
      pinRawTemp,
      pinReading,
      temperatureGap,
      nearestMatch,
      distanceKm: nearestMatch?.distanceKm ?? 0,
      temperaturePoints: 0,
      total: 0,
      noPin: false,
    };
  }

  const components = scoreComponents(temperatureGap);

  return {
    target,
    guess,
    pinRawTemp,
    pinReading,
    temperatureGap,
    nearestMatch,
    distanceKm: nearestMatch?.distanceKm ?? 0,
    ...components,
    noPin: false,
  };
}
