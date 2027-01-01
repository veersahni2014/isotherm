import type { Stats, WeatherSnapshot } from './types';
import { isValidSnapshot } from '../weather/grid';

const SNAPSHOT_KEY = 'isotherm.snapshot.v1';
const STATS_KEY = 'isotherm.stats.v1';

const EMPTY_STATS: Stats = {
  bestScore: 0,
  bestStreak: 0,
  bestRound: 0,
  runsPlayed: 0,
};

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadCachedSnapshot(): WeatherSnapshot | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidSnapshot(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSnapshot(snapshot: WeatherSnapshot): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage can be full or disabled (private mode). The game still works in memory.
  }
}

function safeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function loadStats(): Stats {
  const store = storage();
  if (!store) return { ...EMPTY_STATS };
  try {
    const raw = store.getItem(STATS_KEY);
    if (!raw) return { ...EMPTY_STATS };
    const parsed = JSON.parse(raw) as Partial<Stats>;
    return {
      bestScore: safeCount(parsed.bestScore),
      bestStreak: safeCount(parsed.bestStreak),
      bestRound: safeCount(parsed.bestRound),
      runsPlayed: safeCount(parsed.runsPlayed),
    };
  } catch {
    return { ...EMPTY_STATS };
  }
}

export function saveStats(stats: Stats): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage failures.
  }
}
