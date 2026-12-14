// review status:unreviewed

import { randomInt } from 'node:crypto';
import { formatPostgresUrl } from '../lib/postgres-url';
import { databaseRuntimeSecrets, type RuntimeSecretDefinition } from '../lib/runtime-secrets';
import { databaseLogins } from '../lib/scaleway/db-privileges';
import { createRdbClient, type RdbPermission, type RdbPrivilege, type RdbUser } from '../lib/scaleway/scaleway-rdb';
import { createSecretManagerClient, type SecretManagerClient } from '../lib/scaleway/scaleway-secret-manager';
import { engineFolder, runtimeFolder } from '../lib/scaleway/secret-paths';
import { readDatabaseOutputs } from '../lib/stack/store-outputs';
import type { DatabaseLogin } from '../lib/stores';

/** The database API calls the task needs, so a test passes its own. */
export interface EnsureDatabaseRdb {
  listUsers(instanceId: string): Promise<RdbUser[]>;
  createUser(instanceId: string, user: { name: string; password: string; isAdmin: boolean }): Promise<unknown>;
  setUserPassword(instanceId: string, name: string, password: string): Promise<void>;
  listPrivileges(instanceId: string, databaseName: string): Promise<RdbPrivilege[]>;
  setPrivilege(instanceId: string, databaseName: string, userName: string, permission: RdbPermission): Promise<void>;
}

/** The Secret Manager calls the task needs. */
export type EnsureDatabaseSecrets = Pick<SecretManagerClient, 'getSecretByName' | 'accessLatestValue' | 'ensureSecret' | 'putSecretValue'>;

/** The private endpoint of the database, from its stack output. */
export interface DatabaseEndpoint {
  instanceId: string;
  privateIp: string;
  port: string;
  databaseName: string;
}

const lower = 'abcdefghijklmnopqrstuvwxyz';
const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const digits = '0123456789';
// URL-unreserved specials (RFC 3986): the password goes into connection strings.
const special = '-_.~';

/**
 * A fresh role password: 32 characters with at least two of each class Scaleway's database API requires (a digit, an uppercase and a
 * lowercase letter, a special character), the rest from all four, in random order.
 */
export function generateRolePassword(): string {
  const all = lower + upper + digits + special;
  const pick = (from: string) => from[randomInt(from.length)] as string;
  const chars = [lower, lower, upper, upper, digits, digits, special, special].map(pick);
  while (chars.length < 32) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j] as string, chars[i] as string];
  }
  return chars.join('');
}

/** The engine-folder container that keeps a login's password under its key (`DatabaseLogin.key`), which only the operator reads. */
export function rolePasswordSecretName(key: string): string {
  return `db-password-${key}`;
}

/** Where a role's password came from in this run. */
export type PasswordSource = 'stored' | 'generated';

/**
 * Make the database roles, their passwords and levels, and the connection strings, through the database API and Secret Manager, so no
 * password passes through the Pulumi state. Every role is a user of the provider's: on a database made through its API, only a level lets
 * a role connect. The roles are the engine's three and the logins the description declares for the app.
 * - A role's password is the one kept in the engine folder; failing that, a fresh one, which is kept there.
 * - A missing role is created with its password. A role that exists gets a fresh password only when none could be found.
 * - A role that holds no privilege on the database is granted its level, once: the migrations grant the rest.
 * - A connection string is written when it is missing or names another endpoint or password.
 * @returns each password's source by login key
 * @throws when a connection string names a login that is not among `logins`
 */
export async function ensureDatabase(opts: {
  rdb: EnsureDatabaseRdb;
  secrets: EnsureDatabaseSecrets;
  endpoint: DatabaseEndpoint;
  definitions?: readonly RuntimeSecretDefinition[];
  logins?: readonly DatabaseLogin[];
  generate?: () => string;
  /** Rotate: a fresh password for every role, set on the live role, and every connection string rewritten. */
  rotate?: boolean;
  log?: (message: string) => void;
}): Promise<{ passwords: Record<string, PasswordSource>; created: string[]; written: string[] }> {
  const log = opts.log ?? ((message) => console.info(message));
  const generate = opts.generate ?? generateRolePassword;
  const definitions = opts.definitions ?? databaseRuntimeSecrets();
  const logins = opts.logins ?? databaseLogins();
  const { databaseName } = opts.endpoint;
  // The store output names the instance as Pulumi does, `<region>/<uuid>`; the database API takes the uuid.
  const instanceId = opts.endpoint.instanceId.split('/').pop() ?? opts.endpoint.instanceId;

  // By login name: a connection string names its login
  const passwords = new Map<string, string>();
  const sources: Record<string, PasswordSource> = {};
  for (const { name, key } of logins) {
    const kept = await opts.secrets.getSecretByName(rolePasswordSecretName(key), engineFolder);
    if (!opts.rotate && kept && (kept.version_count ?? 0) > 0) {
      passwords.set(name, await opts.secrets.accessLatestValue(kept.id));
      sources[key] = 'stored';
      continue;
    }
    passwords.set(name, generate());
    sources[key] = 'generated';
  }
  const passwordOf = (name: string): string => {
    const password = passwords.get(name);
    if (password === undefined) throw new Error(`[ensure-database] no login '${name}' is declared`);
    return password;
  };

  const live = new Set((await opts.rdb.listUsers(instanceId)).map((user) => user.name));
  const granted = new Set(
    (await opts.rdb.listPrivileges(instanceId, databaseName)).filter((entry) => entry.permission !== 'none').map((entry) => entry.user_name),
  );
  const created: string[] = [];
  for (const login of logins) {
    const { name, key } = login;
    if (!live.has(name)) {
      await opts.rdb.createUser(instanceId, { name, password: passwordOf(name), isAdmin: login.isAdmin });
      created.push(name);
      log(`[ensure-database] ${name} created`);
    } else if (sources[key] === 'generated') {
      await opts.rdb.setUserPassword(instanceId, name, passwordOf(name));
      log(`[ensure-database] ${name} given the fresh password`);
    }
    // A level set again covers every table over the migrations' grants: a role that holds a privilege keeps it.
    if (!granted.has(name)) {
      await opts.rdb.setPrivilege(instanceId, databaseName, name, login.level);
      log(`[ensure-database] ${name} granted ${login.level} on ${databaseName}`);
    }
  }

  // A password is kept only once its role has it: kept before, a failure in between would leave the engine folder naming a password no role
  // has, which the next run would trust and write into every connection string.
  for (const { name, key } of logins) {
    if (sources[key] === 'stored') continue;
    const container =
      (await opts.secrets.getSecretByName(rolePasswordSecretName(key), engineFolder)) ??
      (await opts.secrets.ensureSecret({
        name: rolePasswordSecretName(key),
        path: engineFolder,
        description: `Password of the ${key} database role`,
      }));
    await opts.secrets.putSecretValue({
      secretId: container.id,
      value: passwordOf(name),
      description: `Kept by ensure-database (${sources[key]})`,
      disablePrevious: true,
    });
    log(`[ensure-database] ${key} role password ${sources[key]} and kept in ${engineFolder}`);
  }

  const written: string[] = [];
  for (const definition of definitions) {
    const login = definition.database?.login;
    if (!login) continue;
    const expected = formatPostgresUrl(login, passwordOf(login), opts.endpoint.privateIp, opts.endpoint.port, databaseName);
    const container = await opts.secrets.getSecretByName(definition.secretName, runtimeFolder);
    if (!container) continue;
    const current = (container.version_count ?? 0) > 0 ? await opts.secrets.accessLatestValue(container.id) : undefined;
    if (current === expected) continue;
    await opts.secrets.putSecretValue({
      secretId: container.id,
      value: expected,
      description: 'Assembled by ensure-database',
      disablePrevious: true,
    });
    written.push(definition.secretName);
  }
  if (written.length > 0) log(`[ensure-database] wrote ${written.length} connection string(s)`);
  return { passwords: sources, created, written };
}

/**
 * Run `ensureDatabase` for a stack whose `pulumi up` completed: the endpoint from its store outputs, the operator key for the database API and
 * Secret Manager. Nothing when the stack has no managed database yet.
 */
export async function ensureDatabaseForStack(opts: {
  env: NodeJS.ProcessEnv;
  stack: string;
  region: string;
  projectId: string;
  secretKey: string;
  rotate?: boolean;
  log?: (message: string) => void;
}): Promise<void> {
  const log = opts.log ?? ((message) => console.info(message));
  const store = readDatabaseOutputs(opts.env, opts.stack);
  if (!store.instanceId || !store.privateIp || !store.databaseName) {
    log('[ensure-database] the stack has no managed database endpoint yet');
    return;
  }
  await ensureDatabase({
    rdb: createRdbClient({ secretKey: opts.secretKey, region: opts.region }),
    secrets: createSecretManagerClient({ secretKey: opts.secretKey, region: opts.region, projectId: opts.projectId }),
    endpoint: { instanceId: store.instanceId, privateIp: store.privateIp, port: store.port || '5432', databaseName: store.databaseName },
    rotate: opts.rotate,
    log,
  });
}
