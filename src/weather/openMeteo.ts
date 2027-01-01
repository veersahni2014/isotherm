import type { WeatherSnapshot } from '../game/types';
import {
  GRID_LATS,
  GRID_LONS,
  LAT_COUNT,
  LON_COUNT,
  SAMPLE_COUNT,
  sampleIndex,
} from './grid';

export const API_URL = 'https://api.open-meteo.com/v1/forecast';
export const BATCH_SIZE = 100;
export const MAX_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

/**
 * Open-Meteo counts one API call per requested location. The free tier allows
 * 600 calls per minute, so a 12° snapshot (450 locations) fits with enough
 * headroom for a single retried batch.
 */
export class RateLimitError extends Error {
  readonly retryAt: number;

  constructor(message: string, retryAt: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAt = retryAt;
  }
}

function formatUtcTime(timestamp: number): string {
  return `${new Date(timestamp).toISOString().slice(11, 16)} UTC`;
}

/**
 * Work out when the quota reopens. Retry-After (seconds or HTTP date) takes
 * precedence; otherwise use the Unix-seconds X-RateLimit-Reset header, and
 * fall back to the provided wait when neither is usable (the browser may not
 * be allowed to read either header cross-origin).
 */
export function retryAtFromHeaders(
  headers: Pick<Headers, 'get'>,
  now = Date.now(),
  fallbackMs = DEFAULT_RATE_LIMIT_WAIT_MS,
): number {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(now, date);
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) {
    const resetMs = reset > 1e12 ? reset : reset * 1000;
    if (resetMs > now) return resetMs;
  }
  return now + fallbackMs;
}

/**
 * Used when rate-limit headers are hidden by CORS. Open-Meteo's 429 reason
 * names the exhausted window, so align the hint with that window's reset.
 */
export function fallbackRetryAt(reason: string | null, now = Date.now()): number {
  const text = (reason ?? '').toLowerCase();
  if (text.includes('daily')) {
    const nextDay = new Date(now);
    nextDay.setUTCHours(24, 0, 10, 0);
    return nextDay.getTime();
  }
  if (text.includes('hourly')) {
    const nextHour = new Date(now);
    nextHour.setUTCMinutes(60, 10, 0);
    return nextHour.getTime();
  }
  return now + DEFAULT_RATE_LIMIT_WAIT_MS;
}

async function readErrorReason(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { reason?: unknown };
    return typeof payload?.reason === 'string' && payload.reason.trim()
      ? payload.reason.trim()
      : null;
  } catch {
    return null;
  }
}

export interface CoordinatePair {
  lat: number;
  lon: number;
  index: number;
}

export interface Batch {
  startIndex: number;
  coordinates: CoordinatePair[];
}

/** All sample points in snapshot (row-major) order. */
export function allCoordinates(): CoordinatePair[] {
  const coordinates: CoordinatePair[] = [];
  for (let li = 0; li < LAT_COUNT; li += 1) {
    for (let lj = 0; lj < LON_COUNT; lj += 1) {
      coordinates.push({
        lat: GRID_LATS[li],
        lon: GRID_LONS[lj],
        index: sampleIndex(li, lj),
      });
    }
  }
  return coordinates;
}

export function buildBatches(batchSize = BATCH_SIZE): Batch[] {
  const coordinates = allCoordinates();
  const batches: Batch[] = [];
  for (let i = 0; i < coordinates.length; i += batchSize) {
    batches.push({
      startIndex: i,
      coordinates: coordinates.slice(i, i + batchSize),
    });
  }
  return batches;
}

export function buildBatchUrl(batch: Batch): string {
  const latitude = batch.coordinates.map((point) => point.lat).join(',');
  const longitude = batch.coordinates.map((point) => point.lon).join(',');
  return (
    `${API_URL}?latitude=${latitude}&longitude=${longitude}` +
    '&current=temperature_2m&timezone=UTC&temperature_unit=celsius'
  );
}

interface OpenMeteoEntry {
  current?: {
    time?: string;
    temperature_2m?: number | null;
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function parseBatchResponse(payload: unknown, expectedLength: number): Array<number | null> {
  const entries = (Array.isArray(payload) ? payload : [payload]) as OpenMeteoEntry[];
  if (entries.length !== expectedLength) {
    throw new Error(`Expected ${expectedLength} readings but received ${entries.length}.`);
  }
  return entries.map((entry) => {
    const value = entry?.current?.temperature_2m;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  });
}

async function requestBatch(batch: Batch): Promise<Array<number | null>> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(buildBatchUrl(batch), {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (response.status === 429) {
      const now = Date.now();
      const reason = await readErrorReason(response);
      const fallbackMs = Math.max(1_000, fallbackRetryAt(reason, now) - now);
      const retryAt = retryAtFromHeaders(response.headers, now, fallbackMs);
      const minutes = Math.max(1, Math.ceil((retryAt - now) / 60_000));
      throw new RateLimitError(
        `Weather service rate limit reached${reason ? ` (${reason})` : ''}. ` +
          `Try again after ${formatUtcTime(retryAt)} (about ${minutes} min).`,
        retryAt,
      );
    }
    if (!response.ok) {
      throw new Error(`Weather service responded with ${response.status}.`);
    }
    const payload: unknown = await response.json();
    return parseBatchResponse(payload, batch.coordinates.length);
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

async function requestBatchWithRetry(batch: Batch): Promise<Array<number | null>> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      return await requestBatch(batch);
    } catch (error) {
      // Retrying inside the same rate-limit window only burns more quota.
      if (error instanceof RateLimitError) throw error;
      lastError = error;
      if (attempt < MAX_ATTEMPTS - 1) {
        await delay(500 * 2 ** attempt);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Could not load weather data.');
}

export interface FetchWeatherOptions {
  onProgress?: (completedBatches: number, totalBatches: number) => void;
}

/**
 * Fetch the full live temperature snapshot from Open-Meteo.
 * Batches run with a small concurrency cap and per-request retries.
 */
export async function fetchWeatherSnapshot(
  options: FetchWeatherOptions = {},
): Promise<WeatherSnapshot> {
  const batches = buildBatches();
  const temperatures: Array<number | null> = new Array(SAMPLE_COUNT).fill(null);
  const failures: unknown[] = [];
  const control: { rateLimitError: RateLimitError | null } = { rateLimitError: null };
  let cursor = 0;
  let completed = 0;
  let dataTime = '';

  const worker = async (): Promise<void> => {
    // Once any batch is rate-limited, stop dispatching the rest of the grid.
    while (cursor < batches.length && !control.rateLimitError) {
      const batch = batches[cursor];
      cursor += 1;
      try {
        const values = await requestBatchWithRetry(batch);
        values.forEach((value, offset) => {
          temperatures[batch.startIndex + offset] = value;
        });
        if (!dataTime) {
          // Every batch uses UTC; any non-empty timestamp identifies the model run.
          dataTime = `${new Date().toISOString().slice(0, 16)}`;
        }
      } catch (error) {
        if (error instanceof RateLimitError) {
          control.rateLimitError ??= error;
        } else {
          failures.push(error);
        }
      } finally {
        completed += 1;
        options.onProgress?.(completed, batches.length);
      }
    }
  };

  const workerCount = Math.min(MAX_CONCURRENCY, batches.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (control.rateLimitError) {
    throw control.rateLimitError;
  }

  if (failures.length > 0) {
    throw new Error(
      failures.length === batches.length
        ? 'The live weather service could not be reached.'
        : `Some live weather readings could not be loaded (${failures.length} of ${batches.length} batches failed).`,
    );
  }

  return {
    version: 1,
    fetchedAt: Date.now(),
    dataTime,
    temps: temperatures,
  };
}
