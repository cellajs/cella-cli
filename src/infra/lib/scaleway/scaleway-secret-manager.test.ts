// review:unreviewed

import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeFetch } from '../../tests/helpers/fake-fetch';
import { createSecretManagerClient } from './scaleway-secret-manager';

const auth = { secretKey: 'caller-secret' };
const baseOptions = { region: 'nl-ams', projectId: 'proj-1' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSecretManagerClient', () => {
  it('finds an existing container when stored path has no trailing slash but lookup uses one', async () => {
    // Regression: Scaleway normalizes `/demo-production/` → `/demo-production`
    // on store. A re-run that looks up with the trailing slash must still find
    // the container, otherwise ensureSecret POSTs a duplicate (400).
    const { fn, calls } = makeFetch([
      {
        method: 'GET',
        match: '/secret-manager/v1beta1/regions/nl-ams/secrets?',
        body: { secrets: [{ id: 'secret-9', name: 'vm-reader-key', path: '/demo-production' }], total_count: 1 },
      },
    ]);
    vi.stubGlobal('fetch', fn);

    const client = createSecretManagerClient(auth, baseOptions);
    const secret = await client.getSecretByName('vm-reader-key', '/demo-production/');

    expect(secret?.id).toBe('secret-9');
    // A container scheduled for deletion is never found.
    expect(calls[0]?.url).toContain('scheduled_for_deletion=false');
  });
});

describe('listSecrets pages', () => {
  it('must not stop at the first page: the move and every folder listing read the whole project', async () => {
    const { fn, calls } = makeFetch([
      { method: 'GET', match: 'page=1', body: { secrets: [{ id: 's-1', name: 'one', path: '/backend' }], total_count: 2 } },
      { method: 'GET', match: 'page=2', body: { secrets: [{ id: 's-2', name: 'two', path: '/cella-production/jobs' }], total_count: 2 } },
    ]);
    vi.stubGlobal('fetch', fn);
    const client = createSecretManagerClient(auth, baseOptions);
    expect((await client.listSecrets()).map((secret) => secret.id)).toEqual(['s-1', 's-2']);
    expect(calls).toHaveLength(2);
  });
});

describe('listSecretsUnder prefix boundaries', () => {
  it("'/p' matches '/p' and '/p/x' but never the sibling '/p2' (REQ-8 subtree semantics)", async () => {
    const { fn } = makeFetch([
      {
        method: 'GET',
        match: '/secret-manager/v1beta1/regions/nl-ams/secrets?',
        body: {
          secrets: [
            { id: 's-root', name: 'at-root', path: '/p' },
            { id: 's-child', name: 'child', path: '/p/handoff' },
            { id: 's-sibling', name: 'sibling', path: '/p2' },
            { id: 's-sibling-child', name: 'sibling-child', path: '/p2/handoff' },
          ],
          total_count: 4,
        },
      },
    ]);
    vi.stubGlobal('fetch', fn);
    const client = createSecretManagerClient(auth, baseOptions);
    const under = await client.listSecretsUnder('/p');
    expect(under.map((secret) => secret.id).sort()).toEqual(['s-child', 's-root']);
  });
});
