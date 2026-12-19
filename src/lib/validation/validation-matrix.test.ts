/**
 * Table-driven, boundary, unicode and seeded fuzz coverage for the validation modules (#1674).
 * Every random case comes from a fixed-seed generator, so runs are deterministic.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  clearCountryValidators,
  getCountryValidator,
  registerCountryValidator,
  validateAccountNumber,
  validateBankField,
  validateIBAN,
  validateRoutingNumber,
} from './bank-account';
import { validateDisplayName, DISPLAY_NAME_MAX, DISPLAY_NAME_MIN } from './profile';
import { combine, invalid, maxLength, minLength, pattern, required, VALID } from './rules';
import { validateBody, validateParams, validateQuery } from './validate-request';

/** Small deterministic PRNG (mulberry32) so fuzz inputs are reproducible. */
function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomString(rand: () => number, alphabet: string[], maxLen: number): string {
  const len = Math.floor(rand() * (maxLen + 1));
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(rand() * alphabet.length)];
  }
  return out;
}

/** Mod-97 reference implementation used to cross-check the IBAN validator. */
function ibanChecksumOk(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const numeric = [...rearranged]
    .map((ch) => (/[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch))
    .join('');
  return BigInt(numeric) % 97n === 1n;
}

/** Builds a valid IBAN for a given BBAN by solving for the two check digits. */
function buildIban(country: string, bban: string): string {
  const base = bban + country + '00';
  const numeric = [...base]
    .map((ch) => (/[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch))
    .join('');
  const check = String(98 - Number(BigInt(numeric) % 97n)).padStart(2, '0');
  return country + check + bban;
}

describe('validateAccountNumber (#1674)', () => {
  it.each([
    ['', false, 'empty'],
    ['   ', false, 'whitespace only'],
    ['123', false, 'below minimum length'],
    ['1234', true, 'minimum length'],
    ['0123456789', true, 'leading zero kept'],
    ['12345678901234567', true, 'maximum length'],
    ['123456789012345678', false, 'one above maximum'],
    ['1234 5678', true, 'space separated'],
    ['1234-5678', true, 'hyphen separated'],
    ['12a4', false, 'letter inside'],
    ['1234.5678', false, 'decimal point'],
    ['١٢٣٤٥٦', false, 'Arabic-Indic digits are not accepted'],
    ['１２３４５６', false, 'full-width digits are not accepted'],
  ])('%j → valid=%s (%s)', (value, valid) => {
    expect(validateAccountNumber(value).valid).toBe(valid);
  });

  it('tolerates a missing value without throwing', () => {
    expect(validateAccountNumber(undefined as unknown as string).valid).toBe(false);
  });

  it('gives a specific message for each failure kind', () => {
    expect(validateAccountNumber('')).toMatchObject({ message: 'Account number is required' });
    expect(validateAccountNumber('12x4')).toMatchObject({
      message: 'Account number must contain only digits',
    });
    expect(validateAccountNumber('12')).toMatchObject({
      message: 'Account number must be between 4 and 17 digits',
    });
  });
});

describe('validateRoutingNumber (#1674)', () => {
  it.each([
    ['021000021', true],
    ['322271627', true],
    ['123456789', false], // checksum fails
    ['12345678', false], // too short
    ['1234567890', false], // too long
    ['02100002a', false], // non-digit
    ['021-000-021', true], // separators stripped
    ['021 000 021', true],
    ['', false],
  ])('%j → valid=%s', (value, valid) => {
    expect(validateRoutingNumber(value).valid).toBe(valid);
  });

  it('accepts every nine-digit value whose weighted checksum is a multiple of ten', () => {
    // Boundary sweep: for the first 2000 values, the validator must agree with the ABA rule.
    for (let n = 0; n < 2000; n++) {
      const digits = String(n).padStart(9, '0');
      const d = [...digits].map(Number);
      const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
      expect(validateRoutingNumber(digits).valid).toBe(sum % 10 === 0);
    }
  });
});

describe('validateIBAN (#1674)', () => {
  it.each([
    ['GB82 WEST 1234 5698 7654 32', true, 'spaced UK IBAN'],
    ['gb82west12345698765432', true, 'lower case normalised'],
    ['DE89370400440532013000', true, 'German IBAN'],
    ['GB82WEST12345698765431', false, 'checksum wrong'],
    ['GB82', false, 'far too short'],
    ['1234567890123456', false, 'no country letters'],
    ['GB8212345', false, 'shorter than 15 characters'],
    ['', false, 'empty'],
  ])('%j → valid=%s (%s)', (value, valid) => {
    expect(validateIBAN(value).valid).toBe(valid);
  });

  it('rejects values longer than 34 characters', () => {
    const long = 'GB82' + '1'.repeat(31);
    expect(long.length).toBe(35);
    expect(validateIBAN(long)).toMatchObject({ valid: false, message: 'IBAN length is invalid' });
  });

  it('accepts a 15-character and a 34-character IBAN when the checksum is valid', () => {
    const shortIban = buildIban('NO', '93451234567');
    const longIban = buildIban('GB', '1'.repeat(16) + 'X'.repeat(2) + '1'.repeat(12));
    expect(shortIban.length).toBe(15);
    expect(longIban.length).toBe(34);
    expect(validateIBAN(shortIban).valid).toBe(true);
    expect(validateIBAN(longIban).valid).toBe(true);
  });

  it('agrees with an independent mod-97 reference on seeded random IBAN-shaped strings', () => {
    const rand = prng(1674);
    const alphabet = [...'0123456789', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    for (let i = 0; i < 300; i++) {
      const bban = randomString(rand, alphabet, 20).padEnd(12, '0');
      const iban = buildIban('FR', bban);
      expect(validateIBAN(iban).valid).toBe(ibanChecksumOk(iban));
    }
  });
});

describe('validateBankField and country validators (#1674)', () => {
  afterEach(() => {
    clearCountryValidators();
  });

  it.each([
    ['accountNumber', '0123456789', true],
    ['account', '0123456789', true],
    ['routingNumber', '021000021', true],
    ['routing', '021000021', true],
    ['iban', 'DE89370400440532013000', true],
    ['accountHolder', 'Ada Lovelace', true],
    ['accountHolder', '   ', false],
    ['accountHolder', 'x'.repeat(100), true],
    ['accountHolder', 'x'.repeat(101), false],
    ['bankName', 'First Bank', true],
    ['bankName', 'b'.repeat(101), false],
  ] as const)('%s with %j → valid=%s', (type, value, valid) => {
    expect(validateBankField(type, value).valid).toBe(valid);
  });

  it('reports an unknown field type instead of throwing', () => {
    expect(validateBankField('swift' as never, 'x')).toMatchObject({
      valid: false,
      message: 'Unknown bank field type',
    });
  });

  it('normalises country codes to upper case when registering and looking up', () => {
    registerCountryValidator('ng', () => VALID);
    expect(getCountryValidator('NG')).toBeDefined();
    expect(getCountryValidator('ng')).toBeDefined();
    expect(getCountryValidator('')).toBeUndefined();
    expect(getCountryValidator('ZZ')).toBeUndefined();
  });

  it('applies a country validator before the generic check and stops on its failure', () => {
    registerCountryValidator('NG', (value) =>
      value.length === 10 ? VALID : { valid: false, message: 'NG accounts are 10 digits' },
    );

    expect(validateBankField('accountNumber', '1234', 'NG')).toEqual({
      valid: false,
      message: 'NG accounts are 10 digits',
    });
    expect(validateBankField('accountNumber', '0123456789', 'NG').valid).toBe(true);
  });

  it('falls back to the generic check when no country validator is registered', () => {
    expect(validateBankField('accountNumber', '0123456789', 'XX').valid).toBe(true);
  });

  it('rejects an empty country code or a non-function validator at registration', () => {
    expect(() => registerCountryValidator('', () => VALID)).toThrow('countryCode is required');
    expect(() => registerCountryValidator('NG', 'nope' as never)).toThrow(
      'validator must be a function',
    );
  });

  it('clears every registered country validator', () => {
    registerCountryValidator('NG', () => VALID);
    registerCountryValidator('KE', () => VALID);

    clearCountryValidators();

    expect(getCountryValidator('NG')).toBeUndefined();
    expect(getCountryValidator('KE')).toBeUndefined();
  });
});

describe('display name rules (#1674)', () => {
  it.each([
    ['', true, 'optional: empty allowed'],
    ['   ', true, 'optional: whitespace allowed'],
    ['A', false, 'one character'],
    ['Al', true, 'minimum length'],
    ['a'.repeat(DISPLAY_NAME_MAX), true, 'maximum length'],
    ['a'.repeat(DISPLAY_NAME_MAX + 1), false, 'one above maximum'],
    ["Mary-Jane O'Neil_2", true, 'allowed punctuation'],
    ['Zoë', true, 'accented Latin letter'],
    ['José García', true, 'accented with space'],
    ['李明', true, 'CJK letters'],
    ['Владимир', true, 'Cyrillic letters'],
    ['محمد', true, 'Arabic letters'],
    ['Ada😀', false, 'emoji rejected'],
    ['Ada<script>', false, 'markup rejected'],
    ['Ada;DROP', false, 'semicolon rejected'],
    ['\u200bAda', false, 'zero-width space is not a letter'],
  ])('%j → valid=%s (%s)', (value, valid) => {
    expect(validateDisplayName(value).valid).toBe(valid);
  });

  it('measures length after trimming surrounding whitespace', () => {
    expect(validateDisplayName(`  ${'a'.repeat(DISPLAY_NAME_MAX)}  `).valid).toBe(true);
    expect(validateDisplayName(`  ${'a'.repeat(DISPLAY_NAME_MAX + 1)}  `).valid).toBe(false);
    expect(validateDisplayName(` ${'a'.repeat(DISPLAY_NAME_MIN - 1)} `).valid).toBe(false);
  });

  it('reports the first failing rule in order: length before pattern', () => {
    expect(validateDisplayName('<').message ?? validateDisplayName('<').error).toMatch(
      /at least 2 characters/,
    );
  });

  it('never throws on arbitrary unicode input (seeded fuzz)', () => {
    const rand = prng(42);
    const alphabet = ['a', 'Z', ' ', '.', "'", '_', '-', '1', '!', '@', 'é', '李', '😀', '\u0000', '\n'];
    for (let i = 0; i < 1000; i++) {
      const value = randomString(rand, alphabet, 60);
      const result = validateDisplayName(value);
      const trimmed = value.trim();
      // An empty value is valid because the field is optional.
      if (result.valid && trimmed.length > 0) {
        expect(trimmed.length).toBeGreaterThanOrEqual(DISPLAY_NAME_MIN);
        expect(trimmed.length).toBeLessThanOrEqual(DISPLAY_NAME_MAX);
      }
    }
  });
});

describe('rule primitives (#1674)', () => {
  it('required treats whitespace-only values as empty and uses the label', () => {
    expect(required('x')).toEqual(VALID);
    expect(required('  ')).toEqual({ valid: false, error: 'This field is required.' });
    expect(required('', 'Email')).toEqual({ valid: false, error: 'Email is required.' });
  });

  it('minLength and maxLength count code points on the trimmed value', () => {
    expect(minLength('  ab  ', 2).valid).toBe(true);
    expect(minLength('a', 2).error).toBe('This field must be at least 2 characters.');
    expect(maxLength('  abc  ', 3).valid).toBe(true);
    expect(maxLength('abcd', 3, 'Code').error).toBe('Code must be 3 characters or fewer.');
  });

  it('pattern passes only when the regex matches', () => {
    expect(pattern('abc', /^a/, 'must start with a').valid).toBe(true);
    expect(pattern('bc', /^a/, 'must start with a')).toEqual({
      valid: false,
      error: 'must start with a',
    });
  });

  it('combine returns the first failure in argument order', () => {
    const first = invalid('first');
    const second = invalid('second');
    expect(combine(VALID, first, second)).toBe(first);
    expect(combine(VALID, VALID)).toEqual(VALID);
    expect(combine()).toEqual(VALID);
  });
});

describe('request validation fuzz (#1674)', () => {
  const schema = z.object({ amount: z.coerce.number().positive() });

  function jsonRequest(body: string) {
    return new NextRequest('http://localhost/api/payments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  }

  it('accepts exactly the bodies that match the strict schema, for seeded random payloads', async () => {
    const rand = prng(7);
    const keys = ['amount', 'extra', 'note', 'Amount', ''];
    for (let i = 0; i < 200; i++) {
      const payload: Record<string, unknown> = {};
      for (const key of keys) {
        if (rand() < 0.5) payload[key] = rand() < 0.5 ? 1 : 'x';
      }
      const result = await validateBody(jsonRequest(JSON.stringify(payload)), schema);
      const onlyAmount = Object.keys(payload).every((k) => k === 'amount');
      const amountOk = typeof payload.amount === 'number' && payload.amount > 0;
      expect(result.success).toBe(onlyAmount && amountOk);
    }
  });

  it('never throws for arbitrary text bodies, including unicode and truncated JSON', async () => {
    const samples = ['', ' ', 'null', '[]', '"x"', '{', '{"amount":', '{"amount":"😀"}', '\u0000'];
    for (const body of samples) {
      const result = await validateBody(jsonRequest(body), schema);
      expect(result.success).toBe(false);
    }
  });

  it('rejects a malformed JSON body with a distinct message', async () => {
    const result = await validateBody(jsonRequest('{bad'), schema);
    expect(result.success).toBe(false);
    if (!result.success) {
      const body = await result.response.json();
      expect(body.message).toMatch(/invalid json/i);
    }
  });

  it('validates query parameters and treats repeated keys as arrays', () => {
    const querySchema = z.object({ tag: z.union([z.string(), z.array(z.string())]) });
    const single = validateQuery(new NextRequest('http://localhost/x?tag=a'), querySchema);
    const repeated = validateQuery(new NextRequest('http://localhost/x?tag=a&tag=b'), querySchema);

    expect(single.success && single.data).toEqual({ tag: 'a' });
    expect(repeated.success && repeated.data).toEqual({ tag: ['a', 'b'] });
  });

  it('validates route parameters without a request', () => {
    expect(validateParams({ amount: 3 }, schema)).toEqual({ success: true, data: { amount: 3 } });
    expect(validateParams({ amount: 3, extra: 1 }, schema).success).toBe(false);
  });
});
