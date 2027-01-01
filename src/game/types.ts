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
  distancePoints: number;
  total: number;
  noPin: boolean;
}

export interface RunState {
  snapshot: WeatherSnapshot;
  playerName: string;
  round: number;
  target: number;
  totalScore: number;
  roundsPlayed: number;
  strongStreak: number;
  bestStreak: number;
  bestRound: number;
  recentTargets: number[];
  /** Personal best before this run began, used for the summary badge. */
  startBestScore: number;
}

export interface Stats {
  bestScore: number;
  bestStreak: number;
  bestRound: number;
  runsPlayed: number;
}
