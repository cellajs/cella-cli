// review:unreviewed

import { describe, expect, it, vi } from 'vitest';
import type { RdbBackup, RdbDatabase, RdbInstance } from '../lib/scaleway/scaleway-rdb';
import { type ResetClient, type ResetDatabasePlan, ResetIrrecoverableError, sequenceDatabaseReset } from './reset-database';

const instance: RdbInstance = { id: 'inst-1', name: 'cella-postgres', status: 'ready' };
const databases: RdbDatabase[] = [{ name: 'cella' }, { name: 'rdb' }];
const backup: RdbBackup = { id: 'bk-1', name: 'pre-reset-cella', status: 'ready', database_name: 'cella' };

/** A client whose calls all succeed, and the plan a reset runs on it. */
function makeReset(overrides: Partial<ResetClient> = {}, confirm: ResetDatabasePlan['confirm'] = vi.fn(async () => true)) {
  const client: ResetClient = {
    findInstance: vi.fn(async () => instance),
    listDatabases: vi.fn(async () => databases),
    createBackup: vi.fn(async () => ({ ...backup, status: 'creating' })),
    getBackup: vi.fn(async () => backup),
    deleteDatabase: vi.fn(async () => {}),
    createDatabase: vi.fn(async () => ({ name: 'cella' })),
    setPrivilege: vi.fn(async () => {}),
    ...overrides,
  };
  const plan: ResetDatabasePlan = {
    instanceName: 'cella-postgres',
    databaseName: 'cella',
    grants: [
      { user: 'admin_role', level: 'all' },
      { user: 'runtime_role', level: 'readonly' },
    ],
    backupName: 'pre-reset-cella',
    backupExpiresAt: '2026-12-21T00:00:00.000Z',
    confirm,
    log: () => {},
  };
  return { client, run: () => sequenceDatabaseReset(client, plan) };
}

describe('sequenceDatabaseReset', () => {
  it('destroys nothing when the operator declines', async () => {
    const { client, run } = makeReset(
      {},
      vi.fn(async () => false),
    );

    const result = await run();

    expect(result.aborted).toBe('declined');
    expect(client.createBackup).not.toHaveBeenCalled();
    expect(client.deleteDatabase).not.toHaveBeenCalled();
  });

  it('never deletes when the backup fails to become ready', async () => {
    const { client, run } = makeReset({ getBackup: vi.fn(async () => ({ ...backup, status: 'error' })) });

    await expect(run()).rejects.toThrow(/Backup bk-1 failed/);
    expect(client.deleteDatabase).not.toHaveBeenCalled();
  });

  it('resumes a reset that stopped after its delete: the missing database is made again and granted, after the typed confirmation', async () => {
    const confirm = vi.fn(async () => true);
    const { client, run } = makeReset({ listDatabases: vi.fn(async () => [{ name: 'rdb' }]) }, confirm);

    const result = await run();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ resumed: true, databases: [{ name: 'rdb' }] }));
    expect(client.createBackup).not.toHaveBeenCalled();
    expect(client.deleteDatabase).not.toHaveBeenCalled();
    expect(result.granted).toEqual(['admin_role', 'runtime_role']);
  });

  it('surfaces the backup id when the database is gone and cannot be rebuilt', async () => {
    const { run } = makeReset({
      createDatabase: vi.fn(async () => {
        throw new Error('quota exceeded');
      }),
    });

    // The one unrecoverable window: deleted, not recreated. The error must carry the way back.
    const error = await run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ResetIrrecoverableError);
    expect(error).toMatchObject({ backupId: 'bk-1', instanceId: 'inst-1', databaseName: 'cella' });
    expect((error as Error).message).toMatch(/quota exceeded/);
  });

  it('treats a failed re-grant as unrecoverable: an ungranted database is an outage', async () => {
    const { run } = makeReset({
      setPrivilege: vi.fn(async (_i: string, _d: string, user: string) => {
        if (user === 'runtime_role') throw new Error('boom');
      }),
    });

    const error = await run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ResetIrrecoverableError);
    expect((error as ResetIrrecoverableError).backupId).toBe('bk-1');
  });

  it('keeps a failed delete a plain error: nothing was destroyed', async () => {
    const { run } = makeReset({
      deleteDatabase: vi.fn(async () => {
        throw new Error('403 forbidden');
      }),
    });

    const error = await run().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ResetIrrecoverableError);
    expect((error as Error).message).toMatch(/Failed to delete 'cella'.*403 forbidden/);
  });
});
