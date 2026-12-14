// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { formatPostgresUrl } from '../lib/postgres-url';
import type { RuntimeSecretDefinition } from '../lib/runtime-secrets';
import { engineLogins } from '../lib/scaleway/db-privileges';
import type { RdbPrivilege } from '../lib/scaleway/scaleway-rdb';
import type { SecretManagerSecret } from '../lib/scaleway/scaleway-secret-manager';
import { engineFolder } from '../lib/scaleway/secret-paths';
import { type DatabaseLogin, postgresRoleNames } from '../lib/stores';
import { type EnsureDatabaseRdb, type EnsureDatabaseSecrets, ensureDatabase, generateRolePassword } from './ensure-database';

/** Where ensure-database keeps each role's password. */
const adminKept = `${engineFolder}db-password-admin`;
const runtimeKept = `${engineFolder}db-password-runtime`;
const yjsKept = `${engineFolder}db-password-yjs`;
const everyRole = Object.values(postgresRoleNames);
const endpoint = { instanceId: 'inst', privateIp: '10.0.0.9', port: '5432', databaseName: 'app' };
const definitions = [
  { id: 'databaseUrlRuntime', secretName: 'database-url-runtime', services: ['backend'], database: { login: postgresRoleNames.runtime } },
  { id: 'databaseUrlAdmin', secretName: 'database-url-admin', services: ['backend'], database: { login: postgresRoleNames.admin } },
  { id: 'databaseUrlCdc', secretName: 'database-url-cdc', services: ['cdc'], database: { login: postgresRoleNames.admin } },
  { id: 'databaseUrlYjs', secretName: 'database-url-yjs', services: ['yjs'], database: { login: postgresRoleNames.yjs } },
] as unknown as RuntimeSecretDefinition[];
const dsn = (role: keyof typeof postgresRoleNames, password: string, ip = endpoint.privateIp) =>
  formatPostgresUrl(postgresRoleNames[role], password, ip, 5432, 'app');

/** Secret Manager as a fake: `path + name` → latest value, or undefined for an empty container; writes recorded. */
function fakeSecrets(store: Record<string, string | undefined>) {
  const writes: Record<string, string> = {};
  const secrets: EnsureDatabaseSecrets = {
    getSecretByName: async (name, path) =>
      `${path}${name}` in store
        ? ({ id: `${path}${name}`, name, path, version_count: store[`${path}${name}`] === undefined ? 0 : 1 } as SecretManagerSecret)
        : undefined,
    accessLatestValue: async (id) => store[id] ?? '',
    ensureSecret: async (input) => {
      store[`${input.path}${input.name}`] = undefined;
      return { id: `${input.path}${input.name}`, name: input.name, path: input.path };
    },
    putSecretValue: async (input) => {
      writes[input.secretId] = input.value;
      store[input.secretId] = input.value;
      return { revision: 1, secret_id: input.secretId };
    },
  };
  return { secrets, writes };
}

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

const run = (rdb: EnsureDatabaseRdb, secrets: EnsureDatabaseSecrets, ip = endpoint.privateIp) =>
  ensureDatabase({
    rdb,
    secrets,
    endpoint: { ...endpoint, privateIp: ip },
    definitions,
    generate: () => 'fresh',
    log: () => {},
  });

describe('ensureDatabase', () => {
  it('makes the roles of a fresh database: only the migration role is a Scaleway admin, and only it takes `all`', async () => {
    const { secrets, writes } = fakeSecrets({ '/runtime/database-url-runtime': undefined, '/runtime/database-url-cdc': undefined });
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

    expect(writes['/runtime/database-url-runtime']).toBe(dsn('runtime', 'fresh'));
    expect(writes['/runtime/database-url-cdc']).toBe(dsn('admin', 'fresh'));
  });

  it('must not grant a role that holds a privilege: on a migrated database a level set again covers every table', async () => {
    const { secrets } = fakeSecrets({ [adminKept]: 'adm-pw', [runtimeKept]: 'run-pw' });
    // A database an earlier engine made: no relay role yet, and a runtime role whose level reads `custom`.
    const { rdb, calls } = fakeRdb(
      [postgresRoleNames.admin, postgresRoleNames.runtime],
      [
        { database_name: 'app', user_name: postgresRoleNames.admin, permission: 'none' },
        { database_name: 'app', user_name: postgresRoleNames.runtime, permission: 'custom' },
      ],
    );
    await run(rdb, secrets);
    expect(calls.filter((call) => call.startsWith('privilege'))).toEqual([
      `privilege ${postgresRoleNames.admin} app all`,
      `privilege ${postgresRoleNames.yjs} app readonly`,
    ]);
  });

  it('rewrites a connection string that names another endpoint', async () => {
    const { secrets, writes } = fakeSecrets({
      [adminKept]: 'adm-pw',
      [runtimeKept]: 'run-pw',
      [yjsKept]: 'yjs-pw',
      '/runtime/database-url-runtime': dsn('runtime', 'run-pw', '10.0.0.1'),
    });
    await run(fakeRdb(everyRole).rdb, secrets);
    expect(writes).toEqual({ '/runtime/database-url-runtime': dsn('runtime', 'run-pw') });
  });

  it('gives a role that exists a fresh password only when the engine folder keeps none', async () => {
    const { secrets } = fakeSecrets({ [adminKept]: 'adm-pw' });
    const { rdb, calls } = fakeRdb([postgresRoleNames.admin, postgresRoleNames.runtime]);
    await run(rdb, secrets);
    expect(calls.filter((call) => call.startsWith('password'))).toEqual([`password ${postgresRoleNames.runtime}`]);
  });

  it('rotates: a fresh password on every live role, kept and written into every connection string', async () => {
    const { secrets, writes } = fakeSecrets({
      [adminKept]: 'adm-pw',
      [runtimeKept]: 'run-pw',
      [yjsKept]: 'yjs-pw',
      '/runtime/database-url-runtime': dsn('runtime', 'run-pw'),
      '/runtime/database-url-cdc': dsn('admin', 'adm-pw'),
      '/runtime/database-url-yjs': dsn('yjs', 'yjs-pw'),
    });
    const { rdb, calls } = fakeRdb(everyRole);
    await ensureDatabase({
      rdb,
      secrets,
      endpoint,
      definitions,
      generate: () => 'rotated',
      rotate: true,
      log: () => {},
    });
    expect(calls.filter((call) => call.startsWith('password'))).toEqual(everyRole.map((name) => `password ${name}`));
    expect(writes[adminKept]).toBe('rotated');
    expect(writes['/runtime/database-url-runtime']).toBe(dsn('runtime', 'rotated'));
    expect(writes['/runtime/database-url-cdc']).toBe(dsn('admin', 'rotated'));
    expect(writes['/runtime/database-url-yjs']).toBe(dsn('yjs', 'rotated'));
  });

  it('must not keep a password the role never got: a failed role update leaves the engine folder as it was', async () => {
    const { secrets, writes } = fakeSecrets({ [adminKept]: 'adm-pw', [runtimeKept]: 'run-pw' });
    const { rdb } = fakeRdb([postgresRoleNames.admin, postgresRoleNames.runtime]);
    rdb.setUserPassword = async () => {
      throw new Error('400 from the database API');
    };
    await expect(
      ensureDatabase({
        rdb,
        secrets,
        endpoint,
        definitions,
        generate: () => 'rotated',
        rotate: true,
        log: () => {},
      }),
    ).rejects.toThrow(/400/);
    expect(writes).toEqual({});
  });

  it('addresses the instance by its uuid, as the database API takes it, when the store output names its region', async () => {
    const { secrets } = fakeSecrets({});
    const instances: string[] = [];
    const { rdb } = fakeRdb([]);
    rdb.listUsers = async (instance) => {
      instances.push(instance);
      return [];
    };
    await ensureDatabase({
      rdb,
      secrets,
      endpoint: { ...endpoint, instanceId: 'nl-ams/inst-uuid' },
      definitions,
      log: () => {},
    });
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
    const { secrets, writes } = fakeSecrets({ '/runtime/database-url-telemetry': undefined });
    const { rdb, calls } = fakeRdb([]);
    await ensureDatabase({
      rdb,
      secrets,
      endpoint,
      definitions: [...definitions, telemetryUrl],
      logins: [...engineLogins, telemetry],
      generate: () => 'fresh',
      log: () => {},
    });
    expect(calls).toContain('create telemetry_writer admin=false');
    expect(calls).toContain('privilege telemetry_writer app readwrite');
    expect(writes[`${engineFolder}db-password-telemetry-writer`]).toBe('fresh');
    expect(writes['/runtime/database-url-telemetry']).toBe(formatPostgresUrl('telemetry_writer', 'fresh', endpoint.privateIp, 5432, 'app'));
  });

  it('makes passwords the database API accepts: every required class, and URL-safe', () => {
    for (let n = 0; n < 200; n++) {
      const password = generateRolePassword();
      expect(password).toMatch(/^[A-Za-z0-9._~-]{32}$/);
      for (const required of [/[0-9]/, /[A-Z]/, /[a-z]/, /[._~-]/]) expect(password).toMatch(required);
    }
  });
});
