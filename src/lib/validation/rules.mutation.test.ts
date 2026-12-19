/**
 * Mutation-killing tests for src/lib/validation/rules.ts (#1683).
 *
 * Pins the exact error copy, the default label, the trimming behaviour and
 * the short-circuit order of combine(), so that flipped comparisons, dropped
 * trims and changed defaults are caught.
 */

import { describe, expect, it } from 'vitest';
import { VALID, combine, invalid, maxLength, minLength, pattern, required } from './rules';

describe('VALID and invalid()', () => {
  it('VALID is exactly { valid: true } with no error key', () => {
    expect(VALID).toEqual({ valid: true });
    expect('error' in VALID).toBe(false);
  });

  it('invalid() builds a failed result carrying the message', () => {
    expect(invalid('nope')).toEqual({ valid: false, error: 'nope' });
  });
});

describe('required', () => {
  it('passes for a non-blank value and returns the shared VALID result', () => {
    expect(required('hi')).toEqual(VALID);
  });

  it('fails for an empty string using the default label', () => {
    expect(required('')).toEqual({ valid: false, error: 'This field is required.' });
  });

  it.each(['   ', '\t', '\n  \t'])('treats whitespace-only input %j as empty', (value) => {
    expect(required(value).valid).toBe(false);
  });

  it('uses a supplied label in the error message', () => {
    expect(required('', 'Name').error).toBe('Name is required.');
  });

  it('passes for a single non-space character', () => {
    expect(required('a').valid).toBe(true);
  });
});

describe('minLength', () => {
  it('trims before counting, so padding does not satisfy the minimum', () => {
    expect(minLength('a   ', 2).valid).toBe(false);
  });

  it('accepts a trimmed length exactly equal to the minimum', () => {
    expect(minLength('  ab  ', 2)).toEqual(VALID);
  });

  it('fails with the default label and the minimum in the message', () => {
    expect(minLength('a', 3)).toEqual({
      valid: false,
      error: 'This field must be at least 3 characters.',
    });
  });

  it('uses a supplied label in the message', () => {
    expect(minLength('a', 3, 'Code').error).toBe('Code must be at least 3 characters.');
  });
});

describe('maxLength', () => {
  it('trims before counting, so surrounding spaces do not count', () => {
    expect(maxLength('  ab  ', 2)).toEqual(VALID);
  });

  it('fails one character over the maximum', () => {
    expect(maxLength('abc', 2)).toEqual({
      valid: false,
      error: 'This field must be 2 characters or fewer.',
    });
  });

  it('uses a supplied label in the message', () => {
    expect(maxLength('abc', 2, 'Title').error).toBe('Title must be 2 characters or fewer.');
  });

  it('passes an empty string', () => {
    expect(maxLength('', 0)).toEqual(VALID);
  });
});

describe('pattern', () => {
  it('returns VALID when the regex matches', () => {
    expect(pattern('abc', /^[a-z]+$/, 'letters only')).toEqual(VALID);
  });

  it('returns the caller-supplied error when the regex does not match', () => {
    expect(pattern('ab1', /^[a-z]+$/, 'letters only')).toEqual({
      valid: false,
      error: 'letters only',
    });
  });
});

describe('combine', () => {
  it('returns VALID when given no rules', () => {
    expect(combine()).toEqual(VALID);
  });

  it('returns VALID when every rule passes', () => {
    expect(combine(VALID, required('x'), minLength('xy', 2))).toEqual(VALID);
  });

  it('returns the first failure even when later rules also fail', () => {
    expect(combine(VALID, invalid('first'), invalid('second'))).toEqual({
      valid: false,
      error: 'first',
    });
  });

  it('reports a later failure when earlier rules pass', () => {
    expect(combine(required('x'), maxLength('abcd', 2))).toEqual({
      valid: false,
      error: 'This field must be 2 characters or fewer.',
    });
  });
});
