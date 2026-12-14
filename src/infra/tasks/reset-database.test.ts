// review status:unreviewed

import { describe, expect, it, vi } from 'vitest';
import type { RdbBackup, RdbDatabase, RdbInstance } from '../lib/scaleway/scaleway-rdb';
import { backupName, type ResetClient, type ResetDatabasePlan, ResetIrrecoverableError, rebuildSteps, sequenceDatabaseReset } from './reset-database';

const instance: RdbInstance = { id: 'inst-1', name: 'cella-postgres', status: 'ready' };
const databases: RdbDatabase[] = [{ name: 'cella' }, { name: 'rdb' }];
const backup: RdbBackup = { id: 'bk-1', name: 'pre-reset-cella', status: 'ready', database_name: 'cella' };

/** A client whose calls all succeed, recording their order into `calls`, and the plan a reset runs on it. */
function makeReset(overrides: Partial<ResetClient> = {}, confirm: ResetDatabasePlan['confirm'] = vi.fn(async () => true)) {
  const calls: string[] = [];
  const client: ResetClient = {
    findInstance: vi.fn(async () => {
      calls.push('findInstance');
      return instance;
    }),
    listDatabases: vi.fn(async () => {
      calls.push('listDatabases');
      return databases;
    }),
    createBackup: vi.fn(async () => {
      calls.push('createBackup');
      return { ...backup, status: 'creating' };
    }),
    getBackup: vi.fn(async () => {
      calls.push('getBackup');
      return backup;
    }),
    deleteDatabase: vi.fn(async () => {
      calls.push('deleteDatabase');
    }),
    createDatabase: vi.fn(async () => {
      calls.push('createDatabase');
      return { name: 'cella' };
    }),
    setPrivilege: vi.fn(async (_i: string, _d: string, user: string) => {
      calls.push(`setPrivilege:${user}`);
    }),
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
    confirm: async (target) => {
      calls.push('confirm');
      return confirm(target);
    },
    log: () => {},
  };
  return { client, plan, calls, run: () => sequenceDatabaseReset(client, plan) };
}

describe('sequenceDatabaseReset', () => {
  it('backs up before deleting, then recreates and re-grants every role', async () => {
    const { run, calls } = makeReset();

    const result = await run();

    // Order is the safety property: confirm and a ready backup both precede the delete.
    expect(calls).toEqual([
      'findInstance',
      'listDatabases',
      'confirm',
      'createBackup',
      'getBackup',
      'deleteDatabase',
      'createDatabase',
      'setPrivilege:admin_role',
      'setPrivilege:runtime_role',
    ]);
    expect(result).toMatchObject({ instanceId: 'inst-1', backupId: 'bk-1', granted: ['admin_role', 'runtime_role'] });
  });

  it('destroys nothing when the operator declines', async () => {
    const { client, run, calls } = makeReset(
      {},
      vi.fn(async () => false),
    );

    const result = await run();

    expect(result.aborted).toBe('declined');
    expect(calls).not.toContain('createBackup');
    expect(calls).not.toContain('deleteDatabase');
    expect(client.deleteDatabase).not.toHaveBeenCalled();
  });

  it('never deletes when the backup fails to become ready', async () => {
    const { client, run } = makeReset({ getBackup: vi.fn(async () => ({ ...backup, status: 'error' })) });

    await expect(run()).rejects.toThrow(/Backup bk-1 failed/);
    expect(client.deleteDatabase).not.toHaveBeenCalled();
  });

  it('refuses an unknown instance before touching anything', async () => {
    const { client, run, calls } = makeReset({ findInstance: vi.fn(async () => undefined) });

    await expect(run()).rejects.toThrow(/No managed database instance named 'cella-postgres'/);
    expect(calls).not.toContain('confirm');
    expect(client.deleteDatabase).not.toHaveBeenCalled();
  });

  it('refuses an instance that is not ready', async () => {
    const { run, calls } = makeReset({ findInstance: vi.fn(async () => ({ ...instance, status: 'backuping' })) });

    await expect(run()).rejects.toThrow(/is 'backuping', not 'ready'/);
    expect(calls).not.toContain('confirm');
  });

  it('resumes a reset that stopped after its delete: the missing database is made again and granted, after the typed confirmation', async () => {
    const confirm = vi.fn(async () => true);
    const { run, calls } = makeReset({ listDatabases: vi.fn(async () => [{ name: 'rdb' }]) }, confirm);

    const result = await run();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ resumed: true, databases: [{ name: 'rdb' }] }));
    expect(calls.filter((call) => call === 'createBackup' || call === 'deleteDatabase')).toEqual([]);
    expect(result.granted).toEqual(['admin_role', 'runtime_role']);
  });

  it('shows the operator the exact token and every database on the instance', async () => {
    const confirm = vi.fn(async () => true);
    const { run } = makeReset({}, confirm);

    await run();

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ token: 'cella@cella-postgres', instanceId: 'inst-1', databases: databases }));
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

describe('rebuildSteps', () => {
  it('names the step a machine with no login allows: a reboot runs the migrate companion; no worker restart', () => {
    const steps = rebuildSteps('cella');

    expect(steps).toContain('Reboot the backend machine');
    expect(steps).not.toContain('docker compose');
    // The slot is re-ensured on every retry, so a restart would be cargo cult.
    expect(steps).toMatch(/no restart/i);
  });
});

describe('backupName', () => {
  it('stamps the backup so the list sorts chronologically', () => {
    expect(backupName('cella', new Date('2026-07-17T13:45:12.345Z'))).toBe('pre-reset-cella-20260717-1345');
  });

  it('names the database it belongs to, so a multi-database instance stays legible', () => {
    expect(backupName('cella_staging', new Date('2026-01-02T03:04:05.000Z'))).toBe('pre-reset-cella_staging-20260102-0304');
  });
});
