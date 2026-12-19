/**
 * Fixed-interval polling helper (#1673).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPolling } from './interval';

describe('startPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the task once per interval', () => {
    const task = vi.fn();
    const stop = startPolling(task, 1000);

    expect(task).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(task).toHaveBeenCalledTimes(3);

    stop();
  });

  it('stops running the task and leaves no timer behind once stopped', () => {
    const task = vi.fn();
    const stop = startPolling(task, 1000);

    vi.advanceTimersByTime(1000);
    stop();
    vi.advanceTimersByTime(5000);

    expect(task).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('invokes an async task on each tick without awaiting it', async () => {
    let resolveFirst!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => (resolveFirst = resolve)));
    const stop = startPolling(task, 100);

    vi.advanceTimersByTime(300);

    // A slow task does not hold back the schedule: all three ticks have fired.
    expect(task).toHaveBeenCalledTimes(3);
    resolveFirst();
    stop();
  });
});
