// review:unreviewed

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFetch } from '../../tests/helpers/fake-fetch';
import { createRdbClient, type RdbClient, waitForBackupReady } from './scaleway-rdb';

function client(fetch: ReturnType<typeof makeFetch>['fn']) {
  vi.stubGlobal('fetch', fetch);
  return createRdbClient({ secretKey: 'scw-secret' }, { region: 'nl-ams' });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createRdbClient', () => {
  it('finds an instance by exact name', async () => {
    const { fn, calls } = makeFetch([
      {
        method: 'GET',
        match: '/instances',
        body: { instances: [{ id: 'i-1', name: 'cella-postgres', status: 'ready' }], total_count: 1 },
      },
    ]);

    const found = await client(fn).findInstance('cella-postgres');

    expect(found).toMatchObject({ id: 'i-1', status: 'ready' });
    expect(calls[0]).toMatchObject({ url: 'https://api.scaleway.com/rdb/v1/regions/nl-ams/instances?name=cella-postgres' });
  });

  it('does not accept a prefix match for an instance name', async () => {
    // `?name=` is a filter. `cella` must never resolve to `cella-staging`.
    const { fn } = makeFetch([
      {
        method: 'GET',
        match: '/instances',
        body: { instances: [{ id: 'i-2', name: 'cella-postgres-staging', status: 'ready' }], total_count: 1 },
      },
    ]);

    expect(await client(fn).findInstance('cella-postgres')).toBeUndefined();
  });

  it('creates a backup at the region root, not under the instance', async () => {
    const { fn, calls } = makeFetch([{ method: 'POST', match: '/backups', body: { id: 'bk-1', status: 'creating' } }]);

    await client(fn).createBackup({ instanceId: 'i-1', databaseName: 'cella', name: 'pre-reset', expiresAt: '2026-07-24T00:00:00Z' });

    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.scaleway.com/rdb/v1/regions/nl-ams/backups',
      body: { instance_id: 'i-1', database_name: 'cella', name: 'pre-reset', expires_at: '2026-07-24T00:00:00Z' },
    });
  });

  it('deletes an endpoint at the region root, not under the instance', async () => {
    const { fn, calls } = makeFetch([{ method: 'DELETE', match: '/endpoints/', status: 204 }]);

    await client(fn).deleteEndpoint('ep-1');

    expect(calls[0]).toMatchObject({ method: 'DELETE', url: 'https://api.scaleway.com/rdb/v1/regions/nl-ams/endpoints/ep-1' });
  });
});

describe('waitForBackupReady', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const stub = (statuses: string[]): RdbClient =>
    ({
      getBackup: vi.fn(async () => ({ id: 'bk-1', name: 'pre-reset', database_name: 'cella', status: statuses.shift() ?? 'ready' })),
    }) as unknown as RdbClient;

  it('polls until the backup reports ready', async () => {
    const client = stub(['creating', 'creating', 'ready']);

    const pending = waitForBackupReady(client, 'bk-1');
    await vi.advanceTimersByTimeAsync(6_000);
    const backup = await pending;

    expect(backup.status).toBe('ready');
    expect(client.getBackup).toHaveBeenCalledTimes(3);
  });

  it('throws on an errored backup instead of waiting out the timeout', async () => {
    await expect(waitForBackupReady(stub(['error']), 'bk-1')).rejects.toThrow(/failed/);
  });

  it('throws once the deadline passes: the delete must not proceed on a stuck backup', async () => {
    const client = stub(Array(50).fill('creating'));

    const failure = waitForBackupReady(client, 'bk-1', { timeoutMs: 10_000 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await failure).toMatchObject({ message: expect.stringMatching(/not ready after 10s \(status: creating\)/) });
  });
});
