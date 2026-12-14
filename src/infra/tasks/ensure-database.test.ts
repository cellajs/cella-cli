// review:unreviewed

import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatPostgresUrl } from '../lib/postgres-url';
import type { RuntimeSecretDefinition } from '../lib/runtime-secrets';
import type { RdbPrivilege } from '../lib/scaleway/scaleway-rdb';
import { engineFolder } from '../lib/scaleway/secret-paths';
import { type DatabaseLogin, postgresRoleNames } from '../lib/stores';
import { fakeSecretStore } from '../tests/helpers/fake-secrets';
import { type EnsureDatabaseRdb, type EnsureDatabaseSecrets, ensureDatabase, generateRolePassword } from './ensure-database';

/** Where ensure-database keeps each role's password. */
const adminKept = `${engineFolder}db-password-admin`;
const runtimeKept = `${engineFolder}db-password-runtime`;
const yjsKept = `${engineFolder}db-password-yjs`;
const everyRole = Object.values(postgresRoleNames);
const endpoint = { instanceId: 'inst', privateIp: '10.0.0.9', port: '5432', databaseName: 'app' };

/** A login and a connection string a case adds to what the fixture description declares. */
const declared = vi.hoisted(() => ({ logins: [] as DatabaseLogin[], definitions: [] as RuntimeSecretDefinition[] }));
vi.mock('../lib/scaleway/db-privileges', async (original) => {
  const actual = await original<typeof import('../lib/scaleway/db-privileges')>();
  return { ...actual, databaseLogins: () => [...actual.databaseLogins(), ...declared.logins] };
});
vi.mock('../lib/runtime-secrets', async (original) => {
  const actual = await original<typeof import('../lib/runtime-secrets')>();
  return { ...actual, databaseRuntimeSecrets: () => [...actual.databaseRuntimeSecrets(), ...declared.definitions] };
});

afterEach(() => {
  declared.logins = [];
  declared.definitions = [];
});

/** The password this run kept at `path`: a role's fresh one. */
function kept(writes: Record<string, string>, path: string): string {
  const password = writes[path];
  if (password === undefined) throw new Error(`no password was kept at ${path}`);
  return password;
}

const dsn = (role: keyof typeof postgresRoleNames, password: string, ip = endpoint.privateIp) =>
  formatPostgresUrl(postgresRoleNames[role], password, ip, 5432, 'app');

/** The database API as a fake: the users that exist and the privileges they hold; every call recorded. */
function fakeRdb(users: string[], privileges: RdbPrivilege[] = []) {
  const calls: string[] = [];
  const rdb: EnsureDatabaseRdb = {
    listUsers: async () => users.map((name) => ({ name })),
    listPrivileges: async () => privileges,
    createUser: async (_instance, user) => {
      calls.push(`create ${user.name} admin=${user.isAdmin}`);
    },
    setUserPassword: async (_instance, name) => {
      calls.push(`password ${name}`);
    },
    setPrivilege: async (_instance, database, user, permission) => {
      calls.push(`privilege ${user} ${database} ${permission}`);
    },
  };
  return { rdb, calls };
}

const run = (rdb: EnsureDatabaseRdb, secrets: EnsureDatabaseSecrets, overrides: Partial<Parameters<typeof ensureDatabase>[0]> = {}) =>
  ensureDatabase({ rdb, secrets, endpoint, log: () => {}, ...overrides });

describe('ensureDatabase', () => {
  it('makes the roles of a fresh database: only the migration role is a Scaleway admin, and only it takes `all`', async () => {
    const { client: secrets, writes } = fakeSecretStore({ '/runtime/database-url-runtime': undefined, '/runtime/database-url-cdc': undefined });
    const { rdb, calls } = fakeRdb([]);
    await run(rdb, secrets);
    expect(calls.filter((call) => call.startsWith('create'))).toEqual([
      `create ${postgresRoleNames.admin} admin=true`,
      `create ${postgresRoleNames.runtime} admin=false`,
      `create ${postgresRoleNames.yjs} admin=false`,
    ]);
    expect(calls.filter((call) => call.startsWith('privilege'))).toEqual([
      `privilege ${postgresRoleNames.admin} app all`,
      `privilege ${postgresRoleNames.runtime} app readonly`,
      `privilege ${postgresRoleNames.yjs} app readonly`,
    ]);

    expect(writes['/runtime/database-url-runtime']).toBe(dsn('runtime', kept(writes, runtimeKept)));
    expect(writes['/runtime/database-url-cdc']).toBe(dsn('admin', kept(writes, adminKept)));
  });

  it('must not grant a role that holds a privilege: on a migrated database a level set again covers every table', async () => {
    const { client: secrets } = fakeSecretStore({ [adminKept]: 'adm-pw', [runtimeKept]: 'run-pw' });
    // A database an earlier engine made: no relay role yet, and a runtime role whose level reads `custom`.
    const { rdb, calls } = fakeRdb(
      [postgresRoleNames.admin, postgresRoleNames.runtime],
      [
        { database_name: 'app', user_name: postgresRoleNames.admin, permission: 'none' },
        { database_name: 'app', user_name: postgresRoleNames.runtime, permission: 'custom' },
      ],
    );
    const mismatches = await run(rdb, secrets);
    expect(calls.filter((call) => call.startsWith('privilege'))).toEqual([
      `privilege ${postgresRoleNames.admin} app all`,
      `privilege ${postgresRoleNames.yjs} app readonly`,
    ]);
    expect(mismatches).toEqual([]);
  });

  it('reports a role that holds a level broader than its own', async () => {
    const { client: secrets } = fakeSecretStore({ [adminKept]: 'adm-pw', [runtimeKept]: 'run-pw', [yjsKept]: 'yjs-pw' });
    const { rdb } = fakeRdb(everyRole, [
      { database_name: 'app', user_name: postgresRoleNames.admin, permission: 'all' },
      { database_name: 'app', user_name: postgresRoleNames.runtime, permission: 'all' },
      { database_name: 'app', user_name: postgresRoleNames.yjs, permission: 'readonly' },
    ]);
    expect(await run(rdb, secrets)).toEqual([`database privilege ${postgresRoleNames.runtime} on app: live 'all', expected one of readonly/custom`]);
  });

  it('rewrites a connection string that names another endpoint', async () => {
    const { client: secrets, writes } = fakeSecretStore({
      [adminKept]: 'adm-pw',
      [runtimeKept]: 'run-pw',
      [yjsKept]: 'yjs-pw',
      '/runtime/database-url-runtime': dsn('runtime', 'run-pw', '10.0.0.1'),
    });
    await run(fakeRdb(everyRole).rdb, secrets);
    expect(writes).toEqual({ '/runtime/database-url-runtime': dsn('runtime', 'run-pw') });
  });

  it('gives a role that exists a fresh password only when the engine folder keeps none', async () => {
    const { client: secrets } = fakeSecretStore({ [adminKept]: 'adm-pw' });
    const { rdb, calls } = fakeRdb([postgresRoleNames.admin, postgresRoleNames.runtime]);
    await run(rdb, secrets);
    expect(calls.filter((call) => call.startsWith('password'))).toEqual([`password ${postgresRoleNames.runtime}`]);
  });

  it('rotates: a fresh password on every live role, kept and written into every connection string', async () => {
    const { client: secrets, writes } = fakeSecretStore({
      [adminKept]: 'adm-pw',
      [runtimeKept]: 'run-pw',
      [yjsKept]: 'yjs-pw',
      '/runtime/database-url-runtime': dsn('runtime', 'run-pw'),
      '/runtime/database-url-cdc': dsn('admin', 'adm-pw'),
      '/runtime/database-url-yjs': dsn('yjs', 'yjs-pw'),
    });
    const { rdb, calls } = fakeRdb(everyRole);
    await run(rdb, secrets, { rotate: true });
    expect(calls.filter((call) => call.startsWith('password'))).toEqual(everyRole.map((name) => `password ${name}`));
    const admin = kept(writes, adminKept);
    expect(admin).not.toBe('adm-pw');
    expect(writes['/runtime/database-url-runtime']).toBe(dsn('runtime', kept(writes, runtimeKept)));
    expect(writes['/runtime/database-url-cdc']).toBe(dsn('admin', admin));
    expect(writes['/runtime/database-url-yjs']).toBe(dsn('yjs', kept(writes, yjsKept)));
  });

  it('must not keep a password the role never got: a failed role update leaves the engine folder as it was', async () => {
    const { client: secrets, writes } = fakeSecretStore({ [adminKept]: 'adm-pw', [runtimeKept]: 'run-pw' });
    const { rdb } = fakeRdb([postgresRoleNames.admin, postgresRoleNames.runtime]);
    rdb.setUserPassword = async () => {
      throw new Error('400 from the database API');
    };
    await expect(run(rdb, secrets, { rotate: true })).rejects.toThrow(/400/);
    expect(writes).toEqual({});
  });

  it('addresses the instance by its uuid, as the database API takes it, when the store output names its region', async () => {
    const { client: secrets } = fakeSecretStore({});
    const instances: string[] = [];
    const { rdb } = fakeRdb([]);
    rdb.listUsers = async (instance) => {
      instances.push(instance);
      return [];
    };
    await run(rdb, secrets, { endpoint: { ...endpoint, instanceId: 'nl-ams/inst-uuid' } });
    expect(instances).toEqual(['inst-uuid']);
  });

  it("makes an app's login as the engine's own: no Scaleway admin, its level, its password kept by its key and its connection string", async () => {
    const telemetry: DatabaseLogin = { name: 'telemetry_writer', level: 'readwrite', key: 'telemetry-writer', isAdmin: false };
    const telemetryUrl = {
      id: 'databaseUrlTelemetry',
      secretName: 'database-url-telemetry',
      description: 'telemetry writer',
      envVar: 'DATABASE_URL_TELEMETRY',
      required: true,
      valueSource: 'engine',
      generation: 'manual',
      secret: true,
      services: ['ingest'],
      database: { login: telemetry.name },
    } satisfies RuntimeSecretDefinition;
    const { client: secrets, writes } = fakeSecretStore({ '/runtime/database-url-telemetry': undefined });
    const { rdb, calls } = fakeRdb([]);
    declared.logins = [telemetry];
    declared.definitions = [telemetryUrl];
    await run(rdb, secrets);
    expect(calls).toContain('create telemetry_writer admin=false');
    expect(calls).toContain('privilege telemetry_writer app readwrite');
    const password = kept(writes, `${engineFolder}db-password-telemetry-writer`);
    expect(writes['/runtime/database-url-telemetry']).toBe(formatPostgresUrl('telemetry_writer', password, endpoint.privateIp, 5432, 'app'));
  });

  it('makes passwords the database API accepts: every required class, and URL-safe', () => {
    for (let n = 0; n < 200; n++) {
      const password = generateRolePassword();
      expect(password).toMatch(/^[A-Za-z0-9._~-]{32}$/);
      for (const required of [/[0-9]/, /[A-Z]/, /[a-z]/, /[._~-]/]) expect(password).toMatch(required);
    }
  });
});
