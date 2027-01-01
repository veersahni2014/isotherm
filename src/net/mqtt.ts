/**
 * Tiny MQTT 3.1.1 codec — only the packets Isotherm needs
 * (CONNECT, CONNACK, SUBSCRIBE, SUBACK, UNSUBSCRIBE, UNSUBACK, PUBLISH QoS 0,
 * PING, DISCONNECT). Keeping it dependency-free holds the bundle small and
 * makes every packet easy to unit test.
 */

export const MQTT_PACKET = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  SUBSCRIBE: 8,
  SUBACK: 9,
  UNSUBSCRIBE: 10,
  UNSUBACK: 11,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const;

export interface MqttPacket {
  type: number;
  flags: number;
  body: Uint8Array;
}

export interface DecodeResult {
  packets: MqttPacket[];
  rest: Uint8Array;
  /** True when the stream is corrupt or a packet exceeds the size cap. */
  overflow: boolean;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeVarint(value: number): number[] {
  const bytes: number[] = [];
  let remaining = Math.max(0, Math.floor(value));
  do {
    let byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining > 0);
  return bytes;
}

function encodeUtf8(value: string): Uint8Array {
  const bytes = encoder.encode(value);
  if (bytes.length > 0xffff) throw new RangeError('MQTT string is too long');
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concat(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function frame(header: number, body: Uint8Array): Uint8Array {
  return concat(Uint8Array.from([header, ...encodeVarint(body.length)]), body);
}

export function decodeText(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

/** CONNECT with a clean session and no will / credentials. */
export function encodeConnect(clientId: string, keepAliveSeconds = 45): Uint8Array {
  const variableHeader = Uint8Array.from([
    0x00,
    0x04,
    0x4d,
    0x51,
    0x54,
    0x54, // protocol name "MQTT"
    0x04, // protocol level 4 (3.1.1)
    0x02, // flags: clean session
    (keepAliveSeconds >> 8) & 0xff,
    keepAliveSeconds & 0xff,
  ]);
  return frame(0x10, concat(variableHeader, encodeUtf8(clientId)));
}

export function encodeConnack(returnCode = 0): Uint8Array {
  return Uint8Array.from([0x20, 0x02, 0x00, returnCode & 0xff]);
}

/** SUBSCRIBE requesting QoS 0 for one or more topic filters. */
export function encodeSubscribe(packetId: number, topic: string | string[]): Uint8Array {
  const id = Uint8Array.from([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topics = Array.isArray(topic) ? topic : [topic];
  const filters = topics.map((entry) => concat(encodeUtf8(entry), Uint8Array.from([0x00])));
  return frame(0x82, concat(id, ...filters));
}

/** SUBACK with one return code, or one return code per subscribed filter. */
export function encodeSuback(packetId: number, returnCode: number | number[] = 0): Uint8Array {
  const codes = Array.isArray(returnCode) ? returnCode : [returnCode];
  return frame(
    0x90,
    concat(
      Uint8Array.from([(packetId >> 8) & 0xff, packetId & 0xff]),
      Uint8Array.from(codes.map((code) => code & 0xff)),
    ),
  );
}

/** UNSUBSCRIBE for one or more topic filters (QoS 0 subscriptions). */
export function encodeUnsubscribe(packetId: number, topic: string | string[]): Uint8Array {
  const id = Uint8Array.from([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topics = Array.isArray(topic) ? topic : [topic];
  return frame(0xa2, concat(id, ...topics.map((entry) => encodeUtf8(entry))));
}

export function encodeUnsuback(packetId: number): Uint8Array {
  return Uint8Array.from([0xb0, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]);
}

export interface PublishOptions {
  /** Ask the broker to keep this message as the retained value for the topic. */
  retain?: boolean;
}

/** PUBLISH with QoS 0 (no packet identifier, no acknowledgement). */
export function encodePublish(
  topic: string,
  payload: string | Uint8Array,
  options: PublishOptions = {},
): Uint8Array {
  const body = typeof payload === 'string' ? encoder.encode(payload) : payload;
  return frame(options.retain ? 0x31 : 0x30, concat(encodeUtf8(topic), body));
}

export function encodePingreq(): Uint8Array {
  return Uint8Array.from([0xc0, 0x00]);
}

export function encodePingresp(): Uint8Array {
  return Uint8Array.from([0xd0, 0x00]);
}

export function encodeDisconnect(): Uint8Array {
  return Uint8Array.from([0xe0, 0x00]);
}

/**
 * Pull complete MQTT packets off the front of a byte stream. Bytes of an
 * incomplete trailing packet are returned in `rest` so the caller can append
 * the next WebSocket frame.
 */
export function decodePackets(buffer: Uint8Array, maxPacketBytes = 8192): DecodeResult {
  const packets: MqttPacket[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const start = offset;
    const header = buffer[offset];
    offset += 1;

    let remaining = 0;
    let multiplier = 1;
    let lengthBytes = 0;
    let complete = false;
    while (offset < buffer.length) {
      const byte = buffer[offset];
      offset += 1;
      lengthBytes += 1;
      remaining += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) {
        complete = true;
        break;
      }
      multiplier *= 128;
      if (lengthBytes >= 4) {
        return { packets, rest: new Uint8Array(0), overflow: true };
      }
    }

    if (!complete) {
      // The remaining-length field is split across frames.
      offset = start;
      break;
    }
    if (remaining > maxPacketBytes) {
      return { packets, rest: new Uint8Array(0), overflow: true };
    }
    if (buffer.length - offset < remaining) {
      offset = start;
      break;
    }

    const body = buffer.slice(offset, offset + remaining);
    offset += remaining;
    packets.push({ type: header >> 4, flags: header & 0x0f, body });
  }

  return { packets, rest: buffer.slice(offset), overflow: false };
}

export interface DecodedPublish {
  topic: string;
  payload: Uint8Array;
  /** True when the broker delivered this as a retained message. */
  retained: boolean;
}

export function parsePublish(packet: MqttPacket): DecodedPublish | null {
  if (packet.type !== MQTT_PACKET.PUBLISH || packet.body.length < 2) return null;
  const topicLength = (packet.body[0] << 8) | packet.body[1];
  if (packet.body.length < 2 + topicLength) return null;
  return {
    topic: decodeText(packet.body.subarray(2, 2 + topicLength)),
    payload: packet.body.subarray(2 + topicLength),
    retained: (packet.flags & 0x01) !== 0,
  };
}
