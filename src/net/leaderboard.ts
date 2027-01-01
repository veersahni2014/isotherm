import {
  activeOwnBests,
  ownRecordKey,
  readCachedBoard,
  readOwnBests,
  writeCachedBoard,
  writeOwnBests,
  type OwnBestRecord,
  type StorageLike,
} from '../leaderboard/cache';
import { nextResetAt, periodIdFor, periodKeysAt } from '../leaderboard/periods';
import {
  activeSubscriptionTopics,
  daySubscriptionTopic,
  decodeScoreMessage,
  decodeSyncRequest,
  encodeScorePayload,
  encodeSyncRequest,
  LEADERBOARD_BROKER_URL,
  LEADERBOARD_SYNC_TOPIC,
  nameKeyFor,
  scoreTopic,
  weekSubscriptionTopic,
} from '../leaderboard/protocol';
import { leaderboardScore, mergeBest } from '../leaderboard/ranking';
import {
  PERIODS,
  type BoardEntry,
  type LeaderboardBoards,
  type LeaderboardState,
  type LeaderboardStatus,
  type PeriodKeys,
  type PeriodKind,
} from '../leaderboard/types';
import { normalizePlayerName } from '../game/player';
import {
  MQTT_PACKET,
  decodePackets,
  encodeConnect,
  encodeDisconnect,
  encodePingreq,
  encodePublish,
  encodeSubscribe,
  encodeUnsubscribe,
  parsePublish,
  type MqttPacket,
} from './mqtt';

const KEEP_ALIVE_SECONDS = 45;
const PING_INTERVAL_MS = 20_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const SYNC_DELAY_MIN_MS = 150;
const SYNC_DELAY_MAX_MS = 900;
const SYNC_REPLY_MIN_MS = 15_000;
const SYNC_REQUEST_MIN_MS = 10_000;
const CACHE_DEBOUNCE_MS = 300;
const ROLLOVER_GRACE_MS = 25;
const SOCKET_OPEN = 1;

export interface LeaderboardClientOptions {
  url?: string;
  WebSocketImpl?: typeof WebSocket;
  now?: () => number;
  random?: () => number;
  /** Fixed id, mainly for tests. */
  selfId?: string;
  pingMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  syncDelayMinMs?: number;
  syncDelayMaxMs?: number;
  syncReplyMinMs?: number;
  cacheDebounceMs?: number;
  /** Test seam; defaults to window.localStorage. `null` disables storage. */
  storage?: StorageLike | null;
}

export interface SubmitRunInput {
  name: string;
  roundsPlayed: number;
  finalTotal: number;
  /** Completion timestamp; defaults to now. */
  at?: number;
}

function randomHex(length: number): string {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out.slice(0, length);
}

/**
 * Best-effort live leaderboard over the public MQTT broker.
 *
 * Each period keeps one retained "best" message per name. Clients subscribe to
 * the active UTC day, this week's Monday and all-time, merge by highest score
 * and republish only their own improvements. There is no server authority: a
 * sync request lets online peers re-seed entries the broker may have lost.
 */
export class LeaderboardClient {
  private readonly url: string;
  private readonly WebSocketImpl: typeof WebSocket | undefined;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly selfId: string;
  private readonly clientId: string;
  private readonly pingMs: number;
  private readonly reconnectMinMs: number;
  private readonly reconnectMaxMs: number;
  private readonly syncDelayMinMs: number;
  private readonly syncDelayMaxMs: number;
  private readonly syncReplyMinMs: number;
  private readonly cacheDebounceMs: number;
  private readonly storage: StorageLike | null | undefined;

  private socket: WebSocket | null = null;
  private running = false;
  private established = false;
  private subscribedForSocket = false;
  private hasBeenLive = false;
  private status: LeaderboardStatus = 'connecting';
  private usingCache = false;
  private keys: PeriodKeys;
  private boards: LeaderboardBoards;
  private ownBests: Map<string, OwnBestRecord>;
  private buffer: Uint8Array = new Uint8Array(0);
  private reconnectDelay: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private syncReplyTimer: ReturnType<typeof setTimeout> | null = null;
  private rolloverTimer: ReturnType<typeof setTimeout> | null = null;
  private cacheTimer: ReturnType<typeof setTimeout> | null = null;
  private packetId = 0;
  private lastSyncReplyAt = -Infinity;
  private lastSyncRequestAt = -Infinity;
  private lastEmitted: LeaderboardState | null = null;
  private onUpdate: ((state: LeaderboardState) => void) | undefined;

  constructor(options: LeaderboardClientOptions = {}) {
    this.url = options.url ?? LEADERBOARD_BROKER_URL;
    this.WebSocketImpl =
      options.WebSocketImpl ??
      (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.selfId = options.selfId ?? randomHex(12);
    // Same 23-byte-classic limit the presence client respects.
    this.clientId = `isl_${this.selfId}`.slice(0, 23);
    this.pingMs = options.pingMs ?? PING_INTERVAL_MS;
    this.reconnectMinMs = options.reconnectMinMs ?? RECONNECT_MIN_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? RECONNECT_MAX_MS;
    this.syncDelayMinMs = options.syncDelayMinMs ?? SYNC_DELAY_MIN_MS;
    this.syncDelayMaxMs = options.syncDelayMaxMs ?? SYNC_DELAY_MAX_MS;
    this.syncReplyMinMs = options.syncReplyMinMs ?? SYNC_REPLY_MIN_MS;
    this.cacheDebounceMs = options.cacheDebounceMs ?? CACHE_DEBOUNCE_MS;
    this.storage = options.storage;
    this.reconnectDelay = this.reconnectMinMs;

    const cached = readCachedBoard(this.now(), this.storage);
    this.keys = cached?.keys ?? periodKeysAt(this.now());
    this.boards = cached?.boards ?? { today: {}, week: {}, allTime: {} };
    this.usingCache = cached?.hasEntries ?? false;
    const own = activeOwnBests(readOwnBests(this.storage), this.keys);
    this.ownBests = new Map(own.map((record) => [ownRecordKey(record), record]));
  }

  setOnUpdate(listener: ((state: LeaderboardState) => void) | undefined): void {
    this.onUpdate = listener;
  }

  getState(): LeaderboardState {
    return {
      status: this.status,
      keys: { ...this.keys },
      today: this.boards.today,
      week: this.boards.week,
      allTime: this.boards.allTime,
      usingCache: this.usingCache,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.reconnectDelay = this.reconnectMinMs;
    if (this.status === 'offline') this.status = 'connecting';
    this.scheduleRollover();
    this.emitState();
    this.connect();
  }

  /** Close the socket, cancel every timer and flush the last-seen cache. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.clearLiveTimers();
    this.clearSyncReply();
    this.clearReconnectTimer();
    this.clearRolloverTimer();
    if (this.cacheTimer !== null) {
      clearTimeout(this.cacheTimer);
      this.cacheTimer = null;
    }
    this.flushCache();
    const socket = this.socket;
    this.socket = null;
    this.established = false;
    this.buffer = new Uint8Array(0);
    if (socket) {
      if (socket.readyState === SOCKET_OPEN) this.sendRaw(socket, encodeDisconnect());
      try {
        socket.close(1000, 'bye');
      } catch {
        // Already closing.
      }
    }
    this.status = 'offline';
  }

  /** Reconnect straight away when the tab becomes visible or comes back online. */
  wake(): void {
    if (!this.running) return;
    if (this.established && this.socket) {
      this.refreshPeriods();
      this.requestSync();
      return;
    }
    if (this.socket) return;
    this.clearReconnectTimer();
    this.reconnectDelay = this.reconnectMinMs;
    this.connect();
  }

  /** User-requested retry from the overlay: skip the backoff while offline. */
  retry(): void {
    if (!this.running || this.established) return;
    this.clearReconnectTimer();
    const socket = this.socket;
    this.socket = null;
    this.established = false;
    this.subscribedForSocket = false;
    this.buffer = new Uint8Array(0);
    this.clearLiveTimers();
    this.clearSyncReply();
    if (socket) {
      try {
        socket.close(1000, 'retry');
      } catch {
        // Ignore.
      }
    }
    this.reconnectDelay = this.reconnectMinMs;
    this.connect();
  }

  /**
   * Record a completed run. Returns the periods it improved; the score is
   * merged optimistically even while offline and published retained when live.
   */
  submitRun(input: SubmitRunInput): PeriodKind[] {
    const score = leaderboardScore(input.roundsPlayed, input.finalTotal);
    if (score === null) return [];
    const name = normalizePlayerName(input.name);
    const key = nameKeyFor(name);
    if (!key) return [];
    this.refreshPeriods();

    const at = input.at !== undefined && Number.isFinite(input.at) ? Math.round(input.at) : Math.round(this.now());
    const entry: BoardEntry = { key, name, score, at: Math.max(0, at) };
    const improved: PeriodKind[] = [];
    let nextBoards = this.boards;
    let ownChanged = false;

    for (const period of PERIODS) {
      const merged = mergeBest(nextBoards[period], entry);
      if (!merged.changed) continue;
      nextBoards = { ...nextBoards, [period]: merged.map };
      improved.push(period);
      const record: OwnBestRecord = {
        period,
        periodId: periodIdFor(period, this.keys),
        entry,
      };
      this.ownBests.set(ownRecordKey(record), record);
      ownChanged = true;
    }

    if (improved.length === 0) return [];
    this.boards = nextBoards;
    if (ownChanged) writeOwnBests([...this.ownBests.values()], this.storage);
    this.emitState();
    this.scheduleCacheWrite();

    if (this.established && this.socket) {
      for (const period of improved) {
        this.publishRecord({ period, periodId: periodIdFor(period, this.keys), entry });
      }
    }
    return improved;
  }

  // -------------------------------------------------------------------------
  // Connection lifecycle
  // -------------------------------------------------------------------------

  private connect(): void {
    if (!this.running || this.socket) return;
    const Impl = this.WebSocketImpl;
    if (!Impl) return;

    let socket: WebSocket;
    try {
      socket = new Impl(this.url, 'mqtt');
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    this.subscribedForSocket = false;
    this.buffer = new Uint8Array(0);
    try {
      socket.binaryType = 'arraybuffer';
    } catch {
      // Some environments expose a read-only binaryType.
    }

    socket.onopen = (): void => {
      if (this.socket !== socket) return;
      this.sendRaw(socket, encodeConnect(this.clientId, KEEP_ALIVE_SECONDS));
    };
    socket.onmessage = (event: MessageEvent): void => {
      if (this.socket !== socket) return;
      this.handleData(socket, event.data);
    };
    socket.onclose = (): void => {
      if (this.socket !== socket) return;
      this.handleDisconnect();
    };
    socket.onerror = (): void => {
      // Browsers always follow an error with a close event; reconnect there.
    };
  }

  private handleDisconnect(): void {
    this.socket = null;
    this.established = false;
    this.subscribedForSocket = false;
    this.buffer = new Uint8Array(0);
    this.clearLiveTimers();
    this.clearSyncReply();
    this.status = 'offline';
    this.emitState();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer !== null) return;
    const jittered = this.reconnectDelay * (0.85 + this.random() * 0.3);
    const delay = Math.min(this.reconnectMaxMs, Math.max(0, Math.round(jittered)));
    this.reconnectDelay = Math.min(this.reconnectMaxMs, this.reconnectDelay * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearLiveTimers(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearSyncReply(): void {
    if (this.syncReplyTimer !== null) {
      clearTimeout(this.syncReplyTimer);
      this.syncReplyTimer = null;
    }
  }

  private clearRolloverTimer(): void {
    if (this.rolloverTimer !== null) {
      clearTimeout(this.rolloverTimer);
      this.rolloverTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Incoming packets
  // -------------------------------------------------------------------------

  private handleData(socket: WebSocket, data: unknown): void {
    let incoming: Uint8Array;
    if (data instanceof Uint8Array) incoming = data;
    else if (data instanceof ArrayBuffer) incoming = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) {
      incoming = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else {
      return;
    }

    const merged = new Uint8Array(this.buffer.length + incoming.length);
    merged.set(this.buffer);
    merged.set(incoming, this.buffer.length);
    const { packets, rest, overflow } = decodePackets(merged);
    this.buffer = rest;
    if (overflow) {
      try {
        socket.close();
      } catch {
        // Ignore.
      }
      return;
    }

    for (const packet of packets) this.handlePacket(socket, packet);
  }

  private handlePacket(socket: WebSocket, packet: MqttPacket): void {
    if (packet.type === MQTT_PACKET.CONNACK) {
      this.handleConnack(socket, packet);
    } else if (packet.type === MQTT_PACKET.SUBACK) {
      this.handleSuback(socket, packet);
    } else if (packet.type === MQTT_PACKET.PUBLISH) {
      this.handlePublish(packet);
    }
    // PINGRESP and UNSUBACK need no action.
  }

  private handleConnack(socket: WebSocket, packet: MqttPacket): void {
    if (packet.body.length < 2 || packet.body[1] !== 0) {
      this.closeSocket(socket);
      return;
    }
    if (this.subscribedForSocket) return;
    this.subscribedForSocket = true;
    this.refreshPeriods();
    this.sendRaw(socket, encodeSubscribe(this.nextPacketId(), activeSubscriptionTopics(this.keys)));
  }

  private handleSuback(socket: WebSocket, packet: MqttPacket): void {
    const failed = Array.from(packet.body.subarray(2)).some((code) => code >= 0x80);
    if (failed) {
      this.closeSocket(socket);
      return;
    }
    if (!this.established) this.handleSubscribed(socket);
  }

  private closeSocket(socket: WebSocket): void {
    try {
      socket.close();
    } catch {
      // Ignore.
    }
  }

  private handleSubscribed(socket: WebSocket): void {
    this.established = true;
    this.reconnectDelay = this.reconnectMinMs;

    if (!this.hasBeenLive) {
      // The cache is only a placeholder: replace it with what the broker and
      // live peers actually hold, then re-seed our own bests.
      this.boards = { today: {}, week: {}, allTime: {} };
      this.hasBeenLive = true;
    }
    this.usingCache = false;
    this.restoreOwnBests();
    this.status = 'live';
    this.emitState();

    this.republishOwn();
    this.requestSync(true);
    this.scheduleCacheWrite();

    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.established && this.socket === socket) this.sendRaw(socket, encodePingreq());
    }, this.pingMs);
  }

  private handlePublish(packet: MqttPacket): void {
    const decoded = parsePublish(packet);
    if (!decoded) return;

    if (decoded.topic === LEADERBOARD_SYNC_TOPIC) {
      this.handleSyncRequest(decoded.payload);
      return;
    }

    const message = decodeScoreMessage(decoded.topic, decoded.payload, this.keys);
    if (!message) return;
    const merged = mergeBest(this.boards[message.period], message.entry);
    if (!merged.changed) return;
    this.boards = { ...this.boards, [message.period]: merged.map };
    this.emitState();
    this.scheduleCacheWrite();
  }

  private handleSyncRequest(payload: Uint8Array): void {
    const requestId = decodeSyncRequest(payload);
    if (!requestId || requestId === this.selfId) return;
    if (!this.established || this.syncReplyTimer !== null) return;
    if (this.now() - this.lastSyncReplyAt < this.syncReplyMinMs) return;

    const span = Math.max(0, this.syncDelayMaxMs - this.syncDelayMinMs);
    const delay = this.syncDelayMinMs + Math.round(this.random() * span);
    this.syncReplyTimer = setTimeout(() => {
      this.syncReplyTimer = null;
      if (!this.running || !this.established) return;
      this.lastSyncReplyAt = this.now();
      this.republishOwn();
    }, delay);
  }

  // -------------------------------------------------------------------------
  // Publishing
  // -------------------------------------------------------------------------

  private nextPacketId(): number {
    this.packetId = this.packetId >= 0xffff ? 1 : this.packetId + 1;
    return this.packetId;
  }

  private requestSync(force = false): void {
    const socket = this.socket;
    if (!socket || !this.established) return;
    const now = this.now();
    if (!force && now - this.lastSyncRequestAt < SYNC_REQUEST_MIN_MS) return;
    const payload = encodeSyncRequest(this.selfId);
    if (!payload) return;
    this.lastSyncRequestAt = now;
    this.sendRaw(socket, encodePublish(LEADERBOARD_SYNC_TOPIC, payload));
  }

  /** Re-add our cached own bests after the first subscribe clears placeholders. */
  private restoreOwnBests(): void {
    let nextBoards = this.boards;
    for (const record of activeOwnBests([...this.ownBests.values()], this.keys)) {
      if (record.periodId !== periodIdFor(record.period, this.keys)) continue;
      const merged = mergeBest(nextBoards[record.period], record.entry);
      if (merged.changed) nextBoards = { ...nextBoards, [record.period]: merged.map };
    }
    this.boards = nextBoards;
  }

  /** Publish our active own bests, unless a higher score for that name is known. */
  private republishOwn(): void {
    const socket = this.socket;
    if (!socket || !this.established) return;
    for (const record of activeOwnBests([...this.ownBests.values()], this.keys)) {
      if (record.periodId !== periodIdFor(record.period, this.keys)) continue;
      const current = this.boards[record.period][record.entry.key];
      if (current && current.score > record.entry.score) continue;
      this.publishRecord(record);
    }
  }

  private publishRecord(record: OwnBestRecord): void {
    const socket = this.socket;
    if (!socket || !this.established) return;
    const payload = encodeScorePayload(record.entry);
    if (!payload) return;
    const topic = scoreTopic(record.period, this.keys, record.entry.key);
    this.sendRaw(socket, encodePublish(topic, payload, { retain: true }));
  }

  private sendRaw(socket: WebSocket, bytes: Uint8Array): boolean {
    if (socket.readyState !== SOCKET_OPEN) return false;
    try {
      socket.send(bytes as Uint8Array<ArrayBuffer>);
      return true;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Period rollover + cache
  // -------------------------------------------------------------------------

  /** Recompute UTC periods and drop rows that no longer belong to the active one. */
  private refreshPeriods(): boolean {
    const next = periodKeysAt(this.now());
    if (next.day === this.keys.day && next.week === this.keys.week) return false;
    const oldKeys = this.keys;
    const dayChanged = next.day !== oldKeys.day;
    const weekChanged = next.week !== oldKeys.week;
    this.keys = next;
    this.boards = {
      today: dayChanged ? {} : this.boards.today,
      week: weekChanged ? {} : this.boards.week,
      allTime: this.boards.allTime,
    };
    this.pruneOwnBests();
    this.emitState();
    this.scheduleRollover();
    this.scheduleCacheWrite();
    // If the timer was delayed (a sleeping tab) and a run spots the rollover
    // first, switch subscriptions here too instead of waiting for the next one.
    if (this.established) this.updatePeriodSubscriptions(oldKeys);
    return true;
  }

  private pruneOwnBests(): void {
    const active = activeOwnBests([...this.ownBests.values()], this.keys);
    const next = new Map(active.map((record) => [ownRecordKey(record), record]));
    if (next.size !== this.ownBests.size) {
      this.ownBests = next;
      writeOwnBests([...next.values()], this.storage);
    }
  }

  private scheduleRollover(): void {
    this.clearRolloverTimer();
    if (!this.running) return;
    const now = this.now();
    const nextDay = nextResetAt(now, 'today');
    const nextWeek = nextResetAt(now, 'week');
    if (nextDay === null || nextWeek === null) return;
    const target = Math.min(nextDay, nextWeek);
    this.rolloverTimer = setTimeout(() => {
      this.rolloverTimer = null;
      this.handleRollover();
    }, Math.max(0, target - now) + ROLLOVER_GRACE_MS);
  }

  private handleRollover(): void {
    if (!this.refreshPeriods()) this.scheduleRollover();
  }

  private updatePeriodSubscriptions(oldKeys: PeriodKeys): void {
    const socket = this.socket;
    if (!socket || !this.established) return;

    const drop: string[] = [];
    const add: string[] = [];
    if (oldKeys.day !== this.keys.day) {
      drop.push(daySubscriptionTopic(oldKeys.day));
      add.push(daySubscriptionTopic(this.keys.day));
    }
    if (oldKeys.week !== this.keys.week) {
      drop.push(weekSubscriptionTopic(oldKeys.week));
      add.push(weekSubscriptionTopic(this.keys.week));
    }
    if (drop.length > 0) {
      this.sendRaw(socket, encodeUnsubscribe(this.nextPacketId(), drop));
      this.sendRaw(socket, encodeSubscribe(this.nextPacketId(), add));
    }
  }

  private scheduleCacheWrite(): void {
    if (!this.running || this.cacheDebounceMs < 0) return;
    if (this.cacheTimer !== null) clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null;
      this.flushCache();
    }, this.cacheDebounceMs);
  }

  private flushCache(): void {
    writeCachedBoard(this.boards, this.keys, this.storage);
  }

  private emitState(): void {
    const next = this.getState();
    const previous = this.lastEmitted;
    if (
      previous &&
      previous.status === next.status &&
      previous.usingCache === next.usingCache &&
      previous.keys.day === next.keys.day &&
      previous.keys.week === next.keys.week &&
      previous.today === next.today &&
      previous.week === next.week &&
      previous.allTime === next.allTime
    ) {
      return;
    }
    this.lastEmitted = next;
    this.onUpdate?.(next);
  }
}
