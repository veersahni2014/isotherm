import { describe, expect, it } from 'vitest';
import type { GeoPoint, WeatherSnapshot } from '../src/game/types';
import {
  GRID_LATS,
  GRID_LONS,
  LAT_COUNT,
  LON_COUNT,
  SAMPLE_COUNT,
  clampPinLat,
  formatKm,
  formatTemperature,
  haversineKm,
  interpolateRawTemp,
  isValidSnapshot,
  nearestMatchingCell,
  normaliseLongitude,
  roundTemp,
  sampleCoords,
  sampleIndex,
} from '../src/weather/grid';

function makeSnapshot(tempAt: (point: GeoPoint) => number | null): WeatherSnapshot {
  const temps: Array<number | null> = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    temps.push(tempAt(sampleCoords(i)));
  }
  return { version: 1, fetchedAt: 1_700_000_000_000, dataTime: '2027-01-01T00:00', temps };
}

describe('grid geometry', () => {
  it('has the expected regular 12° grid', () => {
    expect(LAT_COUNT).toBe(15);
    expect(LON_COUNT).toBe(30);
    expect(LAT_COUNT * LON_COUNT).toBe(SAMPLE_COUNT);
    expect(SAMPLE_COUNT).toBe(450);
    expect(GRID_LATS[0]).toBe(-84);
    expect(GRID_LATS[LAT_COUNT - 1]).toBe(84);
    expect(GRID_LONS[0]).toBe(-174);
    expect(GRID_LONS[LON_COUNT - 1]).toBe(174);
    expect(sampleCoords(sampleIndex(0, 0))).toEqual({ lat: -84, lon: -174 });
    expect(sampleCoords(sampleIndex(LAT_COUNT - 1, LON_COUNT - 1))).toEqual({
      lat: 84,
      lon: 174,
    });
  });

  it('rounds half up for positive and negative temperatures', () => {
    expect(roundTemp(2.4)).toBe(2);
    expect(roundTemp(2.5)).toBe(3);
    expect(roundTemp(-2.5)).toBe(-2);
    expect(roundTemp(-2.6)).toBe(-3);
    expect(roundTemp(-0.5)).toBe(0);
  });

  it('normalises longitude and clamps pin latitude', () => {
    expect(normaliseLongitude(190)).toBe(-170);
    expect(normaliseLongitude(-190)).toBe(170);
    expect(normaliseLongitude(540)).toBe(-180);
    expect(clampPinLat(89)).toBe(85);
    expect(clampPinLat(-89)).toBe(-85);
  });

  it('computes realistic great-circle distances', () => {
    const london = { lat: 51.5074, lon: -0.1278 };
    const paris = { lat: 48.8566, lon: 2.3522 };
    expect(haversineKm(london, paris)).toBeGreaterThan(335);
    expect(haversineKm(london, paris)).toBeLessThan(350);
    expect(haversineKm(london, london)).toBe(0);
    // Across the date line: 179°E to 179°W at the equator is about 222 km.
    const across = haversineKm({ lat: 0, lon: 179 }, { lat: 0, lon: -179 });
    expect(across).toBeGreaterThan(220);
    expect(across).toBeLessThan(225);
  });
});

describe('temperature interpolation', () => {
  it('returns the exact sample value at a grid point', () => {
    const snapshot = makeSnapshot(({ lat, lon }) => lat + lon / 10);
    const point = { lat: GRID_LATS[8], lon: GRID_LONS[16] };
    expect(interpolateRawTemp(snapshot, point)).toBeCloseTo(point.lat + point.lon / 10, 8);
  });

  it('bilinearly interpolates between four samples', () => {
    const snapshot = makeSnapshot(({ lat, lon }) => 2 * lat + 0.25 * lon + 10);
    const point = { lat: 0.7, lon: 3.1 };
    expect(interpolateRawTemp(snapshot, point)).toBeCloseTo(10 + 2 * 0.7 + 0.25 * 3.1, 8);
  });

  it('interpolates across the date-line seam', () => {
    const snapshot = makeSnapshot(() => 12);
    expect(interpolateRawTemp(snapshot, { lat: 10, lon: 179.9 })).toBeCloseTo(12, 8);
    expect(interpolateRawTemp(snapshot, { lat: 10, lon: -179.9 })).toBeCloseTo(12, 8);
    expect(interpolateRawTemp(snapshot, { lat: 10, lon: -180 })).toBeCloseTo(12, 8);
    expect(interpolateRawTemp(snapshot, { lat: 10, lon: 180 })).toBeCloseTo(12, 8);
  });

  it('clamps pins near the poles to the outer sample rows', () => {
    const snapshot = makeSnapshot(({ lat }) => lat);
    expect(interpolateRawTemp(snapshot, { lat: 89, lon: 0 })).toBeCloseTo(84, 8);
    expect(interpolateRawTemp(snapshot, { lat: -89, lon: 0 })).toBeCloseTo(-84, 8);
  });

  it('handles missing samples without producing NaN', () => {
    const missingLat = GRID_LATS[7]; // 0°
    const missingLon = GRID_LONS[15]; // 6°
    const snapshot = makeSnapshot(({ lat, lon }) =>
      lat === missingLat && lon === missingLon ? null : 18,
    );
    expect(interpolateRawTemp(snapshot, { lat: 1, lon: 7 })).toBeCloseTo(18, 8);
    const empty = makeSnapshot(() => null);
    expect(interpolateRawTemp(empty, { lat: 0, lon: 0 })).toBeNull();
  });
});

describe('nearest matching sample', () => {
  it('finds the nearest cell whose rounded reading equals the target', () => {
    // One hot cell (21.4 → 21) north-east of (0°, 0°), a cooler cell opposite it.
    const hotLat = GRID_LATS[8]; // 12°
    const hotLon = GRID_LONS[16]; // 18°
    const coolLat = GRID_LATS[6]; // -12°
    const coolLon = GRID_LONS[13]; // -18°
    const snapshot = makeSnapshot(({ lat, lon }) => {
      if (Math.abs(lat - hotLat) < 0.01 && Math.abs(lon - hotLon) < 0.01) return 21.4;
      if (Math.abs(lat - coolLat) < 0.01 && Math.abs(lon - coolLon) < 0.01) return 20.4;
      return 5;
    });
    const point = { lat: 0, lon: 0 };
    const match = nearestMatchingCell(snapshot, 21, point);
    expect(match).not.toBeNull();
    expect(match?.lat).toBe(hotLat);
    expect(match?.lon).toBe(hotLon);
    expect(match?.distanceKm).toBeCloseTo(haversineKm(point, { lat: hotLat, lon: hotLon }), 6);
  });

  it('returns null when no sample reports the target', () => {
    const snapshot = makeSnapshot(() => 5);
    expect(nearestMatchingCell(snapshot, 30, { lat: 0, lon: 0 })).toBeNull();
  });

  it('respects the optional distance limit', () => {
    const snapshot = makeSnapshot(() => 5);
    const point = { lat: 0, lon: 0 };
    expect(nearestMatchingCell(snapshot, 5, point, { maxDistanceKm: 10 })).toBeNull();
  });
});

describe('snapshot validation and formatting', () => {
  it('accepts a structurally valid snapshot and rejects malformed ones', () => {
    const snapshot = makeSnapshot(() => 10);
    expect(isValidSnapshot(snapshot)).toBe(true);
    expect(isValidSnapshot({ ...snapshot, version: 2 })).toBe(false);
    expect(isValidSnapshot({ ...snapshot, temps: snapshot.temps.slice(1) })).toBe(false);
    expect(isValidSnapshot({ ...snapshot, temps: snapshot.temps.map(() => '10') })).toBe(false);
    expect(isValidSnapshot(null)).toBe(false);
  });

  it('formats temperatures, distances, and snapshot times for people', () => {
    expect(formatTemperature(-7)).toBe('−7°C');
    expect(formatTemperature(12)).toBe('12°C');
    expect(formatKm(0.4)).toBe('less than 1 km');
    expect(formatKm(4.24)).toBe('4.2 km');
    expect(formatKm(940.6)).toBe('941 km');
  });
});
