import {
  MQTT_PACKET,
  decodePackets,
  decodeText,
  encodeConnect,
  encodeDisconnect,
  encodePingreq,
  encodePublish,
  encodeSubscribe,
  parsePublish,
} from './mqtt';

/**
 * "Live players" presence runs over a public MQTT broker (no backend of our
 * own). Each open tab keeps a QoS 0 heartbeat on a shared topic; the count is
 * one plus the number of distinct peers heard from in the last TTL window.
 */
export const PRESENCE_URL = 'wss://broker.emqx.io:8084/mqtt';
export const PRESENCE_TOPIC = 'isotherm/presence/v1/online';

export const PRESENCE_HEARTBEAT_MS = 10_000;
export const PRESENCE_PEER_TTL_MS = 32_000;
const KEEP_ALIVE_SECONDS = 45;
const PING_INTERVAL_MS = 20_000;
const REPLY_MIN_INTERVAL_MS = 800;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const SOCKET_OPEN = 1;

export interface PresenceState {
  connected: boolean;
  /** Includes this client once connected; 0 while connecting or offline. */
  count: number;
}

export interface PresenceOptions {
  url?: string;
  topic?: string;
  heartbeatMs?: number;
  peerTtlMs?: number;
  pingMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  /** Fixed id, mainly for tests. */
  selfId?: string;
  WebSocketImpl?: typeof WebSocket;
  now?: () => number;
  random?: () => number;
  onUpdate?: (state: PresenceState) => void;
}

interface PresenceMessage {
  i?: unknown;
  h?: unknown;
  b?: unknown;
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

export class PresenceClient {
  private readonly url: string;
  private readonly topic: string;
  private readonly heartbeatMs: number;
  private readonly peerTtlMs: number;
  private readonly pingMs: number;
  private readonly reconnectMinMs: number;
  private readonly reconnectMaxMs: number;
  private readonly WebSocketImpl: typeof WebSocket | undefined;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onUpdate: ((state: PresenceState) => void) | undefined;
  private readonly selfId: string;
  private readonly clientId: string;

  private socket: WebSocket | null = null;
  private running = false;
  private established = false;
  private buffer: Uint8Array = new Uint8Array(0);
  private readonly peers = new Map<string, number>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectDelay: number;
  private nextPacketId = 1;
  private lastReplyAt = -Infinity;
  private lastState: PresenceState = { connected: false, count: 0 };

  constructor(options: PresenceOptions = {}) {
    this.url = options.url ?? PRESENCE_URL;
    this.topic = options.topic ?? PRESENCE_TOPIC;
    this.heartbeatMs = options.heartbeatMs ?? PRESENCE_HEARTBEAT_MS;
    this.peerTtlMs = options.peerTtlMs ?? PRESENCE_PEER_TTL_MS;
    this.pingMs = options.pingMs ?? PING_INTERVAL_MS;
    this.reconnectMinMs = options.reconnectMinMs ?? RECONNECT_MIN_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? RECONNECT_MAX_MS;
    this.reconnectDelay = this.reconnectMinMs;
    this.WebSocketImpl =
      options.WebSocketImpl ??
      (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.onUpdate = options.onUpdate;
    this.selfId = options.selfId ?? randomHex(12);
    // 4 + 12 characters keeps the client id within the classic 23-byte limit.
    this.clientId = `iso_${this.selfId}`.slice(0, 23);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  /** Send a bye, close the socket and cancel every timer. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.clearTimers();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket && this.established) this.sayGoodbye(socket);
    this.established = false;
    this.buffer = new Uint8Array(0);
    this.peers.clear();
    if (socket) {
      try {
        socket.close(1000, 'bye');
      } catch {
        // Already closing.
      }
    }
  }

  /** Re-announce and re-check peers after the tab becomes visible or online. */
  wake(): void {
    if (!this.running) return;
    if (this.established && this.socket) {
      const now = this.now();
      const removed = this.prunePeers(now);
      this.publishJson(this.socket, { i: this.selfId, h: 1 });
      if (removed) this.emit();
      return;
    }
    if (!this.socket) {
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectDelay = this.reconnectMinMs;
      this.connect();
    }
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
    this.buffer = new Uint8Array(0);
    this.peers.clear();
    this.clearTimers();
    this.emit();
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

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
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
      // Corrupt or oversized stream: drop the connection and resynchronise.
      try {
        socket.close();
      } catch {
        // Ignore.
      }
      return;
    }

    for (const packet of packets) {
      if (packet.type === MQTT_PACKET.CONNACK) {
        if (packet.body.length >= 2 && packet.body[1] === 0) {
          if (!this.established) {
            const id = this.nextPacketId;
            this.nextPacketId = (this.nextPacketId % 0xffff) + 1;
            this.sendRaw(socket, encodeSubscribe(id, this.topic));
          }
        } else {
          try {
            socket.close();
          } catch {
            // Ignore.
          }
        }
      } else if (packet.type === MQTT_PACKET.SUBACK) {
        if (!this.established) this.handleSubscribed(socket);
      } else if (packet.type === MQTT_PACKET.PUBLISH) {
        this.handlePublish(packet);
      }
      // PINGRESP needs no action: receiving anything proves the link is alive.
    }
  }

  private handleSubscribed(socket: WebSocket): void {
    this.established = true;
    this.reconnectDelay = this.reconnectMinMs;
    this.peers.clear();
    this.emit();
    // Announce ourselves and ask already-present players to reply.
    this.publishJson(socket, { i: this.selfId, h: 1 });
    this.heartbeatTimer = setInterval(() => this.tickHeartbeat(), this.heartbeatMs);
    this.pingTimer = setInterval(() => this.sendRaw(socket, encodePingreq()), this.pingMs);
  }

  private handlePublish(packet: { type: number; flags: number; body: Uint8Array }): void {
    const decoded = parsePublish(packet);
    if (!decoded || decoded.topic !== this.topic) return;

    let message: PresenceMessage;
    try {
      message = JSON.parse(decodeText(decoded.payload)) as PresenceMessage;
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;

    const id = message.i;
    if (typeof id !== 'string' || id.length === 0 || id.length > 32 || id === this.selfId) {
      return;
    }

    const now = this.now();
    if (message.b === 1) {
      this.peers.delete(id);
      this.emit();
      return;
    }

    const pruned = this.prunePeers(now);
    const isNew = !this.peers.has(id);
    this.peers.set(id, now);
    if (pruned || isNew) this.emit();

    if (message.h === 1) this.replySoon();
  }

  private tickHeartbeat(): void {
    if (!this.established || !this.socket) return;
    const removed = this.prunePeers(this.now());
    this.publishJson(this.socket, { i: this.selfId });
    if (removed) this.emit();
  }

  private replySoon(): void {
    if (!this.established || !this.socket) return;
    const now = this.now();
    if (now - this.lastReplyAt < REPLY_MIN_INTERVAL_MS) return;
    this.lastReplyAt = now;
    this.publishJson(this.socket, { i: this.selfId });
  }

  private prunePeers(now: number): boolean {
    let removed = false;
    for (const [id, lastSeen] of this.peers) {
      if (now - lastSeen > this.peerTtlMs) {
        this.peers.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  // -------------------------------------------------------------------------
  // Sending + state
  // -------------------------------------------------------------------------

  private publishJson(socket: WebSocket, payload: { i: string; h?: 1; b?: 1 }): void {
    this.sendRaw(socket, encodePublish(this.topic, JSON.stringify(payload)));
  }

  private sayGoodbye(socket: WebSocket): void {
    this.publishJson(socket, { i: this.selfId, b: 1 });
    this.sendRaw(socket, encodeDisconnect());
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

  private emit(): void {
    const next: PresenceState = {
      connected: this.established,
      count: this.established ? 1 + this.peers.size : 0,
    };
    if (
      next.connected === this.lastState.connected &&
      next.count === this.lastState.count
    ) {
      return;
    }
    this.lastState = next;
    this.onUpdate?.(next);
  }
}
