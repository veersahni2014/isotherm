export type PeriodKind = 'today' | 'week' | 'allTime';

export const PERIODS: readonly PeriodKind[] = ['today', 'week', 'allTime'];

export interface PeriodKeys {
  /** UTC day key, YYYY-MM-DD. */
  day: string;
  /** UTC date of this week's Monday, YYYY-MM-DD. */
  week: string;
}

/** One row on a board, keyed by the canonical name key. */
export interface BoardEntry {
  key: string;
  /** Display name, already normalised with `normalizePlayerName`. */
  name: string;
  /** Settled score of a full five-round run (1–10,000 once published). */
  score: number;
  /** Client completion timestamp in milliseconds. */
  at: number;
}

export type BoardMap = Record<string, BoardEntry>;

export interface LeaderboardBoards {
  today: BoardMap;
  week: BoardMap;
  allTime: BoardMap;
}

export type LeaderboardStatus = 'connecting' | 'live' | 'offline';

export interface LeaderboardState extends LeaderboardBoards {
  status: LeaderboardStatus;
  keys: PeriodKeys;
  /** True while the visible rows still come from the last-seen local cache. */
  usingCache: boolean;
}
