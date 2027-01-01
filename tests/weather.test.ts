import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GeoPoint, WeatherSnapshot } from '../src/game/types';
import {
  GRID_LATS,
  GRID_LONS,
  SAMPLE_COUNT,
  formatSnapshotTime,
  interpolateRawTemp,
  isValidSnapshot,
  sampleCoords,
} from '../src/weather/grid';
import { FALLBACK_SNAPSHOT } from '../src/weather/fallbackSnapshot';
import {
  BATCH_SIZE,
  MAX_CONCURRENCY,
  RateLimitError,
  buildBatchUrl,
  buildBatches,
  fallbackRetryAt,
  fetchWeatherSnapshot,
  retryAtFromHeaders,
} from '../src/weather/openMeteo';
import { HEATMAP_HEIGHT, HEATMAP_WIDTH, buildHeatmapField } from '../src/map/heatmap';

function makeSnapshot(tempAt: (point: GeoPoint) => number | null): WeatherSnapshot {
  const temps: Array<number | null> = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 1) temps.push(tempAt(sampleCoords(i)));
  return { version: 1, fetchedAt: 1_700_000_000_000, dataTime: '2027-01-01T00:00', temps };
}

describe('Open-Meteo batching', () => {
  it('splits the 450 grid points into contiguous 100-point batches', () => {
    const batches = buildBatches();
    expect(batches).toHaveLength(5);
    expect(batches[0].coordinates).toHaveLength(100);
    expect(batches[1].coordinates).toHaveLength(100);
    expect(batches[batches.length - 1].coordinates).toHaveLength(50);

    let expectedIndex = 0;
    for (const batch of batches) {
      expect(batch.startIndex).toBe(expectedIndex);
      for (const coordinate of batch.coordinates) {
        expect(coordinate.index).toBe(expectedIndex);
        expect(sampleCoords(coordinate.index)).toEqual({
          lat: coordinate.lat,
          lon: coordinate.lon,
        });
        expectedIndex += 1;
      }
    }
    expect(expectedIndex).toBe(SAMPLE_COUNT);
  });

  it('builds a batch URL with aligned latitude and longitude lists', () => {
    const batch = buildBatches()[0];
    const url = new URL(buildBatchUrl(batch));
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(url.searchParams.get('current')).toBe('temperature_2m');
    expect(url.searchParams.get('timezone')).toBe('UTC');
    expect(url.searchParams.get('temperature_unit')).toBe('celsius');

    const lats = (url.searchParams.get('latitude') ?? '').split(',').map(Number);
    const lons = (url.searchParams.get('longitude') ?? '').split(',').map(Number);
    expect(lats).toHaveLength(BATCH_SIZE);
    expect(lons).toHaveLength(BATCH_SIZE);
    expect(lats.slice(0, 3)).toEqual([GRID_LATS[0], GRID_LATS[0], GRID_LATS[0]]);
    expect(lons.slice(0, 3)).toEqual([GRID_LONS[0], GRID_LONS[1], GRID_LONS[2]]);
    expect(url.toString().length).toBeLessThan(3000);
  });
});

describe('Open-Meteo rate limits', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('fits one snapshot plus a retried batch inside the free 600 calls/minute budget', () => {
    // Open-Meteo bills one API call per location on the free tier.
    expect(SAMPLE_COUNT).toBeLessThanOrEqual(600);
    expect(SAMPLE_COUNT + BATCH_SIZE).toBeLessThanOrEqual(600);
  });

  it('derives the retry time from response headers when they are exposed', () => {
    const now = Date.UTC(2027, 0, 1, 10, 47, 0);
    const resetSeconds = Math.floor(now / 1000) + 600;
    expect(retryAtFromHeaders(new Headers({ 'retry-after': '30' }), now)).toBe(now + 30_000);
    expect(
      retryAtFromHeaders(new Headers({ 'x-ratelimit-reset': String(resetSeconds) }), now),
    ).toBe(now + 600_000);
    expect(retryAtFromHeaders(new Headers(), now)).toBe(now + 60_000);
    expect(retryAtFromHeaders(new Headers(), now, 5_000)).toBe(now + 5_000);
  });

  it('aligns the fallback retry time with the exhausted rate-limit window', () => {
    const now = Date.UTC(2027, 0, 1, 10, 53, 26);
    expect(fallbackRetryAt('Minutely API request limit exceeded. Please try again in one minute.', now)).toBe(
      now + 60_000,
    );
    expect(fallbackRetryAt('Hourly API request limit exceeded. Please try again in the next hour.', now)).toBe(
      Date.UTC(2027, 0, 1, 11, 0, 10),
    );
    expect(fallbackRetryAt('Daily API request limit exceeded. Please try again tomorrow.', now)).toBe(
      Date.UTC(2027, 0, 2, 0, 0, 10),
    );
    expect(fallbackRetryAt(null, now)).toBe(now + 60_000);
  });

  it('reports the hourly window when rate-limit headers are hidden by CORS', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2027, 0, 1, 10, 53, 26)));
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: true,
            reason: 'Hourly API request limit exceeded. Please try again in the next hour.',
          }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const caught = await fetchWeatherSnapshot().catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(RateLimitError);
    // No Retry-After header is visible, so the hint lands on the next UTC hour.
    expect((caught as RateLimitError).retryAt).toBe(Date.UTC(2027, 0, 1, 11, 0, 10));
    expect((caught as Error).message).toContain('Hourly API request limit exceeded.');
    expect((caught as Error).message).toContain('11:00 UTC');
    expect((caught as Error).message).toContain('about 7 min');
  });

  it('stops dispatching and surfaces the rate limit instead of retrying a 429', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: true, reason: 'Minutely API request limit exceeded.' }),
          {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '45' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const caught = await fetchWeatherSnapshot().catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(RateLimitError);
    expect((caught as Error).message).toContain('rate limit reached');
    expect((caught as Error).message).toContain('Minutely API request limit exceeded.');
    expect((caught as RateLimitError).retryAt).toBeGreaterThan(Date.now());
    // Only the first concurrent batch per worker goes out: no retry and no
    // further batches once the rate limit is known.
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENCY);
    expect(fetchMock.mock.calls.length).toBeLessThan(buildBatches().length);
  });
});

describe('last recorded weather fallback', () => {
  it('ships a complete, valid snapshot recorded from Open-Meteo', () => {
    expect(FALLBACK_SNAPSHOT).not.toBeNull();
    const snapshot = FALLBACK_SNAPSHOT!;
    expect(isValidSnapshot(snapshot)).toBe(true);
    expect(snapshot.dataTime).toBe('2026-12-31T12:00');
    expect(snapshot.fetchedAt).toBe(Date.parse('2026-12-31T12:00:00Z'));

    const usable = snapshot.temps.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    );
    expect(usable).toHaveLength(SAMPLE_COUNT);
    expect(Math.min(...usable)).toBeGreaterThanOrEqual(-60);
    expect(Math.max(...usable)).toBeLessThanOrEqual(60);

    // Enough distinct whole-degree readings in the playable range for pickTarget.
    const targets = new Set(
      usable.map((value) => Math.floor(value + 0.5)).filter((value) => value >= -50 && value <= 50),
    );
    expect(targets.size).toBeGreaterThan(20);
  });

  it('shows the date for readings recorded on an earlier UTC day', () => {
    const now = Date.parse('2027-01-01T14:00:00Z');
    expect(formatSnapshotTime(Date.parse('2027-01-01T13:05:00Z'), now)).toBe('13:05 UTC');
    expect(formatSnapshotTime(Date.parse('2026-12-31T12:00:00Z'), now)).toBe(
      '31 Dec 2026, 12:00 UTC',
    );
    expect(
      formatSnapshotTime(Date.parse('2026-12-31T23:59:00Z'), Date.parse('2027-01-01T00:00:00Z')),
    ).toBe('31 Dec 2026, 23:59 UTC');
  });
});

describe('heatmap field', () => {
  const temperatureAt = ({ lat, lon }: GeoPoint): number =>
    30 - 0.9 * Math.abs(lat) + 7 * Math.sin((lon * Math.PI) / 60) + 3 * Math.cos((lat * Math.PI) / 45);

  it('has one value per heatmap pixel', () => {
    const field = buildHeatmapField(makeSnapshot(() => 12));
    expect(field).toHaveLength(HEATMAP_WIDTH * HEATMAP_HEIGHT);
    expect(field.every((value) => value === 12)).toBe(true);
  });

  it('agrees with the scoring interpolation at pixel centres, poles and the date line', () => {
    const snapshot = makeSnapshot(temperatureAt);
    const field = buildHeatmapField(snapshot);
    const probes: Array<[number, number]> = [
      [0, 0],
      [HEATMAP_WIDTH - 1, 0],
      [0, HEATMAP_HEIGHT - 1],
      [HEATMAP_WIDTH - 1, HEATMAP_HEIGHT - 1],
      [HEATMAP_WIDTH / 2, HEATMAP_HEIGHT / 2],
      [12, 300],
      [705, 37],
      [359, 181],
    ];
    for (const [px, py] of probes) {
      const lat = -90 + ((py + 0.5) * 180) / HEATMAP_HEIGHT;
      const lon = -180 + ((px + 0.5) * 360) / HEATMAP_WIDTH;
      const expected = interpolateRawTemp(snapshot, { lat, lon });
      expect(expected).not.toBeNull();
      expect(field[py * HEATMAP_WIDTH + px]).toBeCloseTo(expected as number, 4);
    }
  });

  it('bridges missing samples in the same way as the scoring field', () => {
    const snapshot = makeSnapshot(({ lat, lon }) =>
      lat === 2.5 && lon === 2.5 ? null : temperatureAt({ lat, lon }),
    );
    const field = buildHeatmapField(snapshot);
    // Pixel (361, 185) sits just north-east of the equator near (1°, 1°).
    const px = 361;
    const py = 185;
    const lat = -90 + ((py + 0.5) * 180) / HEATMAP_HEIGHT;
    const lon = -180 + ((px + 0.5) * 360) / HEATMAP_WIDTH;
    expect(field[py * HEATMAP_WIDTH + px]).toBeCloseTo(
      interpolateRawTemp(snapshot, { lat, lon }) as number,
      4,
    );
    expect(Number.isFinite(field[py * HEATMAP_WIDTH + px])).toBe(true);
  });
});
