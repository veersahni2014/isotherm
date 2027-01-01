import { describe, expect, it } from 'vitest';
import type { GeoPoint, WeatherSnapshot } from '../src/game/types';
import { SCORING, scoreComponents, scoreGuess } from '../src/game/scoring';
import { pickTarget } from '../src/game/target';
import {
  GRID_LATS,
  GRID_LONS,
  GRID_STEP,
  LON_COUNT,
  SAMPLE_COUNT,
  haversineKm,
  sampleCoords,
} from '../src/weather/grid';

function makeSnapshot(tempAt: (point: GeoPoint) => number | null): WeatherSnapshot {
  const temps: Array<number | null> = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    temps.push(tempAt(sampleCoords(i)));
  }
  return { version: 1, fetchedAt: 1_700_000_000_000, dataTime: '2027-01-01T00:00', temps };
}

describe('score curve', () => {
  it('awards a perfect 1,000 for an exact reading at a matching cell', () => {
    expect(scoreComponents(0, 0)).toEqual({
      temperaturePoints: 700,
      distancePoints: 300,
      total: 1000,
    });
  });

  it('follows the balanced temperature curve', () => {
    expect(scoreComponents(0, 0).total).toBe(1000);
    expect(scoreComponents(2, 0).total).toBe(944);
    expect(scoreComponents(10, 0).total).toBe(720);
    expect(scoreComponents(25, 0).total).toBe(300);
    expect(scoreComponents(40, 0).temperaturePoints).toBe(0);
    expect(scoreComponents(0, 4000).total).toBe(700);
    expect(scoreComponents(0, 9000).distancePoints).toBe(0);
  });

  it('keeps components whole and within their caps', () => {
    for (const gap of [0, 1, 3.4, 12.5, 24.9, 25, 80]) {
      for (const km of [0, 0.2, 393.2, 1999.9, 4000, 12000]) {
        const parts = scoreComponents(gap, km);
        expect(parts.temperaturePoints).toBeGreaterThanOrEqual(0);
        expect(parts.temperaturePoints).toBeLessThanOrEqual(SCORING.temperatureMax);
        expect(parts.distancePoints).toBeGreaterThanOrEqual(0);
        expect(parts.distancePoints).toBeLessThanOrEqual(SCORING.distanceMax);
        expect(parts.total).toBe(parts.temperaturePoints + parts.distancePoints);
      }
    }
  });
});

describe('scoreGuess', () => {
  it('gives 1,000 for pinning a cell that reports the target temperature', () => {
    const snapshot = makeSnapshot(() => 17.2);
    const latIndex = 9;
    const lonIndex = 16;
    const cell = { lat: GRID_LATS[latIndex], lon: GRID_LONS[lonIndex] };
    const result = scoreGuess(snapshot, 17, cell);
    expect(result.noPin).toBe(false);
    expect(result.temperatureGap).toBe(0);
    expect(result.distanceKm).toBeCloseTo(0, 6);
    expect(result.total).toBe(1000);
    expect(result.nearestMatch?.index).toBe(latIndex * LON_COUNT + lonIndex);
  });

  it('combines the pin reading gap and the distance to the nearest matching cell', () => {
    // One hot cell (22°C) surrounded by 20°C. Target 20 at the hot cell:
    // gap 2 °C and the nearest matching cell is one grid step (12°) away.
    const hotLat = GRID_LATS[8]; // 12°, near the equator
    const hotLon = GRID_LONS[16]; // 18°
    const snapshot = makeSnapshot(({ lat, lon }) =>
      Math.abs(lat - hotLat) < 0.01 && Math.abs(lon - hotLon) < 0.01 ? 22 : 20,
    );
    const guess = { lat: hotLat, lon: hotLon };
    const expectedDistance = haversineKm(guess, { lat: hotLat, lon: hotLon + GRID_STEP });
    const expected = scoreComponents(2, expectedDistance);
    const result = scoreGuess(snapshot, 20, guess);
    expect(result.pinReading).toBe(22);
    expect(result.temperatureGap).toBe(2);
    expect(result.distanceKm).toBeCloseTo(expectedDistance, 6);
    expect(result.temperaturePoints).toBe(expected.temperaturePoints);
    expect(result.distancePoints).toBe(expected.distancePoints);
    expect(result.total).toBe(expected.total);
  });

  it('returns a zero no-pin result when no guess was placed', () => {
    const snapshot = makeSnapshot(() => 10);
    const result = scoreGuess(snapshot, 10, null);
    expect(result.noPin).toBe(true);
    expect(result.guess).toBeNull();
    expect(result.nearestMatch).toBeNull();
    expect(result.total).toBe(0);
    expect(result.temperaturePoints).toBe(0);
    expect(result.distancePoints).toBe(0);
  });
});

describe('pickTarget', () => {
  it('always returns a whole-degree temperature present in the snapshot, within −50…50', () => {
    const readings = [-62.4, -50.6, -49.6, -12.2, -0.4, 0.4, 23.7, 49.5, 50.4, null];
    const snapshot = makeSnapshot(({ lat, lon }) => {
      const index =
        (Math.round(lat * 2) * LON_COUNT + Math.round(lon * 2) + 7200) % readings.length;
      return readings[index];
    });
    const available = new Set(
      snapshot.temps
        .filter((value): value is number => typeof value === 'number')
        .map((value) => Math.floor(value + 0.5))
        .filter((value) => value >= -50 && value <= 50),
    );
    for (let i = 0; i < 200; i += 1) {
      const target = pickTarget(snapshot, []);
      expect(Number.isInteger(target)).toBe(true);
      expect(target).toBeGreaterThanOrEqual(-50);
      expect(target).toBeLessThanOrEqual(50);
      expect(available.has(target)).toBe(true);
    }
  });

  it('avoids recent targets when other readings are available', () => {
    const snapshot = makeSnapshot(({ lat }) => (lat > 0 ? 30 : 10));
    const rngValues = [0, 0.25, 0.5, 0.75, 0.999];
    for (const rng of rngValues) {
      expect(pickTarget(snapshot, [30], () => rng)).toBe(10);
      expect(pickTarget(snapshot, [10], () => rng)).toBe(30);
    }
  });

  it('falls back gracefully when every reading is recent', () => {
    const snapshot = makeSnapshot(() => 12);
    expect(pickTarget(snapshot, [12, 12, 12], () => 0.4)).toBe(12);
  });

  it('throws for an empty snapshot', () => {
    const snapshot = makeSnapshot(() => null);
    expect(() => pickTarget(snapshot, [])).toThrow(/no usable temperatures/i);
  });
});
