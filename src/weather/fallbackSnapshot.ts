import recorded from '../data/fallbackSnapshot.json';
import type { WeatherSnapshot } from '../game/types';
import { isValidSnapshot } from './grid';

/**
 * Real recorded readings for the full 12° grid, kept in the bundle so the game
 * can still run when Open-Meteo rate-limits a first-time visitor who has no
 * cached snapshot on the device.
 *
 * Source: Open-Meteo Historical Forecast API, 450/450 places at
 * 2026-12-31 12:00 UTC. `fetchedAt` is the observation time, so the snapshot
 * is always treated as stale and the UI shows when it was recorded.
 */
const parsed: unknown = recorded;

export const FALLBACK_SNAPSHOT: WeatherSnapshot | null = isValidSnapshot(parsed) ? parsed : null;
