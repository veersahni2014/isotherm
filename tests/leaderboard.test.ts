import { describe, expect, it } from 'vitest';
import { gradeRun } from '../src/game/grade';
import {
  activeOwnBests,
  BOARD_CACHE_KEY,
  OWN_BESTS_KEY,
  readCachedBoard,
  readOwnBests,
  writeCachedBoard,
  writeOwnBests,
  type StorageLike,
} from '../src/leaderboard/cache';
import {
  formatCountdown,
  formatDayKey,
  formatWeekKey,
  nextResetAt,
  periodKeysAt,
  periodIdFor,
} from '../src/leaderboard/periods';
import {
  activeSubscriptionTopics,
  decodeScoreMessage,
  decodeScorePayload,
  decodeSyncRequest,
  encodeScorePayload,
  encodeSyncRequest,
  expiringSubscriptionTopics,
  LEADERBOARD_SYNC_TOPIC,
  MAX_LEADERBOARD_SCORE,
  nameKeyFor,
  parseScoreTopic,
  scoreTopic,
} from '../src/leaderboard/protocol';
import {
  gapToNext,
  leaderboardScore,
  mergeBest,
  rankEntries,
  topEntries,
} from '../src/leaderboard/ranking';
import type { BoardEntry, BoardMap } from '../src/leaderboard/types';

function entry(name: string, score: number, at = 1_000): BoardEntry {
  return { key: nameKeyFor(name), name, score, at };
}

function memoryStorage(): StorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

describe('leaderboard periods', () => {
  it('derives UTC day and Monday-based week keys', () => {
    // Friday 1 Jan 2027 belongs to the week starting Monday 28 Dec 2026.
    const friday = Date.parse('2027-01-01T12:00:00Z');
    expect(formatDayKey(friday)).toBe('2027-01-01');
    expect(formatWeekKey(friday)).toBe('2026-12-28');
    expect(periodKeysAt(friday)).toEqual({ day: '2027-01-01', week: '2026-12-28' });

    // Sunday is still the same week; Monday 00:00 UTC starts a new one.
    const sunday = Date.parse('2027-01-03T23:59:59Z');
    const monday = Date.parse('2027-01-04T00:00:00Z');
    expect(formatWeekKey(sunday)).toBe('2026-12-28');
    expect(formatWeekKey(monday)).toBe('2027-01-04');

    // A Monday is its own week start, and year boundaries don't shift it.
    expect(formatWeekKey(Date.parse('2027-01-01T00:00:00Z'))).toBe('2026-12-28');
    expect(formatWeekKey(Date.parse('2027-01-04T00:00:00Z'))).toBe('2027-01-04');
    expect(formatWeekKey(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12-28');
  });

  it('computes the next reset for Today and This week', () => {
    const now = Date.parse('2027-01-01T18:30:00Z');
    expect(nextResetAt(now, 'today')).toBe(Date.parse('2027-01-02T00:00:00Z'));
    expect(nextResetAt(now, 'week')).toBe(Date.parse('2027-01-04T00:00:00Z'));
    expect(nextResetAt(now, 'allTime')).toBeNull();

    // On Sunday, the weekly reset is the very next midnight.
    const sunday = Date.parse('2027-01-03T08:00:00Z');
    expect(nextResetAt(sunday, 'week')).toBe(Date.parse('2027-01-04T00:00:00Z'));
  });

  it('formats reset countdowns', () => {
    expect(formatCountdown(-5)).toBe('<1m');
    expect(formatCountdown(30_000)).toBe('<1m');
    expect(formatCountdown(14 * 60_000 + 59_000)).toBe('14m');
    expect(formatCountdown((6 * 60 + 14) * 60_000)).toBe('6h 14m');
    expect(formatCountdown((2 * 24 + 6) * 60 * 60_000)).toBe('2d 6h');
    expect(formatCountdown(3 * 24 * 60 * 60_000)).toBe('3d');
  });

  it('maps period kinds to their ids', () => {
    const keys = { day: '2027-01-01', week: '2026-12-28' };
    expect(periodIdFor('today', keys)).toBe('2027-01-01');
    expect(periodIdFor('week', keys)).toBe('2026-12-28');
    expect(periodIdFor('allTime', keys)).toBe('all');
  });
});

describe('leaderboard protocol', () => {
  const keys = { day: '2027-01-01', week: '2026-12-28' };

  it('derives one canonical topic key per name, ignoring case and spacing', () => {
    expect(nameKeyFor('Kunal')).toBe(nameKeyFor('  kUnAl  '));
    expect(nameKeyFor('Kunal')).not.toBe(nameKeyFor('Kunal 2'));
    expect(nameKeyFor('   ')).toBe('');
    expect(nameKeyFor('Zoë')).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(nameKeyFor('Ｋｕｎａｌ')).toBe(nameKeyFor('Kunal'));
  });

  it('round-trips valid score payloads and builds period topics', () => {
    const payload = encodeScorePayload({ name: '  Kunal  ', score: 10_000, at: 1_767_225_600_000 });
    expect(payload).not.toBeNull();
    expect(decodeScorePayload(payload!)).toEqual({
      v: 1,
      n: 'Kunal',
      s: 10_000,
      r: 5,
      t: 1_767_225_600_000,
    });
    expect(MAX_LEADERBOARD_SCORE).toBe(10_000);
    expect(gradeRun(5_000, 5).finalTotal).toBe(MAX_LEADERBOARD_SCORE);

    const topic = scoreTopic('today', keys, nameKeyFor('Kunal'));
    expect(topic).toBe(`isotherm/leaderboard/v1/score/d/2027-01-01/${nameKeyFor('Kunal')}`);
    expect(scoreTopic('week', keys, 'abc')).toBe('isotherm/leaderboard/v1/score/w/2026-12-28/abc');
    expect(scoreTopic('allTime', keys, 'abc')).toBe('isotherm/leaderboard/v1/score/a/abc');
    expect(parseScoreTopic(topic)).toEqual({
      period: 'today',
      periodId: '2027-01-01',
      nameKey: nameKeyFor('Kunal'),
    });
  });

  it('rejects malformed payloads and unqualified scores', () => {
    const valid = { v: 1, n: 'Kunal', s: 4321, r: 5, t: 1_000 };
    const decode = (payload: unknown) => decodeScorePayload(JSON.stringify(payload));
    expect(decode(valid)).toEqual(valid);
    expect(decodeScorePayload('not json')).toBeNull();
    expect(decodeScorePayload(JSON.stringify(null))).toBeNull();
    expect(decodeScorePayload(JSON.stringify([valid]))).toBeNull();

    for (const bad of [
      { ...valid, v: 2 },
      { ...valid, n: '' },
      { ...valid, n: '  Kunal ' },
      { ...valid, n: 'x'.repeat(19) },
      { ...valid, n: 42 },
      { ...valid, s: 0 },
      { ...valid, s: -1 },
      { ...valid, s: 10_001 },
      { ...valid, s: 10.5 },
      { ...valid, s: '4321' },
      { ...valid, r: 4 },
      { ...valid, r: 6 },
      { ...valid, t: -5 },
      { ...valid, t: Number.NaN },
    ]) {
      expect(decode(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(encodeScorePayload({ name: ' ', score: 100, at: 1 })).toBeNull();
    expect(encodeScorePayload({ name: 'Ada', score: 0, at: 1 })).toBeNull();
    expect(encodeScorePayload({ name: 'Ada', score: 10_001, at: 1 })).toBeNull();
    expect(decodeScorePayload('x'.repeat(513))).toBeNull();
  });

  it('validates topic key, active period and embedded name together', () => {
    const good = encodeScorePayload({ name: 'Kunal', score: 4321, at: 1_000 })!;
    const topic = scoreTopic('week', keys, nameKeyFor('Kunal'));
    expect(decodeScoreMessage(topic, good, keys)).toEqual({
      period: 'week',
      periodId: '2026-12-28',
      entry: { key: nameKeyFor('Kunal'), name: 'Kunal', score: 4321, at: 1_000 },
    });

    // Name in payload doesn't match the topic key.
    expect(decodeScoreMessage(scoreTopic('allTime', keys, nameKeyFor('Ada')), good, keys)).toBeNull();
    // Yesterday's retained daily entry is ignored.
    const yesterday = encodeScorePayload({ name: 'Kunal', score: 4321, at: 1_000 })!;
    expect(
      decodeScoreMessage(`isotherm/leaderboard/v1/score/d/2026-12-31/${nameKeyFor('Kunal')}`, yesterday, keys),
    ).toBeNull();
    // Old week topic.
    expect(
      decodeScoreMessage(`isotherm/leaderboard/v1/score/w/2026-12-21/${nameKeyFor('Kunal')}`, good, keys),
    ).toBeNull();

    expect(parseScoreTopic(LEADERBOARD_SYNC_TOPIC)).toBeNull();
    expect(parseScoreTopic('isotherm/leaderboard/v1/score/d/2027-01-01/abc/extra')).toBeNull();
    expect(parseScoreTopic('isotherm/leaderboard/v1/score/a/')).toBeNull();
  });

  it('builds the active subscriptions and the ones that expire', () => {
    expect(activeSubscriptionTopics(keys)).toEqual([
      'isotherm/leaderboard/v1/score/a/+',
      'isotherm/leaderboard/v1/score/d/2027-01-01/+',
      'isotherm/leaderboard/v1/score/w/2026-12-28/+',
      LEADERBOARD_SYNC_TOPIC,
    ]);
    expect(expiringSubscriptionTopics(keys)).toEqual([
      'isotherm/leaderboard/v1/score/d/2027-01-01/+',
      'isotherm/leaderboard/v1/score/w/2026-12-28/+',
    ]);
  });

  it('encodes and validates sync requests', () => {
    const payload = encodeSyncRequest('abc123')!;
    expect(decodeSyncRequest(payload)).toBe('abc123');
    expect(decodeSyncRequest('{"v":2,"k":"abc"}')).toBeNull();
    expect(decodeSyncRequest('{"v":1,"k":"bad id!"}')).toBeNull();
    expect(decodeSyncRequest('{"v":1}')).toBeNull();
    expect(encodeSyncRequest('')).toBeNull();
    expect(decodeSyncRequest('x'.repeat(129))).toBeNull();
  });
});

describe('leaderboard ranking', () => {
  const entries = [
    entry('Ada', 9000),
    entry('Kunal', 8000),
    entry('Mira', 8000),
    entry('Leo', 7000),
    entry('Zoe', 7000),
    entry('Ivy', 5000),
  ];
  const map: BoardMap = Object.fromEntries(entries.map((value) => [value.key, value]));

  it('uses standard competition ranking with skipped positions', () => {
    const ranked = rankEntries(map);
    expect(ranked.map(({ name, rank }) => [name, rank])).toEqual([
      ['Ada', 1],
      ['Kunal', 2],
      ['Mira', 2],
      ['Leo', 4],
      ['Zoe', 4],
      ['Ivy', 6],
    ]);
    expect(rankEntries({})).toEqual([]);
    expect(topEntries(ranked, 3).map((value) => value.name)).toEqual(['Ada', 'Kunal', 'Mira']);
  });

  it('calculates the gap to the next distinct score above an entry', () => {
    const ranked = rankEntries(map);
    expect(gapToNext(ranked, nameKeyFor('Ivy'))).toEqual({ points: 2000, nextRank: 4 });
    expect(gapToNext(ranked, nameKeyFor('Leo'))).toEqual({ points: 1000, nextRank: 2 });
    expect(gapToNext(ranked, nameKeyFor('Ada'))).toBeNull();
    expect(gapToNext(ranked, nameKeyFor('Nobody'))).toBeNull();
  });

  it('keeps the highest score per name when merging and adds new names', () => {
    const start: BoardMap = {};
    const first = mergeBest(start, entry('Kunal', 8000));
    expect(first.changed).toBe(true);
    expect(first.map).not.toBe(start);

    const lower = mergeBest(first.map, entry('kunal', 7000));
    expect(lower.changed).toBe(false);
    expect(lower.map).toBe(first.map);
    expect(lower.map[nameKeyFor('Kunal')].score).toBe(8000);
    expect(lower.map[nameKeyFor('Kunal')].name).toBe('Kunal');

    const equal = mergeBest(first.map, entry('Kunal', 8000));
    expect(equal.changed).toBe(false);
    const higher = mergeBest(first.map, entry('KUNAL', 9000));
    expect(higher.changed).toBe(true);
    expect(higher.map[nameKeyFor('Kunal')].score).toBe(9000);
    expect(higher.map[nameKeyFor('Kunal')].name).toBe('KUNAL');
  });

  it('accepts only full five-round runs with a positive in-range total', () => {
    expect(leaderboardScore(5, 1)).toBe(1);
    expect(leaderboardScore(5, 10_000)).toBe(10_000);
    expect(leaderboardScore(4, 9_000)).toBeNull();
    expect(leaderboardScore(6, 9_000)).toBeNull();
    expect(leaderboardScore(5, 0)).toBeNull();
    expect(leaderboardScore(5, -1)).toBeNull();
    expect(leaderboardScore(5, 10_001)).toBeNull();
    expect(leaderboardScore(5, 4.2)).toBeNull();
  });
});

describe('leaderboard cache', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  const keys = { day: '2027-01-01', week: '2026-12-28' };

  it('writes and reads the last-seen top 50 for the active periods', () => {
    const store = memoryStorage();
    const big: BoardMap = {};
    for (let score = 1; score <= 60; score += 1) {
      const item = entry(`Player ${score}`, score * 100, score);
      big[item.key] = item;
    }
    const boards = {
      today: big,
      week: { [nameKeyFor('Kunal')]: entry('Kunal', 8000) },
      allTime: { [nameKeyFor('Ada')]: entry('Ada', 9500) },
    };
    writeCachedBoard(boards, keys, store);
    const cached = readCachedBoard(now, store);
    expect(cached).not.toBeNull();
    expect(cached!.hasEntries).toBe(true);
    expect(Object.keys(cached!.boards.today)).toHaveLength(50);
    expect(Object.values(cached!.boards.today).some((item) => item.score === 100)).toBe(false);
    expect(Object.values(cached!.boards.today).some((item) => item.score === 6000)).toBe(true);
    expect(cached!.boards.week[nameKeyFor('Kunal')].score).toBe(8000);
    expect(cached!.boards.allTime[nameKeyFor('Ada')].score).toBe(9500);
  });

  it('drops stale daily and weekly rows after a rollover but keeps all-time', () => {
    const store = memoryStorage();
    writeCachedBoard(
      {
        today: { [nameKeyFor('Kunal')]: entry('Kunal', 8000) },
        week: { [nameKeyFor('Kunal')]: entry('Kunal', 8000) },
        allTime: { [nameKeyFor('Kunal')]: entry('Kunal', 9000) },
      },
      keys,
      store,
    );

    // Next day: only the daily board expires.
    const nextDay = readCachedBoard(Date.parse('2027-01-02T00:00:01Z'), store)!;
    expect(nextDay.boards.today).toEqual({});
    expect(nextDay.boards.week[nameKeyFor('Kunal')].score).toBe(8000);
    expect(nextDay.boards.allTime[nameKeyFor('Kunal')].score).toBe(9000);

    // Next week: the weekly board expires too.
    const nextWeek = readCachedBoard(Date.parse('2027-01-04T00:00:01Z'), store)!;
    expect(nextWeek.boards.today).toEqual({});
    expect(nextWeek.boards.week).toEqual({});
    expect(nextWeek.boards.allTime[nameKeyFor('Kunal')].score).toBe(9000);
  });

  it('ignores corrupt cache data and rejects invalid entries', () => {
    const store = memoryStorage();
    store.setItem(BOARD_CACHE_KEY, '{not json');
    expect(readCachedBoard(now, store)).toBeNull();

    store.setItem(
      BOARD_CACHE_KEY,
      JSON.stringify({
        v: 1,
        keys,
        boards: {
          today: [
            entry('Kunal', 8000),
            { ...entry('Kunal', 9000), key: 'wrong-topic-key' },
            { ...entry('Mira', 9000), score: 10_001 },
            { ...entry('Ada', 7000), name: ' Ada ' },
            null,
          ],
          week: [],
          allTime: 'nope',
        },
      }),
    );
    const cached = readCachedBoard(now, store)!;
    expect(Object.keys(cached.boards.today)).toEqual([nameKeyFor('Kunal')]);
    expect(cached.boards.today[nameKeyFor('Kunal')].score).toBe(8000);
    expect(cached.boards.week).toEqual({});
    expect(cached.boards.allTime).toEqual({});
  });

  it('stores own bests and keeps only the active periods with the best score', () => {
    const store = memoryStorage();
    const records = [
      { period: 'today' as const, periodId: '2026-12-31', entry: entry('Kunal', 8000) },
      { period: 'today' as const, periodId: '2027-01-01', entry: entry('Kunal', 7000) },
      { period: 'today' as const, periodId: '2027-01-01', entry: entry('Kunal', 8500) },
      { period: 'week' as const, periodId: '2026-12-28', entry: entry('Kunal', 8000) },
      { period: 'week' as const, periodId: '2026-12-21', entry: entry('Kunal', 9000) },
      { period: 'allTime' as const, periodId: 'all', entry: entry('Ada', 9500) },
    ];
    writeOwnBests(records, store);
    const loaded = readOwnBests(store);
    expect(loaded).toHaveLength(6);
    expect(store.values.has(OWN_BESTS_KEY)).toBe(true);

    const active = activeOwnBests(loaded, keys);
    expect(active.map((record) => [record.period, record.periodId, record.entry.score])).toEqual([
      ['today', '2027-01-01', 8500],
      ['week', '2026-12-28', 8000],
      ['allTime', 'all', 9500],
    ]);
  });
});
