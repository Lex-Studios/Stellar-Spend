/**
 * Lightweight message lookup over the bundled English catalog.
 *
 * Keys may be dotted paths (`bank.field.account.label`). A missing key
 * resolves to the key itself so the UI degrades visibly instead of crashing.
 */
import en from './locales/en';

type Catalog = Record<string, unknown>;

function lookup(catalog: Catalog, key: string): string | undefined {
  let cursor: unknown = catalog;
  for (const part of key.split('.')) {
    if (cursor === null || typeof cursor !== 'object' || !(part in cursor)) {
      return undefined;
    }
    cursor = (cursor as Catalog)[part];
  }
  return typeof cursor === 'string' ? cursor : undefined;
}

function interpolate(message: string, values?: Record<string, string | number>): string {
  if (!values) return message;
  return message.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

export function hasMessage(key: string): boolean {
  return lookup(en as unknown as Catalog, key) !== undefined;
}

export function getMessage(key: string): string | undefined {
  return lookup(en as unknown as Catalog, key);
}

export function translate(key: string, values?: Record<string, string | number>): string {
  const message = getMessage(key) ?? key;
  return interpolate(message, values);
}

export const t = translate;
