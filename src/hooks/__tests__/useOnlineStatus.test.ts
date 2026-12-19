import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { useOnlineStatus } from '../useOnlineStatus';

const setNavigatorOnline = (value: boolean) => {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => value,
  });
};

describe('useOnlineStatus', () => {
  afterEach(() => {
    setNavigatorOnline(true);
    vi.restoreAllMocks();
  });

  it('starts from navigator.onLine when online', () => {
    setNavigatorOnline(true);
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(true);
  });

  it('starts offline when navigator.onLine is false', () => {
    setNavigatorOnline(false);
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(false);
  });

  it('switches to offline and back on window events', () => {
    setNavigatorOnline(true);
    const { result } = renderHook(() => useOnlineStatus());

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current).toBe(true);
  });

  it('removes its window listeners on unmount', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const { unmount } = renderHook(() => useOnlineStatus());
    const added = addSpy.mock.calls.filter(([type]) => type === 'online' || type === 'offline');
    expect(added).toHaveLength(2);

    unmount();

    const removed = removeSpy.mock.calls.filter(
      ([type]) => type === 'online' || type === 'offline',
    );
    expect(removed.map(([type]) => type).sort()).toEqual(['offline', 'online']);

    // Events after unmount must not touch state (no act warnings, no throw).
    expect(() => window.dispatchEvent(new Event('offline'))).not.toThrow();
  });

  it('falls back to online when navigator.onLine is not a boolean', () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => undefined,
    });
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(true);
  });
});
