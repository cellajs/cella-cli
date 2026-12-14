// review:unreviewed

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RuntimeSecretDefinition } from '../lib/runtime-secrets';
import { ensureSecrets } from '../tasks/ensure-secrets';
import { appendValues, readValues, valuesSecretClient } from './values';

/** A runtime secret of the backend, named by its id. */
function secret(fields: Pick<RuntimeSecretDefinition, 'id' | 'envVar' | 'valueSource'> & Partial<RuntimeSecretDefinition>): RuntimeSecretDefinition {
  return { secretName: fields.id, description: fields.id, required: true, generation: 'manual', secret: true, services: ['backend'], ...fields };
}

const definitions = [
  secret({ id: 'signing-key', envVar: 'SIGNING_KEY', valueSource: 'engine', generation: 'random' }),
  secret({
    id: 'signing-public-key',
    envVar: 'SIGNING_PUBLIC_KEY',
    valueSource: 'engine',
    derivedFrom: { secretId: 'signing-key', reference: 'derive.ts#publicKey', derive: (source) => `public-of:${source}` },
  }),
  secret({ id: 'smtp-password', envVar: 'SMTP_PASSWORD', valueSource: 'operator' }),
  secret({ id: 'database-url', envVar: 'DATABASE_URL', valueSource: 'engine', database: { login: 'runtime_role' } }),
];

describe('valuesSecretClient', () => {
  it('lets ensureSecrets make the generated and derived values once, and leaves the operator and the database theirs', async () => {
    const values = new Map([['SMTP_PASSWORD', 'operator-set']]);
    const first = valuesSecretClient(values, definitions);
    const made = await ensureSecrets({ client: first, secrets: definitions, log: () => {} });
    expect(made).toEqual(['signing-key', 'signing-public-key']);
    const signingKey = first.written().get('SIGNING_KEY');
    expect(signingKey).toMatch(/^[\w-]{32}$/);
    expect(first.written()).toEqual(
      new Map([
        ['SIGNING_KEY', signingKey],
        ['SIGNING_PUBLIC_KEY', `public-of:${signingKey}`],
      ]),
    );
    expect(values.get('SMTP_PASSWORD')).toBe('operator-set');
    expect(values.has('DATABASE_URL')).toBe(false);

    const second = valuesSecretClient(values, definitions);
    expect(await ensureSecrets({ client: second, secrets: definitions, log: () => {} })).toEqual([]);
    expect(second.written().size).toBe(0);
  });
});

describe('the values file', () => {
  let path: string;
  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), 'host-values-')), 'values.env');
  });
  afterEach(() => rmSync(join(path, '..'), { recursive: true, force: true }));

  it("keeps the operator's lines and reads a value as written: a `#` or a quote is part of it", () => {
    // The operator's last line ends without a newline
    const operator = `# The operator's own\nMAIL_SENDER=a#b "c=d"\nSENTRY_DSN=`;
    writeFileSync(path, operator);
    appendValues(path, new Map([['SIGNING_KEY', 'abc-DEF_123']]));
    expect(readFileSync(path, 'utf8').startsWith(`${operator}\n`)).toBe(true);
    expect(readValues(path)).toEqual(
      new Map([
        ['MAIL_SENDER', 'a#b "c=d"'],
        ['SIGNING_KEY', 'abc-DEF_123'],
      ]),
    );
  });

  it('refuses to append a value that would start a line of its own', () => {
    writeFileSync(path, 'MAIL_SENDER=kept\n');
    expect(() => appendValues(path, new Map([['SIGNING_KEY', 'abc\nADMIN_EMAIL=someone@else.example']]))).toThrow('SIGNING_KEY');
    expect(readFileSync(path, 'utf8')).toBe('MAIL_SENDER=kept\n');
  });

  it.each([
    ['a name with two values', 'COOKIE_SECRET=s3cr3t-one\nCOOKIE_SECRET=s3cr3t-two\n', ':2'],
    ['a line that is no NAME=value', 'COOKIE_SECRET=s3cr3t-one\nexport TOKEN: hunter2\n', ':2'],
    ['a value in quotes', 'COOKIE_SECRET="s3cr3t-one"\n', ':1'],
  ])('refuses %s, naming the line without its text', (_, text, line) => {
    writeFileSync(path, text);
    expect(() => readValues(path)).toThrow(line);
    expect(() => readValues(path)).not.toThrow(/s3cr3t|hunter2/);
  });
});
