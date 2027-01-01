import { normalizePlayerName } from '../game/player';
import { MAX_ROUNDS } from '../game/run';
import { GRADES } from '../game/grade';
import { SCORING } from '../game/scoring';
import type { BoardEntry, PeriodKeys, PeriodKind } from './types';

export const LEADERBOARD_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';
export const LEADERBOARD_ROOT = 'isotherm/leaderboard/v1';
export const LEADERBOARD_SYNC_TOPIC = `${LEADERBOARD_ROOT}/sync`;
export const LEADERBOARD_SCHEMA_VERSION = 1;

/** Five perfect rounds (5,000 base) at the top x2 multiplier. */
export const MAX_LEADERBOARD_SCORE =
  SCORING.temperatureMax * MAX_ROUNDS * GRADES[0].multiplier;

export const MAX_LEADERBOARD_PAYLOAD_BYTES = 512;
export const LEADERBOARD_PAGE_SIZE = 50;

const SCORE_ROOT = `${LEADERBOARD_ROOT}/score`;
const NAME_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SYNC_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    out += BASE64URL_ALPHABET[first >> 2];
    out += BASE64URL_ALPHABET[((first & 0x03) << 4) | (second >> 4)];
    if (index + 1 < bytes.length) {
      out += BASE64URL_ALPHABET[((second & 0x0f) << 2) | (third >> 6)];
    }
    if (index + 2 < bytes.length) {
      out += BASE64URL_ALPHABET[third & 0x3f];
    }
  }
  return out;
}

/**
 * Canonical, topic-safe key for a display name. Names differing only in case,
 * surrounding spaces or unicode compatibility forms share one row.
 */
export function nameKeyFor(rawName: string): string {
  const normalized = normalizePlayerName(rawName);
  if (!normalized) return '';
  const folded = normalized.normalize('NFKC').toLowerCase();
  return base64UrlEncode(encoder.encode(folded));
}

export type ScoreTopicPart = 'a' | 'd' | 'w';

export function scoreTopic(period: PeriodKind, keys: PeriodKeys, nameKey: string): string {
  if (period === 'today') return `${SCORE_ROOT}/d/${keys.day}/${nameKey}`;
  if (period === 'week') return `${SCORE_ROOT}/w/${keys.week}/${nameKey}`;
  return `${SCORE_ROOT}/a/${nameKey}`;
}

export interface ParsedScoreTopic {
  period: PeriodKind;
  periodId: string;
  nameKey: string;
}

export function parseScoreTopic(topic: string): ParsedScoreTopic | null {
  const parts = topic.split('/');
  if (parts.length < 6) return null;
  const [root0, root1, root2, kind, part, ...rest] = parts;
  if (`${root0}/${root1}/${root2}/${kind}` !== SCORE_ROOT) return null;

  if (part === 'a' && rest.length === 1) {
    const [nameKey] = rest;
    if (!NAME_KEY_PATTERN.test(nameKey)) return null;
    return { period: 'allTime', periodId: 'all', nameKey };
  }
  if ((part === 'd' || part === 'w') && rest.length === 2) {
    const [periodId, nameKey] = rest;
    if (!DAY_KEY_PATTERN.test(periodId) || !NAME_KEY_PATTERN.test(nameKey)) return null;
    return { period: part === 'd' ? 'today' : 'week', periodId, nameKey };
  }
  return null;
}

export function isActiveScoreTopic(
  parsed: ParsedScoreTopic,
  keys: PeriodKeys,
): boolean {
  if (parsed.period === 'allTime') return true;
  return parsed.period === 'today' ? parsed.periodId === keys.day : parsed.periodId === keys.week;
}

export function daySubscriptionTopic(day: string): string {
  return `${SCORE_ROOT}/d/${day}/+`;
}

export function weekSubscriptionTopic(week: string): string {
  return `${SCORE_ROOT}/w/${week}/+`;
}

/** All subscriptions for the current day/week plus all-time and sync. */
export function activeSubscriptionTopics(keys: PeriodKeys): string[] {
  return [
    `${SCORE_ROOT}/a/+`,
    daySubscriptionTopic(keys.day),
    weekSubscriptionTopic(keys.week),
    LEADERBOARD_SYNC_TOPIC,
  ];
}

/** The period topics to drop when the UTC day or week rolls over. */
export function expiringSubscriptionTopics(keys: PeriodKeys): string[] {
  return [daySubscriptionTopic(keys.day), weekSubscriptionTopic(keys.week)];
}

export interface ScorePayload {
  v: 1;
  /** Display name. */
  n: string;
  /** Settled score of a full five-round run. */
  s: number;
  /** Always 5 (MAX_ROUNDS). */
  r: number;
  /** Client completion timestamp in milliseconds. */
  t: number;
}

function toText(payload: Uint8Array | string): string {
  return typeof payload === 'string' ? payload : decoder.decode(payload);
}

function byteLength(payload: Uint8Array | string): number {
  return typeof payload === 'string' ? encoder.encode(payload).byteLength : payload.byteLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function encodeScorePayload(
  entry: Pick<BoardEntry, 'name' | 'score' | 'at'>,
): string | null {
  const name = normalizePlayerName(entry.name);
  if (
    !name ||
    !Number.isInteger(entry.score) ||
    entry.score <= 0 ||
    entry.score > MAX_LEADERBOARD_SCORE ||
    !Number.isFinite(entry.at) ||
    entry.at < 0
  ) {
    return null;
  }
  const payload: ScorePayload = {
    v: LEADERBOARD_SCHEMA_VERSION,
    n: name,
    s: entry.score,
    r: MAX_ROUNDS,
    t: Math.round(entry.at),
  };
  return JSON.stringify(payload);
}

export function decodeScorePayload(payload: Uint8Array | string): ScorePayload | null {
  if (byteLength(payload) > MAX_LEADERBOARD_PAYLOAD_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(toText(payload));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { v, n, s, r, t } = parsed;
  if (v !== LEADERBOARD_SCHEMA_VERSION) return null;
  if (typeof n !== 'string' || n.length === 0 || normalizePlayerName(n) !== n) return null;
  if (typeof s !== 'number' || !Number.isInteger(s) || s <= 0 || s > MAX_LEADERBOARD_SCORE) {
    return null;
  }
  if (r !== MAX_ROUNDS) return null;
  if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) return null;
  return { v: 1, n, s, r, t: Math.round(t) };
}

export interface DecodedScore {
  period: PeriodKind;
  periodId: string;
  entry: BoardEntry;
}

/** Validate a PUBLISH end to end against the active period keys. */
export function decodeScoreMessage(
  topic: string,
  payload: Uint8Array | string,
  keys: PeriodKeys,
): DecodedScore | null {
  const parsedTopic = parseScoreTopic(topic);
  if (!parsedTopic || !isActiveScoreTopic(parsedTopic, keys)) return null;
  const score = decodeScorePayload(payload);
  if (!score) return null;
  if (nameKeyFor(score.n) !== parsedTopic.nameKey) return null;
  return {
    period: parsedTopic.period,
    periodId: parsedTopic.periodId,
    entry: {
      key: parsedTopic.nameKey,
      name: score.n,
      score: score.s,
      at: score.t,
    },
  };
}

export interface SyncPayload {
  v: 1;
  /** Request id of the tab asking peers to republish their own bests. */
  k: string;
}

export function encodeSyncRequest(requestId: string): string | null {
  if (!SYNC_ID_PATTERN.test(requestId)) return null;
  const payload: SyncPayload = { v: LEADERBOARD_SCHEMA_VERSION, k: requestId };
  return JSON.stringify(payload);
}

export function decodeSyncRequest(payload: Uint8Array | string): string | null {
  if (byteLength(payload) > 128) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(toText(payload));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { v, k } = parsed;
  if (v !== LEADERBOARD_SCHEMA_VERSION) return null;
  return typeof k === 'string' && SYNC_ID_PATTERN.test(k) ? k : null;
}
