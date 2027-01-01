import type { Stats, WeatherSnapshot } from './types';
import { isValidSnapshot } from '../weather/grid';
import { normalizePlayerName } from './player';
import { isGradeTier } from './grade';

const SNAPSHOT_KEY = 'isotherm.snapshot.v1';
/** v2 resets records on the new 0–10,000 settled scale (grades, no streak). */
const STATS_KEY = 'isotherm.stats.v2';
const LEGACY_STATS_KEY = 'isotherm.stats.v1';
const PLAYER_KEY = 'isotherm.player.v1';

const EMPTY_STATS: Stats = {
  bestScore: 0,
  bestGrade: null,
  bestRound: 0,
  runsPlayed: 0,
};

function dropLegacyStats(store: Storage): void {
  try {
    store.removeItem(LEGACY_STATS_KEY);
  } catch {
    // Ignore; the old key is simply unused.
  }
}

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
  dropLegacyStats(store);
  try {
    const raw = store.getItem(STATS_KEY);
    if (!raw) return { ...EMPTY_STATS };
    const parsed = JSON.parse(raw) as Partial<Stats>;
    return {
      bestScore: safeCount(parsed.bestScore),
      bestGrade: isGradeTier(parsed.bestGrade) ? parsed.bestGrade : null,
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
  dropLegacyStats(store);
  try {
    store.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage failures.
  }
}

export function loadPlayerName(): string {
  const store = storage();
  if (!store) return '';
  try {
    return normalizePlayerName(store.getItem(PLAYER_KEY) ?? '');
  } catch {
    return '';
  }
}

export function savePlayerName(name: string): void {
  const normalized = normalizePlayerName(name);
  const store = storage();
  if (!store || !normalized) return;
  try {
    store.setItem(PLAYER_KEY, normalized);
  } catch {
    // Ignore storage failures; the name still lives in memory for this visit.
  }
}
