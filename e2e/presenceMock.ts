import { Buffer } from 'node:buffer';
import type { Page } from '@playwright/test';
import {
  MQTT_PACKET,
  decodePackets,
  encodeConnack,
  encodePingresp,
  encodePublish,
  encodeSuback,
  parsePublish,
} from '../src/net/mqtt';
import { PRESENCE_TOPIC } from '../src/net/presence';

export interface MockPresenceOptions {
  /** Synthetic peers that are already online; the page adds one more to the count. */
  peers?: string[];
  /** Accept the connection but close it as soon as CONNECT arrives. */
  fail?: boolean;
  /** How often synthetic peers repeat their heartbeat (ms). */
  refreshMs?: number;
}

/**
 * A tiny in-memory MQTT broker for E2E tests. It speaks just enough of the
 * protocol for the presence client (CONNECT, SUBSCRIBE, PUBLISH QoS 0, PING)
 * so tests never touch the public broker.
 */
export async function mockPresence(page: Page, options: MockPresenceOptions = {}): Promise<void> {
  const peers = options.peers ?? [];
  const refreshMs = options.refreshMs ?? 8_000;

  await page.routeWebSocket(/broker\.emqx\.io:8084\/mqtt/, (ws) => {
    let buffer: Uint8Array = new Uint8Array(0);
    let timer: ReturnType<typeof setInterval> | null = null;
    let subscribed = false;

    const sendBinary = (bytes: Uint8Array): void => {
      ws.send(Buffer.from(bytes));
    };
    const announcePeers = (): void => {
      for (const id of peers) {
        sendBinary(encodePublish(PRESENCE_TOPIC, JSON.stringify({ i: id })));
      }
    };

    ws.onMessage((message) => {
      const chunk: Uint8Array = typeof message === 'string' ? Buffer.from(message) : message;
      const merged = new Uint8Array(buffer.length + chunk.length);
      merged.set(buffer);
      merged.set(chunk, buffer.length);

      const result = decodePackets(merged);
      buffer = result.rest;
      if (result.overflow) {
        ws.close();
        return;
      }

      for (const packet of result.packets) {
        if (packet.type === MQTT_PACKET.CONNECT) {
          if (options.fail) {
            ws.close({ code: 1011, reason: 'Presence broker unavailable' });
            return;
          }
          sendBinary(encodeConnack(0));
        } else if (packet.type === MQTT_PACKET.SUBSCRIBE) {
          const packetId = (packet.body[0] << 8) | packet.body[1];
          sendBinary(encodeSuback(packetId, 0));
          if (!subscribed) {
            subscribed = true;
            announcePeers();
            timer = setInterval(announcePeers, refreshMs);
          }
        } else if (packet.type === MQTT_PACKET.PINGREQ) {
          sendBinary(encodePingresp());
        } else if (packet.type === MQTT_PACKET.PUBLISH) {
          // A hello from the page: synthetic peers answer with a heartbeat.
          const decoded = parsePublish(packet);
          if (!decoded || decoded.topic !== PRESENCE_TOPIC) continue;
          try {
            const payload = JSON.parse(Buffer.from(decoded.payload).toString('utf8')) as {
              h?: unknown;
            };
            if (payload.h === 1 && subscribed) announcePeers();
          } catch {
            // Ignore malformed client payloads.
          }
        }
      }
    });

    ws.onClose(() => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    });
  });
}
