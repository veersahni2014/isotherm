import type { GeoPoint, GuessResult, WeatherSnapshot } from './types';
import {
  clamp,
  interpolateRawTemp,
  nearestMatchingCell,
  roundTemp,
} from '../weather/grid';

export const SCORING = {
  temperatureMax: 700,
  distanceMax: 300,
  /** Temperature accuracy reaches zero at this gap (in whole °C). */
  temperatureZeroGap: 25,
  /** Distance points reach zero at this many kilometres. */
  distanceZeroKm: 4000,
  /** A round at or above this score extends the strong-round streak. */
  strongRoundScore: 700,
} as const;

export interface ScoreComponents {
  temperaturePoints: number;
  distancePoints: number;
  total: number;
}

/** The scoring curve on its own, separated so it is easy to tune and test. */
export function scoreComponents(temperatureGap: number, distanceKm: number): ScoreComponents {
  const temperatureFactor = clamp(1 - temperatureGap / SCORING.temperatureZeroGap, 0, 1);
  const distanceFactor = clamp(1 - distanceKm / SCORING.distanceZeroKm, 0, 1);
  const temperaturePoints = Math.round(SCORING.temperatureMax * temperatureFactor);
  const distancePoints = Math.round(SCORING.distanceMax * distanceFactor);
  return {
    temperaturePoints,
    distancePoints,
    total: temperaturePoints + distancePoints,
  };
}

/**
 * Score a guess out of 1,000:
 *   up to 700 for matching the target temperature at the pin, and
 *   up to 300 for being close to the nearest sampled place reporting the target.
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
      distancePoints: 0,
      total: 0,
      noPin: true,
    };
  }

  const pinRawTemp = interpolateRawTemp(snapshot, guess);
  const pinReading = pinRawTemp === null ? null : roundTemp(pinRawTemp);
  const temperatureGap = pinReading === null ? null : Math.abs(pinReading - target);
  const nearestMatch = nearestMatchingCell(snapshot, target, guess);

  if (temperatureGap === null || !nearestMatch) {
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
      distancePoints: 0,
      total: 0,
      noPin: false,
    };
  }

  const components = scoreComponents(temperatureGap, nearestMatch.distanceKm);

  return {
    target,
    guess,
    pinRawTemp,
    pinReading,
    temperatureGap,
    nearestMatch,
    distanceKm: nearestMatch.distanceKm,
    ...components,
    noPin: false,
  };
}
