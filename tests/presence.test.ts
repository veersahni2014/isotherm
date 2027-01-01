import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRESENCE_PEER_TTL_MS,
  PRESENCE_TOPIC,
  PRESENCE_URL,
  PresenceClient,
  type PresenceState,
} from '../src/net/presence';
import {
  MQTT_PACKET,
  decodePackets,
  decodeText,
  encodeConnack,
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

  publishes(): Array<{ topic: string; payload: Record<string, unknown> }> {
    return this.packets()
      .filter((packet) => packet.type === MQTT_PACKET.PUBLISH)
      .map((packet) => {
        const decoded = parsePublish(packet)!;
        return { topic: decoded.topic, payload: JSON.parse(decodeText(decoded.payload)) };
      });
  }

  clearSent(): void {
    this.sent = [];
  }
}

const FakeWebSocket = FakeSocket as unknown as typeof WebSocket;

function heartbeat(id: string, extra: Record<string, unknown> = {}): Uint8Array {
  return encodePublish(PRESENCE_TOPIC, JSON.stringify({ i: id, ...extra }));
}

interface Harness {
  client: PresenceClient;
  states: PresenceState[];
  socket: () => FakeSocket;
}

function createClient(overrides: ConstructorParameters<typeof PresenceClient>[0] = {}): Harness {
  const states: PresenceState[] = [];
  const client = new PresenceClient({
    WebSocketImpl: FakeWebSocket,
    selfId: 'self',
    random: () => 0.5,
    onUpdate: (state) => states.push(state),
    ...overrides,
  });
  return {
    client,
    states,
    socket: () => FakeSocket.instances[FakeSocket.instances.length - 1],
  };
}

/** Run CONNECT → CONNACK → SUBSCRIBE → SUBACK on the newest socket. */
function handshake(socket: FakeSocket): void {
  socket.open();
  socket.receive(encodeConnack(0));
  socket.receive(encodeSuback(1, 0));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  FakeSocket.instances = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PresenceClient', () => {
  it('connects over WebSocket with the mqtt subprotocol and subscribes to the presence topic', () => {
    const { client, states, socket } = createClient();
    client.start();

    const ws = socket();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(ws.url).toBe(PRESENCE_URL);
    expect(ws.protocols).toBe('mqtt');
    expect(ws.binaryType).toBe('arraybuffer');
    expect(states).toEqual([]);

    ws.open();
    expect(ws.packets().map((packet) => packet.type)).toEqual([MQTT_PACKET.CONNECT]);

    ws.receive(encodeConnack(0));
    const subscribe = ws.packets().find((packet) => packet.type === MQTT_PACKET.SUBSCRIBE)!;
    const topicLength = (subscribe.body[2] << 8) | subscribe.body[3];
    expect(decodeText(subscribe.body.subarray(4, 4 + topicLength))).toBe(PRESENCE_TOPIC);
    // Not counted until the broker confirms the subscription.
    expect(states).toEqual([]);

    ws.receive(encodeSuback(1, 0));
    expect(states).toEqual([{ connected: true, count: 1 }]);
    expect(ws.publishes()).toEqual([{ topic: PRESENCE_TOPIC, payload: { i: 'self', h: 1 } }]);
    client.stop();
  });

  it('counts distinct peers, ignores its own id and malformed or foreign messages', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    states.length = 0;

    ws.receive(heartbeat('peer-a'));
    ws.receive(heartbeat('peer-a')); // duplicate heartbeat, same count
    expect(states).toEqual([{ connected: true, count: 2 }]);

    ws.receive(heartbeat('self')); // our own echo from the broker
    ws.receive(heartbeat(''));
    ws.receive(heartbeat('x'.repeat(40)));
    ws.receive(encodePublish(PRESENCE_TOPIC, 'not json'));
    ws.receive(encodePublish(PRESENCE_TOPIC, 'null'));
    ws.receive(encodePublish(PRESENCE_TOPIC, JSON.stringify({ i: 42 })));
    ws.receive(encodePublish('some/other/topic', JSON.stringify({ i: 'peer-z' })));
    expect(states).toHaveLength(1);

    ws.receive(heartbeat('peer-b'));
    expect(states.at(-1)).toEqual({ connected: true, count: 3 });

    ws.receive(heartbeat('peer-a', { b: 1 }));
    expect(states.at(-1)).toEqual({ connected: true, count: 2 });

    ws.receive(heartbeat('peer-b', { b: 1 }));
    expect(states.at(-1)).toEqual({ connected: true, count: 1 });
    expect(states).toEqual([
      { connected: true, count: 2 },
      { connected: true, count: 3 },
      { connected: true, count: 2 },
      { connected: true, count: 1 },
    ]);
    client.stop();
  });

  it('drops peers that stop sending heartbeats after the TTL', () => {
    const { client, states, socket } = createClient({
      heartbeatMs: 1_000,
      peerTtlMs: 3_000,
      pingMs: 10_000_000,
    });
    client.start();
    const ws = socket();
    handshake(ws);
    ws.receive(heartbeat('peer-a'));
    ws.receive(heartbeat('peer-b'));
    expect(states.at(-1)?.count).toBe(3);

    // peer-b keeps checking in; peer-a goes silent.
    for (let i = 0; i < 4; i += 1) {
      vi.advanceTimersByTime(1_000);
      ws.receive(heartbeat('peer-b'));
    }
    expect(states.at(-1)).toEqual({ connected: true, count: 2 });
    client.stop();
  });

  it('answers a hello with a heartbeat, rate-limited, and ignores ordinary heartbeats', () => {
    const { client, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    ws.clearSent();

    ws.receive(heartbeat('peer-a')); // ordinary heartbeat: no reply needed
    expect(ws.publishes()).toEqual([]);

    ws.receive(heartbeat('peer-a', { h: 1 }));
    expect(ws.publishes()).toEqual([{ topic: PRESENCE_TOPIC, payload: { i: 'self' } }]);

    vi.advanceTimersByTime(100);
    ws.receive(heartbeat('peer-b', { h: 1 }));
    ws.clearSent();
    expect(ws.publishes()).toEqual([]); // still inside the rate-limit window

    vi.advanceTimersByTime(900);
    ws.receive(heartbeat('peer-b', { h: 1 }));
    expect(ws.publishes()).toEqual([{ topic: PRESENCE_TOPIC, payload: { i: 'self' } }]);
    client.stop();
  });

  it('reassembles packets split across frames and handles coalesced frames', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    states.length = 0;

    const frame = heartbeat('peer-a');
    ws.receive(frame.subarray(0, 3));
    ws.receive(frame.subarray(3, 8));
    expect(states).toEqual([]);
    ws.receive(frame.subarray(8));
    expect(states).toEqual([{ connected: true, count: 2 }]);

    const twoFrames = new Uint8Array(heartbeat('peer-b').length + heartbeat('peer-c').length);
    twoFrames.set(heartbeat('peer-b'));
    twoFrames.set(heartbeat('peer-c'), heartbeat('peer-b').length);
    ws.receive(twoFrames);
    expect(states.at(-1)).toEqual({ connected: true, count: 4 });
    client.stop();
  });

  it('reports offline on disconnect and reconnects with backoff', () => {
    const { client, states, socket } = createClient({ reconnectMinMs: 1_000 });
    client.start();
    const first = socket();
    handshake(first);
    first.receive(heartbeat('peer-a'));
    expect(states.at(-1)).toEqual({ connected: true, count: 2 });

    first.serverClose();
    expect(states.at(-1)).toEqual({ connected: false, count: 0 });
    expect(FakeSocket.instances).toHaveLength(1);

    vi.advanceTimersByTime(999);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    const second = socket();

    // First reconnect attempt fails: the next delay doubles to 2 seconds.
    second.serverClose();
    vi.advanceTimersByTime(1_999);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(3);
    const third = socket();

    handshake(third);
    expect(states.at(-1)).toEqual({ connected: true, count: 1 });
    // A successful resubscribe resets the delay back to the minimum.
    third.serverClose();
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(4);
    client.stop();
  });

  it('closes a connection the broker rejects and retries later', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    ws.open();
    ws.receive(encodeConnack(5));
    expect(ws.closedByClient).toBe(true);
    expect(states).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    client.stop();
  });

  it('says goodbye and cancels timers on stop', () => {
    const { client, states, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    ws.receive(heartbeat('peer-a'));
    ws.clearSent();
    const stateCount = states.length;

    client.stop();
    expect(ws.publishes()).toEqual([{ topic: PRESENCE_TOPIC, payload: { i: 'self', b: 1 } }]);
    expect(ws.packets().map((packet) => packet.type)).toEqual([
      MQTT_PACKET.PUBLISH,
      MQTT_PACKET.DISCONNECT,
    ]);
    expect(ws.closedByClient).toBe(true);

    ws.receive(heartbeat('peer-b'));
    vi.advanceTimersByTime(60_000);
    expect(states).toHaveLength(stateCount);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('wake() re-announces while connected and reconnects immediately while offline', () => {
    const { client, socket } = createClient();
    client.start();
    const ws = socket();
    handshake(ws);
    ws.clearSent();

    client.wake();
    expect(ws.publishes()).toEqual([{ topic: PRESENCE_TOPIC, payload: { i: 'self', h: 1 } }]);

    ws.serverClose();
    // Backoff timer is pending, but waking up reconnects straight away.
    client.wake();
    expect(FakeSocket.instances).toHaveLength(2);
    handshake(socket());
    client.wake();
    vi.advanceTimersByTime(40_000);
    expect(FakeSocket.instances).toHaveLength(2);
    client.stop();
  });

  it('sends heartbeat and ping packets on their intervals', () => {
    const { client, socket } = createClient({ heartbeatMs: 5_000, pingMs: 12_000 });
    client.start();
    const ws = socket();
    handshake(ws);
    ws.clearSent();

    vi.advanceTimersByTime(4_999);
    expect(ws.sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(ws.publishes()).toEqual([{ topic: PRESENCE_TOPIC, payload: { i: 'self' } }]);

    vi.advanceTimersByTime(7_000); // total 12s
    expect(ws.packets().some((packet) => packet.type === MQTT_PACKET.PINGREQ)).toBe(true);

    vi.advanceTimersByTime(PRESENCE_PEER_TTL_MS);
    expect(ws.publishes().length).toBeGreaterThan(1);
    client.stop();
  });
});
