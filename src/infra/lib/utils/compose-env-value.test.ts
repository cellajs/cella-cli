// review:unreviewed

import { describe, expect, it } from 'vitest';
import { envFileFault } from './compose-env-value';

describe('envFileFault', () => {
  it('accepts a single-line value', () => {
    expect(envFileFault('postgres://user:pass@host:5432/db')).toBeUndefined();
    // base64 of a multi-line PEM is single-line and therefore deliverable.
    expect(envFileFault('LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t')).toBeUndefined();
  });

  it('rejects a value containing a newline (raw multi-line PEM)', () => {
    const pem = '-----BEGIN CERTIFICATE-----\nMIIB...\n-----END CERTIFICATE-----';
    expect(envFileFault(pem)).toBe('multiline');
  });

  it('rejects a value containing a carriage return', () => {
    expect(envFileFault('value\rmore')).toBe('multiline');
  });

  it('rejects a value holding a single quote, which would end the quote the composer writes around it', () => {
    expect(envFileFault("ab'cd")).toBe('quote');
  });

  it('rejects a value that ends in a backslash, which Compose reads with the closing quote as an escaped quote', () => {
    expect(envFileFault('abc\\')).toBe('quote');
  });

  it('rejects an empty value', () => {
    expect(envFileFault('')).toBe('empty');
  });
});
