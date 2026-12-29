// review:unreviewed

import { describe, expect, it } from 'vitest';
import { type RuntimeSecretDefinition, runtimeSecrets } from '../lib/runtime-secrets';
import { fakeSecretStore } from '../tests/helpers/fake-secrets';
import { ensureSecrets } from './ensure-secrets';

/** The fixture app's runtime secret stored under `secretName`. */
function secret(secretName: string): RuntimeSecretDefinition {
  const found = runtimeSecrets.find((candidate) => candidate.secretName === secretName);
  if (!found) throw new Error(`the fixture app has no runtime secret '${secretName}'`);
  return found;
}

/** A stand-in for the app's derivation, which returns a promise as the lazily imported function does. */
const derive = async (source: string) => `derived-from:${source}`;

/** The fixture's Yjs key pair, its public key derived by the stand-in. */
function yjsPair(): RuntimeSecretDefinition[] {
  const publicKey = secret('yjs-token-public-key');
  if (!publicKey.derivedFrom) throw new Error('the fixture derives yjs-token-public-key');
  return [secret('yjs-token-private-key'), { ...publicKey, derivedFrom: { ...publicKey.derivedFrom, derive } }];
}

const cookie = secret('cookie-secret');

describe('ensureSecrets', () => {
  it('makes a fresh value for a container without one', async () => {
    const { client, writes } = fakeSecretStore({ '/runtime/cookie-secret': undefined });
    expect(await ensureSecrets({ client, secrets: [cookie], log: () => {} })).toEqual(['cookie-secret']);
    expect(Object.keys(writes)).toEqual(['/runtime/cookie-secret']);
  });

  // The app's env schema requires at least 32 characters of a generated secret
  it('makes a generated value of 32 URL-safe characters', async () => {
    const { client, writes } = fakeSecretStore({ '/runtime/cookie-secret': undefined });
    await ensureSecrets({ client, secrets: [cookie], log: () => {} });
    expect(writes['/runtime/cookie-secret']).toMatch(/^[\w-]{32}$/);
  });

  it('must not replace a value that exists', async () => {
    const { client, writes } = fakeSecretStore({ '/runtime/cookie-secret': 'kept' });
    await ensureSecrets({ client, secrets: [cookie], log: () => {} });
    expect(writes).toEqual({});
  });

  it("gives a derived secret what the named function returns for its source's value", async () => {
    const material = 'known-yjs-token-key-material-of-32-chars';
    const { client, writes } = fakeSecretStore({ '/runtime/yjs-token-private-key': material, '/runtime/yjs-token-public-key': undefined });
    await ensureSecrets({ client, secrets: yjsPair(), log: () => {} });
    expect(writes).toEqual({ '/runtime/yjs-token-public-key': await derive(material) });
  });

  it('leaves a secret whose container does not exist yet for the next run', async () => {
    const { client, writes } = fakeSecretStore({});
    expect(await ensureSecrets({ client, secrets: [cookie], log: () => {} })).toEqual([]);
    expect(writes).toEqual({});
  });

  const kept: [what: string, definition: RuntimeSecretDefinition][] = [
    ['a value that is not rotatable', { ...secret('pii-hash-secret'), rotatable: undefined }],
    ['a list of keys', { ...secret('data-encryption-key'), rotatable: 'list' }],
  ];
  it.each(kept)('must not rotate %s: the stored data it protects would become unreadable', async (_what, definition) => {
    const { client, writes } = fakeSecretStore({ [`/runtime/${definition.secretName}`]: 'kept-data-key-of-32-characters-x' });
    await ensureSecrets({ client, secrets: [definition], rotate: true, log: () => {} });
    expect(writes).toEqual({});
  });

  it('rotates a generated secret to a fresh value, and recomputes what derives from it', async () => {
    const { client, writes } = fakeSecretStore({
      '/runtime/cookie-secret': 'old',
      '/runtime/yjs-token-private-key': 'old-material-of-32-characters-xx',
      '/runtime/yjs-token-public-key': 'old-public',
    });
    await ensureSecrets({ client, secrets: [cookie, ...yjsPair()], rotate: true, log: () => {} });
    expect(writes['/runtime/cookie-secret']).not.toBe('old');
    const material = writes['/runtime/yjs-token-private-key'] ?? '';
    expect(material).not.toBe('old-material-of-32-characters-xx');
    expect(writes['/runtime/yjs-token-public-key']).toBe(await derive(material));
  });
});
