import { normalizePlayerName } from '../game/player';
import {
  LEADERBOARD_PAGE_SIZE,
  LEADERBOARD_SCHEMA_VERSION,
  MAX_LEADERBOARD_SCORE,
  nameKeyFor,
} from './protocol';
import { periodKeysAt } from './periods';
import { mergeBest, rankEntries } from './ranking';
import type {
  BoardEntry,
  BoardMap,
  LeaderboardBoards,
  PeriodKeys,
  PeriodKind,
} from './types';

export const BOARD_CACHE_KEY = 'isotherm.leaderboard.board.v1';
export const OWN_BESTS_KEY = 'isotherm.leaderboard.own.v1';

const MAX_OWN_RECORDS = 120;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CachedBoard {
  keys: PeriodKeys;
  boards: LeaderboardBoards;
  hasEntries: boolean;
}

export interface OwnBestRecord {
  period: PeriodKind;
  periodId: string;
  entry: BoardEntry;
}

function browserStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPeriodKind(value: unknown): value is PeriodKind {
  return value === 'today' || value === 'week' || value === 'allTime';
}

export function isBoardEntry(value: unknown): value is BoardEntry {
  if (!isRecord(value)) return false;
  const { key, name, score, at } = value;
  if (typeof key !== 'string' || typeof name !== 'string') return false;
  if (!Number.isInteger(score) || (score as number) <= 0 || (score as number) > MAX_LEADERBOARD_SCORE) {
    return false;
  }
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return false;
  const normalized = normalizePlayerName(name);
  return normalized.length > 0 && normalized === name && nameKeyFor(name) === key;
}

function toBoardMap(values: unknown): BoardMap {
  const map: BoardMap = {};
  if (!Array.isArray(values)) return map;
  for (const value of values) {
    if (!isBoardEntry(value)) continue;
    const merged = mergeBest(map, value);
    Object.assign(map, merged.map);
  }
  return map;
}

function compactBoard(map: BoardMap): BoardEntry[] {
  return rankEntries(map)
    .slice(0, LEADERBOARD_PAGE_SIZE)
    .map(({ key, name, score, at }) => ({ key, name, score, at }));
}

export function readCachedBoard(
  now: number,
  storage: StorageLike | null = browserStorage(),
): CachedBoard | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BOARD_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.v !== LEADERBOARD_SCHEMA_VERSION) return null;
    const savedKeys = parsed.keys;
    const savedBoards = parsed.boards;
    if (!isRecord(savedKeys) || !isRecord(savedBoards)) return null;
    if (typeof savedKeys.day !== 'string' || typeof savedKeys.week !== 'string') return null;

    const currentKeys = periodKeysAt(now);
    const today = savedKeys.day === currentKeys.day ? toBoardMap(savedBoards.today) : {};
    const week = savedKeys.week === currentKeys.week ? toBoardMap(savedBoards.week) : {};
    const allTime = toBoardMap(savedBoards.allTime);
    const boards: LeaderboardBoards = { today, week, allTime };
    const hasEntries =
      Object.keys(today).length > 0 ||
      Object.keys(week).length > 0 ||
      Object.keys(allTime).length > 0;
    return { keys: currentKeys, boards, hasEntries };
  } catch {
    return null;
  }
}

export function writeCachedBoard(
  boards: LeaderboardBoards,
  keys: PeriodKeys,
  storage: StorageLike | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(
      BOARD_CACHE_KEY,
      JSON.stringify({
        v: LEADERBOARD_SCHEMA_VERSION,
        savedAt: Date.now(),
        keys,
        boards: {
          today: compactBoard(boards.today),
          week: compactBoard(boards.week),
          allTime: compactBoard(boards.allTime),
        },
      }),
    );
  } catch {
    // Storage can be full or disabled. The live board still works in memory.
  }
}

export function readOwnBests(
  storage: StorageLike | null = browserStorage(),
): OwnBestRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OWN_BESTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.v !== LEADERBOARD_SCHEMA_VERSION) return [];
    if (!Array.isArray(parsed.records)) return [];
    const records: OwnBestRecord[] = [];
    for (const value of parsed.records) {
      if (!isRecord(value) || !isPeriodKind(value.period)) continue;
      if (typeof value.periodId !== 'string' || !isBoardEntry(value.entry)) continue;
      records.push({ period: value.period, periodId: value.periodId, entry: value.entry });
    }
    return records.slice(-MAX_OWN_RECORDS);
  } catch {
    return [];
  }
}

export function writeOwnBests(
  records: OwnBestRecord[],
  storage: StorageLike | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(
      OWN_BESTS_KEY,
      JSON.stringify({
        v: LEADERBOARD_SCHEMA_VERSION,
        records: records.slice(-MAX_OWN_RECORDS),
      }),
    );
  } catch {
    // Ignore quota / private-mode failures.
  }
}

/**
 * Keep only own records for the active day/week (plus all-time), and only the
 * highest score per period + name.
 */
export function activeOwnBests(
  records: OwnBestRecord[],
  keys: PeriodKeys,
): OwnBestRecord[] {
  const kept = new Map<string, OwnBestRecord>();
  for (const record of records) {
    const activeId =
      record.period === 'allTime' ? 'all' : record.period === 'today' ? keys.day : keys.week;
    if (record.periodId !== activeId) continue;
    const mapKey = `${record.period}:${record.periodId}:${record.entry.key}`;
    const existing = kept.get(mapKey);
    if (!existing || record.entry.score > existing.entry.score) kept.set(mapKey, record);
  }
  return [...kept.values()].slice(-MAX_OWN_RECORDS);
}

export function ownRecordKey(record: Pick<OwnBestRecord, 'period' | 'periodId' | 'entry'>): string {
  return `${record.period}:${record.periodId}:${record.entry.key}`;
}
