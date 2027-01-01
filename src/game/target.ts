import type { WeatherSnapshot } from './types';
import { roundTemp } from '../weather/grid';

export const TARGET_MIN = -50;
export const TARGET_MAX = 50;
export const RECENT_TARGET_MEMORY = 3;

/**
 * Choose a target temperature from temperatures that actually exist in the
 * live snapshot. Values are whole degrees and always sit inside −50…50 °C.
 * Recent targets are skipped whenever any other reading is available.
 */
export function pickTarget(
  snapshot: WeatherSnapshot,
  recentTargets: number[] = [],
  rng: () => number = Math.random,
): number {
  const all: number[] = [];
  for (const raw of snapshot.temps) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const rounded = roundTemp(raw);
    if (rounded >= TARGET_MIN && rounded <= TARGET_MAX) all.push(rounded);
  }
  if (all.length === 0) {
    throw new Error('The weather snapshot has no usable temperatures.');
  }

  const recent = recentTargets.slice(-RECENT_TARGET_MEMORY);
  const recentSet = new Set(recent);

  let pool = all.filter((temp) => !recentSet.has(temp));
  if (pool.length === 0 && recent.length > 0) {
    const last = recent[recent.length - 1];
    pool = all.filter((temp) => temp !== last);
  }
  if (pool.length === 0) pool = all;

  const roll = Math.min(0.999999999, Math.max(0, rng()));
  return pool[Math.floor(roll * pool.length)];
}
