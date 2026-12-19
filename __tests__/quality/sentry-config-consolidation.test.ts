/**
 * Quality Gate: Consolidated Sentry configuration (#1704)
 *
 * Verifies that the three Sentry entry-points stay thin wrappers around the
 * shared options module, so DSN/environment/scrubbing rules cannot drift
 * between runtimes.
 */

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.cwd());
const CONFIGS = [
  'sentry.client.config.ts',
  'sentry.server.config.ts',
  'sentry.edge.config.ts',
] as const;

describe('Quality Gate — Sentry config consolidation (#1704)', () => {
  for (const config of CONFIGS) {
    it(`${config} delegates common options to sentry-shared`, () => {
      const content = fs.readFileSync(path.join(ROOT, config), 'utf-8');
      expect(content).toContain('sharedSentryOptions');
      expect(content).toContain('sentry-shared');
      expect(content).toContain('Sentry.init');

      // Common options must never be re-declared in a runtime entry-point.
      expect(content).not.toMatch(/\bdsn\s*:/);
      expect(content).not.toMatch(/\bbeforeSend\s*:/);
      expect(content).not.toMatch(/\bbeforeBreadcrumb\s*:/);
      expect(content).not.toMatch(/\btracesSampleRate\s*:/);
      expect(content).not.toMatch(/\benvironment\s*:/);
    });
  }

  it('shared options keep default PII off and wire the scrubbers', () => {
    const content = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'sentry-shared.ts'), 'utf-8');
    expect(content).toContain('sendDefaultPii: false');
    expect(content).toContain('export function beforeSend');
    expect(content).toContain('export function scrubSensitiveData');
  });

  it('PII scrubbing is unit tested', () => {
    const testPath = path.join(ROOT, 'src', 'test', 'sentry-shared.test.ts');
    expect(fs.existsSync(testPath)).toBe(true);
    const content = fs.readFileSync(testPath, 'utf-8');
    expect(content).toContain('beforeSend');
    expect(content).toContain('scrubSensitiveData');
  });
});
