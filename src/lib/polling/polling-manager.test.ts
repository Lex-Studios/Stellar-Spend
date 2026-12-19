/**
 * usePollingManager: HTTP backoff, limits, cancellation, visibility and WebSocket hand-off (#1673).
 * The WebSocket module is mocked so no socket is opened; all timers are fake.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('./websocket-client', () => ({
  connectWebSocket: vi.fn(),
}));

import { connectWebSocket } from './websocket-client';
import {
  AbortError,
  ConsecutiveErrorsExceededError,
  DurationExceededError,
  usePollingManager,
  type PollingState,
  type StatusResponse,
} from './polling-manager';
import type { PollingConfig } from './backoff';

const config: PollingConfig = {
  baseDelay: 1000,
  maxDelay: 4000,
  jitterFactor: 0,
  requestTimeoutMs: 500,
  maxTotalDurationMs: 60_000,
  maxConsecutiveErrors: 2,
};

const pending = (id = 'tx-1'): StatusResponse => ({ id, status: 'pending', isTerminal: false });
const completed = (id = 'tx-1'): StatusResponse => ({ id, status: 'completed', isTerminal: true });

let visibility: 'visible' | 'hidden' = 'visible';

function setVisibility(next: 'visible' | 'hidden') {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('usePollingManager (#1673)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0); // no jitter: delays are exact
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    // Default: WebSocket unavailable, so the hook uses HTTP polling.
    vi.mocked(connectWebSocket).mockImplementation(() => {
      throw new Error('WebSocket unavailable');
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.mocked(connectWebSocket).mockReset();
    delete (document as unknown as { visibilityState?: string }).visibilityState;
  });

  describe('HTTP polling', () => {
    it('resolves with the first terminal status without waiting', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockResolvedValue(completed());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());

      await expect(outcome).resolves.toEqual(completed());
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits the backoff delay between non-terminal polls', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockResolvedValueOnce(pending()).mockResolvedValueOnce(completed());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());

      await vi.advanceTimersByTimeAsync(0);
      expect(fetchFn).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(999);
      expect(fetchFn).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(outcome).resolves.toEqual(completed());
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it('reports elapsed time and attempt numbers to onUpdate', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const updates: PollingState[] = [];
      const fetchFn = vi.fn().mockResolvedValueOnce(pending()).mockResolvedValueOnce(completed());

      const outcome = result.current.start('tx-1', fetchFn, (state) => updates.push(state));
      await vi.advanceTimersByTimeAsync(1000);
      await outcome;

      expect(updates.map((u) => u.attemptNumber)).toEqual([1, 2]);
      expect(updates[0].remainingMs).toBe(config.maxTotalDurationMs);
    });

    it('fails with ConsecutiveErrorsExceededError after the configured number of failed polls', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockRejectedValue(new Error('503'));

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      const expectation = expect(outcome).rejects.toBeInstanceOf(ConsecutiveErrorsExceededError);
      await vi.runAllTimersAsync();

      await expectation;
      expect(fetchFn).toHaveBeenCalledTimes(config.maxConsecutiveErrors);
    });

    it('resets the error count after a successful poll', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi
        .fn()
        .mockRejectedValueOnce(new Error('503'))
        .mockResolvedValueOnce(pending())
        .mockRejectedValueOnce(new Error('503'))
        .mockResolvedValueOnce(completed());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      await vi.runAllTimersAsync();

      await expect(outcome).resolves.toEqual(completed());
      expect(fetchFn).toHaveBeenCalledTimes(4);
    });

    it('fails with DurationExceededError once the total time budget is spent', async () => {
      const { result } = renderHook(() =>
        usePollingManager({ ...config, maxTotalDurationMs: 1500 }),
      );
      const fetchFn = vi.fn().mockResolvedValue(pending());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      const expectation = expect(outcome).rejects.toBeInstanceOf(DurationExceededError);
      await vi.runAllTimersAsync();

      await expectation;
    });

    it('gives up a request that exceeds the per-request timeout and counts it as a failure', async () => {
      const { result } = renderHook(() =>
        usePollingManager({ ...config, maxConsecutiveErrors: 1 }),
      );
      const fetchFn = vi.fn(
        (_id: string, signal: AbortSignal) =>
          new Promise<StatusResponse>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      const expectation = expect(outcome).rejects.toBeInstanceOf(ConsecutiveErrorsExceededError);
      await vi.runAllTimersAsync();

      await expectation;
      expect(fetchFn.mock.calls[0][1].aborted).toBe(true);
    });
  });

  describe('cancellation', () => {
    it('stop() rejects with AbortError and leaves no pending timer behind', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockResolvedValue(pending());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1); // the backoff sleep

      result.current.stop();

      await expect(outcome).rejects.toBeInstanceOf(AbortError);
      expect(vi.getTimerCount()).toBe(0);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    it('stop() aborts the in-flight request signal', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      let capturedSignal: AbortSignal | undefined;
      const fetchFn = vi.fn(
        (_id: string, signal: AbortSignal) =>
          new Promise<StatusResponse>((_resolve, reject) => {
            capturedSignal = signal;
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      result.current.stop();

      await expect(outcome).rejects.toBeInstanceOf(AbortError);
      expect(capturedSignal?.aborted).toBe(true);
    });

    it('removes the visibility listener once polling has stopped', async () => {
      const addSpy = vi.spyOn(document, 'addEventListener');
      const removeSpy = vi.spyOn(document, 'removeEventListener');
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockResolvedValue(completed());

      await result.current.start('tx-1', fetchFn, vi.fn());

      const handler = addSpy.mock.calls.find(([type]) => type === 'visibilitychange')?.[1];
      expect(removeSpy).toHaveBeenCalledWith('visibilitychange', handler);
    });
  });

  describe('tab visibility', () => {
    it('pauses polling while the tab is hidden and resumes immediately when it is visible again', async () => {
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockResolvedValueOnce(pending()).mockResolvedValueOnce(completed());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchFn).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchFn).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(0);
      await expect(outcome).resolves.toEqual(completed());
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });
  });

  describe('WebSocket hand-off', () => {
    it('resolves from a terminal WebSocket push without calling HTTP', async () => {
      const cleanup = vi.fn();
      let pushHandler: ((push: unknown) => void) | undefined;
      vi.mocked(connectWebSocket).mockImplementation((_id, onMessage) => {
        pushHandler = onMessage as (push: unknown) => void;
        return cleanup;
      });
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn();
      const updates: PollingState[] = [];

      const outcome = result.current.start('tx-1', fetchFn, (s) => updates.push(s));
      await vi.advanceTimersByTimeAsync(0);
      pushHandler?.({ id: 'tx-1', status: 'completed', isTerminal: true, timestamp: 1 });

      await expect(outcome).resolves.toEqual({
        id: 'tx-1',
        status: 'completed',
        isTerminal: true,
      });
      expect(fetchFn).not.toHaveBeenCalled();
      expect(updates).toHaveLength(1);
      expect(cleanup).toHaveBeenCalled();
    });

    it('falls back to HTTP polling when the WebSocket closes without a terminal status', async () => {
      let closeHandler: (() => void) | undefined;
      vi.mocked(connectWebSocket).mockImplementation((_id, _onMessage, onClose) => {
        closeHandler = onClose;
        return vi.fn();
      });
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn().mockResolvedValue(completed());

      const outcome = result.current.start('tx-1', fetchFn, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      closeHandler?.();

      await expect(outcome).resolves.toEqual(completed());
      expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    it('ignores non-terminal WebSocket pushes and keeps waiting for a terminal status', async () => {
      let pushHandler: ((push: unknown) => void) | undefined;
      vi.mocked(connectWebSocket).mockImplementation((_id, onMessage, onClose) => {
        pushHandler = onMessage as (push: unknown) => void;
        // Closing a real socket fires its close event, which is what releases start().
        return () => onClose();
      });
      const { result } = renderHook(() => usePollingManager(config));
      const fetchFn = vi.fn();
      const updates: PollingState[] = [];

      let settled = false;
      const outcome = result.current
        .start('tx-1', fetchFn, (s) => updates.push(s))
        .finally(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      pushHandler?.({ id: 'tx-1', status: 'pending', isTerminal: false, timestamp: 1 });
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toBe(false);
      expect(updates).toHaveLength(1);
      result.current.stop();
      await expect(outcome).rejects.toBeInstanceOf(AbortError);
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });
});
