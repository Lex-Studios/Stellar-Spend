/**
 * Webhook security tests for the Paycrest provider (#1682).
 *
 * Covers signed fixture payloads, tamper detection (body, signature, secret),
 * replay protection (nonce reuse, expired timestamps) and every rejection
 * path returned by PaycrestWebhookProvider.validateWebhook.
 *
 * Deterministic by design: fixed clock via fake timers, no network, no DB.
 */

import { createHmac } from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PaycrestWebhookProvider } from './paycrest-provider';

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({
  dal: {},
}));

vi.mock('@/lib/notifications', () => ({
  notifyTransactionStatusUpdate: vi.fn(),
}));

const SECRET = 'paycrest-test-secret';
const FIXED_NOW = new Date('2026-01-15T12:00:00.000Z').getTime();
const TOLERANCE_MS = 5 * 60 * 1000;

const FIXTURE_PAYLOAD = JSON.stringify({
  event: 'payment_order.settled',
  data: { id: 'order_fixture_001', amount: '1000', currency: 'NGN' },
});

function sign(payload: string, secret: string = SECRET): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

function headersFor(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string | undefined> = {
    'x-paycrest-timestamp': String(FIXED_NOW),
    'x-paycrest-nonce': `nonce-${Math.random().toString(36).slice(2)}`,
    'x-paycrest-signature': sign(FIXTURE_PAYLOAD),
    ...overrides,
  };
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function flipLastHexChar(hex: string): string {
  const last = hex.slice(-1);
  const flipped = last === '0' ? '1' : '0';
  return hex.slice(0, -1) + flipped;
}

describe('PaycrestWebhookProvider security (#1682)', () => {
  let provider: PaycrestWebhookProvider;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    provider = new PaycrestWebhookProvider({
      webhookSecret: SECRET,
      timestampToleranceMs: TOLERANCE_MS,
      requireNonce: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('signed fixture payloads', () => {
    it('accepts a correctly signed fixture with fresh timestamp and unique nonce', async () => {
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headersFor(),
      );
      expect(result).toEqual({ valid: true });
    });

    it('produces a 64-character lowercase hex signature for the fixture', () => {
      expect(sign(FIXTURE_PAYLOAD)).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('tamper detection', () => {
    it('rejects a payload whose body was modified after signing', async () => {
      const tampered = FIXTURE_PAYLOAD.replace('1000', '9999');
      const result = await provider.validateWebhook(tampered, sign(FIXTURE_PAYLOAD), headersFor());
      expect(result.valid).toBe(false);
      expect(result.reason).toBe('Invalid signature');
    });

    it('rejects a payload with a single trailing byte appended', async () => {
      const result = await provider.validateWebhook(
        `${FIXTURE_PAYLOAD} `,
        sign(FIXTURE_PAYLOAD),
        headersFor(),
      );
      expect(result).toEqual({ valid: false, reason: 'Invalid signature' });
    });

    it('rejects a signature with one hex character flipped', async () => {
      const sig = flipLastHexChar(sign(FIXTURE_PAYLOAD));
      const result = await provider.validateWebhook(FIXTURE_PAYLOAD, sig, headersFor());
      expect(result).toEqual({ valid: false, reason: 'Invalid signature' });
    });

    it('rejects a truncated signature', async () => {
      const sig = sign(FIXTURE_PAYLOAD).slice(0, 32);
      const result = await provider.validateWebhook(FIXTURE_PAYLOAD, sig, headersFor());
      expect(result).toEqual({ valid: false, reason: 'Invalid signature' });
    });

    it('rejects a signature computed with a different secret', async () => {
      const sig = sign(FIXTURE_PAYLOAD, 'attacker-secret');
      const result = await provider.validateWebhook(FIXTURE_PAYLOAD, sig, headersFor());
      expect(result).toEqual({ valid: false, reason: 'Invalid signature' });
    });

    it('rejects a missing signature', async () => {
      const result = await provider.validateWebhook(FIXTURE_PAYLOAD, '', headersFor());
      expect(result.valid).toBe(false);
      expect(result.reason).toBeTruthy();
    });

    it('fails closed when the configured secret is empty', async () => {
      const unconfigured = new PaycrestWebhookProvider({ webhookSecret: '' });
      const result = await unconfigured.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headersFor(),
      );
      expect(result.valid).toBe(false);
    });
  });

  describe('timestamp rejection paths', () => {
    it('rejects a missing timestamp header', async () => {
      const headers = headersFor({ 'x-paycrest-timestamp': undefined });
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headers,
      );
      expect(result).toEqual({ valid: false, reason: 'Invalid or expired timestamp' });
    });

    it('rejects a non-numeric timestamp header', async () => {
      const headers = headersFor({ 'x-paycrest-timestamp': 'not-a-number' });
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headers,
      );
      expect(result.valid).toBe(false);
      expect(result.reason).toBe('Invalid or expired timestamp');
    });

    it('rejects a timestamp just beyond the tolerance window in the past', async () => {
      const headers = headersFor({ 'x-paycrest-timestamp': String(FIXED_NOW - TOLERANCE_MS - 1) });
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headers,
      );
      expect(result).toEqual({ valid: false, reason: 'Invalid or expired timestamp' });
    });

    it('rejects a timestamp just beyond the tolerance window in the future', async () => {
      const headers = headersFor({ 'x-paycrest-timestamp': String(FIXED_NOW + TOLERANCE_MS + 1) });
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headers,
      );
      expect(result).toEqual({ valid: false, reason: 'Invalid or expired timestamp' });
    });

    it('accepts a timestamp exactly at the tolerance boundary', async () => {
      const headers = headersFor({ 'x-paycrest-timestamp': String(FIXED_NOW - TOLERANCE_MS) });
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headers,
      );
      expect(result).toEqual({ valid: true });
    });
  });

  describe('nonce and replay rejection paths', () => {
    it('rejects a request with no nonce when nonces are required', async () => {
      const headers = headersFor({ 'x-paycrest-nonce': undefined });
      const result = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sign(FIXTURE_PAYLOAD),
        headers,
      );
      expect(result).toEqual({ valid: false, reason: 'Missing nonce' });
    });

    it('accepts a request without a nonce when nonces are not required', async () => {
      const relaxed = new PaycrestWebhookProvider({
        webhookSecret: SECRET,
        requireNonce: false,
      });
      const headers = headersFor({ 'x-paycrest-nonce': undefined });
      const result = await relaxed.validateWebhook(FIXTURE_PAYLOAD, sign(FIXTURE_PAYLOAD), headers);
      expect(result).toEqual({ valid: true });
    });

    it('detects replay when the same nonce is presented twice', async () => {
      const headers = headersFor({ 'x-paycrest-nonce': 'nonce-replayed' });
      const sig = sign(FIXTURE_PAYLOAD);

      const first = await provider.validateWebhook(FIXTURE_PAYLOAD, sig, headers);
      const second = await provider.validateWebhook(FIXTURE_PAYLOAD, sig, headers);

      expect(first).toEqual({ valid: true });
      expect(second.valid).toBe(false);
      expect(second.reason).toBe('Duplicate nonce (replay attack detected)');
    });

    it('rejects a tampered replay that reuses the nonce with a different body', async () => {
      const headers = headersFor({ 'x-paycrest-nonce': 'nonce-tamper-replay' });
      await provider.validateWebhook(FIXTURE_PAYLOAD, sign(FIXTURE_PAYLOAD), headers);

      const tampered = FIXTURE_PAYLOAD.replace('settled', 'refunded');
      const result = await provider.validateWebhook(tampered, sign(tampered), headers);
      expect(result).toEqual({
        valid: false,
        reason: 'Duplicate nonce (replay attack detected)',
      });
    });

    it('treats distinct nonces as independent deliveries', async () => {
      const sig = sign(FIXTURE_PAYLOAD);
      const a = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sig,
        headersFor({ 'x-paycrest-nonce': 'n-a' }),
      );
      const b = await provider.validateWebhook(
        FIXTURE_PAYLOAD,
        sig,
        headersFor({ 'x-paycrest-nonce': 'n-b' }),
      );
      expect(a).toEqual({ valid: true });
      expect(b).toEqual({ valid: true });
    });

    it('rejects an old captured request once the replay window has elapsed', async () => {
      const capturedHeaders = headersFor({ 'x-paycrest-nonce': 'nonce-captured' });
      const sig = sign(FIXTURE_PAYLOAD);
      expect(await provider.validateWebhook(FIXTURE_PAYLOAD, sig, capturedHeaders)).toEqual({
        valid: true,
      });

      // Advance past both the timestamp tolerance and the in-memory nonce TTL.
      vi.advanceTimersByTime(TOLERANCE_MS + 1000);

      const replayed = await provider.validateWebhook(FIXTURE_PAYLOAD, sig, capturedHeaders);
      expect(replayed).toEqual({ valid: false, reason: 'Invalid or expired timestamp' });
    });
  });
});
