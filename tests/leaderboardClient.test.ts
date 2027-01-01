import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeSubscriptionTopics,
  daySubscriptionTopic,
  encodeSyncRequest,
  LEADERBOARD_BROKER_URL,
  LEADERBOARD_SYNC_TOPIC,
  nameKeyFor,
  scoreTopic,
  weekSubscriptionTopic,
  type ScorePayload,
} from '../src/leaderboard/protocol';
import {
  activeOwnBests,
  readCachedBoard,
  readOwnBests,
  writeCachedBoard,
  writeOwnBests,
  type OwnBestRecord,
  type StorageLike,
} from '../src/leaderboard/cache';
import type { BoardEntry, LeaderboardState } from '../src/leaderboard/types';
import {
  LeaderboardClient,
  type LeaderboardClientOptions,
} from '../src/net/leaderboard';
import {
  MQTT_PACKET,
  decodePackets,
  decodeText,
  encodeConnack,
  encodePingresp,
  encodePublish,
  encodeSuback,
  parsePublish,
  type MqttPacket,
} from '../src/net/mqtt';

class FakeSocket {
  static instances: FakeSocket[] = [];

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  binaryType = 'blob';
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  sent: Uint8Array[] = [];
  closedByClient = false;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.instances.push(this);
  }

  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }

  close(_code?: number, _reason?: string): void {
    this.closedByClient = true;
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  receive(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes } as MessageEvent);
  }

  serverClose(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  packets(): MqttPacket[] {
    return this.sent.flatMap((frame) => decodePackets(frame).packets);
  }

  clearSent(): void {
    this.sent = [];
  }
}

const FakeWebSocket = FakeSocket as unknown as typeof WebSocket;

const KEYS = { day: '2027-01-01', week: '2026-12-28' };
const KEY_KUNAL = nameKeyFor('Kunal');
const KEY_ADA = nameKeyFor('Ada');
const KEY_MIRA = nameKeyFor('Mira');

function readFilters(body: Uint8Array, trailingBytes: number): string[] {
  const filters: string[] = [];
  let offset = 2;
  while (offset < body.length) {
    const length = (body[offset] << 8) | body[offset + 1];
    offset += 2;
    filters.push(decodeText(body.subarray(offset, offset + length)));
    offset += length + trailingBytes;
  }
  return filters;
}

function subscribes(socket: FakeSocket): Array<{ id: number; topics: string[] }> {
  return socket
    .packets()
    .filter((packet) => packet.type === MQTT_PACKET.SUBSCRIBE)
    .map((packet) => ({
      id: (packet.body[0] << 8) | packet.body[1],
      topics: readFilters(packet.body, 1),
    }));
}

function unsubscribes(socket: FakeSocket): Array<{ id: number; topics: string[] }> {
  return socket
    .packets()
    .filter((packet) => packet.type === MQTT_PACKET.UNSUBSCRIBE)
    .map((packet) => ({
      id: (packet.body[0] << 8) | packet.body[1],
      topics: readFilters(packet.body, 0),
    }));
}

interface SentPublish {
  topic: string;
  payload: Record<string, unknown>;
  retained: boolean;
}

function publishes(socket: FakeSocket): SentPublish[] {
  return socket
    .packets()
    .filter((packet) => packet.type === MQTT_PACKET.PUBLISH)
    .map((packet) => {
      const decoded = parsePublish(packet)!;
      return {
        topic: decoded.topic,
        payload: JSON.parse(decodeText(decoded.payload)) as Record<string, unknown>,
        retained: decoded.retained,
      };
    });
}

function lastSubscribe(socket: FakeSocket): { id: number; topics: string[] } {
  const all = subscribes(socket);
  return all[all.length - 1];
}

/** CONNECT → CONNACK → SUBSCRIBE → SUBACK for the newest socket. */
function handshake(socket: FakeSocket): void {
  socket.open();
  socket.receive(encodeConnack(0));
  const subscribe = lastSubscribe(socket);
  socket.receive(encodeSuback(subscribe.id, subscribe.topics.map(() => 0)));
}

function scorePayload(name: string, score: number, at = 1_000): string {
  return JSON.stringify({
    v: 1,
    n: name,
    s: score,
    r: 5,
    t: at,
  } satisfies ScorePayload);
}

function scoreMessage(
  period: 'today' | 'week' | 'allTime',
  name: string,
  score: number,
  keys = KEYS,
  at = 1_000,
): Uint8Array {
  return encodePublish(
    scoreTopic(period, keys, nameKeyFor(name)),
    scorePayload(name, score, at),
    { retain: true },
  );
}

function syncRequest(id: string): Uint8Array {
  return encodePublish(LEADERBOARD_SYNC_TOPIC, encodeSyncRequest(id)!);
}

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

interface Harness {
  client: LeaderboardClient;
  states: LeaderboardState[];
  socket: () => FakeSocket;
}

function createClient(overrides: LeaderboardClientOptions = {}): Harness {
  const states: LeaderboardState[] = [];
  const client = new LeaderboardClient({
    WebSocketImpl: FakeWebSocket,
    storage: null,
    selfId: 'self',
    random: () => 0.5,
    pingMs: 1_000_000,
    reconnectMinMs: 1_000,
    reconnectMaxMs: 15_000,
    syncDelayMinMs: 100,
    syncDelayMaxMs: 300,
    syncReplyMinMs: 15_000,
    cacheDebounceMs: 0,
    handshakeTimeoutMs: 5_000,
    pongTimeoutMs: 1_000,
    reseedDelayMs: 500,
    syncIntervalMs: 10_000_000,
    ...overrides,
  });
  client.setOnUpdate((state) => states.push(state));
  return {
    client,
    states,
    socket: () => FakeSocket.instances[FakeSocket.instances.length - 1],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  FakeSocket.instances = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LeaderboardClient connection', () => {
  it('connects, subscribes to all three active boards, and announces a sync request', () => {
    const { client, states, socket } = createClient();
    client.start();

    const ws = socket();
    expect(ws.url).toBe(LEADERBOARD_BROKER_URL);
    expect(ws.protocols).toBe('mqtt');
    expect(ws.binaryType).toBe('arraybuffer');
    expect(states[0].status).toBe('connecting');

    ws.open();
    expect(ws.packets()[0].type).toBe(MQTT_PACKET.CONNECT);

    ws.receive(encodeConnack(0));
    const subscribe = lastSubscribe(ws);
    expect(subscribe.topics).toEqual(activeSubscriptionTopics(KEYS));
    expect(states.at(-1)?.status).toBe('connecting');

    ws.receive(encodeSuback(subscribe.id, [0, 0, 0, 0]));
    expect(states.at(-1)).toMatchObject({
      status: 'live',
      usingCache: false,
      today: {},
      week: {},
      allTime: {},
    });
    expect(publishes(ws)).toEqual([
      {
        topic: LEADERBOARD_SYNC_TOPIC,
        payload: { v: 1, k: 'self' },
        retained: false,
      },
    ]);
    client.stop();
  });

  it('seeds boards from retained entries and keeps only the highest valid score per name', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    const liveCount = states.length;

    ws.receive(scoreMessage('allTime', 'Kunal', 8_000));
    expect(states.at(-1)?.allTime[KEY_KUNAL]).toMatchObject({ name: 'Kunal', score: 8_000 });
    expect(states.at(-1)?.today).toEqual({});
    expect(states.at(-1)?.week).toEqual({});
    expect(states).toHaveLength(liveCount + 1);

    // A lower or equal retainer/echo must not overwrite the best.
    ws.receive(scoreMessage('allTime', 'Kunal', 7_000));
    ws.receive(scoreMessage('allTime', 'Kunal', 8_000));
    expect(states).toHaveLength(liveCount + 1);

    ws.receive(scoreMessage('week', 'Ada', 9_000));
    ws.receive(scoreMessage('today', 'Mira', 8_500));
    ws.receive(scoreMessage('today', 'kunal', 6_000)); // same name, different case
    expect(Object.keys(states.at(-1)!.week)).toEqual([KEY_ADA]);
    expect(Object.keys(states.at(-1)!.today).sort()).toEqual([KEY_KUNAL, KEY_MIRA].sort());
    expect(states.at(-1)!.today[KEY_KUNAL].score).toBe(6_000);

    ws.receive(scoreMessage('allTime', 'Kunal', 9_500));
    expect(states.at(-1)?.allTime[KEY_KUNAL].score).toBe(9_500);
    client.stop();
  });

  it('ignores malformed, mismatched, and expired messages', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    ws.receive(scoreMessage('allTime', 'Ada', 9_000));
    const before = states.length;

    const topic = (period: 'today' | 'week' | 'allTime', name: string, keys = KEYS) =>
      scoreTopic(period, keys, nameKeyFor(name));
    // Bad score, round count, non-integer, name mismatch, old periods, unknown JSON.
    ws.receive(encodePublish(topic('allTime', 'Ada'), scorePayload('Ada', 9_500).replace('"r":5', '"r":4')));
    ws.receive(encodePublish(topic('allTime', 'Ada'), scorePayload('Ada', 10_001)));
    ws.receive(encodePublish(topic('allTime', 'Ada'), scorePayload('Ada', 0)));
    ws.receive(encodePublish(topic('allTime', 'Ada'), scorePayload('Kunal', 9_500)));
    ws.receive(
      encodePublish(
        topic('today', 'Ada', { day: '2026-12-31', week: KEYS.week }),
        scorePayload('Ada', 8_000),
      ),
    );
    ws.receive(
      encodePublish(
        topic('week', 'Ada', { day: KEYS.day, week: '2026-12-21' }),
        scorePayload('Ada', 8_000),
      ),
    );
    ws.receive(encodePublish(topic('allTime', 'Ada'), 'not json'));
    ws.receive(encodePublish(topic('allTime', 'Ada'), 'x'.repeat(600)));
    ws.receive(encodePublish('some/other/topic', scorePayload('Ada', 9_500)));
    ws.receive(encodePublish(LEADERBOARD_SYNC_TOPIC, 'not json'));
    expect(states).toHaveLength(before);
    client.stop();
  });

  it('retries a rejected connection and reports offline while backing off', () => {
    const { client, states, socket } = createClient();
    client.start();
    const first = socket();
    first.open();
    first.receive(encodeConnack(5));
    expect(first.closedByClient).toBe(true);
    expect(states.at(-1)?.status).toBe('offline');

    vi.advanceTimersByTime(999);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    handshake(socket());
    expect(states.at(-1)?.status).toBe('live');
    client.stop();
  });

  it('retries when the broker accepts the socket but never completes the handshake', () => {
    const { client, states, socket } = createClient({ handshakeTimeoutMs: 1_000 });
    client.start();
    const first = socket();
    first.open();

    vi.advanceTimersByTime(999);
    expect(first.closedByClient).toBe(false);
    vi.advanceTimersByTime(1);
    expect(first.closedByClient).toBe(true);
    expect(states.at(-1)?.status).toBe('offline');

    // Reconnect after the usual jittered backoff.
    vi.advanceTimersByTime(999);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    handshake(socket());
    expect(states.at(-1)?.status).toBe('live');
    client.stop();
  });

  it('closes a silent connection when a ping goes unanswered, but stays live on any packet', () => {
    const { client, states, socket } = createClient({ pingMs: 1_000, pongTimeoutMs: 500 });
    client.start();
    const ws = socket();
    handshake(ws);

    vi.advanceTimersByTime(1_000); // ping #1 sent, pong deadline at +500ms
    expect(ws.packets().some((packet) => packet.type === MQTT_PACKET.PINGREQ)).toBe(true);
    vi.advanceTimersByTime(300);
    ws.receive(encodePingresp()); // proves the link is alive
    vi.advanceTimersByTime(200);
    expect(ws.closedByClient).toBe(false);
    expect(states.at(-1)?.status).toBe('live');

    vi.advanceTimersByTime(500); // ping #2 sent, no reply
    expect(ws.closedByClient).toBe(false);
    vi.advanceTimersByTime(499);
    expect(ws.closedByClient).toBe(false);
    vi.advanceTimersByTime(1);
    expect(ws.closedByClient).toBe(true);
    expect(states.at(-1)?.status).toBe('offline');
    client.stop();
  });
});

describe('LeaderboardClient publishing', () => {
  it('accepts only full five-round runs and publishes retained improvements to all periods', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    ws.clearSent();
    const before = states.length;

    expect(client.submitRun({ name: 'Ada', roundsPlayed: 4, finalTotal: 9_000 })).toEqual([]);
    expect(client.submitRun({ name: 'Ada', roundsPlayed: 5, finalTotal: 0 })).toEqual([]);
    expect(client.submitRun({ name: 'Ada', roundsPlayed: 5, finalTotal: 10_001 })).toEqual([]);
    expect(client.submitRun({ name: '   ', roundsPlayed: 5, finalTotal: 9_000 })).toEqual([]);
    expect(publishes(ws)).toEqual([]);
    expect(states).toHaveLength(before);

    const improved = client.submitRun({
      name: ' Ada ',
      roundsPlayed: 5,
      finalTotal: 9_000,
      at: 1_234,
    });
    expect(improved).toEqual(['today', 'week', 'allTime']);
    for (const period of ['today', 'week', 'allTime'] as const) {
      expect(states.at(-1)![period][KEY_ADA]).toEqual({
        key: KEY_ADA,
        name: 'Ada',
        score: 9_000,
        at: 1_234,
      });
    }
    const sent = publishes(ws);
    expect(sent).toHaveLength(3);
    expect(sent.map((item) => item.topic).sort()).toEqual(
      [
        scoreTopic('today', KEYS, KEY_ADA),
        scoreTopic('week', KEYS, KEY_ADA),
        scoreTopic('allTime', KEYS, KEY_ADA),
      ].sort(),
    );
    for (const item of sent) {
      expect(item.retained).toBe(true);
      expect(item.payload).toEqual({ v: 1, n: 'Ada', s: 9_000, r: 5, t: 1_234 });
    }

    // Same or lower doesn't publish again; a higher score improves all three.
    ws.clearSent();
    expect(client.submitRun({ name: 'Ada', roundsPlayed: 5, finalTotal: 9_000 })).toEqual([]);
    expect(client.submitRun({ name: 'Ada', roundsPlayed: 5, finalTotal: 8_000 })).toEqual([]);
    expect(publishes(ws)).toEqual([]);
    expect(client.submitRun({ name: 'Ada', roundsPlayed: 5, finalTotal: 9_500 })).toEqual([
      'today',
      'week',
      'allTime',
    ]);
    expect(publishes(ws)).toHaveLength(3);
    client.stop();
  });

  it('queues an offline run, restores it on first connect, and republishes it retained', () => {
    const { client, states, socket } = createClient();
    client.start();
    expect(client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 8_500, at: 500 })).toEqual([
      'today',
      'week',
      'allTime',
    ]);
    expect(states.at(-1)?.status).toBe('connecting');
    expect(states.at(-1)?.today[KEY_KUNAL].score).toBe(8_500);

    const ws = socket();
    ws.clearSent();
    handshake(ws);
    expect(states.at(-1)?.status).toBe('live');
    expect(states.at(-1)?.usingCache).toBe(false);
    for (const period of ['today', 'week', 'allTime'] as const) {
      expect(states.at(-1)![period][KEY_KUNAL].score).toBe(8_500);
    }

    // The sync request goes out immediately; unconfirmed boards settle first.
    expect(publishes(ws)).toEqual([
      { topic: LEADERBOARD_SYNC_TOPIC, payload: { v: 1, k: 'self' }, retained: false },
    ]);
    vi.advanceTimersByTime(500);
    const sent = publishes(ws);
    expect(sent).toHaveLength(4);
    expect(sent.filter((item) => item.retained).map((item) => item.topic).sort()).toEqual(
      [
        scoreTopic('today', KEYS, KEY_KUNAL),
        scoreTopic('week', KEYS, KEY_KUNAL),
        scoreTopic('allTime', KEYS, KEY_KUNAL),
      ].sort(),
    );
    expect(sent.find((item) => item.topic === LEADERBOARD_SYNC_TOPIC)?.retained).toBe(false);
    client.stop();
  });

  it('reconnects after a drop and re-seeds rows the fresh connection does not confirm', () => {
    const { client, states, socket } = createClient();
    client.start();
    const first = socket();
    handshake(first);
    client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 8_500 });
    first.receive(scoreMessage('today', 'Ada', 9_000));
    expect(states.at(-1)?.today[KEY_ADA].score).toBe(9_000);

    first.serverClose();
    expect(states.at(-1)?.status).toBe('offline');
    expect(states.at(-1)?.today[KEY_KUNAL].score).toBe(8_500);
    expect(states.at(-1)?.today[KEY_ADA].score).toBe(9_000);

    // While offline a new personal best is queued locally...
    expect(client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 9_200 })).toEqual([
      'today',
      'week',
      'allTime',
    ]);
    expect(states.at(-1)?.status).toBe('offline');
    expect(states.at(-1)?.today[KEY_KUNAL].score).toBe(9_200);

    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    const second = socket();
    handshake(second);
    expect(states.at(-1)?.status).toBe('live');
    // A fresh connection has confirmed nothing yet; settle, then heal the board.
    vi.advanceTimersByTime(500);
    const retained = publishes(second).filter((item) => item.retained);
    expect(retained).toHaveLength(4);

    const kunal = retained.filter((item) => item.payload.n === 'Kunal');
    expect(kunal.map((item) => item.topic).sort()).toEqual(
      [
        scoreTopic('today', KEYS, KEY_KUNAL),
        scoreTopic('week', KEYS, KEY_KUNAL),
        scoreTopic('allTime', KEYS, KEY_KUNAL),
      ].sort(),
    );
    for (const item of kunal) {
      expect(item.payload).toMatchObject({ n: 'Kunal', s: 9_200, r: 5 });
    }
    const ada = retained.find((item) => item.payload.n === 'Ada');
    expect(ada?.topic).toBe(scoreTopic('today', KEYS, KEY_ADA));
    expect(ada?.payload).toMatchObject({ n: 'Ada', s: 9_000, r: 5 });
    client.stop();
  });

  it('answers a peer sync request after a delay, at most once per cooldown', () => {
    const { client, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    vi.advanceTimersByTime(500); // let the initial post-connect reseed settle
    client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 8_500 });
    ws.clearSent();

    // Own request is ignored; nothing is scheduled.
    ws.receive(syncRequest('self'));
    vi.advanceTimersByTime(1_000);
    expect(publishes(ws)).toEqual([]);

    ws.receive(syncRequest('peer-a'));
    // Delay is min 100 + 0.5 × (300 − 100) = 200ms with the fixed random.
    vi.advanceTimersByTime(199);
    expect(publishes(ws)).toEqual([]);
    vi.advanceTimersByTime(1);
    const replies = publishes(ws);
    expect(replies).toHaveLength(3);
    expect(replies.every((item) => item.retained)).toBe(true);
    expect(replies.every((item) => item.topic !== LEADERBOARD_SYNC_TOPIC)).toBe(true);

    // Another peer asks immediately: inside the 15s cooldown, so no reply.
    ws.clearSent();
    ws.receive(syncRequest('peer-b'));
    vi.advanceTimersByTime(5_000);
    expect(publishes(ws)).toEqual([]);

    // After the cooldown a new request schedules another reply.
    vi.advanceTimersByTime(10_000);
    ws.receive(syncRequest('peer-c'));
    vi.advanceTimersByTime(200);
    expect(publishes(ws)).toHaveLength(3);
    client.stop();
  });

  it('does not overwrite a higher known score when replying to sync', () => {
    const { client, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    vi.advanceTimersByTime(500);
    client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 8_000 });
    ws.receive(scoreMessage('allTime', 'Kunal', 9_600));
    ws.receive(scoreMessage('allTime', 'Kunal', 9_500));
    ws.clearSent();

    ws.receive(syncRequest('peer-a'));
    vi.advanceTimersByTime(200);
    const replies = publishes(ws);
    expect(replies.map((item) => item.topic).sort()).toEqual(
      [scoreTopic('today', KEYS, KEY_KUNAL), scoreTopic('week', KEYS, KEY_KUNAL)].sort(),
    );
    client.stop();
  });
});

describe('LeaderboardClient periods and cache', () => {
  it('rolls the daily board at UTC midnight but keeps the week and all-time boards', () => {
    vi.setSystemTime(new Date('2027-01-02T23:59:59.000Z'));
    const { client, states, socket } = createClient();
    const oldKeys = { day: '2027-01-02', week: '2026-12-28' };
    const newKeys = { day: '2027-01-03', week: '2026-12-28' };
    client.start();
    const ws = socket();
    handshake(ws);
    client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 8_500 });
    ws.receive(scoreMessage('allTime', 'Ada', 9_000, oldKeys));
    ws.clearSent();
    expect(states.at(-1)?.today[KEY_KUNAL].score).toBe(8_500);

    vi.advanceTimersByTime(1_025);
    const after = states.at(-1)!;
    expect(after.keys).toEqual(newKeys);
    expect(after.today).toEqual({});
    expect(after.week[KEY_KUNAL].score).toBe(8_500);
    expect(after.allTime[KEY_ADA].score).toBe(9_000);

    expect(unsubscribes(ws)).toEqual([
      { id: expect.any(Number), topics: [daySubscriptionTopic(oldKeys.day)] },
    ]);
    expect(lastSubscribe(ws).topics).toEqual([daySubscriptionTopic(newKeys.day)]);
    expect(states.at(-1)?.status).toBe('live');

    // A late message on yesterday's topic is ignored; today's new topic works.
    const before = states.length;
    ws.receive(scoreMessage('today', 'Mira', 9_500, oldKeys));
    expect(states).toHaveLength(before);
    ws.receive(scoreMessage('today', 'Mira', 9_100, newKeys));
    expect(states.at(-1)?.today[KEY_MIRA].score).toBe(9_100);
    client.stop();
  });

  it('rolls the weekly board on Monday 00:00 UTC and drops expired own entries', () => {
    vi.setSystemTime(new Date('2027-01-03T23:59:59.000Z'));
    const { client, states, socket } = createClient();
    const oldKeys = { day: '2027-01-03', week: '2026-12-28' };
    const newKeys = { day: '2027-01-04', week: '2027-01-04' };
    client.start();
    const ws = socket();
    handshake(ws);
    client.submitRun({ name: 'Kunal', roundsPlayed: 5, finalTotal: 8_500 });
    ws.clearSent();

    vi.advanceTimersByTime(1_025);
    const after = states.at(-1)!;
    expect(after.keys).toEqual(newKeys);
    expect(after.today).toEqual({});
    expect(after.week).toEqual({});
    expect(after.allTime[KEY_KUNAL].score).toBe(8_500);

    expect(unsubscribes(ws)).toEqual([
      {
        id: expect.any(Number),
        topics: [daySubscriptionTopic(oldKeys.day), weekSubscriptionTopic(oldKeys.week)],
      },
    ]);
    expect(lastSubscribe(ws).topics).toEqual([
      daySubscriptionTopic(newKeys.day),
      weekSubscriptionTopic(newKeys.week),
    ]);

    // Expired daily/weekly own bests are not republished after the rollover.
    ws.clearSent();
    ws.receive(syncRequest('peer-a'));
    vi.advanceTimersByTime(200);
    const replies = publishes(ws);
    expect(replies.map((item) => item.topic)).toEqual([scoreTopic('allTime', newKeys, KEY_KUNAL)]);
    client.stop();
  });

  it('switches topics when submitRun notices a rollover before the timer fires', () => {
    vi.setSystemTime(new Date('2027-01-03T23:59:59.000Z'));
    const { client, states, socket } = createClient();
    const oldKeys = { day: '2027-01-03', week: '2026-12-28' };
    const newKeys = { day: '2027-01-04', week: '2027-01-04' };
    client.start();
    const ws = socket();
    handshake(ws);
    ws.clearSent();

    // Simulate a sleeping tab: the clock has crossed midnight but no timer ran.
    vi.setSystemTime(new Date('2027-01-04T00:00:05.000Z'));
    expect(client.submitRun({ name: 'Ada', roundsPlayed: 5, finalTotal: 9_000 })).toEqual([
      'today',
      'week',
      'allTime',
    ]);

    expect(states.at(-1)?.keys).toEqual(newKeys);
    expect(states.at(-1)?.today[KEY_ADA].score).toBe(9_000);
    expect(unsubscribes(ws).at(-1)?.topics).toEqual([
      daySubscriptionTopic(oldKeys.day),
      weekSubscriptionTopic(oldKeys.week),
    ]);
    expect(lastSubscribe(ws).topics).toEqual([
      daySubscriptionTopic(newKeys.day),
      weekSubscriptionTopic(newKeys.week),
    ]);
    const sent = publishes(ws);
    expect(sent.map((item) => item.topic).sort()).toEqual(
      [
        scoreTopic('today', newKeys, KEY_ADA),
        scoreTopic('week', newKeys, KEY_ADA),
        scoreTopic('allTime', newKeys, KEY_ADA),
      ].sort(),
    );
    client.stop();
  });

  function cachedStore(): ReturnType<typeof memoryStorage> {
    const store = memoryStorage();
    writeCachedBoard(
      {
        today: { [KEY_ADA]: entry('Ada', 9_000), [KEY_KUNAL]: entry('Kunal', 8_500) },
        week: { [KEY_KUNAL]: entry('Kunal', 8_500) },
        allTime: { [KEY_KUNAL]: entry('Kunal', 8_500) },
      },
      KEYS,
      store,
    );
    const own: OwnBestRecord[] = [
      { period: 'today', periodId: KEYS.day, entry: entry('Kunal', 8_500) },
      { period: 'week', periodId: KEYS.week, entry: entry('Kunal', 8_500) },
      { period: 'allTime', periodId: 'all', entry: entry('Kunal', 8_500) },
    ];
    writeOwnBests(own, store);
    return store;
  }

  it('keeps cached rows on connect and re-seeds the ones the broker does not confirm', () => {
    const { client, states, socket } = createClient({ storage: cachedStore() });
    expect(client.getState()).toMatchObject({
      status: 'connecting',
      usingCache: true,
      keys: KEYS,
    });
    expect(client.getState().today[KEY_ADA].score).toBe(9_000);

    client.start();
    const ws = socket();
    handshake(ws);
    const after = states.at(-1)!;
    expect(after.status).toBe('live');
    expect(after.usingCache).toBe(false);
    // Cached rows stay visible and get published retained once the settle window
    // closes without the broker confirming them.
    expect(after.today[KEY_ADA].score).toBe(9_000);
    expect(after.today[KEY_KUNAL].score).toBe(8_500);
    expect(publishes(ws)).toEqual([
      { topic: LEADERBOARD_SYNC_TOPIC, payload: { v: 1, k: 'self' }, retained: false },
    ]);

    vi.advanceTimersByTime(500);
    const retained = publishes(ws).filter((item) => item.retained);
    expect(retained.map((item) => item.topic).sort()).toEqual(
      [
        scoreTopic('today', KEYS, KEY_ADA),
        scoreTopic('today', KEYS, KEY_KUNAL),
        scoreTopic('week', KEYS, KEY_KUNAL),
        scoreTopic('allTime', KEYS, KEY_KUNAL),
      ].sort(),
    );
    for (const item of retained) {
      const expected = item.topic === scoreTopic('today', KEYS, KEY_ADA) ? 9_000 : 8_500;
      expect(item.payload).toMatchObject({ s: expected, r: 5 });
    }
    client.stop();
  });

  it('periodically asks peers to re-announce and supports a rate-limited on-demand refresh', () => {
    const { client, socket } = createClient({ syncIntervalMs: 30_000 });
    client.start();
    const ws = socket();
    handshake(ws);
    ws.clearSent();

    vi.advanceTimersByTime(500); // settle window; nothing to re-seed
    expect(publishes(ws)).toEqual([]);
    // A refresh within 10s of the connect request is skipped.
    client.refresh();
    expect(publishes(ws)).toEqual([]);

    vi.advanceTimersByTime(10_000); // t = 10.5s
    client.refresh();
    expect(publishes(ws)).toEqual([
      { topic: LEADERBOARD_SYNC_TOPIC, payload: { v: 1, k: 'self' }, retained: false },
    ]);

    ws.clearSent();
    vi.advanceTimersByTime(19_500); // periodic sync fires at t = 30s
    expect(publishes(ws)).toEqual([
      { topic: LEADERBOARD_SYNC_TOPIC, payload: { v: 1, k: 'self' }, retained: false },
    ]);
    client.stop();
  });

  it('flushes the last-seen board to the cache on demand', () => {
    const store = memoryStorage();
    const { client, socket } = createClient({ storage: store, cacheDebounceMs: 60_000 });
    client.start();
    const ws = socket();
    handshake(ws);
    ws.receive(scoreMessage('today', 'Ada', 9_000));

    // The debounced write has not happened yet, but a page-hide flush persists it.
    expect(readCachedBoard(Date.parse('2027-01-01T12:00:00Z'), store)).toBeNull();
    client.flush();
    const cached = readCachedBoard(Date.parse('2027-01-01T12:00:00Z'), store);
    expect(cached?.boards.today[KEY_ADA].score).toBe(9_000);
    client.stop();
  });

  it('never overwrites a cached row when the broker confirms an equal or higher score', () => {
    const { client, states, socket } = createClient({ storage: cachedStore() });
    client.start();
    const ws = socket();
    handshake(ws);
    ws.receive(scoreMessage('today', 'Ada', 9_500));
    ws.receive(scoreMessage('today', 'Ada', 9_300)); // lower duplicate: seen stays at 9,500
    ws.receive(scoreMessage('today', 'Kunal', 9_000));
    ws.receive(scoreMessage('week', 'Kunal', 9_000));
    ws.receive(scoreMessage('allTime', 'Kunal', 9_000));

    vi.advanceTimersByTime(500);
    const board = states.at(-1)!;
    expect(board.today[KEY_ADA].score).toBe(9_500);
    expect(board.today[KEY_KUNAL].score).toBe(9_000);
    expect(board.week[KEY_KUNAL].score).toBe(9_000);
    expect(board.allTime[KEY_KUNAL].score).toBe(9_000);
    expect(publishes(ws).filter((item) => item.retained)).toEqual([]);
    client.stop();
  });

  it('re-seeds a cached row when the broker only has a lower value for that name', () => {
    const { client, states, socket } = createClient({ storage: cachedStore() });
    client.start();
    const ws = socket();
    handshake(ws);
    // The broker still has an older, lower score for Ada; the cached 9,000 must win.
    ws.receive(scoreMessage('today', 'Ada', 8_000));
    vi.advanceTimersByTime(500);
    expect(states.at(-1)?.today[KEY_ADA].score).toBe(9_000);
    const ada = publishes(ws).find(
      (item) => item.retained && item.topic === scoreTopic('today', KEYS, KEY_ADA),
    );
    expect(ada?.payload).toMatchObject({ n: 'Ada', s: 9_000, r: 5 });
    client.stop();
  });

  it('prunes cached own bests to the active periods when storage is available', () => {
    const store = memoryStorage();
    const records: OwnBestRecord[] = [
      { period: 'today', periodId: '2026-12-31', entry: entry('Kunal', 8_000) },
      { period: 'today', periodId: KEYS.day, entry: entry('Kunal', 8_500) },
      { period: 'allTime', periodId: 'all', entry: entry('Kunal', 8_500) },
    ];
    writeOwnBests(records, store);

    const { client, socket } = createClient({ storage: store });
    expect(activeOwnBests(readOwnBests(store), KEYS)).toHaveLength(2);
    client.start();
    handshake(socket());
    vi.advanceTimersByTime(500);
    const retained = publishes(socket()).filter((item) => item.retained);
    expect(retained.map((item) => item.topic).sort()).toEqual(
      [scoreTopic('today', KEYS, KEY_KUNAL), scoreTopic('allTime', KEYS, KEY_KUNAL)].sort(),
    );
    client.stop();
  });
});
