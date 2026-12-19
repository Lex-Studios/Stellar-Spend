import { apiRequest } from '../api/client';
import { DEFAULT_TIMEOUT_MS } from './base';

export interface HttpClientConfig {
  baseUrl?: string;
  timeout?: number;
  retries?: number;
  retryDelay?: number;
  backoffMultiplier?: number;
  circuitBreakerThreshold?: number;
  circuitBreakerResetMs?: number;
  headers?: Record<string, string>;
  onRequest?: (url: string, init: RequestInit) => void;
  onResponse?: (url: string, status: number, durationMs: number) => void;
}

type CircuitState = 'closed' | 'open' | 'half-open';

/** Fraction of the computed delay added as random jitter (0–20%). */
const JITTER_FACTOR = 0.2;

/**
 * Methods that are safe to retry after a failure where the request may already have
 * reached the server (network error or timeout). Retrying anything else could repeat
 * a side effect such as a payout order.
 */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export class CircuitOpenError extends Error {
  constructor(public readonly url: string) {
    super(`Circuit breaker open for: ${url}`);
    this.name = 'CircuitOpenError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class HttpClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpClientError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

interface ClassifiedFailure {
  error: HttpClientError;
  retryable: boolean;
}

/**
 * Reads the status and details of an error thrown by `apiRequest`.
 * `apiRequest` normalises transport failures (aborts, fetch errors) into an error with
 * status 500 whose `details` is the original `Error`; real HTTP responses carry the
 * parsed response body as `details` instead.
 */
function readApiError(error: unknown): { status?: number; details?: unknown } {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const { status, details } = error as { status: unknown; details?: unknown };
    if (typeof status === 'number') return { status, details };
  }
  return {};
}

export class HttpClient {
  private readonly config: Required<
    Omit<HttpClientConfig, 'baseUrl' | 'headers' | 'onRequest' | 'onResponse'>
  > &
    Pick<HttpClientConfig, 'baseUrl' | 'headers' | 'onRequest' | 'onResponse'>;
  private circuitState: CircuitState = 'closed';
  private failures = 0;
  private lastFailureTime = 0;

  constructor(config: HttpClientConfig = {}) {
    this.config = {
      baseUrl: config.baseUrl,
      timeout: config.timeout ?? DEFAULT_TIMEOUT_MS,
      retries: config.retries ?? 3,
      retryDelay: config.retryDelay ?? 1000,
      backoffMultiplier: config.backoffMultiplier ?? 2,
      circuitBreakerThreshold: config.circuitBreakerThreshold ?? 5,
      circuitBreakerResetMs: config.circuitBreakerResetMs ?? 30000,
      headers: config.headers,
      onRequest: config.onRequest,
      onResponse: config.onResponse,
    };
  }

  private checkCircuit(url: string): void {
    if (this.circuitState === 'open') {
      const elapsed = Date.now() - this.lastFailureTime;
      if (elapsed >= this.config.circuitBreakerResetMs) {
        this.circuitState = 'half-open';
      } else {
        throw new CircuitOpenError(url);
      }
    }
  }

  private recordSuccess(): void {
    this.failures = 0;
    this.circuitState = 'closed';
  }

  private recordFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();
    if (this.failures >= this.config.circuitBreakerThreshold) {
      this.circuitState = 'open';
    }
  }

  /** Maps a thrown error onto an HttpClientError and decides whether a retry is allowed. */
  private classify(error: unknown, method: string): ClassifiedFailure {
    const { status, details } = readApiError(error);
    const isIdempotent = IDEMPOTENT_METHODS.has(method);

    // No HTTP response was received: the request was aborted, timed out or the network failed.
    if (status === undefined || details instanceof Error) {
      const name = (details instanceof Error ? details : (error as Error)).name;
      const message = (details instanceof Error ? details : (error as Error)).message;
      if (name === 'AbortError') {
        return {
          error: new HttpClientError('Request timeout', 504),
          retryable: isIdempotent,
        };
      }
      return {
        error: new HttpClientError(message || 'Network error', 502),
        retryable: isIdempotent,
      };
    }

    // A real HTTP response: 408, 429 and 5xx are transient, every other 4xx is permanent.
    const message = (error as Error).message;
    const retryable = status === 408 || status === 429 || status >= 500;
    return {
      error: new HttpClientError(message, status, details),
      retryable,
    };
  }

  private withJitter(delay: number): number {
    return delay + Math.random() * JITTER_FACTOR * delay;
  }

  async request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    const url = this.config.baseUrl ? `${this.config.baseUrl}${path}` : path;
    this.checkCircuit(url);

    const method = (init.method ?? 'GET').toUpperCase();
    const mergedInit: RequestInit = {
      ...init,
      headers: { ...this.config.headers, ...(init.headers as Record<string, string>) },
    };
    this.config.onRequest?.(url, mergedInit);

    let delay = this.config.retryDelay;

    for (let attempt = 0; ; attempt++) {
      try {
        // Delegate fetch/JSON/error handling to the centralized typed client.
        const result = await apiRequest<T>(url, {
          ...mergedInit,
          timeout: this.config.timeout,
          onResponse: (status, durationMs) => this.config.onResponse?.(url, status, durationMs),
        });
        this.recordSuccess();
        return result;
      } catch (error) {
        if (error instanceof CircuitOpenError) throw error;

        const { error: failure, retryable } = this.classify(error, method);

        if (!retryable || attempt >= this.config.retries) {
          this.recordFailure();
          throw failure;
        }

        await new Promise((resolve) => setTimeout(resolve, this.withJitter(delay)));
        delay *= this.config.backoffMultiplier;
      }
    }
  }

  get<T = unknown>(path: string, init?: RequestInit): Promise<T> {
    return this.request<T>(path, { ...init, method: 'GET' });
  }

  post<T = unknown>(path: string, body: unknown, init?: RequestInit): Promise<T> {
    return this.request<T>(path, { ...init, method: 'POST', body: JSON.stringify(body) });
  }
}
