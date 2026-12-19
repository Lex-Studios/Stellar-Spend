/**
 * Unit tests for the shared Sentry configuration.
 *
 * Focus: `beforeSend` / `beforeBreadcrumb` must strip sensitive fields before
 * an event leaves the runtime, without dropping useful debugging context.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  beforeBreadcrumb,
  beforeSend,
  resolveDsn,
  resolveEnvironment,
  resolveRelease,
  resolveTracesSampleRate,
  scrubSensitiveData,
  scrubUrl,
  SHARED_IGNORE_ERRORS,
  sharedSentryOptions,
} from '@/lib/sentry-shared';

type Event = NonNullable<Parameters<typeof beforeSend>[0]>;
type Breadcrumb = NonNullable<Parameters<typeof beforeBreadcrumb>[0]>;

const asEvent = (value: Record<string, unknown>): Event => value as unknown as Event;
const asBreadcrumb = (value: Record<string, unknown>): Breadcrumb => value as unknown as Breadcrumb;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Sentry environment helpers', () => {
  it('resolves DSN with public form taking precedence', () => {
    expect(resolveDsn('public', 'server')).toBe('public');
    expect(resolveDsn(undefined, 'server')).toBe('server');
    expect(resolveDsn()).toBeUndefined();
  });

  it('derives environment from env vars with a development fallback', () => {
    vi.stubEnv('NEXT_PUBLIC_ENV', 'preview');
    expect(resolveEnvironment()).toBe('preview');
    vi.stubEnv('NEXT_PUBLIC_ENV', '');
    expect(resolveEnvironment()).toBe('development');
    delete process.env.NEXT_PUBLIC_ENV;
    vi.stubEnv('NODE_ENV', 'test');
    expect(resolveEnvironment()).toBe('test');
  });

  it('derives the release string from env vars', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_RELEASE', 'public-release');
    expect(resolveRelease()).toBe('public-release');
    delete process.env.NEXT_PUBLIC_SENTRY_RELEASE;
    vi.stubEnv('SENTRY_RELEASE', 'server-release');
    expect(resolveRelease()).toBe('server-release');
  });

  it('parses traces sample rate with a finite fallback', () => {
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '0.25');
    expect(resolveTracesSampleRate(0.1)).toBe(0.25);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', 'not-a-number');
    expect(resolveTracesSampleRate(0.1)).toBe(0.1);
  });

  it('exposes shared options with PII disabled and the scrubbers wired in', () => {
    expect(sharedSentryOptions.sendDefaultPii).toBe(false);
    expect(sharedSentryOptions.beforeSend).toBe(beforeSend);
    expect(sharedSentryOptions.beforeBreadcrumb).toBe(beforeBreadcrumb);
    expect(SHARED_IGNORE_ERRORS).toContain('Non-Error promise rejection captured');
  });
});

describe('scrubSensitiveData', () => {
  it('redacts sensitive keys recursively in objects and arrays', () => {
    const input = {
      safe: 'ok',
      form: { password: 'hunter2', nested: [{ apiKey: 'abc', token: 'xyz', keep: 1 }] },
    };
    const result = scrubSensitiveData(input);
    expect(result.safe).toBe('ok');
    expect(result.form).toEqual({
      password: '[Filtered]',
      nested: [{ apiKey: '[Filtered]', token: '[Filtered]', keep: 1 }],
    });
  });

  it('matches case-insensitively and leaves the original untouched', () => {
    const input = { Private_Key: 'secret', SECRET: 'x', Authorization: 'Bearer y', count: 2 };
    const result = scrubSensitiveData(input);
    expect(result).toEqual({
      Private_Key: '[Filtered]',
      SECRET: '[Filtered]',
      Authorization: '[Filtered]',
      count: 2,
    });
    expect(input.Private_Key).toBe('secret');
  });

  it('returns primitives unchanged and guards against cycles', () => {
    expect(scrubSensitiveData(5)).toBe(5);
    expect(scrubSensitiveData(null)).toBeNull();
    const cyclic: Record<string, unknown> = { token: 'abc' };
    cyclic.self = cyclic;
    const result = scrubSensitiveData(cyclic);
    expect(result.token).toBe('[Filtered]');
    expect(result.self).toBe(result);
  });
});

describe('scrubUrl', () => {
  it('returns undefined and non-sensitive URLs unchanged', () => {
    expect(scrubUrl(undefined)).toBeUndefined();
    expect(scrubUrl('/payments?status=ok')).toBe('/payments?status=ok');
  });

  it('redacts sensitive query params on relative and absolute URLs', () => {
    expect(scrubUrl('/payments?token=abc&status=ok')).toBe(
      '/payments?token=%5BFiltered%5D&status=ok',
    );
    expect(scrubUrl('https://example.com/cb?api_key=abc#frag')).toContain('api_key=%5BFiltered%5D');
  });

  it('passes malformed URLs through', () => {
    expect(scrubUrl('http://[invalid')).toBe('http://[invalid');
  });
});

describe('beforeSend', () => {
  it('scrubs every structured PII carrier while keeping error context', () => {
    const event = asEvent({
      message: 'payment failed for user',
      exception: { values: [{ value: 'Error: token=abc' }] },
      request: {
        url: '/api/pay?token=abc&status=ok',
        query_string: 'password=hunter2&status=ok',
        data: { credentials: { password: 'hunter2' }, amount: 10 },
        headers: { authorization: 'Bearer x', 'content-type': 'application/json' },
        cookies: { session: 'abc' },
        env: { API_KEY: 'secret' },
      },
      user: { id: 'user-1', email: 'a@example.com', ip_address: '1.2.3.4' },
      contexts: { form: { password: 'hunter2' } },
      extra: { mnemonic: 'word1 word2' },
      tags: { username: 'alice', level: 'error' },
      breadcrumbs: [{ message: 'clicked', data: { token: 'abc', step: 1 } }],
    });

    const result = beforeSend(event);

    expect(result?.message).toBe('payment failed for user');
    expect(result?.exception).toEqual({ values: [{ value: 'Error: token=abc' }] });
    const request = result?.request as Record<string, unknown>;
    expect(request.url).toBe('/api/pay?token=%5BFiltered%5D&status=ok');
    expect(request.query_string).toBe('password=%5BFiltered%5D&status=ok');
    expect(request.data).toEqual({ credentials: { password: '[Filtered]' }, amount: 10 });
    expect(request.headers).toEqual({
      authorization: '[Filtered]',
      'content-type': 'application/json',
    });
    expect(request.cookies).toEqual({ session: '[Filtered]' });
    expect(request.env).toEqual({ API_KEY: '[Filtered]' });
    expect(result?.user).toEqual({ id: 'user-1', email: '[Filtered]', ip_address: '[Filtered]' });
    expect(result?.contexts).toEqual({ form: { password: '[Filtered]' } });
    expect(result?.extra).toEqual({ mnemonic: '[Filtered]' });
    expect(result?.tags).toEqual({ username: '[Filtered]', level: 'error' });
    expect(result?.breadcrumbs?.[0]?.data).toEqual({ token: '[Filtered]', step: 1 });
    expect(result?.breadcrumbs?.[0]?.message).toBe('clicked');
    // Original event is not mutated.
    expect(event.request?.['data']).toEqual({ credentials: { password: 'hunter2' }, amount: 10 });
  });

  it('handles events with no PII carriers', () => {
    expect(beforeSend(asEvent({ message: 'boom' }))).toEqual({ message: 'boom' });
  });
});

describe('beforeBreadcrumb', () => {
  it('drops debug console breadcrumbs and self-navigations', () => {
    expect(
      beforeBreadcrumb(asBreadcrumb({ category: 'console', level: 'debug', message: 'noise' })),
    ).toBeNull();
    expect(
      beforeBreadcrumb(
        asBreadcrumb({ category: 'navigation', data: { to: window.location.href } }),
      ),
    ).toBeNull();
  });

  it('keeps useful breadcrumbs but scrubs their data', () => {
    const result = beforeBreadcrumb(
      asBreadcrumb({
        category: 'fetch',
        level: 'info',
        message: 'request',
        data: { token: 'abc', ok: true },
      }),
    );
    expect(result?.data).toEqual({ token: '[Filtered]', ok: true });
    expect(result?.message).toBe('request');
  });
});
