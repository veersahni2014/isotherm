import { Buffer } from 'node:buffer';
import type { Page, WebSocketRoute } from '@playwright/test';
import {
  MQTT_PACKET,
  decodePackets,
  decodeText,
  encodeConnack,
  encodePingresp,
  encodePublish,
  encodeSuback,
  encodeUnsuback,
  parsePublish,
  type MqttPacket,
} from '../src/net/mqtt';

const BROKER_PATTERN = /broker\.emqx\.io:8084\/mqtt/;
const PRESENCE_TOPIC = 'isotherm/presence/v1/online';

export interface MockBrokerPageOptions {
  /** Accept TCP/WebSocket but close as soon as CONNECT arrives. */
  fail?: boolean;
  /** Synthetic presence peers announced on the presence topic. */
  peers?: string[];
  /** Presence repeat interval (ms). */
  refreshMs?: number;
}

export interface MockBrokerPageController {
  setFail: (value: boolean) => void;
  /** Drop every connection belonging to this page (simulates a broker restart). */
  disconnect: () => void;
}

interface Connection {
  ws: WebSocketRoute;
  state: { fail: boolean; connections: Set<Connection>; peers: string[]; refreshMs: number };
  subscriptions: Set<string>;
  buffer: Uint8Array;
  connected: boolean;
  presenceTimer: ReturnType<typeof setInterval> | null;
  cleanup: () => void;
}

function readFilters(body: Uint8Array, trailingBytes: number): string[] {
  const filters: string[] = [];
  let offset = 2;
  while (offset + 2 <= body.length) {
    const length = (body[offset] << 8) | body[offset + 1];
    offset += 2;
    if (offset + length > body.length) break;
    filters.push(decodeText(body.subarray(offset, offset + length)));
    offset += length + trailingBytes;
  }
  return filters;
}

/** MQTT 3.1.1 topic filter matching for + and #. */
export function topicMatches(filter: string, topic: string): boolean {
  const filterParts = filter.split('/');
  const topicParts = topic.split('/');
  for (let index = 0; index < filterParts.length; index += 1) {
    const part = filterParts[index];
    if (part === '#') return true;
    if (index >= topicParts.length) return false;
    if (part !== '+' && part !== topicParts[index]) return false;
  }
  return filterParts.length === topicParts.length;
}

/**
 * In-memory MQTT broker shared by every page in a test. It mirrors the bits of
 * EMQX the app relies on: QoS 0 publish/subscribe, wildcards, retained
 * messages, unsubscribe, ping, and synthetic presence peers.
 */
export class MockMqttBroker {
  private readonly retained = new Map<string, string>();
  private readonly connections = new Set<Connection>();

  /** Retained payload currently stored for a topic (for assertions). */
  getRetained(topic: string): string | undefined {
    return this.retained.get(topic);
  }

  /** Seed a retained message, or push a live one, without a client publishing. */
  publish(topic: string, payload: string | object, options: { retain?: boolean } = {}): void {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (options.retain !== false) this.retained.set(topic, text);
    for (const connection of this.connections) {
      if (!connection.connected) continue;
      if (this.matches(connection, topic)) this.send(connection, encodePublish(topic, text));
    }
  }

  async use(page: Page, options: MockBrokerPageOptions = {}): Promise<MockBrokerPageController> {
    const state = {
      fail: options.fail ?? false,
      connections: new Set<Connection>(),
      peers: options.peers ?? [],
      refreshMs: options.refreshMs ?? 60_000,
    };
    await page.routeWebSocket(BROKER_PATTERN, (ws) => this.attach(ws, state));
    return {
      setFail: (value) => {
        state.fail = value;
      },
      disconnect: () => {
        for (const connection of [...state.connections]) {
          connection.cleanup();
          try {
            connection.ws.close({ code: 1011, reason: 'Mock broker restart' });
          } catch {
            // Already closed.
          }
        }
      },
    };
  }

  private attach(
    ws: WebSocketRoute,
    state: { fail: boolean; connections: Set<Connection>; peers: string[]; refreshMs: number },
  ): void {
    const connection: Connection = {
      ws,
      state,
      subscriptions: new Set(),
      buffer: new Uint8Array(0),
      connected: false,
      presenceTimer: null,
      cleanup: () => undefined,
    };

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      if (connection.presenceTimer !== null) {
        clearInterval(connection.presenceTimer);
        connection.presenceTimer = null;
      }
      state.connections.delete(connection);
      this.connections.delete(connection);
    };
    connection.cleanup = cleanup;
    this.connections.add(connection);
    state.connections.add(connection);

    const send = (bytes: Uint8Array): void => this.send(connection, bytes);
    const announcePeers = (): void => {
      if (!connection.connected) return;
      for (const peer of state.peers) send(encodePublish(PRESENCE_TOPIC, JSON.stringify({ i: peer })));
    };

    ws.onMessage((message) => {
      const chunk = typeof message === 'string' ? Buffer.from(message) : message;
      const merged = new Uint8Array(connection.buffer.length + chunk.length);
      merged.set(connection.buffer);
      merged.set(chunk, connection.buffer.length);
      const result = decodePackets(merged);
      connection.buffer = result.rest;
      if (result.overflow) {
        cleanup();
        ws.close({ code: 1009, reason: 'Packet too large' });
        return;
      }
      for (const packet of result.packets) {
        this.handlePacket(connection, packet, state, send, announcePeers);
      }
    });

    ws.onClose(() => cleanup());
  }

  private handlePacket(
    connection: Connection,
    packet: MqttPacket,
    state: { fail: boolean; peers: string[]; refreshMs: number },
    send: (bytes: Uint8Array) => void,
    announcePeers: () => void,
  ): void {
    if (packet.type === MQTT_PACKET.CONNECT) {
      if (state.fail) {
        connection.cleanup();
        try {
          connection.ws.close({ code: 1011, reason: 'Mock broker unavailable' });
        } catch {
          // Already closed.
        }
        return;
      }
      connection.connected = true;
      send(encodeConnack(0));
      return;
    }

    if (packet.type === MQTT_PACKET.PINGREQ) {
      send(encodePingresp());
      return;
    }

    if (packet.type === MQTT_PACKET.SUBSCRIBE) {
      const packetId = (packet.body[0] << 8) | packet.body[1];
      const filters = readFilters(packet.body, 1);
      send(encodeSuback(packetId, filters.map(() => 0)));
      for (const filter of filters) {
        connection.subscriptions.add(filter);
        // Deliver matching retained messages, retaining the RETAIN flag.
        for (const [topic, payload] of this.retained) {
          if (topicMatches(filter, topic)) send(encodePublish(topic, payload, { retain: true }));
        }
        if (filter === PRESENCE_TOPIC) {
          if (connection.presenceTimer !== null) clearInterval(connection.presenceTimer);
          announcePeers();
          if (state.peers.length > 0) {
            connection.presenceTimer = setInterval(announcePeers, state.refreshMs);
          }
        }
      }
      return;
    }

    if (packet.type === MQTT_PACKET.UNSUBSCRIBE) {
      const packetId = (packet.body[0] << 8) | packet.body[1];
      for (const filter of readFilters(packet.body, 0)) connection.subscriptions.delete(filter);
      send(encodeUnsuback(packetId));
      return;
    }

    if (packet.type === MQTT_PACKET.PUBLISH) {
      const decoded = parsePublish(packet);
      if (!decoded) return;
      const payload = Buffer.from(decoded.payload).toString('utf8');
      if ((packet.flags & 0x01) !== 0) {
        if (payload.length === 0) this.retained.delete(decoded.topic);
        else this.retained.set(decoded.topic, payload);
      }
      // Live delivery clears the RETAIN flag, exactly as a broker does.
      const live = encodePublish(decoded.topic, payload);
      for (const target of this.connections) {
        if (target.connected && this.matches(target, decoded.topic)) this.send(target, live);
      }
      if (decoded.topic === PRESENCE_TOPIC) {
        try {
          const parsed = JSON.parse(payload) as { h?: unknown };
          if (parsed.h === 1) announcePeers();
        } catch {
          // Ignore malformed presence payloads.
        }
      }
      return;
    }

    if (packet.type === MQTT_PACKET.DISCONNECT) {
      connection.cleanup();
    }
  }

  private matches(connection: Connection, topic: string): boolean {
    for (const filter of connection.subscriptions) {
      if (topicMatches(filter, topic)) return true;
    }
    return false;
  }

  private send(connection: Connection, bytes: Uint8Array): void {
    try {
      connection.ws.send(Buffer.from(bytes));
    } catch {
      // The page may have closed between checks.
    }
  }
}
