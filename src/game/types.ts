import type { GradeTier } from './grade';

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface WeatherSnapshot {
  version: 1;
  /** Browser timestamp (ms) when the snapshot was fetched. */
  fetchedAt: number;
  /** UTC timestamp reported by Open-Meteo for the model data. */
  dataTime: string;
  /** Row-major temperatures in °C: 36 latitude rows × 72 longitude columns. */
  temps: Array<number | null>;
}

export interface MatchCell extends GeoPoint {
  index: number;
  /** Raw (unrounded) temperature at this sample point. */
  temp: number;
  distanceKm: number;
}

export interface GuessResult {
  target: number;
  guess: GeoPoint | null;
  pinRawTemp: number | null;
  pinReading: number | null;
  temperatureGap: number | null;
  nearestMatch: MatchCell | null;
  distanceKm: number;
  temperaturePoints: number;
  total: number;
  noPin: boolean;
}

export interface RunState {
  snapshot: WeatherSnapshot;
  playerName: string;
  round: number;
  target: number;
  /** Sum of the rounds' base scores (0–1,000 each); multiplied once at run end. */
  baseTotal: number;
  roundsPlayed: number;
  bestRound: number;
  recentTargets: number[];
  /** Personal best before this run began, used for the summary badge. */
  startBestScore: number;
}

export interface Stats {
  /** Best settled run total (base total × run-grade multiplier), 0–10,000. */
  bestScore: number;
  /** Best letter grade earned on a completed five-round run. */
  bestGrade: GradeTier | null;
  bestRound: number;
  runsPlayed: number;
}
