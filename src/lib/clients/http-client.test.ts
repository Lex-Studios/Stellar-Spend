import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mirrors the shape `apiRequest` rejects with: `status` plus `details`, where `details` is the
// parsed response body for HTTP failures and the original `Error` for transport failures.
const { apiRequest, MockApiError } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  MockApiError: class extends Error {
    constructor(
      message: string,
      public status: number,
      public details?: unknown,
    ) {
      super(message);
    }
  },
}));
vi.mock('../api/client', () => ({
  apiRequest,
  ApiError: MockApiError,
}));

import { CircuitOpenError, HttpClient, HttpClientError } from './http-client';

/** An abort as surfaced by `apiRequest` after its internal timeout fires. */
function abortError(): InstanceType<typeof MockApiError> {
  const cause = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  return new MockApiError(cause.message, 500, cause);
}

/** A transport failure (no HTTP response), normalised the same way `apiRequest` does. */
function networkError(message = 'connection lost'): InstanceType<typeof MockApiError> {
  return new MockApiError(message, 500, new TypeError(message));
}

describe('HTTP client resilience (#1672)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiRequest.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('timeouts and configuration', () => {
    it('forwards the configured timeout on every request', async () => {
      apiRequest.mockResolvedValue({ ok: true });
      const client = new HttpClient({
        baseUrl: 'https://provider.example',
        timeout: 250,
        retries: 0,
      });

      await client.get('/rates');

      expect(apiRequest).toHaveBeenCalledWith(
        'https://provider.example/rates',
        expect.objectContaining({ method: 'GET', timeout: 250 }),
      );
    });

    it('merges configured headers with per-request headers', async () => {
      apiRequest.mockResolvedValue({});
      const client = new HttpClient({ headers: { 'API-Key': 'k' }, retries: 0 });

      await client.request('/rates', { headers: { 'X-Trace': 't' } });

      expect(apiRequest).toHaveBeenCalledWith(
        '/rates',
        expect.objectContaining({ headers: { 'API-Key': 'k', 'X-Trace': 't' } }),
      );
    });

    it('invokes the onRequest and onResponse hooks', async () => {
      apiRequest.mockImplementation(async (_url, config) => {
        config.onResponse?.(200, 12);
        return { ok: true };
      });
      const onRequest = vi.fn();
      const onResponse = vi.fn();
      const client = new HttpClient({
        baseUrl: 'https://x.example',
        retries: 0,
        onRequest,
        onResponse,
      });

      await client.get('/rates');

      expect(onRequest).toHaveBeenCalledWith('https://x.example/rates', expect.any(Object));
      expect(onResponse).toHaveBeenCalledWith('https://x.example/rates', 200, 12);
    });
  });

  describe('retry behaviour', () => {
    it('retries an idempotent GET after a 503 and returns the recovered value', async () => {
      apiRequest
        .mockRejectedValueOnce(new MockApiError('Unavailable', 503))
        .mockResolvedValue({ rate: 1 });
      const client = new HttpClient({ retries: 1, retryDelay: 100 });

      const result = client.get('/rates');
      await vi.runAllTimersAsync();

      await expect(result).resolves.toEqual({ rate: 1 });
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });

    it('retries 429 responses up to the configured retry count, then surfaces the 429', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Too many requests', 429));
      const client = new HttpClient({ retries: 3, retryDelay: 10, backoffMultiplier: 1 });

      const result = expect(client.get('/rates')).rejects.toMatchObject({
        name: 'HttpClientError',
        status: 429,
      });
      await vi.runAllTimersAsync();

      await result;
      expect(apiRequest).toHaveBeenCalledTimes(4); // 1 attempt + 3 retries
    });

    it('retries 5xx responses on every attempt and reports the final status', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Bad gateway', 502));
      const client = new HttpClient({ retries: 2, retryDelay: 10, backoffMultiplier: 1 });

      const result = expect(client.get('/rates')).rejects.toMatchObject({ status: 502 });
      await vi.runAllTimersAsync();

      await result;
      expect(apiRequest).toHaveBeenCalledTimes(3);
    });

    it('retries a 408 request timeout response', async () => {
      apiRequest
        .mockRejectedValueOnce(new MockApiError('Request timeout', 408))
        .mockResolvedValue({ ok: true });
      const client = new HttpClient({ retries: 1, retryDelay: 10 });

      const result = client.get('/rates');
      await vi.runAllTimersAsync();

      await expect(result).resolves.toEqual({ ok: true });
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });

    it('retries an aborted GET (timeout) and maps the final failure to 504', async () => {
      apiRequest.mockRejectedValue(abortError());
      const client = new HttpClient({ retries: 2, retryDelay: 10, backoffMultiplier: 1 });

      const result = expect(client.get('/rates')).rejects.toMatchObject({
        name: 'HttpClientError',
        status: 504,
        message: 'Request timeout',
      });
      await vi.runAllTimersAsync();

      await result;
      expect(apiRequest).toHaveBeenCalledTimes(3);
    });

    it('retries a GET after a transport failure and maps the final failure to 502', async () => {
      apiRequest.mockRejectedValue(networkError('socket hang up'));
      const client = new HttpClient({ retries: 1, retryDelay: 10 });

      const result = expect(client.get('/rates')).rejects.toMatchObject({
        status: 502,
        message: 'socket hang up',
      });
      await vi.runAllTimersAsync();

      await result;
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });

    it('does not retry a plain Error without a status from the transport layer', async () => {
      apiRequest.mockRejectedValue(new Error('boom'));
      const client = new HttpClient({ retries: 0 });

      await expect(client.get('/rates')).rejects.toMatchObject({ status: 502, message: 'boom' });
      expect(apiRequest).toHaveBeenCalledTimes(1);
    });

    it.each(['POST', 'PATCH', 'DELETE'])(
      'does not retry a %s after a network failure',
      async (method) => {
        apiRequest.mockRejectedValue(networkError());
        const client = new HttpClient({ retries: 2, retryDelay: 0 });

        await expect(client.request('/orders', { method })).rejects.toBeInstanceOf(HttpClientError);
        expect(apiRequest).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['POST', 'PATCH', 'DELETE'])('does not retry a %s after a timeout', async (method) => {
      apiRequest.mockRejectedValue(abortError());
      const client = new HttpClient({ retries: 2, retryDelay: 0 });

      await expect(client.request('/orders', { method })).rejects.toMatchObject({ status: 504 });
      expect(apiRequest).toHaveBeenCalledTimes(1);
    });

    it('retries a POST that receives a 503 response', async () => {
      apiRequest
        .mockRejectedValueOnce(new MockApiError('Unavailable', 503))
        .mockResolvedValue({ id: 'order-1' });
      const client = new HttpClient({ retries: 1, retryDelay: 10 });

      const result = client.post('/orders', { amount: 1 });
      await vi.runAllTimersAsync();

      await expect(result).resolves.toEqual({ id: 'order-1' });
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });

    it('does not retry a permanent client error', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Bad request', 400));
      const client = new HttpClient({ retries: 3, retryDelay: 0 });

      await expect(client.get('/rates')).rejects.toMatchObject({ status: 400 });
      expect(apiRequest).toHaveBeenCalledTimes(1);
    });

    it('does not retry a 404 response', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Not found', 404, { error: 'missing' }));
      const client = new HttpClient({ retries: 3, retryDelay: 0 });

      await expect(client.get('/rates/xyz')).rejects.toMatchObject({
        status: 404,
        details: { error: 'missing' },
      });
      expect(apiRequest).toHaveBeenCalledTimes(1);
    });

    it('returns the first successful value without retrying', async () => {
      apiRequest.mockResolvedValue({ rate: 2 });
      const client = new HttpClient({ retries: 3, retryDelay: 1000 });

      await expect(client.get('/rates')).resolves.toEqual({ rate: 2 });
      expect(apiRequest).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits the exponentially growing delay between attempts', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Unavailable', 503));
      const client = new HttpClient({ retries: 2, retryDelay: 100, backoffMultiplier: 2 });
      vi.spyOn(Math, 'random').mockReturnValue(0);

      const result = expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);

      await vi.advanceTimersByTimeAsync(0);
      expect(apiRequest).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(99);
      expect(apiRequest).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(apiRequest).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(199);
      expect(apiRequest).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(apiRequest).toHaveBeenCalledTimes(3);

      await result;
    });
  });

  describe('jitter', () => {
    it('adds jitter to retry delays so concurrent failures do not retry together', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Unavailable', 503));
      const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(1);

      const client = new HttpClient({ retries: 2, retryDelay: 1, backoffMultiplier: 1 });
      const result = expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await vi.runAllTimersAsync();
      await result;

      const delays = timeoutSpy.mock.calls
        .map((call) => call[1])
        .filter((delay): delay is number => typeof delay === 'number');
      expect(delays).toHaveLength(2);
      expect(delays[0]).toBe(1); // random 0 → no jitter
      expect(delays[1]).toBeCloseTo(1.2); // random 1 → +20%
    });

    it('keeps jittered delays within [delay, delay * 1.2)', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Unavailable', 503));
      const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      const client = new HttpClient({ retries: 5, retryDelay: 100, backoffMultiplier: 1 });

      const result = expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await vi.runAllTimersAsync();
      await result;

      const delays = timeoutSpy.mock.calls
        .map((call) => call[1])
        .filter((delay): delay is number => typeof delay === 'number');
      expect(delays).toHaveLength(5);
      for (const delay of delays) {
        expect(delay).toBeGreaterThanOrEqual(100);
        expect(delay).toBeLessThan(120);
      }
    });
  });

  describe('circuit breaker', () => {
    it('opens the circuit after repeated failures and avoids another external call', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Unavailable', 503));
      const client = new HttpClient({ retries: 0, circuitBreakerThreshold: 2 });

      await expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await expect(client.get('/rates')).rejects.toBeInstanceOf(CircuitOpenError);
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });

    it('counts a retry-exhausted request as a single failure', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Unavailable', 503));
      const client = new HttpClient({ retries: 3, retryDelay: 0, circuitBreakerThreshold: 2 });

      const first = expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await vi.runAllTimersAsync();
      await first;

      // One failure is below the threshold of 2, so the circuit stays closed.
      apiRequest.mockResolvedValue({ rate: 3 });
      await expect(client.get('/rates')).resolves.toEqual({ rate: 3 });
    });

    it('half-opens after the reset window and closes again on success', async () => {
      apiRequest.mockRejectedValueOnce(new MockApiError('Unavailable', 503));
      const client = new HttpClient({
        retries: 0,
        circuitBreakerThreshold: 1,
        circuitBreakerResetMs: 1000,
      });

      await expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await expect(client.get('/rates')).rejects.toBeInstanceOf(CircuitOpenError);

      await vi.advanceTimersByTimeAsync(1000);
      apiRequest.mockResolvedValue({ rate: 4 });
      await expect(client.get('/rates')).resolves.toEqual({ rate: 4 });
      await expect(client.get('/rates')).resolves.toEqual({ rate: 4 });
      expect(apiRequest).toHaveBeenCalledTimes(3);
    });

    it('re-opens the circuit if the half-open probe fails', async () => {
      apiRequest.mockRejectedValue(new MockApiError('Unavailable', 503));
      const client = new HttpClient({
        retries: 0,
        circuitBreakerThreshold: 1,
        circuitBreakerResetMs: 1000,
      });

      await expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(client.get('/rates')).rejects.toBeInstanceOf(HttpClientError);
      await expect(client.get('/rates')).rejects.toBeInstanceOf(CircuitOpenError);
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });
  });
});
