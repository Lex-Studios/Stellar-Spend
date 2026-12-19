/**
 * Browser WebSocket client: URL, message routing, heartbeat replies and cleanup (#1673).
 * A stub replaces the global WebSocket so no network connection is opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectWebSocket } from './websocket-client';

type Listener = (event: { data?: string }) => void;

class StubWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: StubWebSocket[] = [];

  readyState = StubWebSocket.CONNECTING;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  private listeners = new Map<string, Listener[]>();

  constructor(public readonly url: string) {
    StubWebSocket.instances.push(this);
  }

  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  send(message: string) {
    this.sent.push(message);
  }

  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = StubWebSocket.CLOSED;
  }

  receive(data: string) {
    for (const fn of this.listeners.get('message') ?? []) fn({ data });
  }

  fireClose() {
    for (const fn of this.listeners.get('close') ?? []) fn({});
  }
}

describe('connectWebSocket (#1673)', () => {
  beforeEach(() => {
    StubWebSocket.instances = [];
    vi.stubGlobal('WebSocket', StubWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function open(): StubWebSocket {
    const socket = StubWebSocket.instances.at(-1)!;
    socket.readyState = StubWebSocket.OPEN;
    return socket;
  }

  it('connects to the status socket for the transaction id on the current host', () => {
    connectWebSocket('tx-9', vi.fn(), vi.fn());

    const expectedProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    expect(StubWebSocket.instances[0].url).toBe(
      `${expectedProtocol}//${window.location.host}/api/offramp/ws/tx-9`,
    );
  });

  it('forwards well-formed status pushes to onMessage', () => {
    const onMessage = vi.fn();
    connectWebSocket('tx-9', onMessage, vi.fn());
    const socket = open();

    const push = { id: 'tx-9', status: 'completed', isTerminal: true, timestamp: 5 };
    socket.receive(JSON.stringify(push));

    expect(onMessage).toHaveBeenCalledWith(push);
  });

  it('ignores messages that are not JSON or are missing id and status', () => {
    const onMessage = vi.fn();
    connectWebSocket('tx-9', onMessage, vi.fn());
    const socket = open();

    socket.receive('not json');
    socket.receive(JSON.stringify({ hello: 'world' }));
    socket.receive(JSON.stringify({ id: 42, status: 'pending' }));
    socket.receive('null');

    expect(onMessage).not.toHaveBeenCalled();
  });

  it('answers a server ping with a pong while the socket is open', () => {
    connectWebSocket('tx-9', vi.fn(), vi.fn());
    const socket = open();

    socket.receive(JSON.stringify({ type: 'ping' }));

    expect(socket.sent).toEqual([JSON.stringify({ type: 'pong' })]);
  });

  it('does not answer a ping while the socket is still connecting', () => {
    const onMessage = vi.fn();
    connectWebSocket('tx-9', onMessage, vi.fn());
    const socket = StubWebSocket.instances.at(-1)!;

    socket.receive(JSON.stringify({ type: 'ping' }));

    expect(socket.sent).toEqual([]);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('calls onClose when the connection closes', () => {
    const onClose = vi.fn();
    connectWebSocket('tx-9', vi.fn(), onClose);
    const socket = open();

    socket.fireClose();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes an open socket with a normal close code when cleaned up', () => {
    const cleanup = connectWebSocket('tx-9', vi.fn(), vi.fn());
    const socket = open();

    cleanup();

    expect(socket.closedWith).toEqual({ code: 1000, reason: 'client cleanup' });
  });

  it('closes a socket that is still connecting when cleaned up', () => {
    const cleanup = connectWebSocket('tx-9', vi.fn(), vi.fn());
    const socket = StubWebSocket.instances.at(-1)!;

    cleanup();

    expect(socket.closedWith).toEqual({ code: 1000, reason: 'client cleanup' });
  });

  it('does not close a socket that is already closed when cleaned up', () => {
    const cleanup = connectWebSocket('tx-9', vi.fn(), vi.fn());
    const socket = open();
    socket.readyState = StubWebSocket.CLOSED;

    cleanup();

    expect(socket.closedWith).toBeNull();
  });
});
