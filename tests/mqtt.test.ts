import { describe, expect, it } from 'vitest';
import {
  MQTT_PACKET,
  decodePackets,
  decodeText,
  encodeConnack,
  encodeConnect,
  encodeDisconnect,
  encodePingreq,
  encodePingresp,
  encodePublish,
  encodeSubscribe,
  encodeSuback,
  encodeUnsuback,
  encodeUnsubscribe,
  encodeVarint,
  parsePublish,
  type MqttPacket,
} from '../src/net/mqtt';

function concat(...chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

describe('MQTT remaining-length varint', () => {
  it('encodes one to four byte lengths', () => {
    expect(encodeVarint(0)).toEqual([0]);
    expect(encodeVarint(127)).toEqual([127]);
    expect(encodeVarint(128)).toEqual([0x80, 0x01]);
    expect(encodeVarint(16_383)).toEqual([0xff, 0x7f]);
    expect(encodeVarint(16_384)).toEqual([0x80, 0x80, 0x01]);
    expect(encodeVarint(2_097_151)).toEqual([0xff, 0xff, 0x7f]);
  });
});

describe('MQTT packet encoding', () => {
  it('builds a CONNECT packet with a clean session and client id', () => {
    const packet = encodeConnect('iso_abc', 45);
    expect(packet[0]).toBe(0x10);
    const { packets } = decodePackets(packet);
    expect(packets).toHaveLength(1);
    const { type, body } = packets[0];
    expect(type).toBe(MQTT_PACKET.CONNECT);
    expect(Array.from(body.subarray(0, 10))).toEqual([
      0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 45,
    ]);
    expect(decodeText(body.subarray(12))).toBe('iso_abc');
  });

  it('builds SUBSCRIBE, SUBACK, CONNACK and ping packets', () => {
    const subscribe = decodePackets(encodeSubscribe(7, 'isotherm/test')).packets[0];
    expect(subscribe.type).toBe(MQTT_PACKET.SUBSCRIBE);
    expect(subscribe.flags).toBe(0x2);
    expect(Array.from(subscribe.body.subarray(0, 2))).toEqual([0x00, 0x07]);
    expect(decodeText(subscribe.body.subarray(4, 4 + 'isotherm/test'.length))).toBe(
      'isotherm/test',
    );
    expect(subscribe.body[subscribe.body.length - 1]).toBe(0);

    expect(Array.from(encodeConnack(0))).toEqual([0x20, 0x02, 0x00, 0x00]);
    expect(Array.from(encodeConnack(5))).toEqual([0x20, 0x02, 0x00, 5]);
    expect(Array.from(encodeSuback(7, 0))).toEqual([0x90, 0x03, 0x00, 0x07, 0x00]);
    expect(Array.from(encodePingreq())).toEqual([0xc0, 0x00]);
    expect(Array.from(encodePingresp())).toEqual([0xd0, 0x00]);
    expect(Array.from(encodeDisconnect())).toEqual([0xe0, 0x00]);
  });

  it('round-trips QoS 0 PUBLISH packets with UTF-8 topics and payloads', () => {
    const frame = encodePublish('isotherm/presence/v1/online', '{"i":"abc","h":1}');
    const { packets, rest, overflow } = decodePackets(frame);
    expect(overflow).toBe(false);
    expect(rest).toHaveLength(0);
    expect(packets).toHaveLength(1);
    expect(packets[0].type).toBe(MQTT_PACKET.PUBLISH);
    expect(packets[0].flags).toBe(0);
    const decoded = parsePublish(packets[0]);
    expect(decoded?.topic).toBe('isotherm/presence/v1/online');
    expect(decodeText(decoded!.payload)).toBe('{"i":"abc","h":1}');
    expect(decoded?.retained).toBe(false);
  });

  it('sets and reads the PUBLISH retain flag without confusing it with QoS bits', () => {
    const frame = encodePublish('isotherm/leaderboard/v1/score/a/abc', '{"v":1}', { retain: true });
    const packet = decodePackets(frame).packets[0];
    expect(packet.type).toBe(MQTT_PACKET.PUBLISH);
    expect(packet.flags).toBe(0x01);
    const decoded = parsePublish(packet);
    expect(decoded?.retained).toBe(true);
    expect(decodeText(decoded!.payload)).toBe('{"v":1}');
  });

  it('packs one or many topic filters into SUBSCRIBE and UNSUBSCRIBE', () => {
    /** Pull MQTT UTF-8 strings (two-byte length prefix) off a packet body. */
    const readFilters = (body: Uint8Array, trailingBytes: number): string[] => {
      const filters: string[] = [];
      let offset = 2;
      while (offset < body.length) {
        const length = (body[offset] << 8) | body[offset + 1];
        offset += 2;
        filters.push(decodeText(body.subarray(offset, offset + length)));
        offset += length + trailingBytes;
      }
      return filters;
    };

    const subscribe = decodePackets(
      encodeSubscribe(9, ['isotherm/a/+', 'isotherm/b/#']),
    ).packets[0];
    expect(subscribe.type).toBe(MQTT_PACKET.SUBSCRIBE);
    expect(subscribe.flags).toBe(0x2);
    expect(Array.from(subscribe.body.subarray(0, 2))).toEqual([0x00, 0x09]);
    expect(readFilters(subscribe.body, 1)).toEqual(['isotherm/a/+', 'isotherm/b/#']);
    expect(subscribe.body[subscribe.body.length - 1]).toBe(0);

    expect(Array.from(encodeSuback(9, [0, 0x80]))).toEqual([
      0x90,
      0x04,
      0x00,
      0x09,
      0x00,
      0x80,
    ]);

    const unsubscribe = decodePackets(encodeUnsubscribe(11, ['isotherm/a/+', 'isotherm/b/#']))
      .packets[0];
    expect(unsubscribe.type).toBe(MQTT_PACKET.UNSUBSCRIBE);
    expect(unsubscribe.flags).toBe(0x2);
    expect(Array.from(unsubscribe.body.subarray(0, 2))).toEqual([0x00, 0x0b]);
    expect(readFilters(unsubscribe.body, 0)).toEqual(['isotherm/a/+', 'isotherm/b/#']);
    expect(Array.from(encodeUnsuback(11))).toEqual([0xb0, 0x02, 0x00, 0x0b]);
  });
});

describe('MQTT stream decoding', () => {
  it('returns incomplete packets as rest and completes them once more bytes arrive', () => {
    const frame = encodePublish('t', 'hello');
    for (let cut = 1; cut < frame.length; cut += 1) {
      const first = decodePackets(frame.subarray(0, cut));
      expect(first.packets).toHaveLength(0);
      expect(Array.from(first.rest)).toEqual(Array.from(frame.subarray(0, cut)));

      const second = decodePackets(concat(first.rest, frame.subarray(cut)));
      expect(second.overflow).toBe(false);
      expect(second.rest).toHaveLength(0);
      expect(second.packets).toHaveLength(1);
      const decoded = parsePublish(second.packets[0]);
      expect(decoded?.topic).toBe('t');
      expect(decodeText(decoded!.payload)).toBe('hello');
    }
  });

  it('decodes several packets from a single buffer', () => {
    const stream = concat(
      encodeConnack(0),
      encodeSuback(1, 0),
      encodePublish('a', 'one'),
      encodePingresp(),
    );
    const { packets, rest } = decodePackets(stream);
    expect(packets.map((packet: MqttPacket) => packet.type)).toEqual([
      MQTT_PACKET.CONNACK,
      MQTT_PACKET.SUBACK,
      MQTT_PACKET.PUBLISH,
      MQTT_PACKET.PINGRESP,
    ]);
    expect(rest).toHaveLength(0);
  });

  it('flags oversized packets and corrupt length fields instead of buffering forever', () => {
    const publish = encodePublish('a', 'x'.repeat(200));
    expect(decodePackets(publish, 64).overflow).toBe(true);

    const corrupt = Uint8Array.from([0x30, 0x80, 0x80, 0x80, 0x80, 0x01]);
    expect(decodePackets(corrupt).overflow).toBe(true);
  });

  it('rejects truncated PUBLISH bodies', () => {
    expect(parsePublish({ type: MQTT_PACKET.PUBLISH, flags: 0, body: Uint8Array.from([0]) })).toBeNull();
    expect(
      parsePublish({ type: MQTT_PACKET.PUBLISH, flags: 0, body: Uint8Array.from([0, 5, 0x61]) }),
    ).toBeNull();
    expect(parsePublish({ type: MQTT_PACKET.CONNACK, flags: 0, body: new Uint8Array(0) })).toBeNull();
  });
});
