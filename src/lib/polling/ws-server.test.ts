/**
 * Server-side WebSocket fan-out and heartbeat (#1673). Sockets are in-memory fakes,
 * and the 60s ping / 10s pong timers run on fake time.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { broadcast, closeForId, onConnect, subscribers, type StatusPush } from './ws-server';

const HEARTBEAT_MS = 60_000;
const PONG_MS = 10_000;

type Listener = (event: { data?: string }) => void;

class FakeSocket {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: string[] = [];
  closedWith: { code: number; reason: string } | null = null;
  private listeners = new Map<string, Listener[]>();

  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  send(message: string) {
    this.sent.push(message);
  }

  close(code: number, reason: string) {
    this.readyState = this.CLOSED;
    this.closedWith = { code, reason };
    this.emit('close', {});
  }

  receive(data: unknown) {
    this.emit('message', { data: JSON.stringify(data) });
  }

  receiveRaw(data: string) {
    this.emit('message', { data });
  }

  private emit(type: string, event: { data?: string }) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

function socket(): FakeSocket {
  return new FakeSocket();
}

function push(overrides: Partial<StatusPush> = {}): StatusPush {
  return { id: 'tx-1', status: 'pending', isTerminal: false, timestamp: 1, ...overrides };
}

describe('ws-server fan-out (#1673)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    subscribers.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    subscribers.clear();
  });

  it('delivers a broadcast to every subscriber for the same id', () => {
    const a = socket();
    const b = socket();
    onConnect('tx-1', a as unknown as WebSocket);
    onConnect('tx-1', b as unknown as WebSocket);

    const payload = push({ status: 'processing' });
    broadcast('tx-1', payload);

    expect(a.sent).toEqual([JSON.stringify(payload)]);
    expect(b.sent).toEqual([JSON.stringify(payload)]);
  });

  it('does not deliver a broadcast to subscribers of a different id', () => {
    const other = socket();
    onConnect('tx-2', other as unknown as WebSocket);

    broadcast('tx-1', push());

    expect(other.sent).toEqual([]);
  });

  it('ignores a broadcast for an id with no subscribers', () => {
    expect(() => broadcast('nobody', push({ id: 'nobody' }))).not.toThrow();
  });

  it('skips sockets that are no longer open', () => {
    const open = socket();
    const closing = socket();
    onConnect('tx-1', open as unknown as WebSocket);
    onConnect('tx-1', closing as unknown as WebSocket);
    closing.readyState = closing.CLOSED;

    broadcast('tx-1', push());

    expect(open.sent).toHaveLength(1);
    expect(closing.sent).toEqual([]);
  });

  it('removes a socket from its id once it closes', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    s.close(1000, 'bye');

    expect(subscribers.has('tx-1')).toBe(false);
  });

  it('keeps the id subscribed while other sockets remain', () => {
    const a = socket();
    const b = socket();
    onConnect('tx-1', a as unknown as WebSocket);
    onConnect('tx-1', b as unknown as WebSocket);

    a.close(1000, 'bye');
    broadcast('tx-1', push());

    expect(subscribers.get('tx-1')?.size).toBe(1);
    expect(b.sent).toHaveLength(1);
  });

  it('closeForId sends the final payload, closes every socket and drops the subscription', () => {
    const a = socket();
    const b = socket();
    onConnect('tx-1', a as unknown as WebSocket);
    onConnect('tx-1', b as unknown as WebSocket);

    const final = push({ status: 'completed', isTerminal: true });
    closeForId('tx-1', final);

    for (const s of [a, b]) {
      expect(s.sent).toEqual([JSON.stringify(final)]);
      expect(s.closedWith).toEqual({ code: 1000, reason: 'terminal state reached' });
    }
    expect(subscribers.has('tx-1')).toBe(false);
  });

  it('closeForId is a no-op for an id with no subscribers', () => {
    expect(() => closeForId('nobody', push({ id: 'nobody', isTerminal: true }))).not.toThrow();
  });
});

describe('ws-server heartbeat (#1673)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    subscribers.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    subscribers.clear();
  });

  it('sends a ping after 60 seconds of inactivity', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    vi.advanceTimersByTime(HEARTBEAT_MS - 1);
    expect(s.sent).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(s.sent).toEqual([JSON.stringify({ type: 'ping' })]);
  });

  it('closes the socket when no pong arrives within 10 seconds', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    vi.advanceTimersByTime(HEARTBEAT_MS + PONG_MS);

    expect(s.closedWith).toEqual({ code: 1001, reason: 'pong timeout' });
    expect(subscribers.has('tx-1')).toBe(false);
  });

  it('keeps the connection alive when a pong arrives in time', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    vi.advanceTimersByTime(HEARTBEAT_MS);
    s.receive({ type: 'pong' });
    vi.advanceTimersByTime(PONG_MS);

    expect(s.closedWith).toBeNull();
    expect(subscribers.get('tx-1')?.has(s as unknown as WebSocket)).toBe(true);
  });

  it('restarts the heartbeat after a pong so the next ping comes a full interval later', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    vi.advanceTimersByTime(HEARTBEAT_MS);
    s.receive({ type: 'pong' });
    vi.advanceTimersByTime(HEARTBEAT_MS - 1);
    expect(s.sent).toEqual([JSON.stringify({ type: 'ping' })]);

    vi.advanceTimersByTime(1);
    expect(s.sent).toHaveLength(2);
  });

  it('resets the heartbeat on each broadcast', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    vi.advanceTimersByTime(HEARTBEAT_MS - 1000);
    broadcast('tx-1', push());
    vi.advanceTimersByTime(HEARTBEAT_MS - 1000);

    // Only the broadcast payload has been sent so far; no ping yet.
    expect(s.sent).toEqual([JSON.stringify(push())]);
  });

  it('cancels all heartbeat timers when the socket closes', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);
    expect(vi.getTimerCount()).toBe(1);

    s.close(1000, 'bye');

    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not send a ping to a socket that is no longer open', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);
    s.readyState = s.CLOSED;

    vi.advanceTimersByTime(HEARTBEAT_MS);

    expect(s.sent).toEqual([]);
  });

  it('ignores non-JSON messages from the client', () => {
    const s = socket();
    onConnect('tx-1', s as unknown as WebSocket);

    expect(() => s.receiveRaw('not json')).not.toThrow();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(s.sent).toEqual([JSON.stringify({ type: 'ping' })]);
  });
});
