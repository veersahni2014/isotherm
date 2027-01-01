import type { Page, Route } from '@playwright/test';
import type { WeatherSnapshot } from '../src/game/types';
import { GRID_LATS, GRID_LONS, LON_COUNT, sampleIndex } from '../src/weather/grid';

export const MOCK_TIME = '2027-01-15T12:00';

/**
 * A smooth, deterministic "planet" used to answer Open-Meteo requests in E2E
 * tests. The test process and the browser compute identical readings.
 */
export function syntheticTemperature(lat: number, lon: number): number {
  const value =
    26 -
    0.62 * Math.abs(lat) +
    9 * Math.sin((lon * Math.PI) / 45) +
    2.5 * Math.sin((lat * Math.PI) / 18);
  return Math.round(value * 10) / 10;
}

export function buildMockSnapshot(fetchedAt = Date.now()): WeatherSnapshot {
  const temps: number[] = new Array(GRID_LATS.length * LON_COUNT).fill(null);
  GRID_LATS.forEach((lat, latIndex) => {
    GRID_LONS.forEach((lon, lonIndex) => {
      temps[sampleIndex(latIndex, lonIndex)] = syntheticTemperature(lat, lon);
    });
  });
  return { version: 1, fetchedAt, dataTime: MOCK_TIME, temps };
}

export interface MockWeatherOptions {
  /** Number of requests that should fail with HTTP 500 before answering normally. */
  failFirst?: number;
  /** When set, every request fails with this HTTP status. */
  failStatus?: number;
  /** Fine-grained failure control: return true to fail the given 1-based request. */
  shouldFail?: (attemptNumber: number) => boolean;
  /** Delay before answering, in milliseconds. */
  delayMs?: number;
}

export interface MockWeatherHandle {
  getRequestCount: () => number;
}

async function fulfilBatch(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  const lats = (url.searchParams.get('latitude') ?? '').split(',').map(Number);
  const lons = (url.searchParams.get('longitude') ?? '').split(',').map(Number);
  const body = lats.map((lat, index) => ({
    current: {
      time: MOCK_TIME,
      temperature_2m: syntheticTemperature(lat, lons[index]),
    },
  }));
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(body),
  });
}

export async function mockOpenMeteo(page: Page, options: MockWeatherOptions = {}): Promise<MockWeatherHandle> {
  let requests = 0;
  const failFirst = options.failFirst ?? 0;

  await page.route('**/v1/forecast**', async (route) => {
    requests += 1;
    const attemptNumber = requests;
    if (options.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
    const shouldFail =
      options.failStatus !== undefined ||
      (failFirst > 0 && attemptNumber <= failFirst) ||
      options.shouldFail?.(attemptNumber) === true;
    if (shouldFail) {
      const status = options.failStatus ?? 500;
      const headers: Record<string, string> = { 'access-control-allow-origin': '*' };
      let reason = 'Mock failure';
      if (status === 429) {
        reason = 'Minutely API request limit exceeded.';
        headers['retry-after'] = '60';
        headers['x-ratelimit-reset'] = String(Math.ceil(Date.now() / 1000) + 60);
        headers['access-control-expose-headers'] = 'retry-after, x-ratelimit-reset';
      }
      await route.fulfill({
        status,
        contentType: 'application/json',
        headers,
        body: JSON.stringify({ error: true, reason }),
      });
      return;
    }
    await fulfilBatch(route);
  });

  return { getRequestCount: () => requests };
}
