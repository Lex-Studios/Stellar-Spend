/**
 * Field-level encryption for repository PII columns — #692, hardened in #1694
 *
 * Provides transparent encrypt/decrypt so callers (repositories) never
 * work with plaintext PII directly.  Storage format:
 *
 *   <formatVersion>:<base64(payload)>
 *
 * Format versions:
 *   • "2" (current, all new writes): AES-256-GCM, 96-bit random nonce.
 *     payload = nonce(12) || authTag(16) || ciphertext. The format version is
 *     bound into the GCM tag as associated data, so changing the prefix on a
 *     stored value makes decryption fail.
 *   • "1" (legacy, read-only): AES-256-GCM, 128-bit nonce, no associated data.
 *     payload = nonce(16) || authTag(16) || ciphertext. Kept so rows written
 *     before #1694 stay readable during and after rotation.
 *
 * Keys: the raw key is read from the named env var (default ENCRYPTION_KEY).
 * A `0x`-prefixed 32-byte hex key is used directly; any other value is run
 * through PBKDF2. Derived keys are cached per raw value, so the expensive KDF
 * runs once per key, not once per field.
 *
 * Missing keys fail closed: there is no built-in fallback key outside the test
 * environment (see threat model D-01).
 *
 * Key rotation (see `rotateFieldEncryption`):
 *   1. Set NEW_ENCRYPTION_KEY and keep the current key as ENCRYPTION_KEY.
 *   2. Run `rotateFieldEncryption(rows, fields)`. Each field is decrypted with
 *      ENCRYPTION_KEY and re-encrypted under NEW_ENCRYPTION_KEY as format "2".
 *   3. Persist the rows, then promote NEW_ENCRYPTION_KEY to ENCRYPTION_KEY.
 *
 * PII fields encrypted in transactions:
 *   • beneficiary.accountIdentifier
 *   • beneficiary.accountName
 */

import * as crypto from 'crypto';
import { logger } from '../logger';

// ── Format versions and sizes ────────────────────────────────────────────────

const KEY_BYTES = 32; // AES-256
const AUTH_TAG_BYTES = 16;
const CURRENT_VERSION = '2';
const LEGACY_VERSION = '1';

interface VersionLayout {
  ivBytes: number;
  /** Associated data bound into the GCM tag, or null for legacy v1. */
  aad: Buffer | null;
}

const LAYOUTS: Readonly<Record<string, VersionLayout>> = {
  [LEGACY_VERSION]: { ivBytes: 16, aad: null },
  [CURRENT_VERSION]: { ivBytes: 12, aad: Buffer.from('stellar-spend-field-enc:v2', 'utf8') },
};

const ALGORITHM = 'aes-256-gcm';

// ── Key derivation ───────────────────────────────────────────────────────────

/** Derived keys by raw key string. PBKDF2 is expensive, so it runs once per key. */
const derivedKeyCache = new Map<string, Buffer>();

function deriveKey(rawKey: string): Buffer {
  const cached = derivedKeyCache.get(rawKey);
  if (cached) return cached;

  let key: Buffer;
  if (rawKey.startsWith('0x')) {
    const buf = Buffer.from(rawKey.slice(2), 'hex');
    if (buf.length !== KEY_BYTES) {
      throw new Error(`Encryption key must be ${KEY_BYTES} bytes when given as 0x-hex`);
    }
    key = buf;
  } else {
    // PBKDF2 for passphrase-style keys
    key = crypto.pbkdf2Sync(rawKey, 'stellar-spend-field-enc', 100_000, KEY_BYTES, 'sha256');
  }

  derivedKeyCache.set(rawKey, key);
  return key;
}

/** Test-only key. Used only when NODE_ENV is "test"; never in any other environment. */
const TEST_KEY = Buffer.alloc(KEY_BYTES, 'test-only-key-not-for-production');

function resolveKey(envVar: string): Buffer {
  const raw = process.env[envVar];
  if (!raw) {
    if (process.env.NODE_ENV === 'test') return TEST_KEY;
    throw new Error(`${envVar} is not set — field encryption requires a key`);
  }
  return deriveKey(raw);
}

// ── Core encrypt / decrypt ───────────────────────────────────────────────────

function encryptWithKey(plaintext: string, key: Buffer): string {
  const layout = LAYOUTS[CURRENT_VERSION];
  const iv = crypto.randomBytes(layout.ivBytes);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  if (layout.aad) cipher.setAAD(layout.aad);

  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const combined = Buffer.concat([iv, authTag, enc]);
  return `${CURRENT_VERSION}:${combined.toString('base64')}`;
}

function decryptWithKey(ciphertext: string, key: Buffer): string {
  const colonIdx = ciphertext.indexOf(':');
  if (colonIdx === -1) throw new Error('Invalid encrypted field format — missing version prefix');

  const version = ciphertext.slice(0, colonIdx);
  const layout = LAYOUTS[version];
  if (!layout) throw new Error(`Unsupported encryption version: ${version}`);

  const combined = Buffer.from(ciphertext.slice(colonIdx + 1), 'base64');
  if (combined.length < layout.ivBytes + AUTH_TAG_BYTES) {
    throw new Error('Invalid encrypted field format — payload is truncated');
  }

  const iv = combined.subarray(0, layout.ivBytes);
  const authTag = combined.subarray(layout.ivBytes, layout.ivBytes + AUTH_TAG_BYTES);
  const enc = combined.subarray(layout.ivBytes + AUTH_TAG_BYTES);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  if (layout.aad) decipher.setAAD(layout.aad);
  decipher.setAuthTag(authTag);

  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

/**
 * Encrypt a plaintext string with the ENCRYPTION_KEY env var.
 * Returns `"2:<base64>"`.
 */
export function encryptField(plaintext: string): string {
  return encryptWithKey(plaintext, resolveKey('ENCRYPTION_KEY'));
}

/**
 * Decrypt a value produced by `encryptField` (format "2") or by an earlier
 * release (format "1"). Pass `envVar` to decrypt with a different key, such as
 * a rotation target.
 */
export function decryptField(ciphertext: string, envVar: string = 'ENCRYPTION_KEY'): string {
  return decryptWithKey(ciphertext, resolveKey(envVar));
}

/** Returns true if the string looks like an encrypted field (version prefix present). */
export function isEncrypted(value: string): boolean {
  return /^\d+:[A-Za-z0-9+/]+=*$/.test(value);
}

// ── PII masking for logs ─────────────────────────────────────────────────────

/**
 * Mask PII fields before logging. Returns a copy of `obj` with sensitive
 * values replaced by `[MASKED]`.
 */
const PII_LOG_KEYS = new Set([
  'accountidentifier',
  'account_identifier',
  'accountname',
  'account_name',
  'beneficiary_account_identifier',
  'beneficiary_account_name',
]);

export function maskPiiForLog<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (PII_LOG_KEYS.has(k.toLowerCase())) {
      out[k] = '[MASKED]';
    } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = maskPiiForLog(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

// ── Key rotation utility ─────────────────────────────────────────────────────

export interface RotationResult {
  rotated: number;
  skipped: number;
  failed: number;
  errors: string[];
}

/** Read a dot-notation path. Returns the parent object and final key, or null. */
function locateField(
  record: Record<string, unknown>,
  field: string,
): { parent: Record<string, unknown>; key: string } | null {
  const parts = field.split('.');
  let parent: Record<string, unknown> = record;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = parent[parts[i]] as Record<string, unknown> | undefined | null;
    if (!next || typeof next !== 'object') return null;
    parent = next;
  }
  return { parent, key: parts[parts.length - 1] };
}

/**
 * Re-encrypt fields in place from the current key to the new key.
 *
 * For each `field` path:
 *   1. Decrypts the current value with `ENCRYPTION_KEY` (a plaintext value is used as-is).
 *   2. Re-encrypts it with `NEW_ENCRYPTION_KEY` as format "2".
 *   3. Writes the result back to the record.
 *
 * Null or undefined fields are skipped. Per-field failures are counted and
 * recorded in `errors` without stopping the batch.
 *
 * @param records - Array of DB row objects (mutated in place)
 * @param fields  - Dot-notation field paths (e.g. ['beneficiary.accountIdentifier'])
 */
export function rotateFieldEncryption<T extends Record<string, unknown>>(
  records: T[],
  fields: string[],
): RotationResult {
  const result: RotationResult = { rotated: 0, skipped: 0, failed: 0, errors: [] };

  for (const record of records) {
    for (const field of fields) {
      try {
        const located = locateField(record, field);
        if (!located) {
          result.skipped++;
          continue;
        }

        const current = located.parent[located.key] as string | undefined | null;
        if (current == null) {
          result.skipped++;
          continue;
        }

        const newRawKey = process.env.NEW_ENCRYPTION_KEY;
        if (!newRawKey) throw new Error('NEW_ENCRYPTION_KEY is not set');

        const oldKey = resolveKey('ENCRYPTION_KEY');
        const newKey = deriveKey(newRawKey);

        const plaintext = isEncrypted(current) ? decryptWithKey(current, oldKey) : current;
        located.parent[located.key] = encryptWithKey(plaintext, newKey);

        result.rotated++;
      } catch (err) {
        result.failed++;
        result.errors.push(`${field}: ${err instanceof Error ? err.message : String(err)}`);
        logger.error('field_encryption.rotation_failed', { field }, err);
      }
    }
  }

  return result;
}
