import { MAX_ROUNDS } from '../game/run';
import { MAX_LEADERBOARD_SCORE } from './protocol';
import type { BoardEntry, BoardMap } from './types';

export interface RankedEntry extends BoardEntry {
  /** Standard competition rank: 1, 2, 2, 4. */
  rank: number;
}

export interface RankGap {
  points: number;
  nextRank: number;
}

/**
 * Rank a board by score descending. Ties share a rank and the next rank is
 * skipped. Tied rows are ordered by name only so rendering is deterministic.
 */
export function rankEntries(map: BoardMap): RankedEntry[] {
  const sorted = Object.values(map).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    if (a.key !== b.key) return a.key < b.key ? -1 : 1;
    return a.at - b.at;
  });

  let previousScore: number | null = null;
  let previousRank = 0;
  return sorted.map((entry, index) => {
    const rank = entry.score === previousScore ? previousRank : index + 1;
    previousScore = entry.score;
    previousRank = rank;
    return { ...entry, rank };
  });
}

export function findRanked(ranked: RankedEntry[], key: string): RankedEntry | null {
  return ranked.find((entry) => entry.key === key) ?? null;
}

/** Points needed to catch the next distinct score above this entry, if any. */
export function gapToNext(ranked: RankedEntry[], key: string): RankGap | null {
  const own = findRanked(ranked, key);
  if (!own) return null;
  let candidate: RankedEntry | null = null;
  for (const entry of ranked) {
    if (entry.score <= own.score) break;
    candidate = entry;
  }
  if (!candidate) return null;
  return { points: candidate.score - own.score, nextRank: candidate.rank };
}

/** Keep the higher score for a name; a missing name is always added. */
export function mergeBest(
  map: BoardMap,
  incoming: BoardEntry,
): { map: BoardMap; changed: boolean } {
  const current = map[incoming.key];
  if (current && current.score >= incoming.score) return { map, changed: false };
  return { map: { ...map, [incoming.key]: incoming }, changed: true };
}

/** Return the settled score if this run may enter the leaderboard. */
export function leaderboardScore(roundsPlayed: number, finalTotal: number): number | null {
  if (roundsPlayed !== MAX_ROUNDS) return null;
  if (!Number.isInteger(finalTotal) || finalTotal <= 0 || finalTotal > MAX_LEADERBOARD_SCORE) {
    return null;
  }
  return finalTotal;
}

export function topEntries<T>(entries: T[], limit: number): T[] {
  return entries.slice(0, limit);
}
