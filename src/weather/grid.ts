import type { GeoPoint, MatchCell, WeatherSnapshot } from '../game/types';

export const GRID_STEP = 12;
export const LAT_COUNT = 15;
export const LON_COUNT = 30;
export const SAMPLE_COUNT = LAT_COUNT * LON_COUNT;
export const EARTH_RADIUS_KM = 6371;
export const PIN_LAT_LIMIT = 85;
export const SNAPSHOT_TTL_MS = 30 * 60 * 1000;

export const GRID_LATS: number[] = Array.from(
  { length: LAT_COUNT },
  (_, i) => -90 + GRID_STEP / 2 + i * GRID_STEP,
);

export const GRID_LONS: number[] = Array.from(
  { length: LON_COUNT },
  (_, i) => -180 + GRID_STEP / 2 + i * GRID_STEP,
);

export function sampleIndex(latIndex: number, lonIndex: number): number {
  return latIndex * LON_COUNT + lonIndex;
}

export function sampleCoords(index: number): GeoPoint {
  const latIndex = Math.floor(index / LON_COUNT);
  const lonIndex = index % LON_COUNT;
  return { lat: GRID_LATS[latIndex], lon: GRID_LONS[lonIndex] };
}

/** Round half up, including for negative temperatures: -2.5 → -2. */
export function roundTemp(value: number): number {
  return Math.floor(value + 0.5);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampPinLat(lat: number): number {
  return clamp(lat, -PIN_LAT_LIMIT, PIN_LAT_LIMIT);
}

/** Normalise longitude to the interval [-180, 180). */
export function normaliseLongitude(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isUsableTemp(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Bilinear interpolation of the 12° temperature grid at any point.
 * Longitude wraps around the date line and latitude is clamped to the
 * outermost sample rows. Returns null when none of the surrounding samples
 * contain usable data.
 */
export function interpolateRawTemp(snapshot: WeatherSnapshot, point: GeoPoint): number | null {
  const lat = clamp(point.lat, GRID_LATS[0], GRID_LATS[LAT_COUNT - 1]);
  const y = (lat - GRID_LATS[0]) / GRID_STEP;
  const y0 = Math.min(Math.floor(y), LAT_COUNT - 1);
  const y1 = Math.min(y0 + 1, LAT_COUNT - 1);
  const fy = y1 === y0 ? 0 : y - y0;

  // Shift longitude relative to the first sample centre (174° west of zero),
  // then wrap onto [0, 360) so -180° and +180° both interpolate across the seam.
  const westOfFirst = (((point.lon - GRID_LONS[0]) % 360) + 360) % 360;
  const x = westOfFirst / GRID_STEP;
  const x0 = Math.floor(x) % LON_COUNT;
  const x1 = (x0 + 1) % LON_COUNT;
  const fx = x - Math.floor(x);

  const corners = [
    { li: y0, lj: x0, w: (1 - fy) * (1 - fx) },
    { li: y0, lj: x1, w: (1 - fy) * fx },
    { li: y1, lj: x0, w: fy * (1 - fx) },
    { li: y1, lj: x1, w: fy * fx },
  ];

  let total = 0;
  let weight = 0;
  for (const corner of corners) {
    const raw = snapshot.temps[sampleIndex(corner.li, corner.lj)];
    if (isUsableTemp(raw) && corner.w > 0) {
      total += raw * corner.w;
      weight += corner.w;
    }
  }
  if (weight > 0) return total / weight;

  // Rare fallback for a gap in the grid: use the nearest usable sample.
  let best = Infinity;
  let fallback: number | null = null;
  for (let i = 0; i < snapshot.temps.length; i += 1) {
    const raw = snapshot.temps[i];
    if (!isUsableTemp(raw)) continue;
    const distance = haversineKm(point, sampleCoords(i));
    if (distance < best) {
      best = distance;
      fallback = raw;
    }
  }
  return fallback;
}

export interface NearestMatchOptions {
  /** Inclusive upper bound on distance, useful for tests. */
  maxDistanceKm?: number;
}

/**
 * Find the closest grid sample whose whole-degree reading equals the target.
 * "Matching places" therefore always exist for targets produced by pickTarget.
 */
export function nearestMatchingCell(
  snapshot: WeatherSnapshot,
  target: number,
  point: GeoPoint,
  options: NearestMatchOptions = {},
): MatchCell | null {
  const maxDistance = options.maxDistanceKm ?? Infinity;
  let bestDistance = Infinity;
  let best: MatchCell | null = null;

  for (let i = 0; i < snapshot.temps.length; i += 1) {
    const raw = snapshot.temps[i];
    if (!isUsableTemp(raw) || roundTemp(raw) !== target) continue;
    const coords = sampleCoords(i);
    const distance = haversineKm(point, coords);
    if (distance < bestDistance && distance <= maxDistance) {
      bestDistance = distance;
      best = { ...coords, index: i, temp: raw, distanceKm: distance };
    }
  }
  return best;
}

export function isFreshSnapshot(snapshot: WeatherSnapshot, now = Date.now()): boolean {
  return now - snapshot.fetchedAt < SNAPSHOT_TTL_MS;
}

export function isValidSnapshot(value: unknown): value is WeatherSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<WeatherSnapshot>;
  return (
    candidate.version === 1 &&
    typeof candidate.fetchedAt === 'number' &&
    Number.isFinite(candidate.fetchedAt) &&
    typeof candidate.dataTime === 'string' &&
    Array.isArray(candidate.temps) &&
    candidate.temps.length === SAMPLE_COUNT &&
    candidate.temps.every((temp) => temp === null || (typeof temp === 'number' && Number.isFinite(temp)))
  );
}

export function formatTemperature(value: number): string {
  return `${value < 0 ? '−' : ''}${Math.abs(value)}°C`;
}

export function formatSignedGap(value: number): string {
  return `${value}°C`;
}

export function formatKm(km: number): string {
  if (km < 1) return 'less than 1 km';
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * "13:05 UTC" for a reading from today (UTC); older readings (for example the
 * bundled last-recorded fallback) include the date so they can't be mistaken
 * for live weather.
 */
export function formatSnapshotTime(fetchedAt: number, now = Date.now()): string {
  const date = new Date(fetchedAt);
  const current = new Date(now);
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  const time = `${hours}:${minutes} UTC`;
  const sameUtcDay =
    date.getUTCFullYear() === current.getUTCFullYear() &&
    date.getUTCMonth() === current.getUTCMonth() &&
    date.getUTCDate() === current.getUTCDate();
  if (sameUtcDay) return time;
  return `${date.getUTCDate()} ${MONTH_LABELS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${time}`;
}
